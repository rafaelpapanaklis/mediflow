// Origen de anuncio de la barbería (ws6-t5) contra Postgres LOCAL: el INSERT
// del alta, la primera fila gana, la sucursal ve el de su matriz, y SIN la
// tabla el alta y la ficha siguen («Sin dato»).
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/origen-integration.test.ts
//
// Necesita sql/barber_origen.sql pegado en esa base local. Con
// ORIGEN_SIN_TABLA=1 se corre la contraprueba contra una base SIN ese SQL.
import { skip } from "./_base-local";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

const RUN = `orig${Date.now().toString(36)}`;
const SIN_TABLA = process.env.ORIGEN_SIN_TABLA === "1";
type Prisma = typeof import("@/lib/prisma").prisma;
let prisma: Prisma;
let lib: typeof import("@/lib/barber/origen-store");
const ids = { a: "", a2: "", vieja: "" };
const FBCLID = "IwAR0abcdefghijKLMNOP";

before(async () => {
  if (skip) return;
  prisma = (await import("@/lib/prisma")).prisma;
  lib = await import("@/lib/barber/origen-store");
  const shop = (slug: string, extra: Record<string, unknown> = {}) =>
    prisma.barbershop.create({
      data: { name: `Origen ${slug}`, slug: `${RUN}-${slug}`, plan: "BASICO", subscriptionStatus: "pending_payment", ...extra },
    });
  const a = await shop("a");
  const a2 = await shop("a2", { parentId: a.id, isMainBranch: false, branchName: "Norte" });
  const vieja = await shop("vieja");
  Object.assign(ids, { a: a.id, a2: a2.id, vieja: vieja.id });
});

after(async () => {
  if (skip) return;
  const sid = Object.values(ids).filter(Boolean);
  if (!SIN_TABLA) await prisma.$executeRaw`DELETE FROM "barber_origen" WHERE "barbershopId" = ANY(${sid}::text[])`;
  await prisma.barbershop.deleteMany({ where: { parentId: { in: sid } } });
  await prisma.barbershop.deleteMany({ where: { id: { in: sid } } });
  await prisma.$disconnect();
});

test("alta con anuncio: se guarda, la ficha dice Meta · campaña · anuncio (también desde la sucursal)", { skip: skip || SIN_TABLA }, async () => {
  lib.olvidarTablaOrigen();
  const ahora = Date.now();
  const cuerpo = { v: 1, at: ahora - 3 * 86400000, path: "/barberias/blog/x", utm_source: "facebook", utm_medium: "paid_social", utm_campaign: "Barber Nov", utm_content: "video-1", fbclid: FBCLID };
  const r = await lib.guardarOrigenDeAlta(prisma, ids.a, cuerpo, () => undefined, ahora);
  assert.deepEqual(r, { resultado: "guardado", fuente: "navegador" });

  // Un segundo intento no pisa la primera fila.
  const r2 = await lib.guardarOrigenDeAlta(prisma, ids.a, { v: 1, at: ahora, utm_source: "google", gclid: "Cj0KCQiA_abcdefghij" }, () => undefined, ahora);
  assert.equal(r2.resultado, "ya-habia");

  for (const id of [ids.a, ids.a2]) {
    const o = await lib.cargarOrigenAnuncioBarberia(prisma, id);
    assert.equal(o.etiqueta, "Meta · Barber Nov · video-1");
    assert.equal(o.detalle?.conFbclid, true);
    assert.equal(o.detalle?.conGclid, false);
    assert.equal(o.detalle?.landingPath, "/barberias/blog/x");
    assert.equal(o.detalle?.primeraVisita, new Date(cuerpo.at).toISOString());
    assert.equal(o.detalle?.fuente, "navegador");
  }
  const fila = await prisma.$queryRaw<Array<{ fbclid: string }>>`SELECT "fbclid" FROM "barber_origen" WHERE "barbershopId" = ${ids.a}`;
  assert.equal(fila[0]?.fbclid, FBCLID);
});

test("barbería de antes (sin fila): «Sin dato»", { skip: skip || SIN_TABLA }, async () => {
  const o = await lib.cargarOrigenAnuncioBarberia(prisma, ids.vieja);
  assert.equal(o.etiqueta, "Sin dato");
  assert.equal(o.canal, "sin-dato");
});

test("borrar la barbería se lleva su fila (ON DELETE CASCADE)", { skip: skip || SIN_TABLA }, async () => {
  const tmp = await prisma.barbershop.create({ data: { name: "Origen tmp", slug: `${RUN}-tmp`, plan: "BASICO" } });
  // Fila «ninguna» (todo null, firstSeenAt null en timestamptz) con el Prisma real.
  assert.deepEqual(await lib.guardarOrigenDeAlta(prisma, tmp.id, null, () => undefined), { resultado: "guardado", fuente: "ninguna" });
  assert.equal((await lib.cargarOrigenAnuncioBarberia(prisma, tmp.id)).etiqueta, "Orgánico");
  await prisma.barbershop.delete({ where: { id: tmp.id } });
  const n = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM "barber_origen" WHERE "barbershopId" = ${tmp.id}`;
  assert.equal(Number(n[0].n), 0);
});

test("contraprueba SIN sql/barber_origen.sql: el alta no lanza y la ficha dice «Sin dato»", { skip: skip || !SIN_TABLA }, async () => {
  lib.olvidarTablaOrigen();
  const r = await lib.guardarOrigenDeAlta(prisma, ids.a, { v: 1, at: Date.now(), utm_source: "facebook" }, () => undefined);
  assert.equal(r.resultado, "sin-tabla");
  assert.equal((await lib.cargarOrigenAnuncioBarberia(prisma, ids.a)).etiqueta, "Sin dato");
});
