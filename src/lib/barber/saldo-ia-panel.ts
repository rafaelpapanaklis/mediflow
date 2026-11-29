import "server-only";
import { totalACobrarDeRecarga } from "@/lib/barber/saldo-ia-iva-core";
// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — SALDO IA: lo que ven la pantalla del Dueño y el admin
// (ws6-t8). Solo LECTURAS y los ajustes del monedero; el dinero entra por
// saldo-ia.ts (abonarSaldoIa) y saldo-ia-recarga.ts.
//
// Todo por la RAÍZ que resolvió el servidor desde la sesión (o el [id] del
// admin). Consultas en serie (menos de 7 a la vez, regla del pooler).
// ═══════════════════════════════════════════════════════════════════════
import {
  asegurarMonederoIa,
  baseSaldoIa,
  leerMonederoIa,
  resolverRaizIa,
  saldoIaListo,
} from "@/lib/barber/saldo-ia";
import { cuentaSpei, ivaParaTarjetaConfigurado, mercadoPagoSaldoDisponible } from "@/lib/barber/saldo-ia-recarga";
import { isBarberStripeConfigured } from "@/lib/barber/billing";
import {
  AUTO_RECARGA_FALLOS_MAX,
  AUTO_RECARGA_UMBRAL_MAX,
  RECARGA_MAX_CENTS,
  RECARGA_MIN_CENTS,
  RECARGA_SUGERIDAS_CENTS,
  REGALO_INICIAL_CENTS,
} from "@/lib/barber/saldo-ia-core";

export interface MovimientoSaldoIaDTO {
  id: string;
  tipo: "GIFT" | "TOPUP" | "CHARGE" | "ADJUST";
  via: string;
  concepto: string | null;
  sedeId: string | null;
  amountCents: number;
  balanceAfterCents: number;
  noCobradoCents: number;
  createdAt: string;
}

export interface RecargaSaldoIaDTO {
  id: string;
  via: "STRIPE" | "STRIPE_AUTO" | "MERCADOPAGO" | "SPEI";
  amountCents: number;
  status: "PENDING" | "PAID" | "FAILED" | "CANCELED";
  speiReference: string | null;
  failureReason: string | null;
  createdAt: string;
  paidAt: string | null;
}

export interface SaldoIaPanelDTO {
  /** false = falta pegar sql/barber_saldo_ia.sql (todo funciona como antes). */
  listo: boolean;
  rootId: string;
  saldoCents: number;
  status: string;
  regalo: { cents: number; dadoEn: string | null };
  autoRecarga: {
    activa: boolean;
    montoCents: number;
    umbralCents: number;
    tarjeta: { brand: string | null; last4: string | null } | null;
    fallos: number;
    detenidaPorFallos: boolean;
    ultimoError: string | null;
    /** r1 m4: encendida, pero no cobra porque falta configurar el IVA. */
    enPausaPorIva: boolean;
  };
  avisoSaldoBajoCents: number;
  saldoBajo: boolean;
  metodos: {
    tarjeta: boolean;
    mercadoPago: boolean;
    spei: { disponible: boolean; beneficiario: string; banco: string; clabe: string; referencia: string };
  };
  limites: { minCents: number; maxCents: number; sugeridasCents: number[]; umbralMaxCents: number };
  consumo: {
    dias: number;
    totalCents: number;
    noCobradoCents: number;
    porConcepto: Array<{ concepto: string; cents: number; veces: number }>;
    porDia: Array<{ dia: string; cents: number }>;
    porSede: Array<{ sedeId: string; nombre: string; cents: number }>;
  };
  recargas: RecargaSaldoIaDTO[];
  movimientos: MovimientoSaldoIaDTO[];
}

const DIAS_CONSUMO = 30;

