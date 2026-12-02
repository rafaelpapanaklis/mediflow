/**
 * TODO lo que le pagan a DaleControl, por línea — módulo PURO (sin prisma), para
 * la gráfica «Ingresos y altas» de la portada de /admin (ws6-t2, 1-dic-2026).
 *
 * Rafael: «que la gráfica de /admin tenga TODOS mis ingresos […] pero sí necesito
 * ver un conteo general, no solo de dental». Antes la gráfica sólo sumaba
 * subscription_invoices: el 30-nov no salieron ni Fénix Barbería (suscripción) ni
 * la recarga de Saldo IA de Barba Negra.
 *
 * LÍNEAS (cada una su color y su serie apilada):
 *  · Dental   = subscription_invoices `paid` (sin activaciones manuales), por
 *               `paidAt ?? createdAt` — lo mismo que la gráfica de antes.
 *  · Barber   = barber_subscription_payments `paid`, por `paid_at`.
 *  · Saldo IA = ai_topups `PAID` (dental) + barber_ia_topups `PAID` (barber), por
 *               `paidAt ?? createdAt`. Una sola serie; el desglose va en el tooltip.
 *
 * HUECO CONOCIDO (anterior a esta gráfica): un pago único de Stripe Checkout por
 * OXXO o SPEI (plan, diferencia de upgrade o módulo) activa la cuenta sin dejar
 * fila con importe en subscription_invoices, así que tampoco sale aquí.
 *
 * NO son ingresos de DaleControl (y no entran): payments, edu_payments,
 * realty_payments… — lo que los pacientes, alumnos o inquilinos les pagan a las
 * clínicas, institutos o inmobiliarias.
 *
 * BASE: LO COBRADO, con el IVA que se haya cobrado. Es la base que ya usaba la
 * gráfica dental (subscription_invoices.amount = `amount_paid` de Stripe o el
 * total de la SPEI). Quien carga las filas las convierte a esta base ANTES de
 * llegar aquí (ver `cobrosBarberParaPortada` en @/lib/barber/admin-ingresos):
 *  · barber_subscription_payments.amount_cents ya es el total cobrado;
 *  · barber_ia_topups.amountCents es SIN IVA → se usa metadata.totalCents;
 *  · ai_topups.amountCents es `amount_total` de Stripe (el dental no le suma IVA
 *    a las recargas): ya es lo cobrado.
 *
 * Todo se suma en CENTAVOS enteros (sin errores de coma flotante) y se devuelve en
 * pesos. Los tramos son los de la gráfica de antes: semana / mes / año EN CURSO
 * del calendario de Mérida (@/lib/admin/serie-negocio).
 *
 * FUENTE CAÍDA: si un origen no se pudo leer, su línea vale `null` (la pantalla
 * pinta «—» y lo dice en `avisos`), nunca $0. El total general suma sólo lo
 * medido y lo marca como incompleto.
 */
import { anioEnCurso, mesEnCurso, semanaEnCurso, type Rango } from "@/lib/admin/serie-negocio";
import { diaAdmin } from "@/lib/admin/zona-horaria";

export type LineaIngreso = "dental" | "barber" | "saldoIa";
/** Orden de apilado (de abajo arriba) y de la leyenda. Fijo: el color sigue a la línea. */
export const LINEAS_INGRESO: readonly LineaIngreso[] = ["dental", "barber", "saldoIa"];

/** De dónde sale cada cobro (una tabla cada una). */
export type FuenteIngreso = "dental" | "barber" | "iaDental" | "iaBarber";
export const FUENTES_INGRESO: readonly FuenteIngreso[] = ["dental", "barber", "iaDental", "iaBarber"];
export const LINEA_DE_FUENTE: Record<FuenteIngreso, LineaIngreso> = {
  dental: "dental",
  barber: "barber",
  iaDental: "saldoIa",
  iaBarber: "saldoIa",
};

export type LineaAlta = "dental" | "barber";
export const LINEAS_ALTA: readonly LineaAlta[] = ["dental", "barber"];

export const ETIQUETA_LINEA: Record<LineaIngreso, string> = {
  dental: "Dental",
  barber: "Barber",
  saldoIa: "Saldo IA",
};
export const ETIQUETA_ALTA: Record<LineaAlta, string> = { dental: "Clínicas", barber: "Barberías" };

