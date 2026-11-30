// «Ver recibo» de una cita terminada en la Agenda (ws1-t11, arreglo 6 aprobado por Rafael el 24-nov-2026).
//
// Antes, «Ver recibo» buscaba SOLO la nota ligada a la cita (`invoices.appointmentId`). La nota que se cobra con
// «Cobrar hoy» desde el expediente no se liga a la cita, así que no la encontraba y abría otra vez «Cobrar hoy»
// proponiendo la nota de TODO el plan (QA de t12, «Ronda Denty», 09c: MF-0001 pagada y el botón sin recibo).
//
// El recibo de la visita, ahora, es lo que se cobró en ella:
//   · las notas PROPIAS de la visita, con todos sus pagos (también el anticipo de antes o el pago de días después):
//     la ligada a la cita y las del paciente sin cita creadas ese día (la de «Cobrar hoy» del expediente);
//   · la nota del plan con procedimientos marcados hechos EN ESTA cita (lo que se debe de ella cuenta, aunque hoy no
//     se haya abonado nada: si no, la visita saldría «pagada» con la resina de hoy sin cobrar);
//   · las notas del paciente que recibieron un pago ese día (el abono a la nota del plan), salvo las ligadas a
//     OTRA cita viva de ese mismo día (son el recibo de esa otra visita).
// De las que no son propias, solo cuentan los pagos de ese día. Las canceladas no cuentan nunca.
//
// Y su estado, que decide el botón grande del panel de la cita:
//   · «con_saldo»: alguna nota de la visita aún debe algo HOY (el «Debe» de la ficha: saldo menos lo que aún no se
//     debe de una nota de plan) → «Cobrar».
//   · «pagada»: no debe nada y se cobró algo (al menos un pago; una devolución el mismo día no lo borra) → el botón
//     grande es el siguiente paso («Marcar salida») y «Ver recibo» queda a un lado.
//   · «sin_cobro»: no se cobró nada → el recibo lo dice y ofrece «Cobrar».
//
// PURO: sin base ni React. Lo que lee la base está en `recibo-de-la-visita.server.ts`.

import { debeDeLaFicha } from "@/lib/dinero/debe-de-la-ficha";
import { METODO_REEMBOLSO } from "@/lib/dinero/reembolsos";

export interface PagoParaRecibo {
  id: string;
  amount: number;
  method: string;
  refundMethod?: string | null;
  paidAt: Date | string;
}

export interface NotaParaRecibo {
  id: string;
  invoiceNumber: string;
  appointmentId: string | null;
  status: string;
  total: number;
  paid: number;
  balance: number;
  createdAt: Date | string;
  /** La cita a la que está ligada la nota (si es otra cita): cuándo es y en qué estado está. */
  citaDeLaNota?: { startsAt: Date | string; status?: string | null } | null;
  payments: PagoParaRecibo[];
}

export type EstadoDelRecibo = "pagada" | "con_saldo" | "sin_cobro";

/** Una línea del recibo: un pago (o una devolución, en negativo) a una nota de la visita. */
export interface PagoDelRecibo {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  /** Con signo: una devolución resta. */
  monto: number;
  method: string;
  refundMethod: string | null;
  paidAt: string;
}

export interface NotaDelRecibo {
  id: string;
  invoiceNumber: string;
  status: string;
  total: number;
  /** Lo que esa nota aún debe HOY (0 si nada). */
  debe: number;
  /** Es la nota ligada a esta cita. */
  ligada: boolean;
  /** Es de esta visita (la ligada o creada ese día sin cita): cuentan todos sus pagos. */
  propia: boolean;
  /** Lo que se le pagó en esta visita (con signo). */
  pagadoEnLaVisita: number;
}

export interface ReciboDeLaVisita {
  /** El día de la visita (AAAA-MM-DD, zona de la clínica). */
  dia: string;
  estado: EstadoDelRecibo;
  /** Lo que se cobró en la visita (pagos menos devoluciones). */
  cobrado: number;
  /** Lo que las notas de la visita aún deben hoy. */
  debe: number;
  notas: NotaDelRecibo[];
  pagos: PagoDelRecibo[];
}

const CENTAVO = 0.005;
const redondo = (n: number) => Math.round(n * 100) / 100;
const instante = (d: Date | string) => new Date(d).getTime();
const enElDia = (d: Date | string, inicio: Date, fin: Date) => {
  const t = instante(d);
  return Number.isFinite(t) && t >= inicio.getTime() && t < fin.getTime();
};
const esCancelada = (status: string) => String(status).toUpperCase() === "CANCELLED";
/** Una cita cancelada o que no asistió no tiene «su» recibo: lo que se pagó ese día va a la visita que sí hubo. */
const citaViva = (status: string | null | undefined) => !["CANCELLED", "NO_SHOW"].includes(String(status ?? "").toUpperCase());

/** La nota es PROPIA de la visita: ligada a la cita, o sin cita y creada ese día. */
function esPropia(n: Pick<NotaParaRecibo, "appointmentId" | "createdAt">, citaId: string, inicio: Date, fin: Date): boolean {
  return n.appointmentId === citaId || (!n.appointmentId && enElDia(n.createdAt, inicio, fin));
}

/** El monto con signo de un pago: una devolución («refund») resta. */
export function montoConSigno(p: Pick<PagoParaRecibo, "amount" | "method">): number {
  const n = Number(p.amount) || 0;
  return p.method === METODO_REEMBOLSO ? -n : n;
}

