/**
 * Avisa a Meta (API de Conversiones) de UNA venta cerrada a mano fuera de la app: la cuenta se creó con el script
 * del gerente y el cliente pagó con un Payment Link hecho en el dashboard de Stripe (caso Denty, 16-nov). Ese pago
 * nunca pasa por el checkout ni por /admin, y el webhook lo ignora, así que ningún código lo cuenta.
 *
 * Por defecto va en SECO: lee la clínica (solo lectura), decide e IMPRIME el evento tal como se mandaría. Solo con
 * --enviar lo manda de verdad.
 *
 * Uso (las variables de entorno de la app: DATABASE_URL y, para --enviar, META_CAPI_TOKEN):
 *
 *   npx tsx scripts/venta-manual-meta.ts \
 *     --clinic <clinicId> --monto <total cobrado CON IVA> \
 *     --fecha "2026-11-25T14:30:00-06:00" --ref <referencia del pago> [--enviar]
 *
 *   --monto   lo que pagó el cliente, con IVA (5376, 5,376.00). El evento lleva el valor SIN IVA, como el resto de
 *             las compras que se miden.
 *   --fecha   cuándo se pagó. Sin zona se toma hora de CDMX (-06:00). Meta rechaza eventos de más de 7 días.
 *   --ref     referencia del pago (pi_…, ch_…, el id de la sesión…). Forma el event_id `manual.<ref>`: reenviar la
 *             misma referencia la deduplica Meta, no cuenta dos veces.
 *
 * Solo manda si ES la primera contratación (la clínica nunca tuvo suscripción y no tiene otro pago real distinto de
 * este) y el pago tiene ≤ 7 días. Este script NO escribe nada en la base y jamás usa test_event_code: para probar
 * contra «Eventos de prueba» hace falta poner META_CAPI_TEST_EVENT_CODE en el entorno a propósito.
 */
import { desglosePromoConIvaIncluido } from "../src/lib/billing/iva-cobro";
import { centavosAPesos } from "../src/app/dashboard/suspended/success/conversion-pago";
import { enviarCompraMetaManual, eventIdPagoManual, type PuertosManual } from "../src/lib/analytics/meta-capi.server";

/** Meta rechaza eventos con más de 7 días. */
export const VENTANA_META_MS = 7 * 24 * 3600 * 1000;

export interface PagoPrevio {
  amount: number;
  status: string;
  method: string | null;
  reference: string | null;
  paidAt: Date | null;
}

export interface VentaManualEntrada {
  clinicId: string;
  /** Monto cobrado CON IVA, en pesos. */
  montoConIva: number;
  /** Cuándo se pagó, en ms. */
  pagadoEn: number;
  referencia: string;
  ahora: number;
}

export interface VentaManualEstado {
  clinica: { stripeSubscriptionId: string | null; subscriptionId: string | null } | null;
  /** Pagos de esa clínica en subscription_invoices (solo lectura). */
  pagos: PagoPrevio[];
}

export type VentaManualDecision =
  | { ok: true; eventId: string; montoSinIva: number }
  | { ok: false; motivo: string };

/**
 * ¿Esta venta cerrada a mano es la PRIMERA contratación y todavía cabe en la ventana de Meta? La cuenta de una venta
 * así se crea ya activa (periodo escrito), así que `isFirstContract` ya no sirve: se mira el historial. Primera = la
 * clínica nunca tuvo suscripción (Stripe ni legacy) y no hay ningún otro pago real (monto > 0, no la activación
 * «admin» de $0) distinto de este. El pago propio se reconoce por la referencia, o por monto y hora (el script del
 * gerente guarda la fila con el monto con IVA y la hora del pago). Función pura: la base entra por `estado`.
 */
