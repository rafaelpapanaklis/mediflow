import { tokensDeLasOtrasSedes } from "@/lib/ai-tokens-owner";
import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-context";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { prisma } from "@/lib/prisma";
import { liquidarCupoIa, reservarCupoIa, soltarCupoIa, techoDeTokens } from "@/lib/ai-tokens";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { createClient as createAdmin } from "@supabase/supabase-js";
import { persistentRateLimit } from "@/lib/failban";
import { BUCKETS, esPathDeLaClinica, extractStoragePath } from "@/lib/storage";
import { getModeConfig, isValidMode } from "@/lib/xray/analysis-modes";
import { recordUsageNoCharge } from "@/lib/ai-billing/record-usage";
import { cortarSiIaApagada } from "@/lib/ai-billing/interruptores.server";
import { AI_FEATURE_XRAY_ANALYSIS } from "@/lib/ai-billing/types";
import type { XrayAnalysisMode } from "@prisma/client";
import { imagenParaVision } from "@/lib/xray-vision-image";

// Prompt legacy preservado para tests/imports residuales. El flujo activo
// usa getModeConfig().systemPrompt según el modo seleccionado.
const ANALYSIS_SYSTEM_PROMPT = `Actúas como un asistente de análisis radiográfico dental. Tu rol es identificar hallazgos visibles en la imagen y reportarlos con confianza calibrada a lo que realmente se ve. NO eres el diagnóstico final — el doctor revisa tu análisis y decide.

Usa la herramienta "report_radiograph_analysis" para reportar tu análisis estructurado. NO respondas con texto libre — siempre usa la herramienta.

INSTRUCCIONES:
- Analiza la imagen dental proporcionada
- Identifica hallazgos clínicamente relevantes: caries, lesiones periapicales, pérdida ósea, restauraciones existentes, fracturas, dientes impactados, cálculo, reabsorción radicular, etc.
- Para cada hallazgo indica: diente/zona afectada (notación FDI), descripción, severidad, nivel de confianza (decimal 0.0-1.0) y una breve justificación de ese nivel de confianza
- Responde SIEMPRE en español clínico
- Máximo 6 hallazgos, priorizando los más relevantes clínicamente

ESCALA DE CONFIANZA (decimal 0.0 a 1.0):
- 0.90-1.00: Hallazgo visualmente inequívoco, claramente visible, sin ambigüedad
- 0.75-0.89: Hallazgo probable con señales radiográficas claras y consistentes
- 0.60-0.74: Hallazgo sospechoso pero con ambigüedad (puede tener múltiples causas)
- 0.40-0.59: Hallazgo posible pero poco claro, se recomienda proyección adicional
- 0.00-0.39: Muy ambiguo, casi descartable

IMPORTANTE SOBRE CONFIANZA: Sé confiado cuando el hallazgo es visualmente claro. NO bajes la confianza por "precaución diagnóstica general" — la baja confianza se reserva para imágenes con ruido, recorte pobre, o hallazgos verdaderamente ambiguos. Un hallazgo claro y visible debe tener confianza 0.85 o superior.

EJEMPLOS DE CALIBRACIÓN CORRECTA:
- "Caries visible en molar inferior derecho con pérdida de esmalte clara" → 0.92
- "Zona radiolúcida periapical sugestiva de lesión, con contornos definidos" → 0.85
- "Posible reabsorción radicular, aunque la imagen tiene algo de ruido" → 0.65
- "Sombra ambigua que podría ser artefacto o lesión temprana" → 0.45

SEVERIDAD:
- "critical": emergencia dental (absceso activo, fractura expuesta con dolor agudo)
- "high":     patología significativa que requiere atención pronta
- "medium":   hallazgo moderado que requiere tratamiento planeado
- "low":      hallazgo menor o preventivo
- "informational" (solo findings individuales): observación anatómica normal

La severidad top-level debe reflejar el peor hallazgo encontrado. Las recomendaciones van en "recommendations" como array de strings individuales (una recomendación por string).

NOTA: Esto es una herramienta de APOYO al doctor. La nota de "los hallazgos deben confirmarse clínicamente" va dentro del summary o como una recommendation más, NO afecta tu calibración de confianza.`;