function vacio(rootId: string): SaldoIaPanelDTO {
  return {
    listo: false,
    rootId,
    saldoCents: 0,
    status: "ACTIVE",
    regalo: { cents: REGALO_INICIAL_CENTS, dadoEn: null },
    autoRecarga: { activa: false, montoCents: 0, umbralCents: 0, tarjeta: null, fallos: 0, detenidaPorFallos: false, ultimoError: null, enPausaPorIva: false },
    avisoSaldoBajoCents: 0,
    saldoBajo: false,
    metodos: { tarjeta: false, mercadoPago: false, spei: { ...cuentaSpei() } },
    limites: { minCents: RECARGA_MIN_CENTS, maxCents: RECARGA_MAX_CENTS, sugeridasCents: [...RECARGA_SUGERIDAS_CENTS], umbralMaxCents: AUTO_RECARGA_UMBRAL_MAX },
    consumo: { dias: DIAS_CONSUMO, totalCents: 0, noCobradoCents: 0, porConcepto: [], porDia: [], porSede: [] },
    recargas: [],
    movimientos: [],
  };
}

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);

/**
 * Todo lo que pinta la pantalla «Saldo IA» de una raíz. `crear` = asegurar el
 * monedero (y su regalo) — la pantalla del Dueño sí, el admin no (solo mira).
 */
