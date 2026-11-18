// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — SALDO IA, núcleo PURO (ws6-t8, 17-nov-2026).
//
// Sin Prisma, sin red y sin "server-only": la aritmética del dinero y las
// reglas de «¿puede gastar?» se prueban sin base de datos
// (src/lib/barber/__tests__/saldo-ia*.test.ts). saldo-ia.ts lo envuelve con
// la base.
//
// Dinero SIEMPRE en centavos MXN enteros, como el monedero del dental
// (src/lib/ai-billing/types.ts). La barbería nunca ve USD ni el fee.
// ═══════════════════════════════════════════════════════════════════════

/* ── Tarifa: COPIA de la del dental ─────────────────────────────────────
 *
 * Decisión de Rafael (17-nov-2026): «la tarifa es la del dental». Barber no
 * puede importar src/lib/ai-billing/* (no está en BARBER_GUARD_SHARED), así
 * que aquí van COPIADAS sus constantes, citando de dónde:
 *
 *   · Precios por modelo  → ANTHROPIC_MODEL_PRICES de
 *                           src/lib/ai-billing/pricing-core.ts (verificados
 *                           allí el 2026-09-12).
 *   · Modelo de respaldo  → FALLBACK_PRICE_MODEL = "claude-sonnet-4-6" (mismo
 *                           archivo): un modelo que no está en la tabla se
 *                           cobra como Sonnet 4.6, nunca a cero.
 *   · Tipo de cambio y fee → DEFAULT_USD_TO_MXN_RATE = 19.5 y
 *                           DEFAULT_FEE_PCT = 8 (mismo archivo; son los
 *                           @default de AiPricingConfig).
 *   · Fórmula             → usdMicrosToBilledCents (mismo archivo):
 *                           round(costUsd × fx × (1 + fee/100) × 100).
 *   · Nota de voz         → Whisper 0.006 USD/min (src/lib/integrations/
 *                           whisper-tarifa.ts y BARBER_BOT_WHISPER_USD_PER_MIN
 *                           de bot-core.ts), pasado a pesos con el MISMO fx y
 *                           fee. (El dental cobra la voz a su cupo de tokens,
 *                           no al monedero; aquí el ENCARGO pide que gaste
 *                           saldo.)
 *
 * El dental puede mover fx/fee desde /admin/ai-billing; esta copia no lo ve.
 * Si Rafael los cambia allá, se cambian aquí en un renglón (y la prueba
 * saldo-ia-tarifa.test.ts dice qué cifra esperar).
 */

export interface PrecioModeloIa {
  inputUsdPerMtok: number;
  outputUsdPerMtok: number;
  cacheWriteUsdPerMtok: number;
  cacheReadUsdPerMtok: number;
}

/** Copia de ANTHROPIC_MODEL_PRICES (src/lib/ai-billing/pricing-core.ts). */
export const PRECIOS_MODELO_IA: Readonly<Record<string, PrecioModeloIa>> = {
  "claude-haiku-4-5": { inputUsdPerMtok: 1, outputUsdPerMtok: 5, cacheWriteUsdPerMtok: 1.25, cacheReadUsdPerMtok: 0.1 },
  "claude-sonnet-4-6": { inputUsdPerMtok: 3, outputUsdPerMtok: 15, cacheWriteUsdPerMtok: 3.75, cacheReadUsdPerMtok: 0.3 },
  "claude-sonnet-5": { inputUsdPerMtok: 2, outputUsdPerMtok: 10, cacheWriteUsdPerMtok: 2.5, cacheReadUsdPerMtok: 0.2 },
  "claude-opus-5": { inputUsdPerMtok: 5, outputUsdPerMtok: 25, cacheWriteUsdPerMtok: 6.25, cacheReadUsdPerMtok: 0.5 },
  "claude-fable-5": { inputUsdPerMtok: 10, outputUsdPerMtok: 50, cacheWriteUsdPerMtok: 12.5, cacheReadUsdPerMtok: 1 },
  "claude-fable-5-1": { inputUsdPerMtok: 10, outputUsdPerMtok: 50, cacheWriteUsdPerMtok: 12.5, cacheReadUsdPerMtok: 0.25 },
};