/* Tool definition — obliga a Claude a devolver estructurado.
   Las descriptions guían brevedad SIN imponer cortes duros (no maxItems, no maxLength). */
const ANALYSIS_TOOL = {
  name: "report_radiograph_analysis",
  description: "Reporta el análisis estructurado de una radiografía dental. Claude DEBE usar esta herramienta para reportar hallazgos, no debe responder con texto libre.",
  input_schema: {
    type: "object",
    required: ["summary", "severity", "confidence", "findings", "recommendations"],
    properties: {
      summary: {
        type: "string",
        description: "Resumen general del análisis, 2-3 oraciones concisas.",
      },
      severity: {
        type: "string",
        enum: ["low", "medium", "high", "critical"],
        description: "Severidad general del caso, reflejando el peor hallazgo encontrado.",
      },
      confidence: {
        type: "number",
        minimum: 0,
        maximum: 1,
        description: "Confianza general del análisis, escala decimal 0.0 a 1.0.",
      },
      findings: {
        type: "array",
        description: "Hallazgos clínicamente relevantes, priorizados por severidad.",
        items: {
          type: "object",
          required: ["id", "title", "description", "severity", "confidence"],
          properties: {
            id:          { type: "string", description: "Identificador secuencial del hallazgo, ej '1', '2'." },
            title:       { type: "string", description: "Nombre corto del hallazgo en español clínico, una frase." },
            description: { type: "string", description: "Descripción clínica del hallazgo, 1-3 oraciones." },
            tooth:       { type: ["string", "null"], description: "Diente/zona afectada en notación FDI (ej '36'). Null si no aplica." },
            severity:    { type: "string", enum: ["low", "medium", "high", "critical", "informational"] },
            confidence:  { type: "number", minimum: 0, maximum: 1, description: "Confianza calibrada del hallazgo, decimal 0.0-1.0." },
            confidenceRationale: { type: ["string", "null"], description: "Opcional. Incluir solo si confidence < 0.85. Una frase corta explicando por qué esa confianza." },
          },
        },
      },
      recommendations: {
        type: "array",
        description: "Recomendaciones clínicas accionables.",
        items: { type: "string", description: "Una recomendación accionable en una oración." },
      },
    },
  },
} as const;

/**
 * Severidad aceptada por el backend — unión de los valores nuevos (inglés, del tool)
 * y los viejos (español, de respuestas pre-tool-use). El frontend normaliza al mostrar.
 */
type SeverityLegacy = "alta" | "media" | "baja" | "informativo";
type SeverityNew    = "low" | "medium" | "high" | "critical" | "informational";
type Severity       = SeverityLegacy | SeverityNew;

interface Finding {
  id: string | number;
  title: string;
  description: string;
  tooth?: string | null;
  severity: Severity;
  confidence: number;
  confidenceRationale?: string | null;
}

interface Analysis {
  summary: string;
  severity?: Severity;          // nuevo top-level (tool use)
  confidence?: number;          // nuevo top-level (tool use, 0-1)
  findings: Finding[];
  recommendations: string | string[];
}

/** Salida máxima de la llamada (el mismo valor de siempre; ahora también entra en el techo que se reserva). */
const MAX_TOKENS = 1500;
/**
 * Lo que se APARTA por la imagen al reservar. No es un límite: al volver se liquida a lo real. Anthropic
 * cobra una imagen a ~ancho×alto/750 tokens y reduce las grandes (≈1,15 MP, unos 1 600 tokens). Si una
 * imagen costara más, `liquidarCupoIa` suma la diferencia igual.
 */
const TECHO_TOKENS_IMAGEN = 1600;

