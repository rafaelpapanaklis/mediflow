"use client";
import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { ClipboardList, FileText, Lock, Stethoscope } from "lucide-react";
import { ButtonNew } from "@/components/ui/design-system/button-new";
import { CardNew } from "@/components/ui/design-system/card-new";
import { formatCurrency } from "@/lib/utils";
import toast from "react-hot-toast";
import { TreatmentTimeline } from "@/components/clinical/shared";
import { PrescriptionModal } from "@/components/clinical/shared/prescription-modal";
import { useLocale, useT } from "@/i18n/i18n-provider";
import { useZonaDeLaClinica } from "@/lib/fechas/use-zona-de-la-clinica";
import { fraseDeLaCitaElegida, type CitaElegidaParaLaNota } from "@/lib/treatments/cita-del-hecho";
import { OdontogramV2 } from "@/components/dashboard/odontogram-v2/App";
import { fetchOdontogram, syncCambios, type CambioDiente } from "@/components/dashboard/odontogram-v2/adapter";
import type { Records, ToothRecord } from "@/components/dashboard/odontogram-v2/types";
import { mergeLiveOdontogram, changedTeeth } from "@/components/dashboard/odontogram-v2/merge-consulta";
import { Cie10Selector } from "@/components/dashboard/clinical/cie10-selector";
import { useCodedDiagnoses } from "@/components/clinical/use-coded-diagnoses";
import { DictationMic } from "@/components/clinical/shared/dictation-mic";
import { SelectorDoctorConsulta } from "@/components/clinical/shared/selector-doctor-consulta";
import { AiConsultPanel, type AiAssistValue } from "./dental/ai-consult-panel";
import {
  EXPLORACION_FISICA,
  normalizeExploracionFisica,
  normalizePronostico,
} from "@/lib/health-questionnaire";
// El pronóstico NO se redefine aquí: los tres valores y sus textos son los del
// plan de tratamiento. Dos léxicos para el mismo concepto es deuda desde el
// día uno (NOM-004 §6.2).
import {
  PRONOSTICOS,
  PRONOSTICO_CLAVE,
  type Pronostico,
} from "@/components/dashboard/plan-tratamiento-rediseno/plan-clinico";
import { pickSingleAppointmentOfDay } from "@/lib/clinical/note-appointment-link";
import { VentanaNuevoPlan, type FormPlan, type VentanaNuevoPlanProps } from "@/components/dashboard/plan-tratamiento-rediseno/ventana-nuevo-plan";
import { fechasDelVivo, precargaDeConsulta, type FechasDelVivo } from "@/components/dashboard/plan-tratamiento-rediseno/armar-plan";

/**
 * La cita de HOY de este paciente, o null si no hay exactamente una. Con dos
 * citas el mismo día, o con ninguna, no se adivina: la nota se guarda sin
 * ligar. Nunca lanza — ligar es un extra y no puede tumbar el guardado. El
 * servidor (POST /api/clinical) vuelve a comprobarlo por su cuenta.
 */
async function fetchTodayAppointmentId(patientId: string): Promise<string | null> {
  try {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    const to = new Date(from);
    to.setDate(to.getDate() + 1);
    to.setMilliseconds(-1);
    const qs = new URLSearchParams({
      types: "appointment", from: from.toISOString(), to: to.toISOString(), limit: "20",
    });
    const res = await fetch(`/api/patients/${patientId}/timeline?${qs}`);
    if (!res.ok) return null;
    const body = await res.json();
    // Más de una página de citas en un solo día: desde luego no es «una».
    if (body?.nextCursor || !Array.isArray(body?.events)) return null;
    return pickSingleAppointmentOfDay(
      body.events
        .filter((e: any) => e?.type === "appointment" && typeof e?.meta?.entityId === "string")
        .map((e: any) => ({ id: e.meta.entityId, status: e.meta.status })),
    );
  } catch {
    return null;
  }
}

interface CatalogProcedure { id: string; name: string; basePrice: number; category: string }
interface SelectedProcedure { id: string; name: string; price: number; quantity: number }

// Procedures are loaded from /api/procedures catalog per clinic.

interface Props {
  patientId: string;
  /**
   * ¿Diseño nuevo? (interruptor `menu-dos-niveles` de la clínica). Cambia dos
   * cosas de este formulario y ninguna más:
   *  · «Antecedentes médicos relevantes» pasa a llamarse por lo que de verdad
   *    es —la exploración— porque los antecedentes ya se ENSEÑAN arriba,
   *    sacados del cuestionario de salud, en vez de pedirse otra vez a mano;
   *  · los emoji sueltos dentro del texto (🔒 🩺 💰 💊) se van, que la ficha
   *    usa íconos de línea en todo lo demás.
   * Ningún campo se añade, se quita ni cambia de sitio: `objective` sigue
   * siendo `objective` y se guarda igual.
   */
  rediseno?: boolean;
  onSaved: (record: any) => void;
  /** Sincroniza SOLO el aiAssist del record en el padre SIN colapsar el acordeón
   *  (a diferencia de onSaved/handleRecordUpdated, que además colapsa la fila). Así,
   *  al re-expandir la consulta el form re-deriva el estado del prop ya fresco y la
   *  cajita morada no se borra/resucita desde un valor stale. */
  onAiAssistChange?: (recordId: string, aiAssist: any) => void;
  isChild?: boolean;
  /**
   * Cuando se pasa un record existente, el form arranca en modo EDIT:
   * pre-llena todos los campos con los datos del record y handleSave
   * hace PATCH al record (no POST nuevo).
   */
  /**
   * ws1-t8 (revisión de ws1-t9, fallo 1): la cita que la ficha tiene «En consulta» («Iniciar consulta»). Si
   * viene, «Guardar consulta» la manda tal cual en vez de adivinar la cita de hoy, y el servidor escribe la
   * consulta en el borrador de esa cita: una nota por visita y «Completar consulta» la encuentra llena.
   */
  citaEnCursoId?: string | null;
  /**
   * v18 (t5 de la v17, m2): la cita que se eligió al marcar «Hecho» en la tarjeta del plan («Marcar y escribir
   * la nota»). Si viene, la nota se guarda LIGADA a ella (POST /api/clinical con `citaElegida: true`), aunque
   * sea de otro día u otro doctor: así respalda el procedimiento y la cita deja de salir «Sin nota».
   */
  citaElegida?: CitaElegidaParaLaNota | null;
  /** v18: «Quitar» — la nota vuelve a la regla de siempre (la cita de hoy). */
  onQuitarCitaElegida?: () => void;
  /**
   * v7 (QA de t12): «Completar consulta» (la barra de la ficha) respondía «La nota de la consulta está
   * vacía» con el Motivo y la Exploración escritos aquí, porque solo «Guardar consulta» los manda. La
   * ficha recibe aquí con qué guardar lo escrito antes de cerrar la cita: «guardada», «vacia» (no hay
   * nada que guardar) o «fallo» (el formulario ya dijo qué falta). `null` al desmontarse.
   */
  registrarGuardado?: (guardar: ((barra?: MotivoEnLaBarra) => Promise<"guardada" | "vacia" | "fallo">) | null) => void;
  /**
   * Consulta → plan (ws1-t5, P9): «Armar el plan» junto a «Plan de tratamiento futuro» abre la
   * ventana rápida del plan con el diagnóstico, el pronóstico y el odontograma de ESTA consulta.
   * Solo lo pasa la ficha en la Nueva consulta del rediseño y con `treatments.edit`; sin él, el
   * formulario es el de siempre. El texto libre del plan futuro no se toca.
   */
  armarPlan?: {
    paciente: { id: string; nombre: string; esNino: boolean };
    doctores: { id: string; firstName: string; lastName: string }[];
    /** El doctor del plan por omisión (el de la sesión). */
    doctorId: string;
    sugerencias?: string[];
    /** El plan recién guardado (la ficha lo enseña en su pestaña sin esperar al refresco). */
    onGuardado?: (plan: Record<string, unknown>) => void;
  };
  initialRecord?: {
    id: string;
    subjective: string | null;
    objective: string | null;
    assessment: string | null;
    plan: string | null;
    specialtyData?: any;
    aiAssist?: any;
  };
}

/**
 * v8 (revisión t5 de la v7, V3): lo que la barra de la consulta ya mandó a la nota de la cita. El servidor lo
 * junta con lo de este formulario al guardarlo, así que su motivo o su diagnóstico cuentan para la validación.
 */
export interface MotivoEnLaBarra {
  motivoODiagnostico: boolean;
}

/** Una adenda tal y como la guarda POST /api/clinical-notes/[id]/addendum. */
interface Addendum {
  id: string;
  text: string;
  authorName: string;
  createdAt: string;
}

/** Lo que haya en specialtyData.addenda, saneado. Nunca lanza. */
function readAddenda(spec: any): Addendum[] {
  const raw = spec?.addenda;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((a: any) => a && typeof a.text === "string" && typeof a.createdAt === "string")
    .map((a: any) => ({
      id: String(a.id ?? a.createdAt),
      text: a.text,
      authorName: String(a.authorName ?? ""),
      createdAt: a.createdAt,
    }));
}