/** Copia de FALLBACK_PRICE_MODEL (src/lib/ai-billing/pricing-core.ts). */
export const MODELO_DE_RESPALDO_IA = "claude-sonnet-4-6";
/** Copia de DEFAULT_USD_TO_MXN_RATE (src/lib/ai-billing/pricing-core.ts). */
export const USD_A_MXN_IA = 19.5;
/** Copia de DEFAULT_FEE_PCT (src/lib/ai-billing/pricing-core.ts). Va OCULTO en el cobro. */
export const FEE_PCT_IA = 8;
/** Whisper, USD por minuto de audio (src/lib/integrations/whisper-tarifa.ts). */
export const WHISPER_USD_POR_MINUTO = 0.006;

/** Copia de normalizeModelId (src/lib/ai-billing/pricing-core.ts): sin fecha, minúsculas. */
export function normalizarModeloIa(model: unknown): string {
  if (typeof model !== "string") return "";
  return model.trim().toLowerCase().replace(/[-@]\d{8}$/, "");
}

/** Precio con el que se cobra `model` (el de respaldo si no está en la tabla). */
export function precioModeloIa(model: unknown): { precio: PrecioModeloIa; conocido: boolean } {
  const id = normalizarModeloIa(model);
  if (Object.prototype.hasOwnProperty.call(PRECIOS_MODELO_IA, id)) return { precio: PRECIOS_MODELO_IA[id], conocido: true };
  return { precio: PRECIOS_MODELO_IA[MODELO_DE_RESPALDO_IA], conocido: false };
}

const nonNeg = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);

/** Copia de usdMicrosToBilledCents: micro-USD → centavos MXN con fx y fee. */
export function usdMicrosACentavos(usdMicros: number): number {
  const usd = nonNeg(usdMicros) / 1_000_000;
  const mxn = usd * USD_A_MXN_IA * (1 + FEE_PCT_IA / 100);
  return Math.max(0, Math.round(mxn * 100));
}

export interface TokensDeLlamada {
  model: string;
  entrada: number;
  salida: number;
  cacheLectura?: number;
  cacheEscritura?: number;
}

/** Costo real en micro-USD de una llamada (copia de computeCostUsdMicros). */
export function costoUsdMicros(t: TokensDeLlamada): number {
  const { precio } = precioModeloIa(t.model);
  const micros =
    nonNeg(t.entrada) * precio.inputUsdPerMtok +
    nonNeg(t.salida) * precio.outputUsdPerMtok +
    nonNeg(t.cacheLectura) * precio.cacheReadUsdPerMtok +
    nonNeg(t.cacheEscritura) * precio.cacheWriteUsdPerMtok;
  return Math.max(0, Math.round(micros));
}

/** Lo que se le cobra a la barbería por una respuesta del bot, en centavos. */
export function tarifaRespuestaCentavos(t: TokensDeLlamada): number {
  return usdMicrosACentavos(costoUsdMicros(t));
}

/** Lo mismo en pesos (lo que recibe `cobrarIaBarber.costoMxn`). */
export function tarifaRespuestaMxn(t: TokensDeLlamada): number {
  return tarifaRespuestaCentavos(t) / 100;
}

/** Lo que cuesta transcribir `segundos` de nota de voz, en centavos (mínimo 1). */
export function tarifaNotaVozCentavos(segundos: number): number {
  const s = Math.max(1, Math.ceil(nonNeg(segundos)));
  const usdMicros = Math.round((s / 60) * WHISPER_USD_POR_MINUTO * 1_000_000);
  return Math.max(1, usdMicrosACentavos(usdMicros));
}

export function tarifaNotaVozMxn(segundos: number): number {
  return tarifaNotaVozCentavos(segundos) / 100;
}

/* ── Pesos ↔ centavos ─────────────────────────────────────────────────── */