export function decidirVentaManual(entrada: VentaManualEntrada, estado: VentaManualEstado): VentaManualDecision {
  const ref = entrada.referencia.trim();
  if (!entrada.clinicId) return { ok: false, motivo: "falta el clinicId" };
  if (!ref) return { ok: false, motivo: "falta la referencia del pago" };
  if (!Number.isFinite(entrada.montoConIva) || entrada.montoConIva <= 0) return { ok: false, motivo: "el monto con IVA debe ser mayor que 0" };
  if (!Number.isFinite(entrada.pagadoEn)) return { ok: false, motivo: "la fecha del pago no es válida" };
  if (entrada.pagadoEn > entrada.ahora + 5 * 60_000) return { ok: false, motivo: "la fecha del pago está en el futuro" };
  const edad = entrada.ahora - entrada.pagadoEn;
  if (edad > VENTANA_META_MS) {
    return { ok: false, motivo: `el pago tiene ${(edad / 86_400_000).toFixed(1)} días: Meta no acepta eventos de más de 7 días` };
  }
  if (!estado.clinica) return { ok: false, motivo: "la clínica no existe" };
  if (estado.clinica.stripeSubscriptionId || estado.clinica.subscriptionId) {
    return { ok: false, motivo: "la clínica ya tiene o tuvo una suscripción: no es primera contratación (si pagó con tarjeta, el webhook ya avisó)" };
  }
  const otros = estado.pagos.filter(
    (p) =>
      p.status === "paid" &&
      p.amount > 0 &&
      p.method !== "admin" &&
      !(p.reference && p.reference.trim() === ref) &&
      !(p.paidAt && Math.abs(p.paidAt.getTime() - entrada.pagadoEn) <= 60 * 60_000 && Math.abs(p.amount - entrada.montoConIva) < 0.01),
  );
  if (otros.length > 0) {
    return { ok: false, motivo: `la clínica ya tiene ${otros.length} pago(s) real(es) distinto(s) a este: no es primera contratación` };
  }
  const montoSinIva = centavosAPesos(desglosePromoConIvaIncluido(Math.round(entrada.montoConIva * 100)).subtotalCents);
  return { ok: true, eventId: eventIdPagoManual(ref), montoSinIva };
}

// ── Argumentos ──────────────────────────────────────────────────────────────

export interface ArgumentosVenta {
  clinicId: string;
  montoConIva: number;
  pagadoEn: number;
  referencia: string;
  enviar: boolean;
}

/** «2026-11-25T14:30» sin zona es hora de CDMX (México no tiene horario de verano desde 2022). */
export function parsearFecha(texto: string): number {
  const t = texto.trim();
  const sinZona = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/.test(t);
  const normal = sinZona ? `${t.includes("T") || t.includes(" ") ? t.replace(" ", "T") : `${t}T12:00:00`}-06:00` : t;
  return new Date(normal).getTime();
}

export function parsearArgumentos(argv: string[]): ArgumentosVenta | { error: string } {
  const valor = (nombre: string): string | undefined => {
    const i = argv.indexOf(`--${nombre}`);
    if (i >= 0) return argv[i + 1];
    const eq = argv.find((a) => a.startsWith(`--${nombre}=`));
    return eq ? eq.slice(nombre.length + 3) : undefined;
  };
  const clinicId = valor("clinic")?.trim() ?? "";
  const monto = valor("monto");
  const fecha = valor("fecha");
  const referencia = valor("ref")?.trim() ?? "";
  if (!clinicId || !monto || !fecha || !referencia) {
    return { error: "Faltan argumentos. Uso: --clinic <id> --monto <con IVA> --fecha <ISO> --ref <referencia> [--enviar]" };
  }
  const montoConIva = Number(monto.replace(/[$,\s]/g, ""));
  const pagadoEn = parsearFecha(fecha);
  if (!Number.isFinite(montoConIva) || montoConIva <= 0) return { error: `Monto no válido: ${monto}` };
  if (!Number.isFinite(pagadoEn)) return { error: `Fecha no válida: ${fecha}` };
  return { clinicId, montoConIva, pagadoEn, referencia, enviar: argv.includes("--enviar") };
}

