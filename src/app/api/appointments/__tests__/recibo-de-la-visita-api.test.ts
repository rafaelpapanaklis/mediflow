/**
 * GET /api/appointments/[id]/recibo (ws1-t11, arreglo 6): la ruta REAL con dobles por `Module._load` (sesión,
 * Prisma en memoria que exige el `clinicId` en cada consulta, visibilidad, zona, «lo que aún no se debe»). ⛔ Nunca
 * toca una base de verdad.
 *
 *  · el caso de t12: MF-0001 cobrada con «Cobrar hoy» del expediente (sin cita) → «pagada», con su pago;
 *  · las notas de OTRA clínica no salen nunca (el `clinicId` es el de la sesión, no el del cliente);
 *  · sin `billing.view` → 403; cita de otra clínica → 404; paciente que no puede ver → lo que diga la visibilidad;
 *  · nada cobrado → «sin_cobro».
 *
 * Run: npm run test:recibo-de-la-visita
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { NextRequest, NextResponse } from "next/server";
import { hasPermission } from "@/lib/auth/permissions";

const CITA = "cmwvebrku000ab468mrypgfx5";
const PACIENTE = "cmwtkztb20001vv9uewml2gop";

type Nota = { id: string; clinicId: string; patientId: string; appointmentId: string | null; invoiceNumber: string; status: string; total: number; paid: number; balance: number; createdAt: Date; payments: Array<{ id: string; amount: number; method: string; paidAt: Date }> };
const ctx: Record<string, any> = {};
const citas: Array<{ id: string; clinicId: string; patientId: string; startsAt: Date }> = [];
const notas: Nota[] = [];
const consultas: any[] = [];
let ocultar = false;
/** Las notas de plan con filas hechas en la cita (lo que contesta el SELECT de `treatment_plan_items`). */
let notasDelPlanEnLaCita: string[] = [];

/** Lo que entiende el doble del `where` de la ruta (y nada más: lo demás lanza). */
function cumple(n: Nota, w: any): boolean {
  if (typeof w?.clinicId !== "string" || !w.clinicId) throw new Error("consulta de notas SIN clinicId");
  if (n.clinicId !== w.clinicId) return false;
  if (w.status?.not && n.status === w.status.not) return false;
  const en = (d: Date, r: any) => d >= r.gte && d < r.lt;
  return (w.OR as any[]).some((o) => {
    if (o.appointmentId) return n.appointmentId === o.appointmentId;
    if (o.id?.in) return o.id.in.includes(n.id);
    if (o.patientId !== n.patientId) return false;
    if (o.createdAt) return en(n.createdAt, o.createdAt);
    if (o.payments?.some?.paidAt) return n.payments.some((p) => en(p.paidAt, o.payments.some.paidAt));
    throw new Error(`OR no soportado: ${JSON.stringify(o)}`);
  });
}

const prisma = {
  $queryRaw: async (strings: TemplateStringsArray, ...v: unknown[]) => {
    const sql = strings.join("?");
    consultas.push({ modelo: "sql", sql, v });
    if (!/"treatment_plan_items"/.test(sql) || !/"clinicId" = \?/.test(sql)) throw new Error(`SQL no esperado: ${sql}`);
    return v[0] === "c1" && v[1] === CITA ? notasDelPlanEnLaCita.map((invoiceId) => ({ invoiceId })) : [];
  },
  appointment: {
    findFirst: async (a: any) => {
      consultas.push({ modelo: "appointment", where: a.where });
      if (!a.where?.clinicId) throw new Error("cita SIN clinicId");
      return citas.find((c) => c.id === a.where.id && c.clinicId === a.where.clinicId) ?? null;
    },
  },
  invoice: {
    findMany: async (a: any) => {
      consultas.push({ modelo: "invoice", where: a.where });
      return notas.filter((n) => cumple(n, a.where)).map((n) => ({ ...n, patient: {}, appointment: null }));
    },
  },
};

const dobles: Record<string, unknown> = {
  "server-only": {},
  "@/lib/prisma": { prisma },
  "@/lib/auth-context": { getAuthContext: async () => (ctx.clinicId ? { ...ctx } : null) },
  "@/lib/patient-visibility": {
    assertPatientVisible: async () => (ocultar ? NextResponse.json({ error: "not_found" }, { status: 404 }) : null),
  },
  "@/lib/movimientos-paciente/zona": { zonaDeClinica: async () => "America/Mexico_City" },
  "@/lib/dinero/lo-que-se-debe.server": { loQueAunNoSeDebe: async () => ({ porFactura: { plan: 9400 }, total: 9400 }) },
  "@/lib/treatments/items-db": { tablaDeFilasExiste: async () => true },
};
const Mod = Module as unknown as { _load: (req: string, ...r: unknown[]) => unknown };
const cargaOriginal = Mod._load;
Mod._load = function (req: string, ...r: unknown[]) {
  return req in dobles ? dobles[req] : cargaOriginal.call(this, req, ...r);
};

async function pedir(id = CITA) {
  const { GET } = await import("@/app/api/appointments/[id]/recibo/route");
  const res = await GET(new NextRequest(`http://x/api/appointments/${id}/recibo`), { params: Promise.resolve({ id }) });
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  Object.assign(ctx, { clinicId: "c1", userId: "u1", role: "ADMIN", permissionsOverride: [] });
  citas.length = 0;
  notas.length = 0;
  consultas.length = 0;
  ocultar = false;
  notasDelPlanEnLaCita = [];
  // 24-nov 18:45 en CDMX.
  citas.push({ id: CITA, clinicId: "c1", patientId: PACIENTE, startsAt: new Date("2026-11-25T00:45:00Z") });
});