export async function estadoSaldoIa(rootId: string, opts: { crear: boolean }): Promise<SaldoIaPanelDTO> {
  const base = vacio(rootId);
  if (!rootId || !(await saldoIaListo())) return base;
  const db = baseSaldoIa();
  let w = await leerMonederoIa(rootId);
  if (opts.crear) {
    const raiz = await resolverRaizIa(rootId);
    if (raiz && raiz.rootId === rootId) w = await asegurarMonederoIa(raiz);
  }

  const desde = new Date(Date.now() - DIAS_CONSUMO * 24 * 60 * 60 * 1000);
  const porConcepto = await db.$queryRaw<Array<{ concepto: string | null; cents: number; veces: number; nocobrado: number }>>`
    SELECT "concepto", (-SUM("amountCents"))::int AS "cents", COUNT(*)::int AS "veces",
           COALESCE(SUM(("metadata"->>'noCobradoCents')::int), 0)::int AS "nocobrado"
      FROM "barber_ia_wallet_tx"
     WHERE "barbershopId" = ${rootId} AND "type" = 'CHARGE' AND "createdAt" >= ${desde}
     GROUP BY "concepto"`;
  const porDia = await db.$queryRaw<Array<{ dia: string; cents: number }>>`
    SELECT to_char(date_trunc('day', "createdAt" AT TIME ZONE 'America/Mexico_City'), 'YYYY-MM-DD') AS "dia",
           (-SUM("amountCents"))::int AS "cents"
      FROM "barber_ia_wallet_tx"
     WHERE "barbershopId" = ${rootId} AND "type" = 'CHARGE' AND "createdAt" >= ${desde}
     GROUP BY 1 ORDER BY 1`;
  const porSede = await db.$queryRaw<Array<{ sedeId: string | null; cents: number }>>`
    SELECT "sedeId", (-SUM("amountCents"))::int AS "cents"
      FROM "barber_ia_wallet_tx"
     WHERE "barbershopId" = ${rootId} AND "type" = 'CHARGE' AND "createdAt" >= ${desde}
     GROUP BY "sedeId"`;
  const recargas = await db.$queryRaw<Array<Record<string, unknown>>>`
    SELECT "id", "provider", "amountCents", "status", "speiReference", "failureReason", "createdAt", "paidAt"
      FROM "barber_ia_topups"
     WHERE "barbershopId" = ${rootId}
       -- Los checkouts abiertos y abandonados no son pagos: no se enseñan.
       AND NOT ("provider" IN ('STRIPE', 'MERCADOPAGO') AND "status" IN ('PENDING', 'CANCELED'))
     ORDER BY "createdAt" DESC LIMIT 30`;
  const movs = await db.$queryRaw<Array<Record<string, unknown>>>`
    SELECT "id", "type", "source", "concepto", "sedeId", "amountCents", "balanceAfterCents", "metadata", "createdAt"
      FROM "barber_ia_wallet_tx"
     WHERE "barbershopId" = ${rootId}
     ORDER BY "createdAt" DESC LIMIT 40`;

  const sedeIds = porSede.map((s) => s.sedeId).filter((x): x is string => Boolean(x));
  // Solo la raíz y SUS sedes (un sedeId raro no trae el nombre de otra barbería).
  const sedes = sedeIds.length
    ? await db.$queryRaw<Array<{ id: string; name: string; branchName: string | null }>>`
        SELECT "id", "name", "branchName" FROM "barber_shops"
         WHERE "id" = ANY(${sedeIds}::text[]) AND ("id" = ${rootId} OR "parentId" = ${rootId})`
    : [];
  const nombre = new Map(sedes.map((s) => [s.id, s.branchName || s.name]));

  const totalCents = porConcepto.reduce((a, r) => a + (Number(r.cents) || 0), 0);
  const tarjeta = w?.stripePaymentMethodId ? { brand: w.cardBrand, last4: w.cardLast4 } : null;
  const ivaTarjeta = ivaParaTarjetaConfigurado();
  return {
    ...base,
    listo: true,
    saldoCents: w?.balanceCents ?? 0,
    status: w?.status ?? "ACTIVE",
    regalo: { cents: REGALO_INICIAL_CENTS, dadoEn: iso(w?.giftGrantedAt) },
    autoRecarga: {
      activa: Boolean(w?.autoRecharge && tarjeta),
      montoCents: w?.autoRechargeAmountCents ?? 0,
      umbralCents: w?.autoRechargeThresholdCents ?? 0,
      tarjeta,
      fallos: w?.autoRechargeFailures ?? 0,
      detenidaPorFallos: (w?.autoRechargeFailures ?? 0) >= AUTO_RECARGA_FALLOS_MAX,
      ultimoError: w?.autoRechargeLastError ?? null,
      enPausaPorIva: Boolean(w?.autoRecharge && tarjeta) && !ivaTarjeta,
    },
    avisoSaldoBajoCents: w?.lowBalanceCents ?? 0,
    saldoBajo: Boolean(w && w.lowBalanceCents > 0 && w.balanceCents < w.lowBalanceCents),
    // r1 m4: sin IVA configurado la tarjeta daba 503 al pulsar; ya no se enseña.
    metodos: { tarjeta: isBarberStripeConfigured() && ivaTarjeta, mercadoPago: mercadoPagoSaldoDisponible(), spei: cuentaSpei() },
    consumo: {
      dias: DIAS_CONSUMO,
      totalCents,
      noCobradoCents: porConcepto.reduce((a, r) => a + (Number(r.nocobrado) || 0), 0),
      porConcepto: porConcepto.map((r) => ({ concepto: r.concepto ?? "bot_respuesta", cents: Number(r.cents) || 0, veces: Number(r.veces) || 0 })),
      porDia: porDia.map((r) => ({ dia: String(r.dia), cents: Number(r.cents) || 0 })),
      porSede: porSede
        .filter((r) => r.sedeId)
        .map((r) => ({ sedeId: String(r.sedeId), nombre: nombre.get(String(r.sedeId)) ?? "—", cents: Number(r.cents) || 0 }))
        .sort((a, b) => b.cents - a.cents),
    },
    recargas: recargas.map((r) => ({
      id: String(r.id),
      via: r.provider as RecargaSaldoIaDTO["via"],
      amountCents: Number(r.amountCents) || 0,
      status: r.status as RecargaSaldoIaDTO["status"],
      speiReference: (r.speiReference as string | null) ?? null,
      failureReason: (r.failureReason as string | null) ?? null,
      createdAt: iso(r.createdAt) ?? "",
      paidAt: iso(r.paidAt),
    })),
    movimientos: movs.map((m) => {
      const meta = (m.metadata ?? {}) as { noCobradoCents?: unknown };
      return {
        id: String(m.id),
        tipo: m.type as MovimientoSaldoIaDTO["tipo"],
        via: String(m.source),
        concepto: (m.concepto as string | null) ?? null,
        sedeId: (m.sedeId as string | null) ?? null,
        amountCents: Number(m.amountCents) || 0,
        balanceAfterCents: Number(m.balanceAfterCents) || 0,
        noCobradoCents: Number(meta.noCobradoCents) || 0,
        createdAt: iso(m.createdAt) ?? "",
      };
    }),
  };
}