/**
 * Pesos (como los manda el motor del bot) → centavos enteros. Redondea como
 * el dental (Math.round). Basura, NaN, negativos o infinito → 0: un costo
 * raro nunca SUMA saldo ni cobra una barbaridad.
 */
export function mxnACentavos(mxn: unknown): number {
  if (typeof mxn !== "number" || !Number.isFinite(mxn) || mxn <= 0) return 0;
  return Math.round(mxn * 100);
}

export function centavosAMxn(cents: number): number {
  return Math.round(Number.isFinite(cents) ? cents : 0) / 100;
}

/* ── Constantes del monedero ──────────────────────────────────────────── */

/** Regalo de bienvenida: $5 MXN (decisión de Rafael, 17-nov-2026; no $50). Una sola vez por barbería raíz. */
export const REGALO_INICIAL_CENTS = 500;
/** Clave fija del regalo en la bitácora: con el índice único parcial, imposible de repetir. */
export const REGALO_REFERENCIA = "regalo-inicial";

/** Vida de una reserva que nadie soltó (copia de RESERVA_TTL_MS del dental). */
export const RESERVA_TTL_MS = 3 * 60 * 1000;

/** Recarga: mínimo y máximo por operación (centavos). Los de Stripe del dental (MIN/MAX_TOPUP_CENTS de src/lib/ai-billing/recharge.ts). */
export const RECARGA_MIN_CENTS = 5_000; // $50
export const RECARGA_MAX_CENTS = 2_000_000; // $20,000
/** Montos sugeridos en la pantalla (centavos). */
export const RECARGA_SUGERIDAS_CENTS = [10_000, 20_000, 50_000, 100_000] as const;

/** Auto-recarga: valores por omisión y límites (centavos). */
export const AUTO_RECARGA_MONTO_DEFAULT = 20_000;
export const AUTO_RECARGA_UMBRAL_DEFAULT = 5_000;
export const AUTO_RECARGA_UMBRAL_MAX = 500_000;
/** Tras tantos fallos seguidos con la tarjeta, la auto-recarga se apaga sola. */
export const AUTO_RECARGA_FALLOS_MAX = 3;
/** Entre dos intentos de auto-recarga de la misma barbería. */
export const AUTO_RECARGA_ESPERA_MS = 10 * 60 * 1000;

/** Tope por ajuste a mano del admin (valor absoluto): ±$50,000, el MAX_ADJUST_ABS_CENTS del dental (src/lib/ai-billing/topes.ts). */
export const AJUSTE_ADMIN_MAX_CENTS = 5_000_000;

/** Aviso de saldo bajo: por omisión $50; una vez por cada vez que cruza. */
export const AVISO_SALDO_BAJO_DEFAULT_CENTS = 5_000;

export type ConceptoIa = "bot_respuesta" | "bot_nota_voz";
export const CONCEPTOS_IA: readonly ConceptoIa[] = ["bot_respuesta", "bot_nota_voz"];
export function esConceptoIa(v: unknown): v is ConceptoIa {
  return typeof v === "string" && (CONCEPTOS_IA as readonly string[]).includes(v);
}

export const ETIQUETA_CONCEPTO: Record<string, string> = {
  bot_respuesta: "Respuesta del bot con IA",
  bot_nota_voz: "Nota de voz transcrita",
};

/** Referencia del cobro: texto corto y limpio (el índice único la usa). */
export function limpiarReferencia(v: unknown): string {
  if (typeof v !== "string") return "";
  return v.trim().slice(0, 200);
}

/* ── ¿Puede gastar? ───────────────────────────────────────────────────── */

export type EstadoMonedero = "ACTIVE" | "SUSPENDED";

export interface MonederoParaGastar {
  status: string;
  balanceCents: number;
}

export interface DecisionDeGasto {
  puede: boolean;
  disponibleTrasReservar: number;
}

/**
 * La regla de la reserva del dental (src/lib/ai-billing/reserva-core.ts,
 * decidirGasto) SIN el sobregiro de gracia: aquí el saldo NUNCA queda
 * negativo (ENCARGO, ws6-t8). Pasa si, quitando lo ya reservado por otras
 * llamadas en curso, todavía alcanza lo estimado.
 */
