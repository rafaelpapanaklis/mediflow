// ═══════════════════════════════════════════════════════════════════════
// «Mi cuenta» SIN el SQL de la contraseña (ws6-t2): nada truena y todo sigue
// como hoy (entrar con código). Solo corre contra una base LOCAL a la que NO
// se le pegó sql/barber_portal_contrasena.sql; con las columnas puestas se
// salta (lo cubre portal-contrasena-integration.test.ts).
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… (base sin ese SQL) \
//     npx tsx --test src/lib/barber/__tests__/portal-contrasena-sin-sql-integration.test.ts
// ═══════════════════════════════════════════════════════════════════════
import { frasco } from "./_portal-contrasena-arnes";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { BASE_LOCAL, borrarTodo, crearCliente, crearTienda, prisma, skip as skipBase, telefono, type Tienda } from "./_wa-arnes";
import { BARBER_PORTAL_COOKIE, getPortalSession, packPortalSession } from "../client-portal";
import { olvidarSondaPortalPassword, portalPasswordReady } from "../portal-password";
import { POST as loginPOST } from "@/app/api/barber/portal/[slug]/login/route";
import { POST as registroPOST } from "@/app/api/barber/portal/[slug]/registro/route";
import { POST as ligaPOST } from "@/app/api/barber/portal/[slug]/liga/route";
import { GET as dataGET } from "@/app/api/barber/portal/[slug]/data/route";

let sinColumnas = false;

/** El texto de una consulta cruda, CON los Prisma.sql anidados (ahí va el SELECT de las columnas). */
function textoDe(q: any, vals: any[]): string {
  const una = (x: any): string =>
    x && typeof x === "object" && Array.isArray(x.strings)
      ? x.strings.join("?") + (x.values ?? []).map(una).join(" ")
      : "";
  const base = Array.isArray(q) ? q.join("?") : una(q) || String(q);
  return base + " " + vals.map(una).join(" ");
}
let T: Tienda;
let slug = "";
/** Consultas crudas que tocaron las columnas nuevas (deben ser 0). */
const tocaron: string[] = [];
let preguntas = 0;

before(async () => {
  if (!BASE_LOCAL) return;
  const r = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM information_schema.columns
    WHERE table_name = 'barber_clients' AND column_name = 'portalPasswordHash'`;
  sinColumnas = Number(r[0]?.n ?? 0) === 0;
  if (!sinColumnas) return;
  // Espía: toda consulta cruda pasa por aquí.
  const original = prisma.$queryRaw.bind(prisma);
  (prisma as any).$queryRaw = (q: any, ...vals: any[]) => {
    const sql = textoDe(q, vals);
    if (sql.includes("information_schema.columns")) preguntas++;
    else if (/portalPassword/.test(sql)) tocaron.push(sql.slice(0, 80));
    return original(q, ...vals);
  };
  T = await crearTienda({ name: "Sin SQL" });
  slug = (await prisma.barbershop.findUnique({ where: { id: T.id }, select: { slug: true } }))!.slug;
});

after(async () => {
  if (BASE_LOCAL && sinColumnas) await borrarTodo();
});

const skip = skipBase || false;
const req = (url: string, body?: unknown, method = "POST") =>
  new NextRequest(url, {
    method,
    headers: { "content-type": "application/json", "x-forwarded-for": "10.8.0.1" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

test("el espía ve las columnas aunque vayan en un Prisma.sql anidado (si no, la prueba de abajo no probaría nada)", () => {
  const anidado = Prisma.sql`SELECT "portalPasswordHash" FROM barber_clients`;
  const strings = Object.assign(["", " WHERE id = ", ""], { raw: ["", " WHERE id = ", ""] });
  assert.match(textoDe(strings, [anidado, "x"]), /portalPasswordHash/);
  assert.doesNotMatch(textoDe(strings, [Prisma.sql`SELECT 1`, "x"]), /portalPassword/);
});

test("sin columnas: la sonda dice que no, y lo recuerda (no pregunta en cada petición)", { skip }, async (t) => {
  if (!sinColumnas) return t.skip("la base ya tiene el SQL de la contraseña");
  olvidarSondaPortalPassword();
  preguntas = 0;
  for (let i = 0; i < 20; i++) assert.equal(await portalPasswordReady(), false);
  assert.equal(preguntas, 1, "una sola pregunta a information_schema");
});

test("sin columnas: la sesión de código vale como hoy y los datos se leen", { skip }, async (t) => {
  if (!sinColumnas) return t.skip("la base ya tiene el SQL de la contraseña");
  const c = await crearCliente(T, telefono());
  await prisma.barberClient.update({ where: { id: c.id }, data: { portalEnabled: true } });
  frasco.set(BARBER_PORTAL_COOKIE, packPortalSession(c.id, T.id).value);
  assert.ok(await getPortalSession(T.id));
  const res = await dataGET(req(`http://x/api/barber/portal/${slug}/data`, undefined, "GET"), { params: Promise.resolve({ slug }) });
  assert.equal(res.status, 200);
});

test("sin columnas: login y registro con contraseña contestan «apagado» sin tocar la tabla", { skip }, async (t) => {
  if (!sinColumnas) return t.skip("la base ya tiene el SQL de la contraseña");
  const phone = telefono();
  const ctx = { params: Promise.resolve({ slug }) };
  const login = await loginPOST(req(`http://x/api/barber/portal/${slug}/login`, { phone, password: "12345678" }), ctx);
  assert.equal(login.status, 404);
  assert.equal(((await login.json()) as any).code, "PASSWORD_OFF");
  const reg = await registroPOST(
    req(`http://x/api/barber/portal/${slug}/registro`, { phone, name: "Ana", password: "12345678", confirm: "12345678" }),
    ctx,
  );
  assert.equal(((await reg.json()) as any).code, "PASSWORD_OFF");
  assert.equal(await prisma.barberClient.count({ where: { barbershopId: T.id, phone } }), 0);
  // ws6-t2 (1-dic): la liga tampoco (no hay dónde guardarla).
  for (const body of [{ token: "a.b.c.d" }, { token: "a.b.c.d", password: "12345678", confirm: "12345678" }]) {
    const liga = await ligaPOST(req(`http://x/api/barber/portal/${slug}/liga`, body), ctx);
    assert.equal(liga.status, 404);
    assert.equal(((await liga.json()) as any).code, "PASSWORD_OFF");
  }
  assert.deepEqual(tocaron, [], "ninguna consulta a las columnas que no existen");
});