export interface AjustesSaldoIaInput {
  autoRecarga?: unknown;
  montoCents?: unknown;
  umbralCents?: unknown;
  avisoSaldoBajoCents?: unknown;
}

const entero = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) ? n : null;
};

/** Valida los ajustes del monedero. Devuelve el error en español o los valores limpios. Puro. */
export function validarAjustesSaldoIa(
  input: AjustesSaldoIaInput,
  tieneTarjeta: boolean,
  /** Lo guardado hoy: el monto se compara contra el umbral que quedará. */
  actual: { montoCents: number; umbralCents: number } = { montoCents: Number.MAX_SAFE_INTEGER, umbralCents: 0 },
): { ok: true; valores: { autoRecarga?: boolean; montoCents?: number; umbralCents?: number; avisoCents?: number }; error?: undefined } | { ok: false; error: string; valores?: undefined } {
  const valores: { autoRecarga?: boolean; montoCents?: number; umbralCents?: number; avisoCents?: number } = {};
  if (input.autoRecarga !== undefined) {
    if (typeof input.autoRecarga !== "boolean") return { ok: false, error: "Valor inválido para la auto-recarga." };
    if (input.autoRecarga && !tieneTarjeta) return { ok: false, error: "Guarda una tarjeta antes de activar la recarga automática." };
    valores.autoRecarga = input.autoRecarga;
  }
  if (input.montoCents !== undefined) {
    const n = entero(input.montoCents);
    if (n === null || n < RECARGA_MIN_CENTS || n > RECARGA_MAX_CENTS) {
      return { ok: false, error: `La recarga automática debe ser de $${RECARGA_MIN_CENTS / 100} a $${(RECARGA_MAX_CENTS / 100).toLocaleString("es-MX")}.` };
    }
    valores.montoCents = n;
  }
  if (input.umbralCents !== undefined) {
    const n = entero(input.umbralCents);
    if (n === null || n < 0 || n > AUTO_RECARGA_UMBRAL_MAX) return { ok: false, error: "El saldo mínimo para recargar no es válido." };
    valores.umbralCents = n;
  }
  if (input.avisoSaldoBajoCents !== undefined) {
    const n = entero(input.avisoSaldoBajoCents);
    if (n === null || n < 0 || n > AUTO_RECARGA_UMBRAL_MAX) return { ok: false, error: "El aviso de saldo bajo no es válido." };
    valores.avisoCents = n;
  }
  // Una recarga menor que el umbral deja el saldo debajo y la tarjeta se
  // volvería a cobrar en cada vuelta: el monto tiene que llegar al umbral.
  const monto = valores.montoCents ?? actual.montoCents;
  const umbral = valores.umbralCents ?? actual.umbralCents;
  if ((valores.montoCents !== undefined || valores.umbralCents !== undefined) && monto < umbral) {
    return { ok: false, error: "La recarga automática debe ser al menos igual al saldo mínimo para recargar." };
  }
  return { ok: true, valores };
}

/** Guarda los ajustes del Dueño (auto-recarga y aviso). */
export async function guardarAjustesSaldoIa(rootId: string, input: AjustesSaldoIaInput): Promise<{ ok: boolean; error?: string }> {
  if (!(await saldoIaListo())) return { ok: false, error: "El Saldo IA todavía no está activado." };
  const w = await leerMonederoIa(rootId);
  if (!w) return { ok: false, error: "Monedero no encontrado." };
  const v = validarAjustesSaldoIa(input, Boolean(w.stripePaymentMethodId), {
    montoCents: w.autoRechargeAmountCents,
    umbralCents: w.autoRechargeThresholdCents,
  });
  if (!v.ok) return { ok: false, error: v.error };
  const x = v.valores;
  // Encenderla a mano rearma los fallos (el Dueño ya revisó su tarjeta).
  const rearmar = x.autoRecarga === true;
  await baseSaldoIa().$executeRaw`
    UPDATE "barber_ia_wallets"
       SET "autoRecharge" = COALESCE(${x.autoRecarga ?? null}::boolean, "autoRecharge"),
           "autoRechargeAmountCents" = COALESCE(${x.montoCents ?? null}::int, "autoRechargeAmountCents"),
           "autoRechargeThresholdCents" = COALESCE(${x.umbralCents ?? null}::int, "autoRechargeThresholdCents"),
           "lowBalanceCents" = COALESCE(${x.avisoCents ?? null}::int, "lowBalanceCents"),
           "autoRechargeFailures" = CASE WHEN ${rearmar} THEN 0 ELSE "autoRechargeFailures" END,
           "lowBalanceNotifiedAt" = CASE WHEN ${x.avisoCents ?? null}::int IS NOT NULL THEN NULL ELSE "lowBalanceNotifiedAt" END,
           "updatedAt" = now()
     WHERE "barbershopId" = ${rootId}`;
  return { ok: true };
}