function getAdminSupabase() {
  return createAdmin(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}

/**
 * Max severity encontrada en findings — acepta aliases ES/EN.
 * Orden: critical > high/alta > medium/media > low/baja > informational/informativo.
 */
function topSeverity(findings: Finding[]): Severity {
  const groups: Array<{ canonical: Severity; aliases: string[] }> = [
    { canonical: "critical",      aliases: ["critical"] },
    { canonical: "high",          aliases: ["high", "alta"] },
    { canonical: "medium",        aliases: ["medium", "media"] },
    { canonical: "low",           aliases: ["low", "baja"] },
    { canonical: "informational", aliases: ["informational", "informativo"] },
  ];
  for (const g of groups) {
    if (findings.some((f) => g.aliases.includes(String(f.severity)))) return g.canonical;
  }
  return "informational";
}

/** Edad cumplida: resta 1 si el paciente todavía no cumple años este año. */
function calcAge(dob: Date): number {
  const today = new Date();
  const dobD  = new Date(dob);
  let age     = today.getFullYear() - dobD.getFullYear();
  const mo    = today.getMonth() - dobD.getMonth();
  if (mo < 0 || (mo === 0 && today.getDate() < dobD.getDate())) age--;
  return age;
}

/** Avg confidence en findings, clamp 0-100 */
function avgConfidence(findings: Finding[]): number {
  if (findings.length === 0) return 0;
  const sum = findings.reduce((acc, f) => acc + (Number(f.confidence) || 0), 0);
  return Math.round((sum / findings.length) * 10) / 10;
}

/** Calcula tokens restantes usando el estado actual de la clínica */
async function computeRemaining(clinicId: string): Promise<{ remaining: number; limit: number }> {
  const c = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { aiTokensUsed: true, aiTokensLimit: true },
  });
  if (!c) return { remaining: 0, limit: 0 };
  const usado = c.aiTokensUsed + (await tokensDeLasOtrasSedes(clinicId)).tokens; // cupo por dueño
  return { remaining: Math.max(0, c.aiTokensLimit - usado), limit: c.aiTokensLimit };
}

/* ═══════════════════════════════════════════════════════════════════ */
/*  GET — devuelve el análisis guardado si existe, 404 si no           */
/* ═══════════════════════════════════════════════════════════════════ */

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // EQ-07: leer el análisis guardado es ver la placa.
  const denied = denyIfMissingPermission(ctx, "xrays.view");
  if (denied) return denied;

  // Verifica que el archivo pertenece a la clínica del ctx
  const file = await prisma.patientFile.findFirst({
    where: { id: params.id, clinicId: ctx.clinicId },
    select: { id: true, patientId: true },
  });
  if (!file) return NextResponse.json({ error: "Archivo no encontrado" }, { status: 404 });

  // Visibilidad por paciente: no exponer el análisis de la radiografía de un
  // paciente que este usuario no puede ver.
  if (file.patientId) {
    const denied = await assertPatientVisible(file.patientId, { userId: ctx.userId, role: ctx.role, clinicId: ctx.clinicId });
    if (denied) return denied;
  }

  const existing = await prisma.xrayAnalysis.findUnique({
    where: { fileId: params.id },
  });
  if (!existing) return NextResponse.json({ error: "Análisis no encontrado" }, { status: 404 });

  const { remaining, limit } = await computeRemaining(ctx.clinicId);

  return NextResponse.json({
    analysis: {
      summary:         existing.summary,
      findings:        existing.findings,
      recommendations: existing.recommendations,
    },
    mode:                 existing.mode,
    measurements:         existing.measurements,
    severity:             existing.severity,
    confidence:           existing.confidence,
    tokensUsed:           existing.tokensUsed,
    tokensRemaining:      remaining,
    tokensLimit:          limit,
    modelUsed:            existing.modelUsed,
    cached:               true,
    analyzedAt:           existing.createdAt.toISOString(),
  });
}