/**
 * Colores por línea, validados (lightness, croma, daltonismo y contraste ≥ 3:1)
 * contra el fondo claro (#fff) y el oscuro de las tarjetas (#121020):
 *  · Dental: el morado de marca;
 *  · Barber: el café del panel de Barber (--caramel-600 de barber-theme.css, que
 *    no se carga en /admin; por eso va el valor);
 *  · Saldo IA: verde azulado (teal-600). El teal-500 (--teal) es demasiado claro
 *    sobre el fondo blanco.
 * Las altas usan el color de su línea: Clínicas = Dental, Barberías = Barber.
 */
export const COLOR_LINEA: Record<LineaIngreso, string> = {
  dental: "var(--brand)",
  barber: "#A2612F",
  saldoIa: "#0D9488",
};
export const COLOR_ALTA: Record<LineaAlta, string> = { dental: COLOR_LINEA.dental, barber: COLOR_LINEA.barber };

/** Un cobro ya en la base común: centavos de lo cobrado (IVA incluido si se cobró). */
export interface CobroLinea {
  fuente: FuenteIngreso;
  centavos: number;
  cuando: Date;
}

/** Un alta: una clínica dental o una barbería (matriz) nueva. */
export interface AltaLinea {
  linea: LineaAlta;
  cuando: Date;
}

/** Qué orígenes se pudieron leer. `false` = la consulta falló. */
export interface Medidas {
  fuentes: Record<FuenteIngreso, boolean>;
  altas: Record<LineaAlta, boolean>;
}

export interface PuntoLineas {
  /** "YYYY-MM-DD" o "YYYY-MM". */
  clave: string;
  label: string;
  /** El tramo aún no llega: la gráfica no lo pinta. */
  futuro: boolean;
  /** Pesos por línea; null = no se pudo leer (o tramo futuro, en la vista). */
  dental: number | null;
  barber: number | null;
  saldoIa: number | null;
  /** Desglose de Saldo IA para el tooltip. */
  iaDental: number | null;
  iaBarber: number | null;
  /** Suma de las líneas MEDIDAS. */
  total: number;
  altasDental: number | null;
  altasBarber: number | null;
}

export interface SerieLineas {
  puntos: PuntoLineas[];
  /** Total del rango por línea; null = no se pudo leer. */
  totales: Record<LineaIngreso, number | null>;
  /** Desglose del Saldo IA del rango. */
  saldoIaDesglose: { dental: number | null; barber: number | null };
  /** Total general del rango: todas las líneas medidas sumadas. */
  total: number;
  /** Líneas que NO se pudieron leer (el total general no las incluye). */
  faltan: LineaIngreso[];
  altas: Record<LineaAlta, number | null>;
}

/** Una línea cuenta como medida sólo si TODOS sus orígenes se leyeron: medio Saldo IA no se enseña como si fuera todo. */
export function lineaMedida(linea: LineaIngreso, medidas: Medidas): boolean {
  return FUENTES_INGRESO.every((f) => LINEA_DE_FUENTE[f] !== linea || medidas.fuentes[f]);
}