// ── Ejecución ───────────────────────────────────────────────────────────────

/** Lo que el script toca fuera de sí mismo: la base (solo lectura) y los puertos de Meta. Inyectable para probarlo sin red. */
export interface DependenciasVenta {
  leer: (clinicId: string) => Promise<VentaManualEstado>;
  puertos: PuertosManual;
  cerrar?: () => Promise<void>;
}

async function dependenciasReales(): Promise<DependenciasVenta> {
  const { prisma } = await import("../src/lib/prisma");
  const { puertosManualReales } = await import("../src/lib/analytics/meta-capi.server");
  return {
    // Solo lectura. Regla (c): el clinicId es obligatorio (lo exige parsearArgumentos) y va en los dos filtros.
    leer: async (clinicId) => {
      const clinica = await prisma.clinic.findUnique({
        where: { id: clinicId },
        select: { stripeSubscriptionId: true, subscriptionId: true },
      });
      const pagos = clinica
        ? await prisma.subscriptionInvoice.findMany({
            where: { clinicId },
            select: { amount: true, status: true, method: true, reference: true, paidAt: true },
          })
        : [];
      return { clinica, pagos };
    },
    puertos: puertosManualReales,
    cerrar: () => prisma.$disconnect().catch(() => {}),
  };
}

export async function principal(argv: string[] = process.argv.slice(2), deps?: DependenciasVenta): Promise<number> {
  const args = parsearArgumentos(argv);
  if ("error" in args) {
    console.error(args.error);
    return 2;
  }
  if (!deps && !process.env.DATABASE_URL) {
    console.error("Falta DATABASE_URL (solo se usa para LEER la clínica y sus pagos).");
    return 2;
  }
  const d = deps ?? (await dependenciasReales());
  try {
    const estado = await d.leer(args.clinicId);
    const decision = decidirVentaManual(
      { clinicId: args.clinicId, montoConIva: args.montoConIva, pagadoEn: args.pagadoEn, referencia: args.referencia, ahora: Date.now() },
      estado,
    );
    // `"motivo" in`, no `!decision.ok`: con strict:false TypeScript no estrecha la unión por el booleano.
    if ("motivo" in decision) {
      console.log(`NO SE MANDA: ${decision.motivo}.`);
      return 1;
    }

    // En seco, el puerto de envío solo guarda el evento ya armado (el mismo que saldría) y no toca la red.
    const capturados: unknown[] = [];
    const puertos: PuertosManual = args.enviar
      ? d.puertos
      : { ...d.puertos, enviar: async (eventos) => { capturados.push(...eventos); return "enviado"; } };
    const resultado = await enviarCompraMetaManual(
      { clinicId: args.clinicId, primeraContratacion: true },
      { id: args.referencia.trim(), montoSinIva: decision.montoSinIva, pagadoEn: args.pagadoEn },
      puertos,
    );

    if (!args.enviar) {
      console.log("SECO (no se mandó nada). Esto es lo que se mandaría con --enviar:");
      console.log(JSON.stringify({ data: capturados }, null, 2));
      console.log(`event_id ${decision.eventId} · valor sin IVA $${decision.montoSinIva.toFixed(2)} MXN · pago del ${new Date(args.pagadoEn).toISOString()}`);
      return 0;
    }
    console.log(`Meta: ${resultado} · event_id ${decision.eventId} · valor sin IVA $${decision.montoSinIva.toFixed(2)} MXN`);
    if (resultado === "sin-token") console.log("Falta META_CAPI_TOKEN en el entorno: no se mandó.");
    return resultado === "enviado" ? 0 : 1;
  } finally {
    await d.cerrar?.();
  }
}

if (require.main === module) {
  principal().then(
    (codigo) => { process.exitCode = codigo; },
    (e) => { console.error("ERROR:", e instanceof Error ? e.message : e); process.exitCode = 1; },
  );
}