/* ═══════════════════════════════════════════════════════════════════ */
/*  POST — analiza (usa cache salvo ?refresh=true)                     */
/* ═══════════════════════════════════════════════════════════════════ */

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // EQ-07: "Analizar radiografías con IA" existía en el modal, no lo leía
  // nadie y esta ruta cobra tokens del cupo de la clínica: cualquier sesión
  // —recepción, solo lectura— podía gastarlos. Por default SA/ADMIN/DOCTOR.
  const denied = denyIfMissingPermission(ctx, "xrays.analyze");
  if (denied) return denied;

  // Freno de gasto POR CLÍNICA (no por IP: todo el consultorio comparte IP) y
  // persistente en Upstash — el Map en memoria no limita en serverless. `scope`
  // fijo porque el pathname lleva el id de la radiografía: sin él el límite
  // sería por archivo y bastaría cambiar de imagen para saltárselo (esta ruta
  // es visión, la llamada más cara de las 6). Misma ventana: 10 / 5 min.
  const rl = await persistentRateLimit(req, {
    id: `ai:${ctx.clinicId}`,
    scope: "ai:xray-analyze",
    limit: 10,
    windowSec: 300,
  });
  if (rl) return rl;

  const url = new URL(req.url);
  const refresh = url.searchParams.get("refresh") === "true";
  const modeRaw = url.searchParams.get("mode") ?? "GENERAL";
  if (!isValidMode(modeRaw)) {
    return NextResponse.json(
      { error: "Modo inválido. Usa GENERAL, PERIODONTAL_BONE_LOSS o PERIIMPLANT_BONE_LOSS." },
      { status: 400 },
    );
  }
  const mode: XrayAnalysisMode = modeRaw;
  const modeConfig = getModeConfig(mode);

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "IA no configurada. Agrega ANTHROPIC_API_KEY." }, { status: 503 });
  }

  // Fetch file (cross-tenant guard)
  const file = await prisma.patientFile.findFirst({
    where: { id: params.id, clinicId: ctx.clinicId },
  });
  if (!file) return NextResponse.json({ error: "Archivo no encontrado" }, { status: 404 });

  // Visibilidad por paciente: no analizar (ni usar el contexto clínico de) la
  // radiografía de un paciente que este usuario no puede ver.
  if (file.patientId) {
    const denied = await assertPatientVisible(file.patientId, { userId: ctx.userId, role: ctx.role, clinicId: ctx.clinicId });
    if (denied) return denied;
  }

  if (!file.mimeType?.startsWith("image/")) {
    return NextResponse.json({ error: "Solo se pueden analizar imágenes" }, { status: 400 });
  }

  // Fast path: cache hit. Solo es válido si el cache existente coincide
  // con el modo solicitado — si el doctor cambia de modo se re-analiza.
  if (!refresh) {
    const existing = await prisma.xrayAnalysis.findUnique({
      where: { fileId: params.id },
    });
    if (existing && existing.mode === mode) {
      const { remaining, limit } = await computeRemaining(ctx.clinicId);
      return NextResponse.json({
        analysis: {
          summary:         existing.summary,
          findings:        existing.findings,
          recommendations: existing.recommendations,
        },
        mode:               existing.mode,
        measurements:       existing.measurements,
        severity:           existing.severity,
        confidence:         existing.confidence,
        tokensUsed:         0,                     // no gastamos nada ahora
        originalTokensUsed: existing.tokensUsed,   // para mostrar en UI
        tokensRemaining:    remaining,
        tokensLimit:        limit,
        modelUsed:          existing.modelUsed,
        cached:             true,
        analyzedAt:         existing.createdAt.toISOString(),
      });
    }
  }

  // Interruptor de la clínica (Saldo de IA → Funciones de IA): ANTES de gastar.
  // Va DESPUÉS del atajo de caché a propósito: devolver un análisis ya hecho no
  // llama a la IA ni cuesta nada, y apagar la función no debe esconderlo.
  const apagada = await cortarSiIaApagada(ctx.clinicId, "xray_analysis");
  if (apagada) return apagada;

  // Check AI token limit (y reset mensual)
  const clinic = await prisma.clinic.findUnique({
    where: { id: ctx.clinicId },
    select: { aiTokensUsed: true, aiTokensLimit: true, aiLastResetAt: true },
  });
  if (!clinic) return NextResponse.json({ error: "Clínica no encontrada" }, { status: 404 });

  let currentTokensUsed = clinic.aiTokensUsed;

  const lastReset  = new Date(clinic.aiLastResetAt);
  const now        = new Date();
  const monthsDiff = (now.getFullYear() - lastReset.getFullYear()) * 12 + (now.getMonth() - lastReset.getMonth());
  if (monthsDiff >= 1) {
    // Seguridad ola 2b (m9 de t5): condicionado al mes leído; si otra petición ya reseteó
    // (y quizá ya apartó su reserva), no se vuelve a poner en 0.
    await prisma.clinic.updateMany({
      where: { id: ctx.clinicId, aiLastResetAt: clinic.aiLastResetAt },
      data:  { aiTokensUsed: 0, aiLastResetAt: now },
    });
    currentTokensUsed = 0;
  }

  // Cupo POR DUEÑO: lo gastado por sus otras sedes también cuenta (ai-tokens-owner.ts).
  currentTokensUsed += (await tokensDeLasOtrasSedes(ctx.clinicId)).tokens;

  if (currentTokensUsed >= clinic.aiTokensLimit) {
    const resetDate = new Date(lastReset.getFullYear(), lastReset.getMonth() + 1, 1);
    return NextResponse.json({
      error: `Límite mensual de IA alcanzado (${clinic.aiTokensLimit.toLocaleString()} tokens). Se renueva el ${resetDate.toLocaleDateString("es-MX", { day: "numeric", month: "long" })}.`,
      limitReached: true,
    }, { status: 429 });
  }

  // Download image from Supabase Storage. file.url puede ser path nuevo o
  // URL legacy — extractStoragePath maneja ambos.
  const supabase = getAdminSupabase();
  const storagePath = extractStoragePath(file.url, BUCKETS.PATIENT_FILES);

  let imageBase64: string;
  let mediaType: string;

  // Auditoría cloudflare (v2-m1): `.download` no pasa por el veto de la firma. Solo se baja un objeto
  // limpio bajo la carpeta de la clínica de la fila: una fila plantada con `db-backups/…` u otra clínica
  // no se descarga ni viaja al modelo.
  if (storagePath && esPathDeLaClinica(storagePath, file.clinicId)) {
    const { data, error } = await supabase.storage
      .from(BUCKETS.PATIENT_FILES)
      .download(storagePath);
    if (error || !data) {
      return NextResponse.json({ error: "No se pudo descargar la imagen" }, { status: 500 });
    }
    const buffer = Buffer.from(await data.arrayBuffer());
    // TIFF de sensor, >5 MB o sin mimeType → JPEG que la API sí acepta
    // (src/lib/xray-vision-image.ts). BMP/HEIC no los lee sharp: mensaje claro
    // en vez del error crudo de la API.
    const lista = await imagenParaVision(buffer, file.mimeType);
    if (!lista) {
      return NextResponse.json(
        { error: "Este formato de imagen no se puede analizar con IA. Guárdala como JPG o PNG y vuelve a subirla." },
        { status: 415 },
      );
    }
    imageBase64 = lista.data.toString("base64");
    mediaType = lista.mediaType;
  } else {
    return NextResponse.json({ error: "Ruta de imagen inválida" }, { status: 500 });
  }

  // Patient context
  const patient = await prisma.patient.findUnique({
    where: { id: file.patientId },
    select: {
      firstName:         true,
      lastName:          true,
      dob:               true,
      gender:            true,
      allergies:         true,
      chronicConditions: true,
    },
  });

  const age = patient?.dob ? calcAge(patient.dob) : null;

  const clinicalContextLines: string[] = [];
  if (patient) {
    clinicalContextLines.push(`- Paciente: ${patient.firstName} ${patient.lastName}`);
    if (patient.gender) clinicalContextLines.push(`- Sexo: ${patient.gender === "M" ? "masculino" : "femenino"}`);
    if (age !== null)   clinicalContextLines.push(`- Edad: ${age} años`);
    if (patient.chronicConditions && patient.chronicConditions.length > 0) {
      clinicalContextLines.push(`- Condiciones crónicas: ${patient.chronicConditions.join(", ")}`);
    }
    if (patient.allergies && patient.allergies.length > 0) {
      clinicalContextLines.push(`- Alergias: ${patient.allergies.join(", ")}`);
    }
  }

  const clinicalContext = clinicalContextLines.length > 0
    ? `CONTEXTO DEL PACIENTE:\n${clinicalContextLines.join("\n")}\n\n`
    : "";

  const categoryLabel = file.category?.replace(/_/g, " ").toLowerCase() ?? "radiografía dental";
  const toothInfo = file.toothNumber ? ` Zona de interés: pieza #${file.toothNumber}.` : "";
  const userMessage = `${clinicalContext}Analiza esta ${categoryLabel}.${toothInfo}${file.notes ? ` Notas del doctor: ${file.notes}` : ""}`;

  const MODEL = "claude-sonnet-4-6";

  // Seguridad ola 2b (DECISIÓN 5, tras unir feat/seg-archivos-permisos): el cupo se RESERVA antes de llamar
  // (el techo de esta llamada: prompt y herramienta del modo, mensaje, imagen y salida máxima); arriba solo
  // se leía, y una ráfaga entraba entera. Mismo 429 de siempre.
  const { reserva, error: sinCupo } = await reservarCupoIa(
    ctx.clinicId,
    techoDeTokens([modeConfig.systemPrompt, JSON.stringify(modeConfig.tool), userMessage], MAX_TOKENS) + TECHO_TOKENS_IMAGEN,
  );
  if (sinCupo || !reserva) {
    const resetDate = new Date(lastReset.getFullYear(), lastReset.getMonth() + 1, 1);
    return NextResponse.json({
      error: `Límite mensual de IA alcanzado (${clinic.aiTokensLimit.toLocaleString()} tokens). Se renueva el ${resetDate.toLocaleDateString("es-MX", { day: "numeric", month: "long" })}.`,
      limitReached: true,
    }, { status: 429 });
  }
  let liquidada = false;

  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type":      "application/json",
        "x-api-key":         apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model:       MODEL,
        max_tokens:  MAX_TOKENS,
        // System + tools por modo. Cache_control en cada uno habilita
        // prompt caching cuando se re-analiza la misma imagen.
        system: [
          {
            type: "text",
            text: modeConfig.systemPrompt,
            cache_control: { type: "ephemeral" },
          },
        ],
        tools: [
          {
            ...modeConfig.tool,
            cache_control: { type: "ephemeral" },
          },
        ],
        tool_choice: { type: "tool", name: modeConfig.tool.name },
        messages: [{
          role: "user",
          content: [
            // Imagen y contexto clínico NO se cachean (varían por paciente)
            { type: "image", source: { type: "base64", media_type: mediaType, data: imageBase64 } },
            { type: "text", text: userMessage },
          ],
        }],
      }),
    });

    const data = await response.json();
    if (!response.ok) {
      console.error("Anthropic Vision API error:", data);
      throw new Error(data.error?.message ?? "Error de API");
    }

    const inputTokens    = data.usage?.input_tokens    ?? 0;
    const outputTokens   = data.usage?.output_tokens   ?? 0;
    const cacheCreation  = data.usage?.cache_creation_input_tokens ?? 0;
    const cacheRead      = data.usage?.cache_read_input_tokens     ?? 0;
    const totalTokens    = inputTokens + outputTokens + cacheCreation + cacheRead;

    console.log("[xray-analyze] tokens:", {
      cache_creation: cacheCreation,
      cache_read:     cacheRead,
      input:          inputTokens,
      output:         outputTokens,
      cached_hit:     cacheRead > 0,
    });

    // Update token usage (incluye tokens de cache creation/read que también se cobran)
    await liquidarCupoIa(reserva, totalTokens, "xray_analysis", ctx.userId);
    liquidada = true;

    // Costo real para DaleControl (Tesorería de IA). No se le cobra a la
    // clínica — su plan ya lo incluye — pero sí se mide. Best-effort. Los
    // cache hits por fileId ya devolvieron antes de llegar aquí: sin llamada a
    // Anthropic no hay costo y no se registra evento.
    await recordUsageNoCharge({
      clinicId: ctx.clinicId,
      feature: AI_FEATURE_XRAY_ANALYSIS,
      model: MODEL,
      inputTokens,
      outputTokens,
      cacheTokens: cacheRead,
      cacheWriteTokens: cacheCreation,
    });

    /* ─── Extract tool_use (happy path) o fallback a texto ─── */
    const contentBlocks: any[] = Array.isArray(data.content) ? data.content : [];
    const toolUseBlock = contentBlocks.find(
      (b) => b?.type === "tool_use" && b?.name === modeConfig.tool.name,
    );

    let analysis: Analysis & { sites?: unknown; measurement?: unknown };

    if (toolUseBlock && toolUseBlock.input && typeof toolUseBlock.input === "object") {
      // HAPPY PATH: Claude usó el tool, el input ya viene parseado como objeto
      analysis = toolUseBlock.input as typeof analysis;
    } else {
      // FALLBACK: Claude no usó el tool (edge case). Intenta parseo defensivo del texto.
      const textBlock = contentBlocks.find((b) => b?.type === "text");
      const rawText: string = textBlock?.text ?? "";
      console.warn("Claude no usó tool_use — intentando parseo defensivo");

      try {
        // Strip markdown fences (```json ... ``` o ``` ... ```)
        let cleaned = rawText
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/\s*```\s*$/i, "")
          .trim();
        // Strip JS-style comments inline
        cleaned = cleaned.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
        // Strip trailing commas antes de } o ]
        cleaned = cleaned.replace(/,(\s*[}\]])/g, "$1");
        // Try to match the outer object
        const match = cleaned.match(/\{[\s\S]*\}/);
        if (match) {
          analysis = JSON.parse(match[0]) as Analysis;
        } else {
          throw new Error("No JSON object found");
        }
      } catch (parseErr) {
        console.error("Parse defensivo falló:", parseErr);
        analysis = {
          summary: "Claude respondió en formato no estructurado. Haz click en Re-analizar para obtener una versión mejorada.",
          findings: [],
          recommendations: [],
          severity: "medium",
          confidence: 0.5,
        };
      }
    }

    const findings       = Array.isArray(analysis.findings) ? analysis.findings : [];
    // Top-level severity/confidence: del tool si existen, si no se derivan de findings
    const topSev         = (analysis.severity as Severity | undefined) ?? topSeverity(findings);
    const avgConf        = typeof analysis.confidence === "number"
      ? analysis.confidence
      : avgConfidence(findings);

    // Mediciones específicas del modo (sites para perio, measurement para
    // periimplant). Para GENERAL queda null.
    let measurements: unknown = null;
    if (modeConfig.measurementsKey) {
      const raw = analysis[modeConfig.measurementsKey as keyof typeof analysis];
      if (raw && typeof raw === "object") {
        measurements =
          modeConfig.measurementsKey === "sites" && Array.isArray(raw)
            ? { sites: raw }
            : raw;
      }
    }

    // Upsert en DB — create o sobreescribe si ya existe (refresh=true o
    // cambio de modo).
    await prisma.xrayAnalysis.upsert({
      where:  { fileId: params.id },
      create: {
        fileId:          params.id,
        clinicId:        ctx.clinicId,
        patientId:       file.patientId,
        mode,
        summary:         analysis.summary ?? "",
        findings:        findings as any,
        recommendations: (analysis.recommendations ?? "") as any,
        measurements:    measurements as any,
        severity:        topSev,
        confidence:      avgConf,
        tokensUsed:      totalTokens,
        modelUsed:       MODEL,
        createdBy:       ctx.userId ?? null,
      },
      update: {
        mode,
        summary:         analysis.summary ?? "",
        findings:        findings as any,
        recommendations: (analysis.recommendations ?? "") as any,
        measurements:    measurements as any,
        severity:        topSev,
        confidence:      avgConf,
        tokensUsed:      totalTokens,
        modelUsed:       MODEL,
        createdAt:       new Date(),   // bump timestamp en refresh
        createdBy:       ctx.userId ?? null,
      },
    });

    const tokensRemaining = Math.max(0, clinic.aiTokensLimit - currentTokensUsed - totalTokens);

    return NextResponse.json({
      analysis: {
        summary:         analysis.summary ?? "",
        findings,
        recommendations: analysis.recommendations ?? "",
      },
      mode,
      measurements,
      severity:        topSev,
      confidence:      avgConf,
      tokensUsed:      totalTokens,
      tokensRemaining,
      tokensLimit:     clinic.aiTokensLimit,
      modelUsed:       MODEL,
      cached:          false,
      analyzedAt:      new Date().toISOString(),
    });
  } catch (err: any) {
    if (!liquidada) await soltarCupoIa(reserva);
    console.error("AI X-ray analysis error:", err);
    return NextResponse.json({ error: err.message ?? "Error al analizar radiografía" }, { status: 500 });
  }
}