export function DentalForm({ patientId, onSaved, onAiAssistChange, initialRecord, rediseno = false, citaEnCursoId = null, citaElegida = null, onQuitarCitaElegida, armarPlan, registrarGuardado }: Props) {
  const t = useT();
  // v19 (t5 de la v18, m1): la frase de la cita elegida («la cita de hoy a las 10:00»), en la zona de la clínica.
  const locale = useLocale();
  const zonaClinica = useZonaDeLaClinica();
  const isEditing = !!initialRecord;
  // Dx CIE-10 codificados (NOM-024 §6.3 / NOM-004). Edición: en vivo contra el
  // expediente existente; consulta nueva: local y se vuelca tras crear el record.
  const { dxs, onAdd: onAddDx, onRemove: onRemoveDx, flush: flushDx, summary: dxResumen } = useCodedDiagnoses(initialRecord?.id ?? null);
  const initialSpec = (initialRecord?.specialtyData ?? {}) as any;
  /**
   * NOTA FIRMADA = SOLO LECTURA — hallazgo 25.
   *
   * "Guardar consulta" nace con `status: "SIGNED"`, y el PATCH de
   * /api/clinical-notes/[id] rechaza toda edición de una nota firmada con
   * «Las notas firmadas no se pueden editar (NOM-024 inalterable)». Hasta hoy
   * la pantalla no se enteraba: al abrir una consulta del historial pintaba
   * este formulario entero, editable, con su botón "Guardar cambios". El
   * doctor corregía la pieza equivocada, pulsaba, y se llevaba un toast rojo.
   * El 100 % de las veces.
   *
   * No se arregla dejando editar —la inalterabilidad es la ley y está bien
   * puesta—: se arregla dejando de prometerlo. Con la nota firmada el
   * formulario se bloquea entero y en su lugar aparece el camino que la norma
   * sí contempla: una ADENDA, que se añade al lado sin tocar lo firmado.
   */
  const isLocked = isEditing && initialSpec.status === "SIGNED";
  const [addenda, setAddenda] = useState<Addendum[]>(() => readAddenda(initialSpec));
  const [addendumText, setAddendumText] = useState("");
  const [addendumSaving, setAddendumSaving] = useState(false);
  const [saving,     setSaving]     = useState(false);
  // Asistente IA de consulta — procedencia separada del texto clínico firmado.
  const [aiAssist, setAiAssist] = useState<AiAssistValue | null>(initialRecord?.aiAssist ?? null);
  const [catalog, setCatalog] = useState<CatalogProcedure[]>([]);
  const [catalogEstado, setCatalogEstado] = useState<"cargando" | "listo" | "error">("cargando");
  const [selectedProcs, setSelectedProcs] = useState<SelectedProcedure[]>(() => {
    const raw = initialSpec.procedures;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((p: any) => p && typeof p === "object" && p.id && p.name)
      .map((p: any) => ({
        id: String(p.id),
        name: String(p.name),
        price: Number(p.price) || 0,
        quantity: Number(p.quantity) || 1,
      }));
  });
  const [procSearch, setProcSearch] = useState("");

  // Odontograma de ESTA consulta: foto independiente (NO el vivo del paciente).
  // En edición arranca con la foto guardada; en consulta nueva se precarga del
  // estado vivo actual para que el doctor parta de ahí y registre los cambios.
  const [odontogram, setOdontogram] = useState<Records>(() => (initialSpec.odontogram as Records) ?? {});
  // Estado de la precarga del vivo. Si NO llegó a "ready", al guardar NO se
  // sincroniza (lo dice el aviso de abajo). Antes era imprescindible porque el
  // sync REEMPLAZABA todo el odontograma; desde la revisión t4 (O4) solo manda
  // el cambio de los dientes tocados y ya no podría borrar historial, pero se
  // deja igual: sin ver el vivo, el doctor marcó a ciegas. En edición no hay precarga.
  const [odoStatus, setOdoStatus] = useState<"loading" | "ready" | "error">(isEditing ? "ready" : "loading");
  const [odoRetry, setOdoRetry] = useState(0);
  // La base guarda rojo/azul por marca (ws1-t6): lo dice la lectura del vivo. En edición no se lee.
  const [odoConEstado, setOdoConEstado] = useState<boolean | undefined>(undefined);
  // Cuándo se marcó cada marca del vivo (ws1-t6 v6): «Armar el plan» decide como «Nuevo plan» de la ficha.
  const odoFechasRef = useRef<FechasDelVivo | undefined>(undefined);
  // true desde que el doctor toca el odontograma; la precarga no pisa sus marcas.
  const odoTouchedRef = useRef(false);
  // Qué dientes tocó en esta consulta y cómo estaban al tocarlos: su cambio es
  // lo que va al borrador local (ws1-t11) y lo que se aplica sobre el vivo.
  const odoBasesRef = useRef<Map<number, ToothRecord>>(new Map());
  const [odoTouchedCount, setOdoTouchedCount] = useState(0);
  const odontogramRef = useRef(odontogram);
  odontogramRef.current = odontogram;
  useEffect(() => {
    if (initialRecord) return; // edición: ya tenemos la foto guardada
    let cancelled = false;
    setOdoStatus("loading");
    fetchOdontogram(patientId)
      .then(({ records: live, conEstado, entries }) => {
        if (cancelled) return;
        setOdoConEstado(conEstado);
        odoFechasRef.current = fechasDelVivo(entries);
        const merged = mergeLiveOdontogram(live, odontogramRef.current, odoTouchedRef.current, odoBasesRef.current);
        // desde aquí el cambio del doctor se mide contra ESTE vivo: si luego
        // alguien quita algo en el vivo, el borrador no lo resucita
        odoBasesRef.current.forEach((_, fdi) => {
          odoBasesRef.current.set(fdi, JSON.parse(JSON.stringify(live[fdi] ?? { surfaces: {}, tooth: [] })));
        });
        setOdontogram(merged);
        setOdoStatus("ready");
      })
      .catch(() => { if (!cancelled) setOdoStatus("error"); });
    return () => { cancelled = true; };
  }, [patientId, initialRecord, odoRetry]);

  const handleOdontogramChange = useCallback((next: Records) => {
    odoTouchedRef.current = true;
    changedTeeth(odontogramRef.current, next).forEach((fdi) => {
      if (!odoBasesRef.current.has(fdi)) {
        odoBasesRef.current.set(fdi, JSON.parse(JSON.stringify(odontogramRef.current[fdi] ?? { surfaces: {}, tooth: [] })));
      }
    });
    setOdoTouchedCount(odoBasesRef.current.size);
    setOdontogram(next);
  }, []);

  // Receta NOM-024 — la receta se emite standalone (sin consulta asociada)
  // para no contaminar el histórico clínico con medicalRecord huérfanos.
  // Si el doctor quiere vincularla a una consulta, primero debe "Guardar
  // consulta"; la vinculación post-guardado queda como follow-up.
  const [rxOpen, setRxOpen] = useState(false);
  const [rxResult, setRxResult] = useState<{ id: string; verifyUrl: string } | null>(null);

  // Load procedure catalog on mount
  useEffect(() => {
    fetch("/api/procedures")
      .then(r => { if (!r.ok) throw new Error("Error"); return r.json(); })
      .then((data: CatalogProcedure[]) => { setCatalog(Array.isArray(data) ? data : []); setCatalogEstado("listo"); })
      .catch(() => { setCatalog([]); setCatalogEstado("error"); });
  }, []);

  const [treatmentPlans, setTreatmentPlans] = useState<any[]>([]);
  useEffect(() => {
    // Con el rediseño activo ya no se pinta la línea de tiempo de ortodoncia
    // (único consumidor de treatmentPlans aquí), así que esta consulta sobra.
    if (rediseno) return;
    fetch(`/api/treatments?patientId=${patientId}`)
      .then(r => r.ok ? r.json() : [])
      .then(d => setTreatmentPlans(Array.isArray(d) ? d : []))
      .catch(() => {});
  }, [patientId, rediseno]);

  const orthoMilestones = useMemo(() => {
    const plan = treatmentPlans.find(p => {
      const name = (p?.name || "").toLowerCase();
      return (name.includes("ortodoncia") || name.includes("ortho")) && p.status === "ACTIVE";
    }) ?? treatmentPlans.find(p => {
      const name = (p?.name || "").toLowerCase();
      return name.includes("ortodoncia") || name.includes("ortho");
    });
    if (!plan?.startDate) return null;
    const start = new Date(plan.startDate);
    const end = plan.endDate ? new Date(plan.endDate) : new Date(start.getTime() + (plan.totalSessions ?? 12) * (plan.sessionIntervalDays ?? 30) * 86400000);
    const months: { date: string; title: string; status: "completed" | "current" | "pending"; notes?: string }[] = [];
    const now = new Date();
    const cursor = new Date(start);
    let i = 0;
    while (cursor <= end && i < 36) {
      const isCompleted = cursor < now && (cursor.getFullYear() < now.getFullYear() || cursor.getMonth() < now.getMonth());
      const isCurrent = cursor.getFullYear() === now.getFullYear() && cursor.getMonth() === now.getMonth();
      months.push({
        date: cursor.toLocaleDateString("es-MX", { month: "short", year: "2-digit" }),
        title: t("clinical.dentalForm.month", { n: i + 1 }),
        status: isCompleted ? "completed" : isCurrent ? "current" : "pending",
      });
      cursor.setMonth(cursor.getMonth() + 1);
      i++;
    }
    return { plan, months };
  }, [treatmentPlans]);

  const filteredCatalog = useMemo(() => {
    const q = procSearch.toLowerCase().trim();
    if (!q) return catalog;
    return catalog.filter(p => p.name.toLowerCase().includes(q));
  }, [catalog, procSearch]);

  const proceduresTotal = useMemo(
    () => selectedProcs.reduce((sum, p) => sum + (p.price * p.quantity), 0),
    [selectedProcs]
  );
  const [form, setForm] = useState(() => ({
    subjective:  initialRecord?.subjective ?? "",
    objective:   initialRecord?.objective ?? "",
    assessment:  initialRecord?.assessment ?? "",
    plan:        initialRecord?.plan ?? "",
    periodontal: initialSpec.periodontal ?? { plaque: "", calculus: "", gingival: "", pocketDepth: "", bleeding: false },
    occlusal:    initialSpec.occlusal ?? { molarClass: "", bite: [] as string[], overbite: "", overjet: "" },
    tmj:         initialSpec.tmj ?? { opening: "", clicking: "", pain: "", guard: "" },
    hygieneInstructions: Array.isArray(initialSpec.hygieneInstructions) ? initialSpec.hygieneInstructions : [],
    xrays:       initialSpec.xrays ?? "",
    nextVisit:   initialSpec.nextVisit ?? "",
  }));
  const set = (k: string, v: any) => setForm(f => ({ ...f, [k]: v }));

  // ── LA CITA DE HOY ────────────────────────────────────────────────────────
  // Solo para enseñar el aviso; al guardar se vuelve a leer, por si la cita se
  // creó o se canceló mientras la ficha estaba abierta.
  const [todayAppointmentId, setTodayAppointmentId] = useState<string | null>(null);
  // 28-nov-2026: el DOCTOR de la consulta es el que atendió (el de la cita), no la sesión. `undefined` = el
  // selector aún no contestó: entonces no se manda y el servidor decide igual que antes.
  const [doctorConsulta, setDoctorConsulta] = useState<string | null | undefined>(undefined);
  const [sesionUserId, setSesionUserId] = useState<string | null>(null);
  // rev1 (m4): hasta que el selector conteste, la consulta nueva no se guarda (nunca cae a la sesión).
  const [doctorListo, setDoctorListo] = useState(false);
  const esperandoDoctor = !isEditing && !doctorListo;
  const consultaPendiente = !isEditing && Boolean(doctorConsulta) && Boolean(sesionUserId) && doctorConsulta !== sesionUserId;
  useEffect(() => {
    if (isEditing) return;
    if (citaEnCursoId) { setTodayAppointmentId(citaEnCursoId); return; }
    let cancelled = false;
    fetchTodayAppointmentId(patientId).then(id => { if (!cancelled) setTodayAppointmentId(id); });
    return () => { cancelled = true; };
  }, [isEditing, patientId, citaEnCursoId]);
  // Dictado por voz: agrega la transcripción AL FINAL del campo (nunca reemplaza).
  // setForm funcional para no pisar lo que se tecleó mientras se transcribía.
  const appendDictation = (key: string, sep: string) => (text: string) =>
    setForm(f => {
      const prev = String((f as any)[key] ?? "");
      return { ...f, [key]: prev.trim() ? prev.replace(/\s+$/, "") + sep + text : text };
    });

  // ── Signos vitales de ESTA consulta ──────────────────────────────────────
  // Mismas claves canónicas que CardiologyForm (bloodPressure/heartRate/
  // respiratoryRate/oxygenSat/temperature) → se muestran igual en el timeline.
  // Campos crudos en el form; al guardar se derivan bloodPressure + IMC. En
  // edición se pre-llenan desde specialtyData.vitals.
  const initVitals = (initialSpec.vitals ?? {}) as any;
  const [vitals, setVitals] = useState({
    bpSys:  initVitals.bpSys  ?? "",
    bpDia:  initVitals.bpDia  ?? "",
    hr:     initVitals.hr     ?? "",
    rr:     initVitals.rr     ?? "",
    temp:   initVitals.temp   ?? "",
    spo2:   initVitals.spo2   ?? "",
    weight: initVitals.weight ?? "",
    height: initVitals.height ?? "",
  });
  const setV = (k: string, v: string) => setVitals(s => ({ ...s, [k]: v }));
  const hayVitalesGuardados = !!(
    initVitals.bpSys || initVitals.bpDia || initVitals.hr || initVitals.rr ||
    initVitals.temp || initVitals.spo2 || initVitals.weight || initVitals.height
  );
  // ⚠ DESVIACIÓN DE WS1-T5, declarada en el reporte. Esta sección no es de esta
  // tarea, pero tenía el MISMO defecto que la exploración física de abajo y se
  // arregla en la misma línea: el `<fieldset disabled>` de una nota firmada
  // apaga TODOS los controles que cuelgan de él, y el botón de desplegar es
  // uno. Con la nota firmada y los vitales capturados, la sección arrancaba
  // plegada, con su chip verde «capturados», y NO había forma de abrirla: los
  // signos vitales de esa consulta quedaban invisibles en el panel. Se abre
  // sola; en una nota sin firmar todo sigue exactamente igual que antes.
  const [vitalsOpen, setVitalsOpen] = useState(() => isLocked && hayVitalesGuardados);
  const hasVitals = !!(vitals.bpSys || vitals.bpDia || vitals.hr || vitals.rr || vitals.temp || vitals.spo2 || vitals.weight || vitals.height);
  const bmi = useMemo(() => {
    const w = parseFloat(vitals.weight);
    const h = parseFloat(vitals.height);
    if (!w || !h) return "";
    const b = w / Math.pow(h / 100, 2);
    return isFinite(b) ? b.toFixed(1) : "";
  }, [vitals.weight, vitals.height]);
  // Validación suave de rangos: warning visual, NO bloquea el guardado.
  const vitalWarnings: string[] = [];
  const nv = (x: string) => parseFloat(x);
  if (vitals.bpSys && (nv(vitals.bpSys) < 80 || nv(vitals.bpSys) > 200)) vitalWarnings.push("TA sistólica fuera de rango (80–200)");
  if (vitals.bpDia && (nv(vitals.bpDia) < 40 || nv(vitals.bpDia) > 130)) vitalWarnings.push("TA diastólica fuera de rango (40–130)");
  if (vitals.hr   && (nv(vitals.hr)   < 40 || nv(vitals.hr)   > 160)) vitalWarnings.push("FC fuera de rango (40–160)");
  if (vitals.rr   && (nv(vitals.rr)   < 8  || nv(vitals.rr)   > 40))  vitalWarnings.push("FR fuera de rango (8–40)");
  if (vitals.temp && (nv(vitals.temp) < 34 || nv(vitals.temp) > 42))  vitalWarnings.push("Temp fuera de rango (34–42)");
  if (vitals.spo2 && (nv(vitals.spo2) < 80 || nv(vitals.spo2) > 100)) vitalWarnings.push("SpO₂ fuera de rango (80–100)");

  // ── EXPLORACIÓN FÍSICA Y PRONÓSTICO — NOM-004 §6.2 (WS1-T5) ──────────────
  //
  // Van en `specialtyData` (columna JSON que ya existía), al lado de los
  // signos vitales, que es donde el doctor ya está mirando. La sección
  // arranca PLEGADA: una revisión de control no llena la exploración entera,
  // la primera visita sí.
  //
  // ⛔ VACÍO ES VACÍO: lo que no se exploró se queda en blanco y NO se guarda.
  // Un «sin alteraciones» por defecto que nadie miró es peor que el hueco,
  // porque afirma algo que no se exploró.
  const initExploracion = normalizeExploracionFisica(initialSpec.exploracionFisica);
  const [exploracion, setExploracion] = useState<Record<string, string>>(() => {
    const base: Record<string, string> = {};
    EXPLORACION_FISICA.forEach(c => { base[c.key] = initExploracion[c.key] ?? ""; });
    return base;
  });
  const setEx = (k: string, v: string) => setExploracion(e => ({ ...e, [k]: v }));
  // Plegada de entrada… salvo en una nota FIRMADA que tenga algo dentro. El
  // `<fieldset disabled>` apaga TODOS los controles que cuelgan de él, y el
  // botón de desplegar es uno: si arrancara plegada, lo capturado quedaría
  // ilegible en la pantalla, con un chip verde prometiendo que está ahí.
  const [exploracionOpen, setExploracionOpen] = useState(
    () => isLocked && Object.keys(initExploracion).length > 0,
  );
  const hasExploracion = EXPLORACION_FISICA.some(c => String(exploracion[c.key] ?? "").trim() !== "");
  const [pronostico, setPronostico] = useState<Pronostico>(
    () => normalizePronostico(initialSpec.pronostico, PRONOSTICOS) as Pronostico,
  );

  // ── CONSULTA → PLAN (ws1-t5, P9) ──────────────────────────────────────────
  // «Armar el plan» abre la ventana rápida del plan con lo que esta consulta YA sabe: el
  // diagnóstico (observaciones y CIE-10), el pronóstico (no se pide dos veces) y el odontograma
  // tal como lo ve el doctor, con lo que marcó y aún no guardó. Se fija al abrir. La ventana va en
  // un portal: dentro del <form> un Enter en sus campos guardaría la consulta, y dentro del
  // <fieldset disabled> de una nota firmada saldría apagada.
  const [planAbierto, setPlanAbierto] = useState(false);
  const [planCreado, setPlanCreado] = useState<string | null>(null);
  const [formPlan, setFormPlan] = useState<FormPlan>({
    doctorId: "", name: "", description: "", totalSessions: "1", sessionIntervalDays: "30", totalCost: "",
  });
  const [precargaPlan, setPrecargaPlan] = useState<NonNullable<VentanaNuevoPlanProps["precarga"]>>({});
  const abrirPlan = () => {
    if (!armarPlan) return;
    setPrecargaPlan(precargaDeConsulta({
      observaciones: form.assessment,
      cie10: dxResumen,
      pronostico,
      odontograma: odontogram,
      odontogramaListo: odoStatus === "ready",
      fechas: odoFechasRef.current,
    }));
    setFormPlan({ doctorId: armarPlan.doctorId, name: "", description: "", totalSessions: "1", sessionIntervalDays: "30", totalCost: "" });
    setPlanAbierto(true);
  };

  // ── BORRADOR LOCAL DE LA CONSULTA EN CURSO — hallazgo 29 ──────────────────
  //
  // Sin esto, recargar a media consulta borraba lo tecleado del SOAP: el doctor
  // volvía a un formulario vacío y el cierre se le bloqueaba (guardar exige
  // motivo, diagnóstico o CIE-10).
  //
  // POR QUÉ sessionStorage Y NO localStorage. Esto es texto clínico de un
  // paciente con nombre y apellidos, y el ordenador de un consultorio lo usan
  // varias personas al día. sessionStorage aguanta justo lo que hay que
  // aguantar —un F5, un cierre de pestaña accidental con recuperación, una
  // navegación de ida y vuelta— y muere con la pestaña: no deja la exploración
  // de un paciente esperando en el disco a que la abra el siguiente turno.
  // Tampoco viaja a la base ni a ningún servidor: el borrador no es expediente.
  //
  // Qué se guarda: lo que se TECLEA (SOAP, periodontal, oclusal, ATM, higiene,
  // radiografías, próxima visita), los signos vitales, la exploración física,
  // el pronóstico, los procedimientos elegidos y —desde ws1-t11— los dientes
  // del odontograma que el doctor TOCÓ en esta consulta (antes se perdían al
  // cambiar de pestaña o recargar). NUNCA la foto entera: en una consulta nueva
  // el odontograma se precarga del estado vivo del paciente y al guardar se
  // sincroniza REEMPLAZANDO su historial dental, así que restaurar una foto a
  // medias sería la forma de borrarle el odontograma a alguien. Lo que se
  // restaura es el CAMBIO del doctor en esos dientes (cómo estaban al tocarlos
  // y cómo los dejó), aplicado encima de la precarga fresca del vivo
  // (mergeLiveOdontogram): el resto de la boca sale siempre del servidor, y si
  // el diente cambió entretanto en la pestaña Odontograma, se combina.
  const draftKey = isEditing ? null : `dc:dental-draft:${patientId}`;
  const [draftRestored, setDraftRestored] = useState(false);
  // Hasta que no se intentó leer el borrador no se puede escribir: si no, el
  // primer render (con los campos vacíos) pisaría el borrador que iba a
  // recuperarse.
  const draftReadRef = useRef(false);
  // ws1-t8 (revisión de ws1-t9, fallo 6): la escritura pendiente del borrador. Al cambiar de pestaña (p. ej.
  // «Nueva consulta» → tipo Ortodoncia) el formulario se desmonta y el temporizador se cancelaba: lo tecleado en
  // los últimos 700 ms no llegaba al borrador, que es de donde la hoja de control lo recoge. Se escribe al salir.
  const draftPendienteRef = useRef<(() => void) | null>(null);

  /**
   * ¿Hay algo escrito ahí dentro? Recursiva a propósito: `form` no es plano —
   * periodontal, oclusal y ATM son objetos anidados, e `hygieneInstructions` un
   * arreglo. Una comprobación de un solo nivel daría "vacío" a una consulta en
   * la que el doctor solo hubiera llenado el periodontograma, y le borraría el
   * borrador en vez de guardárselo.
   */
  function tieneContenido(v: any): boolean {
    if (v == null || v === false || v === "") return false;
    if (typeof v === "string") return v.trim() !== "";
    if (Array.isArray(v)) return v.some(tieneContenido);
    if (typeof v === "object") return Object.values(v).some(tieneContenido);
    return true;   // números y `true`
  }

  const clearDraft = useCallback(() => {
    draftPendienteRef.current = null;
    if (!draftKey) return;
    try { window.sessionStorage.removeItem(draftKey); } catch { /* sin almacenamiento */ }
  }, [draftKey]);

  useEffect(() => {
    if (!draftKey) { draftReadRef.current = true; return; }
    try {
      const raw = window.sessionStorage.getItem(draftKey);
      const d = raw ? JSON.parse(raw) : null;
      if (d && d.v === 1) {
        if (d.form)   setForm(f => ({ ...f, ...d.form }));
        if (d.vitals) setVitals(v => ({ ...v, ...d.vitals }));
        if (d.exploracion) setExploracion(e => ({ ...e, ...normalizeExploracionFisica(d.exploracion) }));
        if (typeof d.pronostico === "string") {
          setPronostico(normalizePronostico(d.pronostico, PRONOSTICOS) as Pronostico);
        }
        if (Array.isArray(d.procs)) setSelectedProcs(d.procs);
        if (d.odo && typeof d.odo === "object") {
          // { [fdi]: { base, now } }: el cambio del doctor en cada diente tocado
          const cambios = Object.entries(d.odo as Record<string, { base?: ToothRecord; now?: ToothRecord }>)
            .map(([k, c]) => [Number(k), c] as const)
            .filter(([n, c]) => Number.isInteger(n) && n >= 11 && n <= 85 && c && typeof c === "object");
          if (cambios.length) {
            odoTouchedRef.current = true;
            const now: Records = {};
            cambios.forEach(([n, c]) => {
              odoBasesRef.current.set(n, c.base ?? { surfaces: {}, tooth: [] });
              now[n] = c.now ?? { surfaces: {}, tooth: [] };
            });
            setOdoTouchedCount(odoBasesRef.current.size);
            // tal como los dejó; cuando llegue la precarga del vivo, su cambio
            // (de `base` a `now`) se aplica encima del vivo fresco, no la foto vieja
            setOdontogram(prev => ({ ...prev, ...now }));
          }
        }
        setDraftRestored(true);
      }
    } catch {
      // Navegación privada, almacenamiento bloqueado o borrador corrupto: se
      // sigue exactamente como antes, sin borrador. Nunca rompe la consulta.
    }
    draftReadRef.current = true;
  }, [draftKey]);

  useEffect(() => {
    if (!draftKey || !draftReadRef.current) return;
    const escribir = () => {
      draftPendienteRef.current = null;
      try {
        const hayAlgoQueGuardar =
          tieneContenido(form) || tieneContenido(vitals) || tieneContenido(exploracion) ||
          !!pronostico || selectedProcs.length > 0 || odoBasesRef.current.size > 0;
        const odo: Record<number, { base: ToothRecord; now: ToothRecord }> = {};
        odoBasesRef.current.forEach((base, fdi) => { odo[fdi] = { base, now: odontogram[fdi] ?? { surfaces: {}, tooth: [] } }; });
        if (!hayAlgoQueGuardar) {
          window.sessionStorage.removeItem(draftKey);
        } else {
          window.sessionStorage.setItem(draftKey, JSON.stringify({
            v: 1, savedAt: Date.now(), form, vitals, exploracion, pronostico, procs: selectedProcs, odo,
          }));
        }
      } catch { /* sin almacenamiento: se sigue sin borrador */ }
    };
    draftPendienteRef.current = escribir;
    const id = window.setTimeout(escribir, 700);
    return () => window.clearTimeout(id);
  }, [draftKey, form, vitals, exploracion, pronostico, selectedProcs, odontogram]);
  useEffect(() => () => draftPendienteRef.current?.(), []);

  /** Tira el borrador y deja el formulario como recién abierto. */
  function discardDraft() {
    clearDraft();
    setForm({
      subjective: "", objective: "", assessment: "", plan: "",
      periodontal: { plaque: "", calculus: "", gingival: "", pocketDepth: "", bleeding: false },
      occlusal: { molarClass: "", bite: [] as string[], overbite: "", overjet: "" },
      tmj: { opening: "", clicking: "", pain: "", guard: "" },
      hygieneInstructions: [],
      xrays: "", nextVisit: "",
    });
    setVitals({ bpSys: "", bpDia: "", hr: "", rr: "", temp: "", spo2: "", weight: "", height: "" });
    const exploracionVacia: Record<string, string> = {};
    EXPLORACION_FISICA.forEach(c => { exploracionVacia[c.key] = ""; });
    setExploracion(exploracionVacia);
    setPronostico("");
    setSelectedProcs([]);
    // el odontograma vuelve a lo que diga el vivo del paciente
    odoTouchedRef.current = false;
    odoBasesRef.current = new Map();
    setOdoTouchedCount(0);
    setOdontogram({});
    setOdoRetry(k => k + 1);
    setDraftRestored(false);
  }

  function toggleProc(cat: CatalogProcedure) {
    setSelectedProcs(prev => {
      const exists = prev.find(p => p.id === cat.id);
      if (exists) return prev.filter(p => p.id !== cat.id);
      return [...prev, { id: cat.id, name: cat.name, price: cat.basePrice, quantity: 1 }];
    });
  }

  function updateProcPrice(id: string, price: number) {
    setSelectedProcs(prev => prev.map(p => p.id === id ? { ...p, price: Math.max(0, price) } : p));
  }

  function updateProcQty(id: string, qty: number) {
    setSelectedProcs(prev => prev.map(p => p.id === id ? { ...p, quantity: Math.max(1, qty) } : p));
  }

  function removeProc(id: string) {
    setSelectedProcs(prev => prev.filter(p => p.id !== id));
  }

  // ── Asistente IA: aplicar / quitar la procedencia sobre el record ──────────
  // En historial persiste vía PATCH y sincroniza el aiAssist en el padre con
  // onAiAssistChange (mergea por id SIN colapsar el acordeón) → al re-expandir la
  // consulta el form re-deriva del prop fresco, no de uno stale. En fallo LANZA para
  // que el panel NO limpie el análisis (se re-Aplica sin re-gastar tokens de IA).
  async function handleAiApply(a: { result: any; model?: string; generatedAt?: string; disclaimer?: string }) {
    if (initialRecord?.id) {
      let res: Response;
      try {
        res = await fetch("/api/consult/ai-assist", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ recordId: initialRecord.id, apply: true, result: a.result, model: a.model, generatedAt: a.generatedAt }),
        });
      } catch (e) {
        toast.error(t("clinical.aiConsult.genericError"));
        throw e;
      }
      if (!res.ok) {
        toast.error(t("clinical.aiConsult.genericError"));
        throw new Error("ai-apply failed");
      }
      const d = await res.json();
      setAiAssist(d.aiAssist);
      onAiAssistChange?.(initialRecord.id, d.aiAssist);
    } else {
      // Consulta nueva sin guardar: estado local; se adjunta tras el primer guardado.
      setAiAssist({ applied: true, appliedAt: new Date().toISOString(), generatedAt: a.generatedAt, result: a.result, disclaimer: a.disclaimer });
    }
  }
  async function handleAiRemove() {
    if (initialRecord?.id && aiAssist) {
      let res: Response;
      try {
        res = await fetch("/api/consult/ai-assist", {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ recordId: initialRecord.id, apply: false }),
        });
      } catch (e) {
        toast.error(t("clinical.aiConsult.genericError"));
        throw e;
      }
      if (!res.ok) {
        toast.error(t("clinical.aiConsult.genericError"));
        throw new Error("ai-remove failed");
      }
      setAiAssist(null);
      onAiAssistChange?.(initialRecord.id, null);
    } else {
      setAiAssist(null);
    }
  }

  // v7: devuelve `true` solo si se guardó («Completar consulta» de la ficha necesita saberlo).
  async function handleSave() {
    // Cinturón, además del formulario bloqueado: un Enter en cualquier campo
    // dispara el submit del <form>, y una nota firmada no se guarda nunca.
    if (isLocked) return;
    if (!form.subjective && !form.assessment && dxs.length === 0 && !motivoEnLaBarraRef.current) {
      toast.error(t("clinical.dentalForm.reasonOrDiagnosisRequired"));
      return;
    }
    setSaving(true);
    try {
      // Signos vitales → claves canónicas para el timeline + copia cruda en
      // specialtyData.vitals para re-llenar en edición.
      const bp = vitals.bpSys && vitals.bpDia ? `${vitals.bpSys}/${vitals.bpDia}` : (vitals.bpSys || vitals.bpDia || "");
      const vitalsPayload = hasVitals ? {
        bloodPressure:   bp,
        heartRate:       vitals.hr,
        respiratoryRate: vitals.rr,
        oxygenSat:       vitals.spo2,
        temperature:     vitals.temp,
        weight:          vitals.weight,
        height:          vitals.height,
        bmi,
      } : undefined;
      const specialtyData = {
        type: "dental",
        // "Guardar consulta" la deja FINALIZADA (no borrador). El flujo de
        // "Iniciar consulta" firma aparte vía /api/appointments/[id]/complete.
        status: "SIGNED",
        signedAt: new Date().toISOString(),
        odontogram,
        procedures: selectedProcs,
        proceduresTotal,
        periodontal: form.periodontal,
        occlusal: form.occlusal,
        tmj: form.tmj,
        hygieneInstructions: form.hygieneInstructions,
        xrays: form.xrays,
        nextVisit: form.nextVisit,
        vitals: hasVitals ? { ...vitals, bloodPressure: bp, bmi } : undefined,
        // NOM-004 §6.2. Los dos van SIEMPRE, y siempre con la misma forma —un
        // objeto y una cadena— para que el PDF del expediente no tenga que
        // defenderse de un `undefined`. Lo que está en blanco simplemente no
        // aparece dentro: ni un «sin alteraciones» inventado.
        exploracionFisica: normalizeExploracionFisica(exploracion),
        pronostico: normalizePronostico(pronostico, PRONOSTICOS),
      };

      let record: any;
      if (isEditing && initialRecord) {
        // PATCH — actualiza el record existente. No incluye autoInvoice
        // (la factura, si existia, ya se creo al crear la consulta original).
        const res = await fetch(`/api/clinical-notes/${initialRecord.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            subjective: form.subjective,
            objective: form.objective,
            assessment: form.assessment,
            plan: form.plan,
            vitals: vitalsPayload,
            specialtyData,
          }),
        });
        if (!res.ok) throw new Error((await res.json()).error ?? t("clinical.dentalForm.updateError"));
        const body = await res.json();
        record = body.note ?? body;
        toast.success(t("clinical.dentalForm.updatedToast"));
      } else {
        // POST — crea record nuevo. autoInvoice si hay procedimientos con precio.
        // Con la consulta abierta («Iniciar consulta») va a SU cita y el servidor la escribe en el borrador de
        // esa cita; si no, si el paciente tiene UNA cita hoy, la nota va ligada a ella.
        // v18: con la cita elegida en «Hecho», la nota va ligada a ELLA (enlace explícito; el servidor lo valida).
        const appointmentId = citaElegida?.id ?? citaEnCursoId ?? (await fetchTodayAppointmentId(patientId));
        if (esperandoDoctor || doctorConsulta === undefined) throw new Error(t("notaEvolucionDoc.editor.doctorLoading"));
        if (doctorConsulta === null) throw new Error(t("notaEvolucionDoc.editor.doctorRequired"));
        const res = await fetch("/api/clinical", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            patientId,
            ...(appointmentId ? { appointmentId } : {}),
            // El doctor que atendió (selector). Si quien escribe no es él, la consulta queda pendiente de su firma.
            ...(doctorConsulta !== undefined ? { doctorId: doctorConsulta } : {}),
            ...(citaElegida ? { citaElegida: true } : {}),
            subjective: form.subjective,
            objective: form.objective,
            assessment: form.assessment,
            plan: form.plan,
            vitals: vitalsPayload,
            autoInvoice: selectedProcs.length > 0,
            specialtyData,
          }),
        });
        if (!res.ok) {
          const cuerpo = await res.json().catch(() => ({}));
          throw new Error(cuerpo.reason ?? cuerpo.error ?? t("clinical.dentalForm.saveError"));
        }
        record = await res.json();
        if (record?.specialtyData?.status === "DRAFT" && record?.specialtyData?.capturadoPorId) {
          const dr = record?.doctor ? `${record.doctor.firstName ?? ""} ${record.doctor.lastName ?? ""}`.trim() : "";
          toast(t("notaEvolucionDoc.toast.savedPending", { doctor: dr || "—" }), { icon: "✍️", duration: 7000 });
        }
        // Persistir los dx codificados en el expediente recién creado → fluyen al CDA.
        if (dxs.length > 0) {
          const savedDx = await flushDx(record.id);
          if (savedDx < dxs.length) toast.error("La consulta se guardó, pero algún diagnóstico CIE-10 no se registró.");
        }
        // El odontograma del paciente AVANZA con esta consulta (modelo "evoluciona").
        // Solo si la precarga del vivo llegó a "ready": el sync REEMPLAZA todo, y
        // hacerlo tras una precarga fallida/incompleta borraría el historial dental.
        if (odoStatus === "ready") {
          try {
            // El vivo puede haber cambiado desde la precarga (pestaña
            // Odontograma con autoguardado, otra pestaña). Se manda SOLO el
            // cambio del doctor en los dientes que tocó y el servidor lo aplica
            // dentro de su transacción sobre lo que haya en ese momento
            // (revisión t4, O4): nada de reemplazar el odontograma entero.
            const cambios: Record<number, CambioDiente> = {};
            odoBasesRef.current.forEach((base, fdi) => {
              cambios[fdi] = { base, now: odontogram[fdi] ?? { surfaces: {}, tooth: [] } };
            });
            if (Object.keys(cambios).length && (await syncCambios(patientId, cambios)).estadoNoGuardado) {
              toast("El odontograma se actualizó, pero no se pudo guardar qué está por hacer y qué está realizado. Revísalo en la pestaña Odontograma.", { icon: "⚠️", duration: 8000 });
            }
          } catch {
            toast.error("La consulta se guardó; el odontograma del paciente no se pudo actualizar.", { duration: 7000 });
          }
        } else {
          toast("El odontograma del paciente no se actualizó: no se pudo cargar su estado actual antes de guardar.", { icon: "⚠️", duration: 7000 });
        }
        // ws1-t12 · fase 2: lo que ya es del plan de tratamiento no entra al borrador (se cobra en la
        // nota del plan); el aviso dice qué se apartó y el total es el del borrador que de verdad nació.
        const delPlan: string[] = Array.isArray(record?.procedimientosDelPlan) ? record.procedimientosDelPlan : [];
        if (selectedProcs.length > 0 && record?.draftInvoice) {
          toast.success(`✅ ${t("clinical.dentalForm.savedWithInvoiceToast", { total: formatCurrency(Number(record.draftInvoice.total) || 0) })}`);
        } else {
          toast.success(t("clinical.dentalForm.savedToast"));
        }
        if (delPlan.length > 0) toast(t("planTratamiento.cobro.consultaAlPlan", { lista: delPlan.join(", ") }), { duration: 9000 });
        // v18: el servidor pudo no ligarla (la cita ya tenía su nota, o ya no se puede): se dice.
        if (citaElegida && record?.specialtyData?.appointmentId !== citaElegida.id) {
          toast(t("clinical.dentalForm.notLinkedToChosen", { cita: fraseDeLaCitaElegida(t, citaElegida.startsAt, { zona: zonaClinica, locale }) }), { icon: "⚠️", duration: 9000 });
        }
        // Si aplicaron IA en la consulta NUEVA, adjúntala al record recién creado y
        // mergea el aiAssist devuelto a `record` para que onSaved(record) deje la
        // cajita morada ✨ en el estado del padre sin esperar un reload.
        if (aiAssist?.applied && record?.id) {
          try {
            const res = await fetch("/api/consult/ai-assist", {
              method: "PATCH", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ recordId: record.id, apply: true, result: aiAssist.result, generatedAt: aiAssist.generatedAt }),
            });
            if (res.ok) { const d = await res.json(); record = { ...record, aiAssist: d.aiAssist }; }
            else { toast.error(t("clinical.aiConsult.genericError")); }
          } catch { toast.error(t("clinical.aiConsult.genericError")); }
        }
      }
      // Guardada de verdad: el borrador local ya no tiene a quién servir.
      clearDraft();
      onSaved(record);
      return true;
    } catch (err: any) {
      toast.error(err.message ?? (isEditing ? t("clinical.dentalForm.updateError") : t("clinical.dentalForm.saveError")));
    } finally {
      setSaving(false);
    }
  }

  /**
   * Añade una ADENDA a la nota firmada. Va contra una ruta propia
   * (/api/clinical-notes/[id]/addendum) porque el PATCH normal —con razón—
   * rechaza cualquier cambio sobre una nota SIGNED: esa ruta solo sabe empujar
   * al final de la lista y no puede tocar nada de lo firmado.
   */
  async function handleAddAddendum() {
    const text = addendumText.trim();
    if (!text || !initialRecord?.id) return;
    setAddendumSaving(true);
    try {
      const res = await fetch(`/api/clinical-notes/${initialRecord.id}/addendum`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "No se pudo guardar la adenda.");
      const body = await res.json();
      setAddenda(readAddenda({ addenda: body.addenda }));
      setAddendumText("");
      toast.success("Adenda agregada a la nota.");
    } catch (err: any) {
      toast.error(err.message ?? "No se pudo guardar la adenda.");
    } finally {
      setAddendumSaving(false);
    }
  }

  // v7: lo que la ficha llama antes de «Completar consulta». Una consulta NUEVA con algo escrito se guarda
  // (como «Guardar consulta»: en el borrador de la cita en curso, firmada); sin nada, o editando una que
  // ya existe, no se toca. La ref lleva siempre el último render (el estado del formulario al pulsar).
  //
  // v8 (revisión t5 de la v7): «algo escrito» es lo mismo que guarda el borrador local —signos vitales,
  // exploración, pronóstico y dientes tocados incluidos (sospecha 1)—; el motivo de la barra cuenta para la
  // validación (V3); y un guardado en curso (el botón «Guardar consulta», o el de antes) no se repite: se
  // espera y vale su resultado (V2: dos POST eran otra nota suelta y otro borrador de cobro).
  const motivoEnLaBarraRef = useRef(false);
  const guardadoEnCursoRef = useRef<Promise<boolean | undefined> | null>(null);
  function guardar(): Promise<boolean | undefined> {
    if (guardadoEnCursoRef.current) return guardadoEnCursoRef.current;
    const enCurso = handleSave().finally(() => { guardadoEnCursoRef.current = null; });
    guardadoEnCursoRef.current = enCurso;
    return enCurso;
  }
  const guardarAntesDeCompletarRef = useRef<(barra?: MotivoEnLaBarra) => Promise<"guardada" | "vacia" | "fallo">>(async () => "vacia");
  guardarAntesDeCompletarRef.current = async (barra) => {
    if (guardadoEnCursoRef.current) return (await guardadoEnCursoRef.current) ? "guardada" : "fallo";
    if (isEditing || isLocked) return "vacia";
    const hayAlgoEscrito =
      tieneContenido(form) || tieneContenido(vitals) || tieneContenido(exploracion) ||
      !!pronostico || dxs.length > 0 || selectedProcs.length > 0 || odoBasesRef.current.size > 0;
    if (!hayAlgoEscrito) return "vacia";
    motivoEnLaBarraRef.current = barra?.motivoODiagnostico === true;
    try {
      return (await guardar()) ? "guardada" : "fallo";
    } finally {
      motivoEnLaBarraRef.current = false;
    }
  };
  useEffect(() => {
    if (!registrarGuardado) return;
    registrarGuardado((barra) => guardarAntesDeCompletarRef.current(barra));
    return () => registrarGuardado(null);
  }, [registrarGuardado]);

  /**
   * Abre el modal de receta NOM-024 sin tocar el expediente clínico. La
   * receta se emite standalone (medicalRecordId = null); PrescriptionModal
   * hace su propio POST a /api/prescriptions con FK a CUMS + firma opcional.
   */
  function openPrescriptionModal() {
    setRxOpen(true);
  }

  return (
    <form onSubmit={e => { e.preventDefault(); void guardar(); }} style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {isLocked && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 dark:bg-emerald-950/20 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-300">
          <div className="font-semibold mb-0.5">
            {rediseno ? <Lock size={12} strokeWidth={1.75} aria-hidden className="inline -mt-0.5 mr-1" /> : "🔒 "}
            Consulta firmada{initialSpec.signedAt ? ` el ${new Date(initialSpec.signedAt).toLocaleString("es-MX")}` : ""}
          </div>
          <div>
            Una nota firmada es inalterable (NOM-024), así que este formulario es solo de
            lectura. Si hay algo que corregir o añadir, escríbelo abajo como <strong>adenda</strong>:
            queda fechada y a tu nombre, junto a la nota original y sin modificarla.
          </div>
        </div>
      )}

      {/* Un <fieldset disabled> apaga de una vez TODOS los controles nativos que
          cuelgan de él (inputs, textareas, selects y botones), incluido el submit.
          Los estilos lo neutralizan como contenedor: sin borde, sin margen y con
          el mismo flex-column que tenía el <form>, para que nada se mueva de sitio. */}
      <fieldset
        disabled={isLocked}
        style={{ border: 0, padding: 0, margin: 0, minInlineSize: 0, display: "flex", flexDirection: "column", gap: 20 }}
      >
      {!isEditing && (
        <SelectorDoctorConsulta
          patientId={patientId}
          appointmentId={citaElegida?.id ?? citaEnCursoId ?? todayAppointmentId}
          value={doctorConsulta}
          onChange={setDoctorConsulta}
          onSesion={setSesionUserId}
          onEstado={(e) => setDoctorListo(e === "listo")}
          disabled={saving}
        />
      )}
      {draftRestored && (
        <div className="flex flex-wrap items-center gap-2 p-2 rounded-lg bg-blue-50 border border-blue-200 dark:bg-blue-950/20 dark:border-blue-800 text-xs text-blue-800 dark:text-blue-300">
          <span>
            Se recuperó lo que llevabas escrito de esta consulta. Aún no está guardada en el
            expediente: para eso, pulsa «{t("clinical.dentalForm.saveConsultation")}».
          </span>
          <button
            type="button"
            onClick={discardDraft}
            className="px-2 py-0.5 rounded border border-blue-300 dark:border-blue-700 font-semibold hover:bg-blue-100 dark:hover:bg-blue-900/30"
          >
            Descartar y empezar de cero
          </button>
        </div>
      )}
      {/* Rafael: la línea de tiempo de ortodoncia no hace falta en Nueva consulta.
          Solo se quita con el rediseño (menu-dos-niveles); con la bandera apagada
          sigue exactamente igual que hoy. */}
      {!rediseno && orthoMilestones && orthoMilestones.months.length > 0 && (
        <CardNew title={`${t("clinical.dentalForm.timelineTitle")} — ${orthoMilestones.plan.name}`} sub={t("clinical.dentalForm.orthoPlanMonthly")}>
          <TreatmentTimeline milestones={orthoMilestones.months} />
        </CardNew>
      )}

      {/* ASISTENTE IA DE CONSULTA — apoyo diagnóstico (procedencia separada del texto firmado) */}
      <AiConsultPanel
        patientId={patientId}
        currentInput={{ subjective: form.subjective, objective: form.objective }}
        value={aiAssist}
        onApply={handleAiApply}
        onRemove={handleAiRemove}
      />

      {!isEditing && citaElegida ? (
        <div className="text-xs text-muted-foreground" data-nota-cita-elegida={citaElegida.id}>
          {t("clinical.dentalForm.linkedToChosenAppointment", { cita: fraseDeLaCitaElegida(t, citaElegida.startsAt, { zona: zonaClinica, locale }) })}
          {onQuitarCitaElegida && (
            <>
              {" "}
              <button type="button" className="underline rounded-[4px] focus-visible:outline-none focus-visible:shadow-[var(--ring)]" onClick={onQuitarCitaElegida}>
                {t("clinical.dentalForm.unlinkChosenAppointment")}
              </button>
            </>
          )}
        </div>
      ) : !isEditing && todayAppointmentId && (
        <div className="text-xs text-muted-foreground">{t("clinical.dentalForm.linkedToTodayAppointment")}</div>
      )}

      {/* ANAMNESIS */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
        <div className="field-new">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <label className="field-new__label">{t("clinical.dentalForm.reasonLabel")}</label>
            <DictationMic disabled={saving} onText={appendDictation("subjective", "\n")} />
          </div>
          <textarea
            className="input-new"
            style={{ height: 80, paddingTop: 8, resize: "vertical" }}
            placeholder={t("clinical.dentalForm.reasonPlaceholder")}
            value={form.subjective}
            onChange={e => set("subjective", e.target.value)}
          />
        </div>
        <div className="field-new">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <label className="field-new__label">
              {rediseno
                ? t("pacientesRediseno.consulta.exploracionCampo")
                : t("clinical.dentalForm.medicalHistoryLabel")}
            </label>
            <DictationMic disabled={saving} onText={appendDictation("objective", "\n")} />
          </div>
          <textarea
            className="input-new"
            style={{ height: 80, paddingTop: 8, resize: "vertical" }}
            placeholder={
              rediseno
                ? t("pacientesRediseno.consulta.exploracionEjemplo")
                : t("clinical.dentalForm.medicalHistoryPlaceholder")
            }
            value={form.objective}
            onChange={e => set("objective", e.target.value)}
          />
        </div>
      </div>

      {/* SIGNOS VITALES — sección colapsable. Mismas claves que cardiología. */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <button
          type="button"
          onClick={() => setVitalsOpen(o => !o)}
          className="w-full flex items-center justify-between px-4 py-3 hover:bg-muted/10 transition-colors"
        >
          <span className="text-sm font-bold flex items-center gap-2">
            {rediseno ? <Stethoscope size={14} strokeWidth={1.75} aria-hidden /> : "🩺"} Signos vitales
            {hasVitals && <span className="text-[10px] font-semibold text-emerald-600 bg-emerald-50 dark:bg-emerald-950/30 px-1.5 py-0.5 rounded-full">capturados</span>}
          </span>
          <span className="text-muted-foreground text-xs">{vitalsOpen ? "▲" : "▼"}</span>
        </button>
        {vitalsOpen && (
          <div className="px-4 pb-4 pt-1 border-t border-border">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              <div className="field-new">
                <label className="field-new__label">TA sistólica (mmHg)</label>
                <input type="number" className="input-new" placeholder="120" value={vitals.bpSys} onChange={e => setV("bpSys", e.target.value)} />
              </div>
              <div className="field-new">
                <label className="field-new__label">TA diastólica (mmHg)</label>
                <input type="number" className="input-new" placeholder="80" value={vitals.bpDia} onChange={e => setV("bpDia", e.target.value)} />
              </div>
              <div className="field-new">
                <label className="field-new__label">FC (lpm)</label>
                <input type="number" className="input-new" placeholder="72" value={vitals.hr} onChange={e => setV("hr", e.target.value)} />
              </div>
              <div className="field-new">
                <label className="field-new__label">FR (rpm)</label>
                <input type="number" className="input-new" placeholder="16" value={vitals.rr} onChange={e => setV("rr", e.target.value)} />
              </div>
              <div className="field-new">
                <label className="field-new__label">Temp (°C)</label>
                <input type="number" step="0.1" className="input-new" placeholder="36.5" value={vitals.temp} onChange={e => setV("temp", e.target.value)} />
              </div>
              <div className="field-new">
                <label className="field-new__label">SpO₂ (%)</label>
                <input type="number" className="input-new" placeholder="98" value={vitals.spo2} onChange={e => setV("spo2", e.target.value)} />
              </div>
              <div className="field-new">
                <label className="field-new__label">Peso (kg)</label>
                <input type="number" step="0.1" className="input-new" placeholder="70" value={vitals.weight} onChange={e => setV("weight", e.target.value)} />
              </div>
              <div className="field-new">
                <label className="field-new__label">Talla (cm)</label>
                <input type="number" className="input-new" placeholder="170" value={vitals.height} onChange={e => setV("height", e.target.value)} />
              </div>
              <div className="field-new">
                <label className="field-new__label">IMC</label>
                <input className="input-new" value={bmi} readOnly placeholder="—" style={{ opacity: 0.8 }} />
              </div>
            </div>
            {vitalWarnings.length > 0 && (
              <div className="mt-3 p-2 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-lg text-xs text-amber-700 dark:text-amber-300">
                ⚠️ {vitalWarnings.join(" · ")}
              </div>
            )}
          </div>
        )}
      </div>

      {/* EXPLORACIÓN FÍSICA — NOM-004 §6.2. Al lado de los signos vitales, que
          es donde el doctor ya está mirando. Plegada por defecto y con
          ejemplos reales de odontología en cada placeholder: nadie escribe
          «habitus exterior» de memoria. Vive DENTRO del <fieldset>, así que
          con la nota firmada queda en solo lectura como todo lo demás. */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <button
          type="button"
          onClick={() => setExploracionOpen(o => !o)}
          aria-expanded={exploracionOpen}
          className="w-full flex items-center justify-between px-4 py-3 hover:bg-muted/10 transition-colors"
        >
          <span className="text-sm font-bold flex items-center gap-2">
            {rediseno ? <ClipboardList size={14} strokeWidth={1.75} aria-hidden /> : "🔎"}
            {t("clinical.nom004.exploracionFisica.titulo")}
            {hasExploracion && (
              <span className="text-[10px] font-semibold text-emerald-600 bg-emerald-50 dark:bg-emerald-950/30 px-1.5 py-0.5 rounded-full">
                {t("clinical.nom004.exploracionFisica.capturada")}
              </span>
            )}
          </span>
          <span className="text-muted-foreground text-xs">{exploracionOpen ? "▲" : "▼"}</span>
        </button>
        {exploracionOpen && (
          <div className="px-4 pb-4 pt-1 border-t border-border">
            <p className="text-xs text-muted-foreground mb-3">
              {t("clinical.nom004.exploracionFisica.ayuda")}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {EXPLORACION_FISICA.map(c => (
                <div
                  key={c.key}
                  className="field-new"
                  style={c.area ? { gridColumn: "1 / -1" } : undefined}
                >
                  <label className="field-new__label" htmlFor={`dental-ef-${c.key}`}>
                    {t(c.labelKey)}
                  </label>
                  {c.area ? (
                    <textarea
                      id={`dental-ef-${c.key}`}
                      className="input-new"
                      style={{ minHeight: 60, resize: "vertical" }}
                      placeholder={t(c.placeholderKey)}
                      value={exploracion[c.key] ?? ""}
                      onChange={e => setEx(c.key, e.target.value)}
                    />
                  ) : (
                    <input
                      id={`dental-ef-${c.key}`}
                      className="input-new"
                      placeholder={t(c.placeholderKey)}
                      value={exploracion[c.key] ?? ""}
                      onChange={e => setEx(c.key, e.target.value)}
                    />
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* ODONTOGRAMA — OdontogramV2 en modo CONTROLADO: foto independiente de
          esta consulta (no toca el odontograma vivo del paciente). */}
      {!isEditing && odoStatus === "loading" && (
        <div className="text-xs text-muted-foreground -mb-3">
          Cargando el odontograma actual del paciente…
        </div>
      )}
      {!isEditing && odoStatus === "error" && (
        <div className="flex flex-wrap items-center gap-2 p-2 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-lg text-xs text-amber-700 dark:text-amber-300 -mb-3">
          <span>
            ⚠️ No se pudo cargar el odontograma actual del paciente. Puedes capturar la
            consulta, pero al guardar NO se actualizará el odontograma del paciente.
          </span>
          <button
            type="button"
            onClick={() => setOdoRetry(k => k + 1)}
            className="px-2 py-0.5 rounded border border-amber-300 dark:border-amber-700 font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/30"
          >
            Reintentar
          </button>
        </div>
      )}
      {/* El odontograma no se pinta con controles de formulario, así que el
          `disabled` del fieldset no le llega: con la nota firmada se le quitan
          los clics a mano para que no acepte marcas que nunca se guardarían. */}
      <div style={{ width: "100%", overflowX: "auto", pointerEvents: isLocked ? "none" : undefined }} aria-disabled={isLocked}>
        <OdontogramV2 patientId={patientId} value={odontogram} onChange={handleOdontogramChange} conEstado={odoConEstado} />
      </div>
      {/* Autoguardado (ws1-t11): las marcas de la consulta no se pierden al
          cambiar de pestaña ni al recargar; al odontograma del paciente pasan
          con «Guardar consulta», como el resto de la nota. */}
      {draftKey && odoTouchedCount > 0 && (
        <div className="text-xs text-muted-foreground -mt-3" role="status">
          ✓ Marcas guardadas en el borrador de esta consulta. Pasan al odontograma del paciente al pulsar
          «{t("clinical.dentalForm.saveConsultation")}».
        </div>
      )}

      {/* PERIODONTAL */}
      <CardNew title={t("clinical.dentalForm.periodontalTitle")}>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            { key: "plaque",     label: t("clinical.dentalForm.plaqueIndexLabel"),     placeholder: t("clinical.dentalForm.plaqueIndexPlaceholder") },
            { key: "calculus",   label: t("clinical.dentalForm.calculusLabel"),        placeholder: t("clinical.dentalForm.calculusPlaceholder") },
            { key: "gingival",   label: t("clinical.dentalForm.gingivalLabel"),        placeholder: t("clinical.dentalForm.gingivalPlaceholder") },
            { key: "pocketDepth",label: t("clinical.dentalForm.pocketDepthLabel"),     placeholder: t("clinical.dentalForm.pocketDepthPlaceholder") },
          ].map(f => (
            <div key={f.key} className="field-new">
              <label className="field-new__label">{f.label}</label>
              <input className="input-new"
                placeholder={f.placeholder}
                value={(form.periodontal as any)[f.key] ?? ""}
                onChange={e => set("periodontal", { ...form.periodontal, [f.key]: e.target.value })} />
            </div>
          ))}
        </div>
        <div className="flex items-center gap-2 mt-3">
          <input type="checkbox" id="bleeding" checked={form.periodontal.bleeding}
            onChange={e => set("periodontal", { ...form.periodontal, bleeding: e.target.checked })}
            className="w-4 h-4 accent-brand-600" />
          <label htmlFor="bleeding" className="text-sm font-medium">{t("clinical.dentalForm.bleedingOnProbing")}</label>
        </div>
      </CardNew>

      {/* EVALUACIÓN OCLUSAL */}
      <CardNew title={t("clinical.dentalForm.occlusalTitle")}>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="field-new">
            <label className="field-new__label">{t("clinical.dentalForm.molarClassLabel")}</label>
            <select
              className="input-new"
              value={form.occlusal.molarClass}
              onChange={e => set("occlusal", { ...form.occlusal, molarClass: e.target.value })}
            >
              <option value="">{t("clinical.dentalForm.selectPlaceholder")}</option>
              <option value="Clase I">{t("clinical.dentalForm.molarClassI")}</option>
              <option value="Clase II div 1">{t("clinical.dentalForm.molarClassII1")}</option>
              <option value="Clase II div 2">{t("clinical.dentalForm.molarClassII2")}</option>
              <option value="Clase III">{t("clinical.dentalForm.molarClassIII")}</option>
            </select>
          </div>
          <div className="field-new">
            <label className="field-new__label">{t("clinical.dentalForm.overbiteLabel")}</label>
            <input type="number" className="input-new"
              placeholder={t("clinical.dentalForm.overbitePlaceholder")} value={form.occlusal.overbite}
              onChange={e => set("occlusal", { ...form.occlusal, overbite: e.target.value })} />
          </div>
          <div className="field-new">
            <label className="field-new__label">{t("clinical.dentalForm.overjetLabel")}</label>
            <input type="number" className="input-new"
              placeholder={t("clinical.dentalForm.overjetPlaceholder")} value={form.occlusal.overjet}
              onChange={e => set("occlusal", { ...form.occlusal, overjet: e.target.value })} />
          </div>
        </div>
        <div className="mt-3">
          <label className="field-new__label">{t("clinical.dentalForm.biteLabel")}</label>
          <div className="flex flex-wrap gap-3 mt-1.5">
            {[
              { value: "Abierta anterior", labelKey: "clinical.dentalForm.biteOpenAnterior" },
              { value: "Cruzada posterior", labelKey: "clinical.dentalForm.biteCrossPosterior" },
              { value: "Cruzada anterior", labelKey: "clinical.dentalForm.biteCrossAnterior" },
              { value: "Profunda", labelKey: "clinical.dentalForm.biteDeep" },
              { value: "Normal", labelKey: "clinical.dentalForm.biteNormal" },
            ].map(opt => (
              <label key={opt.value} className="flex items-center gap-1.5 text-sm">
                <input type="checkbox" className="w-4 h-4 accent-brand-600"
                  checked={form.occlusal.bite.includes(opt.value)}
                  onChange={e => {
                    const bite = e.target.checked
                      ? [...form.occlusal.bite, opt.value]
                      : form.occlusal.bite.filter((b: string) => b !== opt.value);
                    set("occlusal", { ...form.occlusal, bite });
                  }} />
                {t(opt.labelKey)}
              </label>
            ))}
          </div>
        </div>
      </CardNew>

      {/* EVALUACIÓN ATM / BRUXISMO */}
      <CardNew title={t("clinical.dentalForm.tmjTitle")}>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="field-new">
            <label className="field-new__label">{t("clinical.dentalForm.mouthOpeningLabel")}</label>
            <input type="number" className="input-new"
              placeholder={t("clinical.dentalForm.mouthOpeningPlaceholder")} value={form.tmj.opening}
              onChange={e => set("tmj", { ...form.tmj, opening: e.target.value })} />
          </div>
          <div className="field-new">
            <label className="field-new__label">{t("clinical.dentalForm.clickingLabel")}</label>
            <select
              className="input-new"
              value={form.tmj.clicking}
              onChange={e => set("tmj", { ...form.tmj, clicking: e.target.value })}
            >
              <option value="">{t("clinical.dentalForm.selectPlaceholder")}</option>
              <option value="Ninguno">{t("clinical.dentalForm.clickingNone")}</option>
              <option value="Clic derecho">{t("clinical.dentalForm.clickingRight")}</option>
              <option value="Clic izquierdo">{t("clinical.dentalForm.clickingLeft")}</option>
              <option value="Bilateral">{t("clinical.dentalForm.clickingBilateral")}</option>
            </select>
          </div>
          <div className="field-new">
            <label className="field-new__label">{t("clinical.dentalForm.tmjPainLabel")}</label>
            <select
              className="input-new"
              value={form.tmj.pain}
              onChange={e => set("tmj", { ...form.tmj, pain: e.target.value })}
            >
              <option value="">{t("clinical.dentalForm.selectPlaceholder")}</option>
              <option value="Sin dolor">{t("clinical.dentalForm.painNone")}</option>
              <option value="Leve">{t("clinical.dentalForm.painMild")}</option>
              <option value="Moderado">{t("clinical.dentalForm.painModerate")}</option>
              <option value="Severo">{t("clinical.dentalForm.painSevere")}</option>
            </select>
          </div>
          <div className="field-new">
            <label className="field-new__label">{t("clinical.dentalForm.occlusalGuardLabel")}</label>
            <select
              className="input-new"
              value={form.tmj.guard}
              onChange={e => set("tmj", { ...form.tmj, guard: e.target.value })}
            >
              <option value="">{t("clinical.dentalForm.selectPlaceholder")}</option>
              <option value="No usa">{t("clinical.dentalForm.guardNotUsed")}</option>
              <option value="Usa — buen estado">{t("clinical.dentalForm.guardGoodCondition")}</option>
              <option value="Usa — desgastada">{t("clinical.dentalForm.guardWorn")}</option>
              <option value="Recomendada">{t("clinical.dentalForm.guardRecommended")}</option>
            </select>
          </div>
        </div>
      </CardNew>

      {/* INSTRUCCIONES DE HIGIENE ORAL */}
      <CardNew title={t("clinical.dentalForm.hygieneTitle")}>
        <div className="flex flex-wrap gap-3">
          {[
            { value: "Técnica de cepillado enseñada (Bass modificada)", labelKey: "clinical.dentalForm.hygieneBrushing" },
            { value: "Uso de hilo dental instruido", labelKey: "clinical.dentalForm.hygieneFloss" },
            { value: "Enjuague con fluoruro recomendado", labelKey: "clinical.dentalForm.hygieneFluoride" },
            { value: "Dieta baja en azúcares refinados discutida", labelKey: "clinical.dentalForm.hygieneDiet" },
            { value: "Cepillo interdental recomendado", labelKey: "clinical.dentalForm.hygieneInterdental" },
            { value: "Profilaxis con pasta fluorada aplicada", labelKey: "clinical.dentalForm.hygieneProphylaxis" },
          ].map(opt => (
            <label key={opt.value} className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" className="w-4 h-4 accent-brand-600"
                checked={form.hygieneInstructions.includes(opt.value)}
                onChange={e => {
                  const updated = e.target.checked
                    ? [...form.hygieneInstructions, opt.value]
                    : form.hygieneInstructions.filter((h: string) => h !== opt.value);
                  set("hygieneInstructions", updated);
                }} />
              {t(opt.labelKey)}
            </label>
          ))}
        </div>
      </CardNew>

      {/* PROCEDIMIENTOS Y FACTURACIÓN */}
      <CardNew
        title={`${rediseno ? "" : "💰 "}${t("clinical.dentalForm.proceduresTitle")}`}
        action={selectedProcs.length > 0 ? (
          <div className="text-sm font-bold text-brand-700 dark:text-brand-400">
            {t("common.total")}: {formatCurrency(proceduresTotal)}
          </div>
        ) : undefined}
      >
        {/* Selected procedures table */}
        {selectedProcs.length > 0 && (
          <div className="mb-3 rounded-lg border border-border overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-muted/30">
                <tr>
                  <th className="text-left px-3 py-2 font-bold">{t("clinical.dentalForm.procedureCol")}</th>
                  <th className="text-center px-2 py-2 font-bold w-16">{t("clinical.dentalForm.qtyCol")}</th>
                  <th className="text-right px-2 py-2 font-bold w-24">{t("clinical.dentalForm.priceCol")}</th>
                  <th className="text-right px-3 py-2 font-bold w-24">{t("clinical.dentalForm.subtotalCol")}</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {selectedProcs.map(p => (
                  <tr key={p.id} className="border-t border-border/50">
                    <td className="px-3 py-1.5 font-semibold">{p.name}</td>
                    <td className="px-2 py-1.5">
                      <input type="number" min="1" value={p.quantity}
                        onChange={e => updateProcQty(p.id, parseInt(e.target.value) || 1)}
                        className="w-14 h-7 text-center rounded border border-border bg-card text-xs" />
                    </td>
                    <td className="px-2 py-1.5">
                      <input type="number" min="0" step="0.01" value={p.price}
                        onChange={e => updateProcPrice(p.id, parseFloat(e.target.value) || 0)}
                        className="w-20 h-7 text-right rounded border border-border bg-card text-xs" />
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono font-bold">{formatCurrency(p.price * p.quantity)}</td>
                    <td className="pr-2">
                      <button type="button" onClick={() => removeProc(p.id)} className="text-rose-500 hover:text-rose-700 text-sm">×</button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-brand-600/15">
                <tr>
                  <td colSpan={3} className="px-3 py-2 text-right font-bold">{t("clinical.dentalForm.totalRow")}</td>
                  <td className="px-3 py-2 text-right font-mono font-extrabold text-brand-700 dark:text-brand-400">{formatCurrency(proceduresTotal)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {/* Catalog search */}
        <div className="mb-2">
          <input
            type="text"
            placeholder={t("clinical.dentalForm.searchProcedurePlaceholder")}
            className="input-new"
            value={procSearch}
            onChange={e => setProcSearch(e.target.value)}
          />
        </div>

        {/* Available procedures */}
        <div className="flex flex-wrap gap-2 max-h-40 overflow-y-auto">
          {filteredCatalog.length === 0 ? (
            <div className="text-xs text-muted-foreground py-2" role={catalogEstado === "error" ? "alert" : undefined}>
              {/* ws1-t4 #86: «no hay procedimientos» salía mientras el catálogo aún cargaba (o si
                  la consulta fallaba), mandando a una ruta que no existe. */}
              {catalogEstado === "cargando"
                ? t("common.loading")
                : catalogEstado === "error"
                  ? t("clinical.dentalForm.proceduresCatalogFailed")
                  : catalog.length === 0
                    ? t("clinical.dentalForm.noProceduresCatalog")
                    : t("common.noResults")}
            </div>
          ) : filteredCatalog.map(p => {
            const isSelected = selectedProcs.some(sp => sp.id === p.id);
            return (
              <button key={p.id} type="button" onClick={() => toggleProc(p)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${isSelected ? "bg-brand-600 text-white border-brand-600" : "bg-card text-muted-foreground border-border hover:border-brand-300 hover:text-brand-600"}`}>
                {isSelected && "✓"} {p.name}
                <span className={`text-[10px] ${isSelected ? "text-white/80" : "text-brand-600"}`}>
                  {formatCurrency(p.basePrice)}
                </span>
              </button>
            );
          })}
        </div>

        {selectedProcs.length > 0 && (
          <div className="mt-3 p-2 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-lg text-xs text-amber-700 dark:text-amber-300">
            💡 {t("clinical.dentalForm.draftInvoiceTip")}
          </div>
        )}
      </CardNew>

      {/* PRESCRIPCIÓN — NOM-024 con CUMS + firma electrónica opcional */}
      <CardNew
        title={`${rediseno ? "" : "💊 "}${t("clinical.dentalForm.prescriptionTitle")}`}
        action={(
          <ButtonNew
            type="button"
            size="sm"
            variant="ghost"
            icon={<FileText size={14} />}
            onClick={openPrescriptionModal}
          >
            {t("clinical.dentalForm.createPrescription")}
          </ButtonNew>
        )}
      >
        <p className="text-xs text-muted-foreground">
          {t("clinical.dentalForm.prescriptionHelp")}
        </p>
        {rxResult && (
          <div className="mt-3 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs">
            ✓ {t("clinical.dentalForm.prescriptionCreated")}{" "}
            <a href={rxResult.verifyUrl} target="_blank" rel="noopener noreferrer" className="text-emerald-700 font-semibold hover:underline">
              {t("clinical.dentalForm.viewVerifiablePrescription")}
            </a>
          </div>
        )}
      </CardNew>

      {/* DIAGNÓSTICO CIE-10 (codificado) — NOM-024 §6.3 / NOM-004: fluye al CDA.
          Envuelto con stopPropagation de Enter para no disparar el submit del form. */}
      <CardNew title="Diagnóstico CIE-10">
        <div onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}>
          <Cie10Selector diagnoses={dxs} onAdd={onAddDx} onRemove={onRemoveDx} disabled={saving} />
        </div>
      </CardNew>

      {/* DIAGNÓSTICO Y PLAN */}
      <div className="grid grid-cols-2 gap-4">
        <div className="field-new">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <label className="field-new__label">{t("clinical.dentalForm.clinicalObservationsLabel")}</label>
            <DictationMic disabled={saving} onText={appendDictation("assessment", "\n")} />
          </div>
          <textarea className="input-new"
            style={{ minHeight: 80, resize: "vertical" }}
            placeholder={t("clinical.dentalForm.clinicalObservationsPlaceholder")} value={form.assessment} onChange={e => set("assessment", e.target.value)} />
        </div>
        <div className="field-new">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <label className="field-new__label">{t("clinical.dentalForm.futurePlanLabel")}</label>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              {armarPlan && !isLocked && (
                <ButtonNew
                  type="button"
                  size="sm"
                  variant="ghost"
                  icon={<ClipboardList size={14} />}
                  onClick={abrirPlan}
                  disabled={saving}
                  title={t("clinical.dentalForm.armarPlanTitulo")}
                  data-armar-plan
                >
                  {t("clinical.dentalForm.armarPlan")}
                </ButtonNew>
              )}
              <DictationMic disabled={saving} onText={appendDictation("plan", "\n")} />
            </div>
          </div>
          <textarea className="input-new"
            style={{ minHeight: 80, resize: "vertical" }}
            placeholder={t("clinical.dentalForm.futurePlanPlaceholder")} value={form.plan} onChange={e => set("plan", e.target.value)} />
          {planCreado && (
            <p className="text-[11px] text-muted-foreground mt-1" role="status" data-plan-creado>
              {t("clinical.dentalForm.planCreado", { nombre: planCreado })}
            </p>
          )}
        </div>
      </div>

      {/* PRONÓSTICO — el último hueco del numeral 6.2 de la NOM-004. Los tres
          valores y sus textos son los MISMOS del plan de tratamiento, tomados
          de `plan-clinico.ts`: aquí no se redefine ninguno. */}
      <div className="grid grid-cols-2 gap-4">
        <div className="field-new">
          <label className="field-new__label" htmlFor="dental-pronostico">
            {t("clinical.nom004.pronostico.titulo")}
          </label>
          <select
            id="dental-pronostico"
            className="input-new"
            value={pronostico}
            onChange={e => setPronostico(e.target.value as Pronostico)}
          >
            <option value="">{t("planTratamiento.pronostico.sinDefinir")}</option>
            {PRONOSTICOS.map(p => (
              <option key={p} value={p}>{t(PRONOSTICO_CLAVE[p])}</option>
            ))}
          </select>
          <p className="text-[11px] text-muted-foreground mt-1">
            {t("clinical.nom004.pronostico.ayuda")}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="field-new">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <label className="field-new__label">{t("clinical.dentalForm.xraysLabel")}</label>
            <DictationMic disabled={saving} onText={appendDictation("xrays", " ")} />
          </div>
          <input className="input-new"
            placeholder={t("clinical.dentalForm.xraysPlaceholder")} value={form.xrays} onChange={e => set("xrays", e.target.value)} />
        </div>
        <div className="field-new">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <label className="field-new__label">{t("clinical.dentalForm.nextVisitLabel")}</label>
            <DictationMic disabled={saving} onText={appendDictation("nextVisit", " ")} />
          </div>
          <input className="input-new"
            placeholder={t("clinical.dentalForm.nextVisitPlaceholder")} value={form.nextVisit} onChange={e => set("nextVisit", e.target.value)} />
        </div>
      </div>

      {/* Con la nota firmada NO hay botón de guardar: era la promesa que la ley
          no permite cumplir. En su lugar va el bloque de adendas, aquí abajo. */}
      {!isLocked && (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <ButtonNew variant="primary" type="submit" disabled={saving || esperandoDoctor}>
            {saving
              ? (isEditing ? t("clinical.dentalForm.savingChanges") : t("common.saving"))
              : (isEditing
                ? t("common.saveChanges")
                : consultaPendiente
                  ? t("notaEvolucionDoc.editor.savePending")
                  : t("clinical.dentalForm.saveConsultation"))}
          </ButtonNew>
        </div>
      )}
      </fieldset>

      {isLocked && (
        <CardNew title="Adendas de la consulta" sub="Correcciones y añadidos posteriores a la firma. No modifican la nota original.">
          {addenda.length > 0 && (
            <ul style={{ listStyle: "none", padding: 0, margin: "0 0 14px", display: "flex", flexDirection: "column", gap: 10 }}>
              {addenda.map(a => (
                <li key={a.id} className="p-3 rounded-lg border border-border bg-muted/20">
                  <div className="text-[11px] text-muted-foreground mb-1">
                    {new Date(a.createdAt).toLocaleString("es-MX")}
                    {a.authorName ? ` · ${a.authorName}` : ""}
                  </div>
                  <div className="text-sm" style={{ whiteSpace: "pre-wrap" }}>{a.text}</div>
                </li>
              ))}
            </ul>
          )}
          <div className="field-new">
            <label className="field-new__label">Nueva adenda</label>
            <textarea
              className="input-new"
              style={{ minHeight: 80, resize: "vertical" }}
              placeholder="Ej.: donde dice pieza 26 debe decir pieza 27; se corrige por error de captura."
              value={addendumText}
              onChange={e => setAddendumText(e.target.value)}
              disabled={addendumSaving}
            />
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 10 }}>
            <ButtonNew
              variant="primary"
              type="button"
              disabled={addendumSaving || !addendumText.trim()}
              onClick={handleAddAddendum}
            >
              {addendumSaving ? t("common.saving") : "Agregar adenda"}
            </ButtonNew>
          </div>
          <p className="text-[11px] text-muted-foreground mt-2">
            Una adenda no se puede editar ni borrar después de guardarla.
          </p>
        </CardNew>
      )}

      <PrescriptionModal
        open={rxOpen}
        patientId={patientId}
        medicalRecordId={initialRecord?.id ?? null}
        onClose={() => setRxOpen(false)}
        onCreated={(rx) => setRxResult(rx)}
      />
      {planAbierto && armarPlan && typeof document !== "undefined" && createPortal(
        <VentanaNuevoPlan
          paciente={armarPlan.paciente}
          doctores={armarPlan.doctores}
          form={formPlan}
          setForm={setFormPlan}
          sugerencias={armarPlan.sugerencias ?? []}
          guardando={false}
          precarga={precargaPlan}
          onCerrar={() => setPlanAbierto(false)}
          onGuardado={(plan) => {
            setPlanAbierto(false);
            setPlanCreado(typeof plan.name === "string" ? plan.name : formPlan.name);
            armarPlan.onGuardado?.(plan);
          }}
        />,
        document.body,
      )}
    </form>
  );
}