/* ── Admin ──────────────────────────────────────────────────────────── */

export interface SpeiPendienteDTO {
  id: string;
  /** El saldo que se abona al confirmar. */
  amountCents: number;
  /** Lo que debió llegar: saldo + IVA 16 % (ws6-t5 · D2); en los avisos de antes, el monto pelado. */
  totalCents: number;
  referencia: string | null;
  createdAt: string;
}

export async function speiPendientes(rootId: string): Promise<SpeiPendienteDTO[]> {
  if (!rootId || !(await saldoIaListo())) return [];
  const rows = await baseSaldoIa().$queryRaw<Array<Record<string, unknown>>>`
    SELECT "id", "amountCents", "speiReference", "createdAt", "metadata" FROM "barber_ia_topups"
     WHERE "barbershopId" = ${rootId} AND "provider" = 'SPEI' AND "status" = 'PENDING'
     ORDER BY "createdAt"`;
  return rows.map((r) => ({
    id: String(r.id),
    amountCents: Number(r.amountCents) || 0,
    totalCents: totalACobrarDeRecarga(Number(r.amountCents) || 0, r.metadata),
    referencia: (r.speiReference as string | null) ?? null,
    createdAt: iso(r.createdAt) ?? "",
  }));
}

/** Saldo de varias raíces de una vez (lista de /admin/barberias). Vacío sin SQL. */
export async function saldosIaDe(rootIds: string[]): Promise<Map<string, { saldoCents: number; speiPendientes: number }>> {
  const out = new Map<string, { saldoCents: number; speiPendientes: number }>();
  const ids = rootIds.filter(Boolean);
  if (ids.length === 0 || !(await saldoIaListo())) return out;
  const db = baseSaldoIa();
  const w = await db.$queryRaw<Array<{ barbershopId: string; balanceCents: number }>>`
    SELECT "barbershopId", "balanceCents" FROM "barber_ia_wallets" WHERE "barbershopId" = ANY(${ids}::text[])`;
  const p = await db.$queryRaw<Array<{ barbershopId: string; n: number }>>`
    SELECT "barbershopId", COUNT(*)::int AS "n" FROM "barber_ia_topups"
     WHERE "barbershopId" = ANY(${ids}::text[]) AND "provider" = 'SPEI' AND "status" = 'PENDING'
     GROUP BY "barbershopId"`;
  for (const r of w) out.set(r.barbershopId, { saldoCents: Number(r.balanceCents) || 0, speiPendientes: 0 });
  for (const r of p) out.set(r.barbershopId, { saldoCents: out.get(r.barbershopId)?.saldoCents ?? 0, speiPendientes: Number(r.n) || 0 });
  return out;
}

/** Suspender o reactivar el monedero (el bot deja de gastar; agenda y FAQ siguen). */
export async function cambiarEstadoMonedero(rootId: string, status: "ACTIVE" | "SUSPENDED"): Promise<boolean> {
  if (!(await saldoIaListo())) return false;
  await baseSaldoIa().$executeRaw`
    INSERT INTO "barber_ia_wallets" ("barbershopId") VALUES (${rootId}) ON CONFLICT ("barbershopId") DO NOTHING`;
  const n = await baseSaldoIa().$executeRaw`
    UPDATE "barber_ia_wallets" SET "status" = ${status}, "updatedAt" = now() WHERE "barbershopId" = ${rootId}`;
  return Number(n) > 0;
}