export function decidirGasto(w: MonederoParaGastar, reservadoCents: number, estimadoCents: number): DecisionDeGasto {
  const estimado = Math.max(1, Math.ceil(nonNeg(estimadoCents)));
  const despues = Math.floor(nonNeg(w.balanceCents)) - Math.floor(nonNeg(reservadoCents)) - estimado;
  if (w.status !== "ACTIVE") return { puede: false, disponibleTrasReservar: despues };
  return { puede: despues >= 0, disponibleTrasReservar: despues };
}

export type MotivoIa = "sin_saldo" | "apagada" | "tope_diario" | "sin_sql";

/**
 * Orden: apagada (el admin suspendió el monedero) → sin saldo → tope diario.
 * Sin saldo se dice antes que el tope porque es lo que el Dueño puede
 * arreglar (recargar).
 */
export function decidirDisponible(args: {
  monedero: MonederoParaGastar;
  reservadoCents: number;
  topeAlcanzado: boolean;
}): { ok: boolean; motivo?: MotivoIa } {
  if (args.monedero.status !== "ACTIVE") return { ok: false, motivo: "apagada" };
  if (!decidirGasto(args.monedero, args.reservadoCents, 1).puede) return { ok: false, motivo: "sin_saldo" };
  if (args.topeAlcanzado) return { ok: false, motivo: "tope_diario" };
  return { ok: true };
}

/**
 * Cuánto se cobra de verdad: lo que costó, pero nunca más de lo que hay (el
 * saldo no queda negativo). Lo que no alcanzó a cobrarse se apunta como
 * `noCobradoCents` para la Tesorería; con la reserva previa casi nunca pasa.
 */
export function repartirCobro(saldoCents: number, costoCents: number): {
  cobradoCents: number;
  noCobradoCents: number;
  saldoDespuesCents: number;
} {
  const saldo = Math.max(0, Math.floor(nonNeg(saldoCents)));
  const costo = Math.max(0, Math.floor(nonNeg(costoCents)));
  const cobrado = Math.min(saldo, costo);
  return { cobradoCents: cobrado, noCobradoCents: costo - cobrado, saldoDespuesCents: saldo - cobrado };
}

/** ¿Toca disparar la auto-recarga? */
export function tocaAutoRecarga(w: {
  autoRecharge: boolean;
  stripePaymentMethodId: string | null;
  balanceCents: number;
  autoRechargeThresholdCents: number;
  status: string;
  autoRechargeFailures?: number;
  autoRechargeLastAttemptAt?: Date | null;
}, ahora: Date = new Date()): boolean {
  if (!w.autoRecharge || !w.stripePaymentMethodId || w.status !== "ACTIVE") return false;
  if ((w.autoRechargeFailures ?? 0) >= AUTO_RECARGA_FALLOS_MAX) return false;
  if (w.balanceCents >= w.autoRechargeThresholdCents) return false;
  const ultimo = w.autoRechargeLastAttemptAt ? w.autoRechargeLastAttemptAt.getTime() : 0;
  return ahora.getTime() - ultimo >= AUTO_RECARGA_ESPERA_MS;
}

/** ¿Toca avisar saldo bajo? Una vez por cruce: se rearma cuando vuelve a subir. */
export function tocaAvisoSaldoBajo(w: {
  balanceCents: number;
  lowBalanceCents: number;
  lowBalanceNotifiedAt: Date | null;
}): boolean {
  if (w.lowBalanceCents <= 0) return false;
  return w.balanceCents < w.lowBalanceCents && !w.lowBalanceNotifiedAt;
}

/** Monto de recarga válido (centavos enteros dentro de los límites) o null. */
export function montoDeRecarga(raw: unknown): number | null {
  const n = typeof raw === "string" ? Number(raw) : raw;
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  const c = Math.round(n);
  if (c !== n) return null;
  if (c < RECARGA_MIN_CENTS || c > RECARGA_MAX_CENTS) return null;
  return c;
}
