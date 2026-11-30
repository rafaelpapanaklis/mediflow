/**
 * ws1-t11 arreglos1 (m1 de t12) — GET /api/patients/[id]/lo-que-aun-no-se-debe en PARALELO.
 *
 * La cabecera de la ficha («Cobrar $X») espera esta ruta. Sus dos cadenas no dependen una de otra:
 *   (facturas por cobrar → loQueAunNoSeDebe)  y  (notas de plan pagadas → adelantosEnNotasDePlan).
 * Con d216dd028 iban en serie: la segunda consulta no salía hasta acabar la primera cadena entera.
 * Aquí cada consulta es una promesa que la prueba suelta a mano: las DOS consultas de facturas tienen que
 * salir antes de soltar ninguna, y la respuesta tiene que ser la de siempre.
 *
 * Run: npx tsx --tsconfig tsconfig.test.json --test src/app/api/patients/__tests__/lo-que-aun-no-se-debe-paralelo.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { NextRequest } from "next/server";

type Pendiente = { donde: string; soltar: (v: unknown) => void };
const pendientes: Pendiente[] = [];
const esperar = (donde: string) => new Promise((ok) => pendientes.push({ donde, soltar: ok }));
const soltar = (donde: string, valor: unknown) => {
  const i = pendientes.findIndex((p) => p.donde === donde);
  assert.ok(i >= 0, `no está esperando: ${donde} (esperan: ${pendientes.map((p) => p.donde).join(", ")})`);
  pendientes.splice(i, 1)[0].soltar(valor);
};
const hasta = async (cond: () => boolean, ms = 1000) => {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) return false; await new Promise((ok) => setTimeout(ok, 5)); }
  return true;
};

const dobles: Record<string, unknown> = {
  "server-only": {},
  "@/lib/auth-context": { getAuthContext: async () => ({ clinicId: "c1", userId: "u1", role: "ADMIN", permissionsOverride: [] }) },
  "@/lib/auth/require-permission": { denyIfMissingPermission: () => null },
  "@/lib/patient-visibility": { assertPatientVisible: async () => null },
  "@/lib/caja": { receivableInvoiceWhere: (clinicId: string) => ({ clinicId, status: { in: ["PENDING", "PARTIAL", "OVERDUE"] } }) },
  "@/lib/prisma": {
    prisma: {
      patient: { findFirst: async () => ({ id: "prueba-orto-pac-02" }) },
      invoice: {
        findMany: (args: { where: { paid?: unknown } }) => esperar(args.where.paid ? "notasDePlan" : "facturas"),
      },
    },
  },
  "@/lib/dinero/lo-que-se-debe.server": {
    loQueAunNoSeDebe: (_c: string, o: { ids: string[] }) => esperar(`loQueAunNoSeDebe:${o.ids.join(",")}`),
    adelantosEnNotasDePlan: (_c: string, ids: string[]) => esperar(`adelantos:${ids.join(",")}`),
  },
};
const Mod = Module as unknown as { _load: (req: string, ...r: unknown[]) => unknown };
const cargaOriginal = Mod._load;
Mod._load = function (req: string, ...r: unknown[]) {
  if (req in dobles) return dobles[req];
  return cargaOriginal.call(this, req, ...r);
};

test("las dos cadenas salen a la vez y la respuesta es la de siempre", async () => {
  const { GET } = await import("../[id]/lo-que-aun-no-se-debe/route");
  const respuesta = GET(new NextRequest("http://x/api/patients/prueba-orto-pac-02/lo-que-aun-no-se-debe"), { params: Promise.resolve({ id: "prueba-orto-pac-02" }) });

  // Antes de soltar NADA, ya esperan las dos consultas de facturas (en serie solo esperaría la primera).
  assert.ok(await hasta(() => pendientes.length === 2), `esperan: ${pendientes.map((p) => p.donde).join(", ")}`);
  assert.deepEqual(pendientes.map((p) => p.donde).sort(), ["facturas", "notasDePlan"]);

  // Cada cadena sigue en cuanto le llega lo suyo, sin esperar a la otra.
  soltar("notasDePlan", [{ id: "n1" }]);
  assert.ok(await hasta(() => pendientes.some((p) => p.donde === "adelantos:n1")));
  soltar("facturas", [{ id: "prueba-orto-inv-02" }]);
  assert.ok(await hasta(() => pendientes.some((p) => p.donde === "loQueAunNoSeDebe:prueba-orto-inv-02")));
  assert.equal(pendientes.length, 2, "las dos segundas consultas, también a la vez");

  soltar("adelantos:n1", { sinCuotas: 300, conCuotas: 0 });
  soltar("loQueAunNoSeDebe:prueba-orto-inv-02", { total: 20000, porHacer: 0, porVencer: 20000, porVencerCuotas: 0, porFactura: { "prueba-orto-inv-02": 20000 } });
  const r = await respuesta;
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), {
    total: 20000, porHacer: 0, porVencer: 20000, porVencerCuotas: 0,
    porFactura: { "prueba-orto-inv-02": 20000 }, adelanto: 300, adelantoCuotas: 0,
  });
});
