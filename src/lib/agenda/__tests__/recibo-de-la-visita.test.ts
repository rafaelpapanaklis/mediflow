/**
 * «Ver recibo» de una cita terminada en la Agenda (ws1-t11, arreglo 6 aprobado por Rafael el 24-nov-2026). La regla
 * pura (`recibo-de-la-visita.ts`). El caso de t12 («Ronda Denty», 08d/09c): MF-0001 «Consulta general» $400 se cobró
 * con «Cobrar hoy» desde el expediente (sin ligarse a la cita), y «Ver recibo» abría «Cobrar hoy» con la nota de TODO
 * el plan ($10,900).
 *
 * Run: npm run test:recibo-de-la-visita
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  armarRecibo,
  botonDeCitaTerminada,
  diaSiguiente,
  montoConSigno,
  notasDeLaVisita,
  type NotaParaRecibo,
} from "../recibo-de-la-visita";

// 24-nov-2026 en CDMX (UTC−6): [06:00Z del 24, 06:00Z del 25).
const INICIO = new Date("2026-11-24T06:00:00Z");
const FIN = new Date("2026-11-25T06:00:00Z");
const CITA = "cmwvebrku000ab468mrypgfx5";
const recibo = (notas: NotaParaRecibo[], aunNoSeDebe?: Record<string, number>, delPlanEnLaCita?: Set<string>) =>
  armarRecibo({ notas, citaId: CITA, dia: "2026-11-24", inicio: INICIO, fin: FIN, aunNoSeDebe, delPlanEnLaCita });

const nota = (p: Partial<NotaParaRecibo> & { id: string }): NotaParaRecibo => ({
  invoiceNumber: p.id.toUpperCase(),
  appointmentId: null,
  status: "PENDING",
  total: 0,
  paid: 0,
  balance: 0,
  createdAt: "2026-11-24T18:00:00Z",
  payments: [],
  ...p,
});

test("el caso de t12: MF-0001 cobrada con «Cobrar hoy» del expediente (sin cita) es el recibo de la visita", () => {
  const r = recibo([
    nota({
      id: "mf-0001", invoiceNumber: "MF-0001", status: "PAID", total: 400, paid: 400, balance: 0, createdAt: "2026-11-25T00:52:00Z",
      payments: [{ id: "pay1", amount: 400, method: "cash", paidAt: "2026-11-25T00:53:00Z" }],
    }),
  ]);
  assert.equal(r.estado, "pagada");
  assert.equal(r.cobrado, 400);
  assert.equal(r.debe, 0);
  assert.deepEqual(r.notas.map((n) => [n.invoiceNumber, n.ligada, n.pagadoEnLaVisita, n.debe]), [["MF-0001", false, 400, 0]]);
  assert.deepEqual(r.pagos.map((p) => [p.invoiceNumber, p.monto, p.method]), [["MF-0001", 400, "cash"]]);
  assert.equal(botonDeCitaTerminada("CHECKED_OUT", r.estado), "ver_recibo");
  assert.equal(botonDeCitaTerminada("COMPLETED", r.estado), "siguiente_paso", "ya pagada: el botón grande no es «Cobrar»");
});

test("nada cobrado: «sin_cobro» (el recibo lo dice y ofrece «Cobrar»)", () => {
  const r = recibo([]);
  assert.equal(r.estado, "sin_cobro");
  assert.equal(r.cobrado, 0);
  assert.deepEqual(r.notas, []);
  assert.equal(botonDeCitaTerminada("COMPLETED", r.estado), "cobrar");
  assert.equal(botonDeCitaTerminada("CHECKED_OUT", r.estado), "ver_recibo");
  assert.equal(botonDeCitaTerminada("COMPLETED", null), "cobrar", "sin saberlo todavía: como antes");
});

test("la nota ligada a la cita: con TODOS sus pagos (el anticipo de días antes también es de esta visita)", () => {
  const r = recibo([
    nota({
      id: "ligada", appointmentId: CITA, status: "PAID", total: 1000, paid: 1000, balance: 0, createdAt: "2026-11-20T15:00:00Z",
      payments: [
        { id: "a", amount: 300, method: "anticipo", paidAt: "2026-11-20T15:00:00Z" },
        { id: "b", amount: 700, method: "debit", paidAt: "2026-11-24T19:00:00Z" },
      ],
    }),
  ]);
  assert.equal(r.cobrado, 1000);
  assert.deepEqual(r.pagos.map((p) => p.id), ["a", "b"], "en orden de pago");
  assert.equal(r.notas[0].ligada, true);
});

test("el abono de hoy a la nota del plan (de otro día): cuenta el pago de hoy, y lo que aún no se hace no deja la visita con saldo", () => {
  const plan = nota({
    id: "plan", invoiceNumber: "MF-0002", status: "PARTIAL", total: 10900, paid: 2000, balance: 8900, createdAt: "2026-11-01T15:00:00Z",
    payments: [
      { id: "viejo", amount: 1000, method: "cash", paidAt: "2026-11-01T15:00:00Z" },
      { id: "hoy", amount: 1000, method: "transfer", paidAt: "2026-11-24T19:30:00Z" },
    ],
  });
  const r = recibo([plan], { plan: 8900 });
  assert.equal(r.estado, "pagada");
  assert.deepEqual(r.pagos.map((p) => p.id), ["hoy"], "de una nota que no es la de la cita, solo lo pagado ese día");
  assert.equal(r.cobrado, 1000);
  // Sin «lo que aún no se debe» (no se pudo leer): lo conservador, debe.
  assert.equal(recibo([plan]).estado, "con_saldo");
});

test("con saldo: el botón grande sigue siendo «Cobrar»", () => {
  const r = recibo([
    nota({
      id: "parcial", status: "PARTIAL", total: 1500, paid: 500, balance: 1000,
      payments: [{ id: "p", amount: 500, method: "cash", paidAt: "2026-11-24T19:00:00Z" }],
    }),
  ]);
  assert.equal(r.estado, "con_saldo");
  assert.equal(r.debe, 1000);
  assert.equal(r.cobrado, 500);
  assert.equal(botonDeCitaTerminada("COMPLETED", r.estado), "cobrar");
  // El borrador de la consulta también se debe (la regla del «Debe» de la ficha).
  assert.equal(recibo([nota({ id: "borrador", status: "DRAFT", total: 700, balance: 700 })]).estado, "con_saldo");
});

test("qué notas NO son de la visita", () => {
  const notas = notasDeLaVisita(
    [
      nota({ id: "cancelada", status: "CANCELLED", total: 400, paid: 400, payments: [{ id: "x", amount: 400, method: "cash", paidAt: "2026-11-24T19:00:00Z" }] }),
      nota({ id: "ayer", createdAt: "2026-11-23T19:00:00Z", payments: [{ id: "y", amount: 100, method: "cash", paidAt: "2026-11-23T19:00:00Z" }] }),
      // Ligada a OTRA cita (viva) del mismo día: es el recibo de esa otra visita.
      nota({ id: "otra-hoy", appointmentId: "otra", citaDeLaNota: { startsAt: "2026-11-24T16:00:00Z", status: "CHECKED_OUT" }, payments: [{ id: "z", amount: 100, method: "cash", paidAt: "2026-11-24T16:30:00Z" }] }),
      // Ligada a una cita del mismo día que se CANCELÓ (se atendió en esta): su pago de hoy es de esta visita.
      nota({ id: "cancelada-hoy", appointmentId: "otra2", citaDeLaNota: { startsAt: "2026-11-24T16:00:00Z", status: "CANCELLED" }, payments: [{ id: "v", amount: 300, method: "cash", paidAt: "2026-11-24T16:05:00Z" }] }),
      // Ligada a una cita de otro día pero pagada hoy: el dinero entró en esta visita.
      nota({ id: "otra-dia", appointmentId: "vieja", citaDeLaNota: { startsAt: "2026-11-10T16:00:00Z" }, payments: [{ id: "w", amount: 250, method: "cash", paidAt: "2026-11-24T19:10:00Z" }] }),
      // De otra cita, sin pagos hoy.
      nota({ id: "otra-sin-pago", appointmentId: "vieja2", citaDeLaNota: { startsAt: "2026-11-10T16:00:00Z" }, createdAt: "2026-11-24T19:00:00Z" }),
      // Sin cita, creada hoy (aunque no se haya pagado).
      nota({ id: "hoy-sin-pago", createdAt: "2026-11-24T23:59:00Z", total: 400, balance: 400 }),
      // Justo en el borde: el día termina a las 06:00Z del 25.
      nota({ id: "manana", createdAt: "2026-11-25T06:00:00Z" }),
    ],
    CITA,
    INICIO,
    FIN,
  );
  assert.deepEqual(notas.map((n) => n.id), ["cancelada-hoy", "otra-dia", "hoy-sin-pago"]);
});

test("una devolución resta de lo cobrado", () => {
  assert.equal(montoConSigno({ amount: 200, method: "refund" }), -200);
  assert.equal(montoConSigno({ amount: 200, method: "cash" }), 200);
  const r = recibo([
    nota({
      id: "con-devolucion", status: "PAID", total: 300, paid: 300, balance: 0,
      payments: [
        { id: "p", amount: 500, method: "cash", paidAt: "2026-11-24T19:00:00Z" },
        { id: "d", amount: 200, method: "refund", refundMethod: "cash", paidAt: "2026-11-24T19:05:00Z" },
      ],
    }),
  ]);
  assert.equal(r.cobrado, 300);
  assert.deepEqual(r.pagos.map((p) => p.monto), [500, -200]);
});

test("la ligada va primero; las demás por folio", () => {
  const r = recibo([
    nota({ id: "b", invoiceNumber: "MF-0010", total: 1, paid: 1, payments: [{ id: "1", amount: 1, method: "cash", paidAt: "2026-11-24T19:00:00Z" }] }),
    nota({ id: "a", invoiceNumber: "MF-0009", total: 1, paid: 1, payments: [{ id: "2", amount: 1, method: "cash", paidAt: "2026-11-24T19:00:00Z" }] }),
    nota({ id: "c", invoiceNumber: "MF-0011", appointmentId: CITA, total: 1, paid: 1, payments: [{ id: "3", amount: 1, method: "cash", paidAt: "2026-11-24T19:00:00Z" }] }),
  ]);
  assert.deepEqual(r.notas.map((n) => n.invoiceNumber), ["MF-0011", "MF-0009", "MF-0010"]);
});

test("el día siguiente (fin del día de la visita), con cambio de mes y de año", () => {
  assert.equal(diaSiguiente("2026-11-24"), "2026-11-25");
  assert.equal(diaSiguiente("2026-11-30"), "2026-12-01");
  assert.equal(diaSiguiente("2026-12-31"), "2027-01-01");
});

test("revisión 1: la nota del plan con lo hecho EN ESTA cita cuenta aunque hoy no se abonara nada (no sale «pagada» con la resina sin cobrar)", () => {
  const consulta = nota({
    id: "consulta", invoiceNumber: "MF-0005", status: "PAID", total: 500, paid: 500, balance: 0,
    payments: [{ id: "c", amount: 500, method: "cash", paidAt: "2026-11-24T19:00:00Z" }],
  });
  // La nota del plan es de otro día y hoy no recibió pagos; la resina del 14 ($1,500) se marcó hecha en esta cita.
  const plan = nota({ id: "plan", invoiceNumber: "MF-0002", status: "PENDING", total: 10900, paid: 0, balance: 10900, createdAt: "2026-11-01T15:00:00Z" });
  const sinElPlan = recibo([consulta, plan], { plan: 9400 });
  assert.equal(sinElPlan.estado, "pagada", "sin saber que la resina se hizo aquí, la nota del plan no es de la visita");
  const r = recibo([consulta, plan], { plan: 9400 }, new Set(["plan"]));
  assert.equal(r.estado, "con_saldo");
  assert.equal(r.debe, 1500);
  assert.deepEqual(r.notas.map((n) => [n.invoiceNumber, n.debe, n.propia]), [["MF-0002", 1500, false], ["MF-0005", 0, true]]);
  assert.equal(botonDeCitaTerminada("COMPLETED", r.estado), "cobrar");
});

test("revisión 2: la nota de la visita (sin cita, creada ese día) pagada DÍAS DESPUÉS: está pagada, no «no se cobró nada»", () => {
  const r = recibo([
    nota({
      id: "mf10", invoiceNumber: "MF-0010", status: "PAID", total: 400, paid: 400, balance: 0, createdAt: "2026-11-24T19:00:00Z",
      payments: [{ id: "link", amount: 400, method: "mercadopago", paidAt: "2026-11-25T15:00:00Z" }],
    }),
  ]);
  assert.equal(r.estado, "pagada");
  assert.equal(r.cobrado, 400);
  assert.deepEqual(r.pagos.map((p) => p.paidAt), ["2026-11-25T15:00:00.000Z"]);
});

test("revisión 8: una devolución de OTRA nota el mismo día no vuelve «sin cobro» una visita pagada", () => {
  const r = recibo([
    nota({ id: "hoy", status: "PAID", total: 800, paid: 800, balance: 0, payments: [{ id: "p", amount: 800, method: "cash", paidAt: "2026-11-24T19:00:00Z" }] }),
    nota({
      id: "vieja", status: "PARTIAL", total: 2000, paid: 0, balance: 0, createdAt: "2026-10-01T15:00:00Z",
      payments: [{ id: "d", amount: 1000, method: "refund", refundMethod: "cash", paidAt: "2026-11-24T19:30:00Z" }],
    }),
  ]);
  assert.equal(r.cobrado, -200);
  assert.equal(r.estado, "pagada");
});