/** Pesos (Float de subscription_invoices) → centavos enteros. */
export function centavosDePesos(pesos: number | null | undefined): number {
  const n = Number(pesos);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

const pesos = (centavos: number) => centavos / 100;

interface Acumulado {
  porFuente: Record<FuenteIngreso, number>;
  altas: Record<LineaAlta, number>;
  tocado: boolean;
}

const vacio = (): Acumulado => ({
  porFuente: { dental: 0, barber: 0, iaDental: 0, iaBarber: 0 },
  altas: { dental: 0, barber: 0 },
  tocado: false,
});

/**
 * La serie del rango pedido, apilada por línea. Mismos tramos y mismo corte de
 * Mérida que `serieNegocio`: un pago a las 23:30 de Mérida cae en SU día, aunque
 * en UTC ya sea el siguiente.
 */
export function serieTodasLineas(
  cobros: CobroLinea[],
  altas: AltaLinea[],
  medidas: Medidas,
  ahora: Date,
  rango: Rango,
): SerieLineas {
  const porMeses = rango === "anio";
  const tramos = porMeses ? anioEnCurso(ahora) : rango === "semana" ? semanaEnCurso(ahora) : mesEnCurso(ahora);
  const claveDe = (d: Date) => (porMeses ? diaAdmin(d).slice(0, 7) : diaAdmin(d));
  const hoyClave = claveDe(ahora);

  const acc = new Map<string, Acumulado>(tramos.map((t) => [t.clave, vacio()]));
  for (const c of cobros) {
    if (!medidas.fuentes[c.fuente]) continue;
    const a = acc.get(claveDe(c.cuando));
    if (!a) continue;
    a.porFuente[c.fuente] += Math.round(c.centavos) || 0;
    a.tocado = true;
  }
  for (const al of altas) {
    if (!medidas.altas[al.linea]) continue;
    const a = acc.get(claveDe(al.cuando));
    if (!a) continue;
    a.altas[al.linea] += 1;
    a.tocado = true;
  }

  const medida: Record<LineaIngreso, boolean> = {
    dental: lineaMedida("dental", medidas),
    barber: lineaMedida("barber", medidas),
    saldoIa: lineaMedida("saldoIa", medidas),
  };
  const siMedida = (linea: LineaIngreso, centavos: number) => (medida[linea] ? pesos(centavos) : null);

  const tot = vacio();
  const puntos: PuntoLineas[] = tramos.map((t) => {
    const a = acc.get(t.clave)!;
    for (const f of FUENTES_INGRESO) tot.porFuente[f] += a.porFuente[f];
    for (const l of LINEAS_ALTA) tot.altas[l] += a.altas[l];
    const f = a.porFuente;
    const centavosLinea: Record<LineaIngreso, number> = {
      dental: f.dental,
      barber: f.barber,
      saldoIa: f.iaDental + f.iaBarber,
    };
    const totalCentavos = LINEAS_INGRESO.reduce((s, l) => s + (medida[l] ? centavosLinea[l] : 0), 0);
    return {
      clave: t.clave,
      label: t.label,
      // Un cobro o alta fechado por delante SÍ saca al tramo de «futuro» (igual que serieNegocio).
      futuro: t.clave > hoyClave && !a.tocado,
      dental: siMedida("dental", centavosLinea.dental),
      barber: siMedida("barber", centavosLinea.barber),
      saldoIa: siMedida("saldoIa", centavosLinea.saldoIa),
      iaDental: medidas.fuentes.iaDental ? pesos(f.iaDental) : null,
      iaBarber: medidas.fuentes.iaBarber ? pesos(f.iaBarber) : null,
      total: pesos(totalCentavos),
      altasDental: medidas.altas.dental ? a.altas.dental : null,
      altasBarber: medidas.altas.barber ? a.altas.barber : null,
    };
  });

  const tf = tot.porFuente;
  const totalesCentavos: Record<LineaIngreso, number> = {
    dental: tf.dental,
    barber: tf.barber,
    saldoIa: tf.iaDental + tf.iaBarber,
  };
  return {
    puntos,
    totales: {
      dental: siMedida("dental", totalesCentavos.dental),
      barber: siMedida("barber", totalesCentavos.barber),
      saldoIa: siMedida("saldoIa", totalesCentavos.saldoIa),
    },
    saldoIaDesglose: {
      dental: medidas.fuentes.iaDental ? pesos(tf.iaDental) : null,
      barber: medidas.fuentes.iaBarber ? pesos(tf.iaBarber) : null,
    },
    total: pesos(LINEAS_INGRESO.reduce((s, l) => s + (medida[l] ? totalesCentavos[l] : 0), 0)),
    faltan: LINEAS_INGRESO.filter((l) => !medida[l]),
    altas: {
      dental: medidas.altas.dental ? tot.altas.dental : null,
      barber: medidas.altas.barber ? tot.altas.barber : null,
    },
  };
}

/** Las tres series (semana, mes, año) de una vez, de LOS MISMOS cobros. */
export function seriesTodasLineas(
  cobros: CobroLinea[],
  altas: AltaLinea[],
  medidas: Medidas,
  ahora: Date,
): Record<Rango, SerieLineas> {
  return {
    semana: serieTodasLineas(cobros, altas, medidas, ahora, "semana"),
    mes: serieTodasLineas(cobros, altas, medidas, ahora, "mes"),
    anio: serieTodasLineas(cobros, altas, medidas, ahora, "anio"),
  };
}