test("el caso de t12: MF-0001 (sin cita, de ese día) es el recibo; «pagada»; la nota de otra clínica no sale", async () => {
  notas.push(
    { id: "mf1", clinicId: "c1", patientId: PACIENTE, appointmentId: null, invoiceNumber: "MF-0001", status: "PAID", total: 400, paid: 400, balance: 0, createdAt: new Date("2026-11-25T00:52:00Z"), payments: [{ id: "p1", amount: 400, method: "cash", paidAt: new Date("2026-11-25T00:53:00Z") }] },
    // Mismo paciente (id) en OTRA clínica, mismo día: nunca.
    { id: "ajena", clinicId: "c2", patientId: PACIENTE, appointmentId: null, invoiceNumber: "MF-0001", status: "PAID", total: 999, paid: 999, balance: 0, createdAt: new Date("2026-11-25T00:52:00Z"), payments: [{ id: "p2", amount: 999, method: "cash", paidAt: new Date("2026-11-25T00:53:00Z") }] },
    // Del día anterior en CDMX (23-nov 23:59).
    { id: "ayer", clinicId: "c1", patientId: PACIENTE, appointmentId: null, invoiceNumber: "MF-0000", status: "PAID", total: 100, paid: 100, balance: 0, createdAt: new Date("2026-11-24T05:59:00Z"), payments: [{ id: "p3", amount: 100, method: "cash", paidAt: new Date("2026-11-24T05:59:00Z") }] },
  );
  const r = await pedir();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.estado, "pagada");
  assert.equal(r.body.dia, "2026-11-24");
  assert.equal(r.body.cobrado, 400);
  assert.deepEqual(r.body.notas.map((n: any) => n.invoiceNumber), ["MF-0001"]);
  assert.deepEqual(r.body.facturas.map((f: any) => f.id), ["mf1"], "la nota completa, para abrirla sin otra vuelta");
  assert.ok(consultas.filter((c) => c.where).every((c) => c.where.clinicId === "c1"), "toda consulta con el clinicId de la sesión");
  assert.ok(consultas.filter((c) => c.modelo === "sql").every((c) => c.v[0] === "c1"), "y el SQL de las filas del plan también");
  // El día de la visita, en la zona de la clínica: [24-nov 00:00, 25-nov 00:00) CDMX.
  const w = consultas.find((c) => c.modelo === "invoice").where;
  assert.equal(w.OR[1].createdAt.gte.toISOString(), "2026-11-24T06:00:00.000Z");
  assert.equal(w.OR[1].createdAt.lt.toISOString(), "2026-11-25T06:00:00.000Z");
});

test("nada cobrado → «sin_cobro»", async () => {
  const r = await pedir();
  assert.equal(r.status, 200);
  assert.equal(r.body.estado, "sin_cobro");
  assert.deepEqual(r.body.notas, []);
});

test("sin sesión 401; sin billing.view 403; id raro 400; cita de otra clínica 404; paciente oculto, lo que diga la visibilidad", async () => {
  ctx.clinicId = "";
  assert.equal((await pedir()).status, 401);
  Object.assign(ctx, { clinicId: "c1", role: "DOCTOR", permissionsOverride: ["agenda.view"] });
  assert.equal(hasPermission({ role: "DOCTOR", permissionsOverride: ["agenda.view"] } as any, "billing.view"), false);
  assert.equal((await pedir()).status, 403);
  Object.assign(ctx, { role: "ADMIN", permissionsOverride: [] });
  assert.equal((await pedir("no válido ' or 1=1")).status, 400);
  ctx.clinicId = "c2";
  assert.equal((await pedir()).status, 404, "la cita es de c1");
  assert.equal(consultas.filter((c) => c.modelo === "invoice").length, 0, "no se leyó ninguna nota");
  ctx.clinicId = "c1";
  ocultar = true;
  assert.equal((await pedir()).status, 404);
});

test("la nota del plan con la resina hecha en esta cita (de otro día, sin abono hoy) entra al recibo y deja la visita «con saldo»", async () => {
  notasDelPlanEnLaCita = ["plan"];
  notas.push(
    { id: "mf1", clinicId: "c1", patientId: PACIENTE, appointmentId: null, invoiceNumber: "MF-0001", status: "PAID", total: 400, paid: 400, balance: 0, createdAt: new Date("2026-11-25T00:52:00Z"), payments: [{ id: "p1", amount: 400, method: "cash", paidAt: new Date("2026-11-25T00:53:00Z") }] },
    { id: "plan", clinicId: "c1", patientId: PACIENTE, appointmentId: null, invoiceNumber: "MF-0002", status: "PENDING", total: 10900, paid: 0, balance: 10900, createdAt: new Date("2026-11-01T15:00:00Z"), payments: [] },
  );
  const r = await pedir();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.estado, "con_saldo");
  assert.equal(r.body.debe, 1500);
  assert.deepEqual(r.body.notas.map((n: any) => n.invoiceNumber), ["MF-0001", "MF-0002"]);
});