/**
 * Qué notas son de la visita (ver la cabecera). `inicio`/`fin` = el día de la visita en la zona de la clínica.
 * `delPlanEnLaCita`: las notas de plan con filas marcadas hechas en esta cita.
 */
export function notasDeLaVisita<N extends NotaParaRecibo>(
  notas: N[],
  citaId: string,
  inicio: Date,
  fin: Date,
  delPlanEnLaCita: ReadonlySet<string> = new Set(),
): N[] {
  return notas.filter((n) => {
    if (esCancelada(n.status)) return false;
    if (esPropia(n, citaId, inicio, fin) || delPlanEnLaCita.has(n.id)) return true;
    const pagadaEseDia = n.payments.some((p) => enElDia(p.paidAt, inicio, fin));
    if (n.appointmentId) {
      // De otra cita: solo si se pagó ese día y esa otra cita NO es una visita viva del mismo día (sería su recibo).
      const otraVisitaEseDia = n.citaDeLaNota ? enElDia(n.citaDeLaNota.startsAt, inicio, fin) && citaViva(n.citaDeLaNota.status) : false;
      return pagadaEseDia && !otraVisitaEseDia;
    }
    return pagadaEseDia;
  });
}

/**
 * El recibo de la visita. `aunNoSeDebe`: por nota, lo que aún no se debe de su saldo (`loQueAunNoSeDebe`), para que
 * el abono de hoy a la nota del plan no deje la visita «con saldo» por lo que todavía no se hace.
 */
export function armarRecibo<N extends NotaParaRecibo>(args: {
  notas: N[];
  citaId: string;
  dia: string;
  inicio: Date;
  fin: Date;
  aunNoSeDebe?: Record<string, number>;
  /** Las notas de plan con filas marcadas hechas en esta cita. */
  delPlanEnLaCita?: ReadonlySet<string>;
}): ReciboDeLaVisita {
  const { citaId, dia, inicio, fin } = args;
  const aunNo = args.aunNoSeDebe ?? {};
  const deLaVisita = notasDeLaVisita(args.notas, citaId, inicio, fin, args.delPlanEnLaCita);
  const pagos: PagoDelRecibo[] = [];
  const notas: NotaDelRecibo[] = deLaVisita.map((n) => {
    const ligada = n.appointmentId === citaId;
    const propia = esPropia(n, citaId, inicio, fin);
    // De las propias, todos sus pagos (el anticipo de antes, o lo que se pagó días después, es de esta visita); de las
    // demás (la nota del plan, una de otra visita), solo los de ese día.
    const suyos = n.payments.filter((p) => propia || enElDia(p.paidAt, inicio, fin));
    for (const p of suyos) {
      pagos.push({
        id: p.id,
        invoiceId: n.id,
        invoiceNumber: n.invoiceNumber,
        monto: redondo(montoConSigno(p)),
        method: p.method,
        refundMethod: p.refundMethod ?? null,
        paidAt: new Date(p.paidAt).toISOString(),
      });
    }
    return {
      id: n.id,
      invoiceNumber: n.invoiceNumber,
      status: String(n.status),
      total: redondo(Number(n.total) || 0),
      debe: debeDeLaFicha(Number(n.balance) || 0, Number(aunNo[n.id]) || 0),
      ligada,
      propia,
      pagadoEnLaVisita: redondo(suyos.reduce((s, p) => s + montoConSigno(p), 0)),
    };
  });
  pagos.sort((a, b) => instante(a.paidAt) - instante(b.paidAt));
  // La ligada primero; luego por folio.
  notas.sort((a, b) => Number(b.ligada) - Number(a.ligada) || a.invoiceNumber.localeCompare(b.invoiceNumber, "es", { numeric: true }));
  const cobrado = redondo(pagos.reduce((s, p) => s + p.monto, 0));
  const debe = redondo(notas.reduce((s, n) => s + n.debe, 0));
  // «Se cobró algo» = al menos un pago (no el neto: una devolución de otra nota el mismo día no borra el cobro de hoy).
  const hayCobro = pagos.some((p) => p.monto > CENTAVO);
  const estado: EstadoDelRecibo = debe > CENTAVO ? "con_saldo" : hayCobro ? "pagada" : "sin_cobro";
  return { dia, estado, cobrado, debe, notas, pagos };
}

/** El día siguiente a un AAAA-MM-DD (para el fin del día de la visita). */
export function diaSiguiente(dia: string): string {
  const [a, m, d] = dia.split("-").map(Number);
  const x = new Date(Date.UTC(a, m - 1, d + 1, 12));
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, "0")}-${String(x.getUTCDate()).padStart(2, "0")}`;
}

/**
 * El botón grande del pie del panel de una cita terminada (COMPLETED o CHECKED_OUT):
 *   · «Salió»: siempre «Ver recibo» (el recibo dice si no se cobró nada y ofrece «Cobrar»);
 *   · «Completada» y la visita ya pagada: el siguiente paso de la cita («Marcar salida»), con «Ver recibo» al lado;
 *   · «Completada» sin pagar (o sin saberlo todavía): «Cobrar».
 */
export function botonDeCitaTerminada(estadoCita: "COMPLETED" | "CHECKED_OUT", recibo: EstadoDelRecibo | null): "ver_recibo" | "siguiente_paso" | "cobrar" {
  if (estadoCita === "CHECKED_OUT") return "ver_recibo";
  return recibo === "pagada" ? "siguiente_paso" : "cobrar";
}
