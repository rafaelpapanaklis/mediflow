// ═══════════════════════════════════════════════════════════════════════
// ELIMINAR UNA CUENTA DE EQUIPO (ws6-t2, 28-nov-2026) — la regla de Rafael.
//
// «botón rojo, escribir eliminar, lo registrado queda como Usuario
// eliminado»; no al dueño ni a uno mismo; si estaba ligada a un barbero, el
// barbero se queda; el acceso muere al momento.
//
// Rutas REALES con el getBarberContext REAL (solo la sesión de Supabase está
// doblada, con Supabase Auth simulado: ver _permisos-arnes.ts) contra un
// Postgres LOCAL con el esquema y los sql/barber*.sql pegados. Datos
// inventados; nada sale a la red.
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     unshare -rn npx tsx --test src/lib/barber/__tests__/eliminar-cuenta-integration.test.ts
//
// Sin base local corren solo las pruebas puras.
// ═══════════════════════════════════════════════════════════════════════
import { sesion, llamar, fetchExternos, authCuentas, authBorradas, authSimulado, type Resp } from "./_permisos-arnes";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { BASE_LOCAL as HAS_DB, skip } from "./_base-local";
import {
  MENSAJE_SOLO_DUENO_ROL_ENCARGADO,
  puedeCambiarRolDe,
  puedeEliminarRol,
  authPendienteDe,
  marcaLapida,
  bloqueoFijo,
  confirmaEliminar,
  datosLapida,
  esCuentaEliminada,
  PALABRA_ELIMINAR,
  REGISTROS_CUENTA,
  SE_BORRA_DE_LA_CUENTA,
  SE_QUEDAN_SIN_CONTAR,
} from "../eliminar-cuenta-core";

const API = path.resolve(__dirname, "../../../app/api/barber");
const ruta = (rel: string) => import(path.join(API, rel, "route.ts")) as Promise<Record<string, Parameters<typeof llamar>[0]>>;

// ── 1. Puras ─────────────────────────────────────────────────────────────

test("escribir «eliminar» habilita; cualquier otra cosa no", () => {
  assert.equal(PALABRA_ELIMINAR, "eliminar");
  for (const ok of ["eliminar", "Eliminar", "ELIMINAR", "  eliminar  ", "\teLiMiNaR\n"]) assert.equal(confirmaEliminar(ok), true, JSON.stringify(ok));
  for (const no of ["", " ", "elimina", "eliminar cuenta", "borrar", "delete", "eliminár", null, undefined, 1, {}]) {
    assert.equal(confirmaEliminar(no), false, JSON.stringify(no));
  }
});

test("la lápida: sin login, sin correo, sin permisos, sin ficha; el nombre sale «Usuario eliminado (Beto Pérez)»", () => {
  const l = datosLapida({ id: "u1", firstName: "Beto", lastName: " Pérez " }, "Usuario eliminado");
  assert.equal(`${l.firstName} ${l.lastName}`, "Usuario eliminado (Beto Pérez)");
  assert.ok(esCuentaEliminada(l.supabaseId) && l.supabaseId.endsWith("u1"));
  assert.ok(l.email.endsWith(".invalid") && l.email.includes("u1"), "un correo que no existe y no choca");
  assert.equal(l.isActive, false);
  assert.equal(l.barberId, null);
  assert.deepEqual(l.permissionsOverride, []);
  // r1 m2: el último acceso NO se toca (no está en la lápida).
  assert.ok(!("lastLogin" in l));
  // r1 m1: con el id de Auth pendiente de borrar, la marca lo guarda y se recupera.
  const p = datosLapida({ id: "u1", firstName: "A", lastName: "B" }, "Usuario eliminado", "2f0b9c1e-8c1a-4a77-9d7e-1f0f6a3e9b21");
  assert.ok(esCuentaEliminada(p.supabaseId));
  assert.equal(authPendienteDe(p.supabaseId), "2f0b9c1e-8c1a-4a77-9d7e-1f0f6a3e9b21");
  assert.equal(authPendienteDe(l.supabaseId), null);
  assert.equal(authPendienteDe("2f0b9c1e-8c1a-4a77-9d7e-1f0f6a3e9b21"), null);
  // Un UUID de Supabase nunca es una lápida.
  assert.equal(esCuentaEliminada("2f0b9c1e-8c1a-4a77-9d7e-1f0f6a3e9b21"), false);
});

test("dueño y uno mismo (también otra fila de la misma persona) están bloqueados", () => {
  const yo = { barberUserId: "yo", supabaseId: "sb-yo" };
  assert.equal(bloqueoFijo({ id: "x", role: "OWNER", supabaseId: "sb-x" }, yo), "OWNER");
  assert.equal(bloqueoFijo({ id: "yo", role: "MANAGER", supabaseId: "sb-yo" }, yo), "SELF");
  assert.equal(bloqueoFijo({ id: "yo-en-otra-sede", role: "RECEPTION", supabaseId: "sb-yo" }, yo), "SELF");
  assert.equal(bloqueoFijo({ id: "x", role: "RECEPTION", supabaseId: "sb-x" }, yo), null);
});

test("«Ver como barbería» no puede eliminar cuentas (lista de bloqueos + la ruta lo revisa ANTES de eliminar)", async () => {
  const { BLOQUEOS_VER_COMO, VER_COMO_BLOQUEADO_CODE } = await import("../ver-como-core");
  const fila = BLOQUEOS_VER_COMO.find((b) => b.ruta === "src/app/api/barber/team/members/[id]/route.ts");
  assert.ok(fila, "la ruta está en la lista");
  assert.deepEqual(fila!.metodos, ["DELETE"]);
  const { respuestaSiVerComo } = await import("../ver-como");
  const r = respuestaSiVerComo({ verComo: { id: "insp-1" }, barbershop: { locale: "es" } });
  assert.equal(r?.status, 403);
  assert.equal(((await r!.json()) as { code: string }).code, VER_COMO_BLOQUEADO_CODE);
  const fuente = readFileSync(path.join(API, "team/members/[id]/route.ts"), "utf8");
  const del = fuente.slice(fuente.indexOf("export async function DELETE"));
  assert.ok(del.indexOf("respuestaSiVerComo(ctx)") > 0 && del.indexOf("respuestaSiVerComo(ctx)") < del.indexOf("eliminarCuenta("));
});

// ── 2. Integración ──────────────────────────────────────────────────────

const RUN = `ecta${Date.now().toString(36)}`;
let prisma: typeof import("@/lib/prisma")["prisma"];
const sb: Record<string, string> = {};
const uid: Record<string, string> = {};
let shopA: string; // matriz
let sucA: string; // sucursal de A
let shopB: string; // OTRA barbería
let fichaBeto: string; // la ficha de barbero ligada a la cuenta de Beto
let fichaLalo: string; // su Google lo conectó el dueño
let venta: string;
let corte: string; // turno de caja que Beto abrió y cerró
let ticket: string;
let clinica: string;
const extras: string[] = []; // sucursales que crean las pruebas

async function persona(shop: string, tag: string, role: "OWNER" | "MANAGER" | "RECEPTION" | "BARBER", o: { barberId?: string | null; supabaseId?: string } = {}) {
  const supabaseId = o.supabaseId ?? `${RUN}-${tag}`;
  const u = await prisma.barberUser.create({
    data: { barbershopId: shop, supabaseId, email: `${RUN}-${tag}@test.local`, firstName: tag, lastName: "Prueba", role, barberId: o.barberId ?? null },
  });
  sb[tag] = supabaseId;
  uid[tag] = u.id;
  authCuentas.set(supabaseId, `${RUN}-${tag}@test.local`);
  return u.id;
}

async function como(
  tag: string | null,
  rel: string,
  metodo: string,
  opts: { body?: unknown; params?: Record<string, string>; query?: string; sede?: string } = {},
): Promise<Resp> {
  sesion.supabaseId = tag ? sb[tag] : null;
  sesion.pinSede = metodo === "GET" ? null : opts.sede ?? shopA;
  const mod = await ruta(rel);
  return llamar(mod[metodo], {
    method: metodo,
    url: `http://localhost/api/barber/${rel}${opts.query ? `?${opts.query}` : ""}`,
    body: opts.body,
    params: opts.params,
  });
}

const ex = (sql: string, ...v: unknown[]) => prisma.$executeRawUnsafe(sql, ...v);
const n = async (sql: string, ...v: unknown[]) => Number(((await prisma.$queryRawUnsafe(sql, ...v)) as Array<{ n: number }>)[0].n);
const borrar = (tag: string, confirmacion: unknown = "eliminar", por = "dueno") =>
  como(por, "team/members/[id]", "DELETE", { params: { id: uid[tag] }, body: { confirmacion } });

before(async () => {
  if (!HAS_DB) return;
  ({ prisma } = await import("@/lib/prisma"));
  const mk = (name: string, slug: string, parentId: string | null = null) =>
    prisma.barbershop.create({
      data: { name, slug: `${RUN}-${slug}`, plan: "PROFESIONAL", subscriptionStatus: "active", timezone: "America/Mexico_City", parentId, isMainBranch: parentId === null },
    });
  shopA = (await mk("Barbería Cuentas", "a")).id;
  sucA = (await mk("Barbería Cuentas", "a-norte", shopA)).id;
  shopB = (await mk("Otra Barbería", "b")).id;
  fichaBeto = (await prisma.barber.create({ data: { barbershopId: shopA, name: "Beto Barbero", commissionType: "COMMISSION", commissionPct: new Prisma.Decimal(50) } })).id;

  await persona(shopA, "dueno", "OWNER");
  await persona(shopA, "dueno2", "OWNER");
  await persona(shopA, "encargado", "MANAGER");
  await persona(shopA, "recepcion", "RECEPTION");
  await persona(shopA, "beto", "BARBER", { barberId: fichaBeto }); // auth solo suyo
  await persona(shopA, "rita", "RECEPTION"); // auth compartido con el DENTAL
  await persona(shopA, "memo", "RECEPTION"); // auth compartido con OTRA barbería
  await persona(shopA, "nadie", "RECEPTION"); // sin registros
  await persona(sucA, "gerenteNorte", "MANAGER"); // el único que administra el equipo de la sucursal
  await persona(shopB, "duenoB", "OWNER");
  await persona(shopB, "recepcionB", "RECEPTION");
  // Memo también trabaja en la barbería B con el MISMO login.
  const memoB = await prisma.barberUser.create({
    data: { barbershopId: shopB, supabaseId: sb.memo, email: `${RUN}-memo@test.local`, firstName: "memo", lastName: "B", role: "RECEPTION" },
  });
  uid.memoB = memoB.id;
  // Rita también es usuaria de una clínica dental con el MISMO login.
  clinica = `${RUN}-cl`;
  await ex(`INSERT INTO "clinics" ("id","name","slug","specialty","trialEndsAt","updatedAt") VALUES ($1,'Clínica Rita',$2,'DENTAL',now() + interval '30 days',now())`, clinica, `${RUN}-clinica`);
  await ex(`INSERT INTO "users" ("id","supabaseId","clinicId","email","firstName","lastName","updatedAt") VALUES ($1,$2,$3,$4,'Rita','Dental',now())`, `${RUN}-ud`, sb.rita, clinica, `${RUN}-rita@test.local`);

  // Lo que registró Beto (todo de la barbería: se tiene que quedar).
  corte = (await prisma.barberCashSession.create({
    data: { barbershopId: shopA, openedByUserId: uid.beto, closedByUserId: uid.beto, openingAmount: 0, closedAt: new Date(Date.now() - 86_400_000) },
  })).id;
  venta = (await prisma.barberSale.create({
    data: { barbershopId: shopA, barberId: fichaBeto, subtotal: 300, total: 300, soldByUserId: uid.beto, cashSessionId: corte },
  })).id;
  await prisma.barberSale.create({ data: { barbershopId: shopA, subtotal: 100, total: 100, soldByUserId: uid.dueno } });
  await ex(`INSERT INTO "barber_cash_movements" ("id","barbershopId","type","method","amount","createdByUserId","sessionId") VALUES ($1,$2,'EXPENSE','CASH',50,$3,$4)`, `${RUN}-mov`, shopA, uid.beto, corte);
  await ex(`INSERT INTO "barber_sale_drafts" ("id","barbershopId","payload","createdByUserId") VALUES ($1,$2,'{"items":[]}'::jsonb,$3)`, `${RUN}-dr`, shopA, uid.beto);
  await prisma.barberTimeOff.create({
    data: { barbershopId: shopA, barberId: fichaBeto, startAt: new Date(Date.now() + 5 * 86_400_000), endAt: new Date(Date.now() + 6 * 86_400_000), createdByUserId: uid.beto },
  });
  ticket = (await prisma.barberSupportTicket.create({ data: { barbershopId: shopA, createdByUserId: uid.beto, subject: "No imprime" } })).id;
  await prisma.barberSupportMessage.create({ data: { ticketId: ticket, barbershopId: shopA, authorType: "SHOP", authorUserId: uid.beto, body: "Ayuda" } });
  // Una cita y su horario: son de la FICHA, no de la cuenta.
  await prisma.barberSchedule.create({ data: { barbershopId: shopA, barberId: fichaBeto, dayOfWeek: 1, startMinute: 540, endMinute: 1080, isActive: true } });
  // Beto sí entró alguna vez (r1 m2: se queda).
  await prisma.barberUser.update({ where: { id: uid.beto }, data: { lastLogin: new Date("2026-11-20T18:00:00.000Z") } });
  // r1 M1: Beto conectó SU Google a su ficha; la ficha de Lalo la conectó el dueño (no se toca).
  fichaLalo = (await prisma.barber.create({ data: { barbershopId: shopA, name: "Lalo", commissionType: "COMMISSION", commissionPct: new Prisma.Decimal(50) } })).id;
  await ex(`INSERT INTO "barber_google_calendar_accounts" ("barber_id","barbershop_id","connected_by_id","google_email","access_token","refresh_token","token_expires_at") VALUES ($1,$2,$3,'beto@gmail.test','acceso-beto','refresco-beto',now() + interval '1 hour')`, fichaBeto, shopA, uid.beto);
  await ex(`INSERT INTO "barber_google_calendar_accounts" ("barber_id","barbershop_id","connected_by_id","google_email","access_token","refresh_token","token_expires_at") VALUES ($1,$2,$3,'lalo@gmail.test','acceso-lalo','refresco-lalo',now() + interval '1 hour')`, fichaLalo, shopA, uid.dueno);
  // Acceso a la sucursal (lo único «solo suyo» en tabla).
  await prisma.barberUserBranchAccess.create({ data: { userId: uid.beto, barbershopId: sucA } });
  // Registro de Memo en la barbería B (no se toca nunca).
  await prisma.barberSale.create({ data: { barbershopId: shopB, subtotal: 80, total: 80, soldByUserId: uid.memoB } });
});

after(async () => {
  if (!HAS_DB) return;
  const tiendas = [shopA, sucA, shopB, ...extras].filter(Boolean);
  for (const id of tiendas) {
    await ex(`DELETE FROM "barber_cash_movements" WHERE "barbershopId" = $1`, id);
    await ex(`DELETE FROM "barber_google_calendar_accounts" WHERE "barbershop_id" = $1`, id);
    await ex(`DELETE FROM "barber_sale_drafts" WHERE "barbershopId" = $1`, id);
    await prisma.barberSupportMessage.deleteMany({ where: { barbershopId: id } });
    await prisma.barberSupportTicket.deleteMany({ where: { barbershopId: id } });
    await prisma.barberSale.deleteMany({ where: { barbershopId: id } });
    await prisma.barberCashSession.deleteMany({ where: { barbershopId: id } });
    await prisma.barberTimeOff.deleteMany({ where: { barbershopId: id } });
  }
  await prisma.barbershop.deleteMany({ where: { id: { in: [sucA, ...extras].filter(Boolean) } } }).catch(() => undefined);
  await prisma.barbershop.deleteMany({ where: { id: { in: [shopA, shopB].filter(Boolean) } } }).catch(() => undefined);
  await ex(`DELETE FROM "users" WHERE "clinicId" = $1`, clinica).catch(() => undefined);
  await ex(`DELETE FROM "clinics" WHERE "id" = $1`, clinica).catch(() => undefined);
  await prisma.$disconnect();
});

test("cobertura: TODA columna con llave a barber_users (y cada *UserId de barber) está en el plan", { skip }, async () => {
  const fks = (await prisma.$queryRawUnsafe(`
    SELECT conrelid::regclass::text AS t, a.attname AS c
    FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
    WHERE k.contype = 'f' AND k.confrelid = 'barber_users'::regclass`)) as Array<{ t: string; c: string }>;
  const sueltas = (await prisma.$queryRawUnsafe(`
    SELECT table_name AS t, column_name AS c FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name LIKE 'barber%' AND table_name <> 'barber_users'
      AND (column_name ~ '(UserId|ByUserId)$' OR column_name IN ('userId','connected_by_id'))`)) as Array<{ t: string; c: string }>;
  const cubiertas = new Set<string>([
    ...REGISTROS_CUENTA.flatMap((r) => r.columnas.map((c) => `${r.tabla}.${c}`)),
    ...SE_QUEDAN_SIN_CONTAR.map((r) => `${r.tabla}.${r.columna}`),
    ...SE_BORRA_DE_LA_CUENTA.map((r) => `${r.tabla}.${r.columna}`),
  ]);
  // Ids que NO son de una cuenta de barbería (revisados): admin de DaleControl.
  const ajenas = new Set(["barber_admin_impersonation_sessions.adminUserId"]);
  const faltan = [...fks, ...sueltas].map((f) => `${f.t}.${f.c}`).filter((k) => !cubiertas.has(k) && !ajenas.has(k));
  assert.deepEqual([...new Set(faltan)], [], "columnas con el id de una cuenta que nadie revisó");
});

test("GET de los conteos: lo que registró Beto y que su ficha de barbero se queda", { skip }, async () => {
  const r = await como("dueno", "team/members/[id]", "GET", { params: { id: uid.beto } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const imp = (r.body as { impacto: { registros: Record<string, number>; total: number; barbero: { name: string } | null; sedesExtra: number; bloqueo: unknown } }).impacto;
  assert.equal(imp.registros.ventas, 1);
  assert.equal(imp.registros.cortes, 1, "abrió y cerró el mismo turno: 1 turno");
  assert.equal(imp.registros.caja, 1);
  assert.equal(imp.registros.porCobrar, 1);
  assert.equal(imp.registros.diasLibres, 1);
  assert.equal(imp.registros.soporte, 2, "ticket + mensaje");
  assert.equal(imp.total, 7);
  assert.equal(imp.barbero?.name, "Beto Barbero");
  assert.equal(imp.sedesExtra, 1);
  assert.equal(imp.bloqueo, null);
  // r1 M1: el diálogo dice qué Google se desconecta (solo el que conectó ÉL).
  assert.deepEqual((imp as unknown as { google: string[] }).google, ["Beto Barbero"]);
  // A la cuenta sin nada: todo en cero.
  const vacio = await como("dueno", "team/members/[id]", "GET", { params: { id: uid.nadie } });
  assert.equal((vacio.body as { impacto: { total: number } }).impacto.total, 0);
});

test("un rol SIN permiso de Equipo (Recepción, Barbero) da 403 y no toca nada; sin sesión 401", { skip }, async () => {
  for (const quien of ["recepcion", "beto"]) {
    assert.equal((await como(quien, "team/members/[id]", "GET", { params: { id: uid.nadie } })).status, 403, `${quien} GET`);
    assert.equal((await borrar("nadie", "eliminar", quien)).status, 403, `${quien} DELETE`);
  }
  assert.equal((await borrar("nadie", "eliminar", null as unknown as string)).status, 401);
  assert.equal(await prisma.barberUser.count({ where: { id: uid.nadie, supabaseId: sb.nadie, isActive: true } }), 1);
});

test("una cuenta de OTRA barbería da 404 (en los dos sentidos) y sigue ahí", { skip }, async () => {
  assert.equal((await borrar("recepcionB")).status, 404);
  assert.equal((await como("dueno", "team/members/[id]", "GET", { params: { id: uid.recepcionB } })).status, 404);
  assert.equal((await como("duenoB", "team/members/[id]", "DELETE", { params: { id: uid.recepcion }, body: { confirmacion: "eliminar" }, sede: shopB })).status, 404);
  assert.equal(await prisma.barberUser.count({ where: { id: { in: [uid.recepcionB, uid.recepcion] }, isActive: true, supabaseId: { in: [sb.recepcionB, sb.recepcion] } } }), 2);
});

test("al dueño no (409; un Encargado ni lo toca: 403) y a uno mismo tampoco (409)", { skip }, async () => {
  const otroDueno = await borrar("dueno2");
  assert.equal(otroDueno.status, 409, JSON.stringify(otroDueno.body));
  assert.match((otroDueno.body as { error: string }).error, /dueño/);
  assert.equal((await borrar("dueno", "eliminar", "encargado")).status, 403, "un Encargado no toca al dueño");
  assert.equal((await borrar("encargado", "eliminar", "encargado")).status, 409, "a sí mismo");
  assert.equal((await borrar("dueno", "eliminar", "dueno")).status, 409, "el dueño a sí mismo");
  const g = await como("dueno", "team/members/[id]", "GET", { params: { id: uid.dueno2 } });
  assert.equal((g.body as { impacto: { bloqueo: string } }).impacto.bloqueo, "OWNER");
  assert.equal(await prisma.barberUser.count({ where: { id: { in: [uid.dueno, uid.dueno2, uid.encargado] }, isActive: true } }), 3);
});

test("decisión de Rafael: a un Encargado solo lo elimina el DUEÑO (403 claro); el Encargado sí elimina Recepción y Barbero", { skip }, async () => {
  assert.equal(puedeEliminarRol("MANAGER", "MANAGER"), false);
  assert.equal(puedeEliminarRol("MANAGER", "OWNER"), true);
  assert.equal(puedeEliminarRol("RECEPTION", "MANAGER"), true);
  assert.equal(puedeEliminarRol("BARBER", "MANAGER"), true);
  await persona(shopA, "encargado2", "MANAGER");
  await persona(shopA, "recep2", "RECEPTION");
  await persona(shopA, "barb2", "BARBER");
  const g = await como("encargado", "team/members/[id]", "GET", { params: { id: uid.encargado2 } });
  assert.equal(g.status, 403, JSON.stringify(g.body));
  const d = await borrar("encargado2", "eliminar", "encargado");
  assert.equal(d.status, 403, JSON.stringify(d.body));
  assert.equal((d.body as { error: string }).error, "Solo el dueño puede eliminar la cuenta de un Encargado.");
  assert.equal(await prisma.barberUser.count({ where: { id: uid.encargado2, supabaseId: sb.encargado2, isActive: true } }), 1);
  assert.equal((await borrar("recep2", "eliminar", "encargado")).status, 200, "Recepción sí");
  assert.equal((await borrar("barb2", "eliminar", "encargado")).status, 200, "Barbero sí");
  const r = await borrar("encargado2", "eliminar", "dueno");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // La pantalla no ofrece el botón (lectura de la fuente: misma regla).
  const ui = readFileSync(path.resolve(__dirname, "../../../components/barber/team/team-client.tsx"), "utf8");
  assert.ok(ui.includes("puedeEliminarRol(m!.role, team.selfRole)"));
});

test("el único que administra el equipo de una sede no se elimina (409), como la baja", { skip }, async () => {
  const r = await borrar("gerenteNorte");
  assert.equal(r.status, 409, JSON.stringify(r.body));
  const g = await como("dueno", "team/members/[id]", "GET", { params: { id: uid.gerenteNorte } });
  assert.equal((g.body as { impacto: { bloqueo: string } }).impacto.bloqueo, "LAST_ADMIN");
});

test("sin escribir «eliminar» el servidor no elimina (400)", { skip }, async () => {
  // (null y no undefined: undefined tomaría el «eliminar» por defecto de borrar()).
  const sinCuerpo = await como("dueno", "team/members/[id]", "DELETE", { params: { id: uid.nadie } });
  assert.equal(sinCuerpo.status, 400, "DELETE sin cuerpo (lo que antes era la baja) ya no hace nada");
  for (const c of [null, "", "borrar", "eliminar cuenta", "eliminá"]) {
    const r = await borrar("nadie", c);
    assert.equal(r.status, 400, `${JSON.stringify(c)}: ${JSON.stringify(r.body)}`);
  }
  assert.equal(await prisma.barberUser.count({ where: { id: uid.nadie, supabaseId: sb.nadie } }), 1);
});

test("ELIMINAR a Beto: su acceso muere AL MOMENTO; lo registrado sigue y sale «Usuario eliminado»; el barbero se queda; su auth (solo suyo) se borra", { skip }, async () => {
  // Con la sesión abierta, Beto trabaja.
  assert.equal((await como("beto", "appointments", "GET", { query: "date=2026-11-18" })).status, 200);
  const r = await borrar("beto", "  ELIMINAR ");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const body = r.body as { acceso: string; barbero: { id: string } | null; registros: Record<string, number> };
  assert.equal(body.acceso, "borrado");
  assert.equal(body.barbero?.id, fichaBeto);

  // La sesión abierta ya no sirve: en la siguiente petición, 401 en todo.
  for (const [rel, metodo] of [["appointments", "GET"], ["sales", "GET"], ["branches/current", "GET"], ["cash-sessions/open", "POST"]] as const) {
    const s = await como("beto", rel, metodo, { body: metodo === "POST" ? { openingAmount: 0 } : undefined });
    assert.equal(s.status, 401, `${metodo} ${rel}`);
  }
  const { getBarberContext } = await import("@/lib/barber-auth");
  sesion.supabaseId = sb.beto;
  assert.equal(await getBarberContext(), null);
  // Su usuario de Supabase Auth se borró (nadie más lo usaba).
  assert.deepEqual(authBorradas.filter((x) => x === sb.beto), [sb.beto]);

  // La fila es una lápida: sin login, sin correo, sin permisos, sin ficha, inactiva.
  const lap = await prisma.barberUser.findUniqueOrThrow({ where: { id: uid.beto } });
  assert.ok(esCuentaEliminada(lap.supabaseId));
  assert.equal(lap.isActive, false);
  assert.equal(lap.barberId, null);
  assert.ok(!lap.email.includes("test.local"));
  assert.equal(`${lap.firstName} ${lap.lastName}`, "Usuario eliminado (beto Prueba)");
  // Resuelto el login, la marca ya no guarda su id de Auth (r1 m1); su último acceso se queda (r1 m2).
  assert.equal(lap.supabaseId, marcaLapida(uid.beto));
  assert.equal(lap.lastLogin?.toISOString(), "2026-11-20T18:00:00.000Z");
  // r1 M1: SU Google en la ficha se desconectó (como «Desconectar»); el de Lalo (lo conectó el dueño) sigue.
  assert.equal((body as unknown as { google: number }).google, 1);
  const g = (await prisma.$queryRawUnsafe(`SELECT barber_id, access_token, refresh_token, disconnected_at FROM barber_google_calendar_accounts WHERE barber_id IN ($1,$2)`, fichaBeto, fichaLalo)) as Array<{ barber_id: string; access_token: string | null; refresh_token: string | null; disconnected_at: Date | null }>;
  const gb = g.find((x) => x.barber_id === fichaBeto)!;
  const gl = g.find((x) => x.barber_id === fichaLalo)!;
  assert.equal(gb.access_token, null);
  assert.equal(gb.refresh_token, null);
  assert.ok(gb.disconnected_at, "disconnected_at puesto");
  assert.equal(gl.refresh_token, "refresco-lalo", "el Google que conectó otra persona no se toca");
  // Se intentó revocar en Google (el arnés corta la red: Google «falla» y aun así se desconectó).
  assert.ok(fetchExternos.some((u) => u.startsWith("https://oauth2.googleapis.com/revoke")));
  // Lo solo suyo en tabla: su acceso a la sucursal, borrado.
  assert.equal(await prisma.barberUserBranchAccess.count({ where: { userId: uid.beto } }), 0);

  // La FICHA de barbero se queda, con su horario y su venta.
  const ficha = await prisma.barber.findUnique({ where: { id: fichaBeto }, include: { _count: { select: { schedules: true, sales: true } } } });
  assert.ok(ficha, "el barbero se queda");
  assert.equal(ficha!._count.schedules, 1);
  assert.equal(ficha!._count.sales, 1);

  // Lo que registró sigue, apuntando a una fila que EXISTE (ningún id muerto).
  assert.equal(await prisma.barberSale.count({ where: { id: venta, soldByUserId: uid.beto } }), 1);
  assert.equal(await prisma.barberCashSession.count({ where: { id: corte, openedByUserId: uid.beto, closedByUserId: uid.beto } }), 1);
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_cash_movements" WHERE "id" = $1 AND "createdByUserId" = $2`, `${RUN}-mov`, uid.beto), 1);
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_sale_drafts" WHERE "id" = $1 AND "createdByUserId" = $2`, `${RUN}-dr`, uid.beto), 1);
  assert.equal(await prisma.barberTimeOff.count({ where: { createdByUserId: uid.beto } }), 1);
  assert.equal(await prisma.barberSupportTicket.count({ where: { id: ticket, createdByUserId: uid.beto } }), 1);

  // …y en las pantallas sale como «Usuario eliminado (beto Prueba)».
  const NOMBRE = "Usuario eliminado (beto Prueba)";
  const ventas = await como("dueno", "sales", "GET");
  assert.equal(ventas.status, 200, JSON.stringify(ventas.body));
  assert.ok(JSON.stringify(ventas.body).includes(NOMBRE), "Ventas");
  const turnos = await como("dueno", "cash-sessions", "GET", { query: "limit=5" });
  assert.equal(turnos.status, 200);
  const t0 = (turnos.body as { sessions: Array<{ id: string; openedByName: string; closedByName: string | null }> }).sessions.find((s) => s.id === corte);
  assert.equal(t0?.openedByName, NOMBRE, "Caja: quién abrió");
  assert.equal(t0?.closedByName, NOMBRE, "Caja: quién cerró");
  const notas = await como("dueno", "sales/drafts", "GET");
  assert.ok(JSON.stringify(notas.body).includes(NOMBRE), "Por cobrar");
  const soporte = await como("dueno", "support/tickets/[id]", "GET", { params: { id: ticket } });
  assert.equal(soporte.status, 200, JSON.stringify(soporte.body));
  assert.ok(JSON.stringify(soporte.body).includes(NOMBRE), "Soporte");

  // Equipo ya no la lista; editarla, reactivarla o darle permisos: 404. Eliminarla otra vez: 404.
  const equipo = await como("dueno", "team/members", "GET");
  assert.equal(equipo.status, 200);
  assert.ok(!(equipo.body as { members: Array<{ id: string }> }).members.some((m) => m.id === uid.beto));
  assert.equal((await como("dueno", "team/members/[id]", "PATCH", { params: { id: uid.beto }, body: { isActive: true } })).status, 404);
  assert.equal((await como("dueno", "team/members/[id]/permissions", "PUT", { params: { id: uid.beto }, body: { permissions: ["agenda.view"] } })).status, 404);
  assert.equal((await borrar("beto")).status, 404);

  // Su correo quedó libre: se le puede volver a dar de alta (y entra con una cuenta NUEVA).
  const alta = await como("dueno", "team/members", "POST", { body: { email: `${RUN}-beto@test.local`, firstName: "Beto", lastName: "Otra vez", role: "BARBER", barberId: fichaBeto } });
  assert.equal(alta.status, 201, JSON.stringify(alta.body));
  const nueva = (alta.body as { member: { id: string; barberId: string } }).member;
  assert.notEqual(nueva.id, uid.beto);
  assert.equal(nueva.barberId, fichaBeto, "la ficha que se quedó se le puede volver a ligar");
});

test("auth COMPARTIDO con el dental: se quita su cuenta de la barbería, pero su usuario de Supabase NO se borra", { skip }, async () => {
  assert.equal((await como("rita", "sales", "GET")).status, 200);
  const r = await borrar("rita");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((r.body as { acceso: string }).acceso, "compartido");
  assert.ok(!authBorradas.includes(sb.rita), "no se llamó a deleteUser con su id");
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "users" WHERE "supabaseId" = $1`, sb.rita), 1, "su usuario dental sigue");
  // El panel de barbería ya no la deja pasar (aunque su sesión de Supabase sigue viva para el dental).
  assert.equal((await como("rita", "sales", "GET")).status, 401);
  // Y como el correo sigue con cuenta en DaleControl, volver a darlo de alta aquí no se puede.
  const alta = await como("dueno", "team/members", "POST", { body: { email: `${RUN}-rita@test.local`, firstName: "Rita", lastName: "X", role: "RECEPTION" } });
  assert.equal(alta.status, 409, JSON.stringify(alta.body));
});

test("auth compartido con OTRA barbería: se quita solo esta cuenta; en la otra sigue entrando", { skip }, async () => {
  const r = await borrar("memo");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((r.body as { acceso: string }).acceso, "compartido");
  assert.ok(!authBorradas.includes(sb.memo));
  const enB = await prisma.barberUser.findUniqueOrThrow({ where: { id: uid.memoB } });
  assert.equal(enB.supabaseId, sb.memo);
  assert.equal(enB.isActive, true);
  // Con el mismo login, ahora entra a SU otra barbería (la B), no a la A.
  const { getBarberContext } = await import("@/lib/barber-auth");
  sesion.supabaseId = sb.memo;
  sesion.pinSede = null;
  assert.equal((await getBarberContext())?.barbershopId, shopB);
  assert.equal(await prisma.barberSale.count({ where: { barbershopId: shopB, soldByUserId: uid.memoB } }), 1);
});

test("si Supabase falla al borrar el auth, la cuenta igual queda eliminada (acceso muerto) y se avisa", { skip }, async () => {
  const tag = "falla";
  await persona(shopA, tag, "RECEPTION");
  authSimulado.fallaBorrar = true;
  const antes = authSimulado.intentosBorrar;
  try {
    const r = await borrar(tag);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((r.body as { acceso: string }).acceso, "fallo");
  } finally {
    authSimulado.fallaBorrar = false;
  }
  assert.equal(authSimulado.intentosBorrar - antes, 3, "tres intentos antes de rendirse");
  assert.equal((await como(tag, "sales", "GET")).status, 401);
  // r1 m1: su id de Auth NO se pierde: queda en la marca de la lápida para soporte / reintento.
  const lap = await prisma.barberUser.findUniqueOrThrow({ where: { id: uid[tag] } });
  assert.equal(authPendienteDe(lap.supabaseId), sb[tag]);
  assert.ok(!authBorradas.includes(sb[tag]));
  // Volver a darlo de alta: Supabase dice «ya tiene cuenta» → se reintenta el borrado pendiente → el alta pasa.
  const alta = await como("dueno", "team/members", "POST", { body: { email: `${RUN}-${tag}@test.local`, firstName: "Falla", lastName: "Otra vez", role: "RECEPTION" } });
  assert.equal(alta.status, 201, JSON.stringify(alta.body));
  assert.ok(authBorradas.includes(sb[tag]), "el reintento borró su usuario de Auth");
  const limpia = await prisma.barberUser.findUniqueOrThrow({ where: { id: uid[tag] } });
  assert.equal(limpia.supabaseId, marcaLapida(uid[tag]), "y la marca quedó limpia");
});

test("r1 m1: el aviso de «fallo» dice la verdad (el correo NO quedó libre; soporte)", () => {
  for (const lang of ["es", "en"]) {
    const d = JSON.parse(readFileSync(path.resolve(__dirname, `../../../i18n/dictionaries/barber/admin.${lang}.json`), "utf8"));
    const txt: string = d.team.delete.doneEmailPending;
    assert.match(txt, lang === "es" ? /NO quedó libre/ : /NOT free/);
    assert.match(txt, lang === "es" ? /soporte/ : /support/);
    assert.doesNotMatch(txt, /tardará|will take a while/);
  }
});

test("carrera: un PATCH que leyó la cuenta ANTES de eliminarla no la revive", { skip }, async () => {
  const tag = "carrera";
  await persona(shopA, tag, "RECEPTION");
  // Otra transacción tiene la fila: el DELETE y luego el PATCH forman fila detrás.
  let soltar!: () => void;
  const suelta = new Promise<void>((res) => (soltar = res));
  const tenida = prisma.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT "id" FROM "barber_users" WHERE "id" = $1 FOR UPDATE`, uid[tag]);
    await suelta;
  }, { timeout: 15000 });
  // r1 m3 (nit): el 404 sale limpio, sin «prisma:error … Record to update not found» en el log.
  const ruido: string[] = [];
  const errOrig = console.error;
  const escOrig = process.stderr.write.bind(process.stderr);
  console.error = (...a: unknown[]) => { ruido.push(a.map(String).join(" ")); };
  process.stderr.write = ((c: string | Uint8Array, ...r: unknown[]) => { ruido.push(String(c)); return (escOrig as (...x: unknown[]) => boolean)(c, ...r); }) as typeof process.stderr.write;
  let d: Resp, p: Resp;
  try {
    const del = borrar(tag);
    await new Promise((r) => setTimeout(r, 400));
    const patch = como("dueno", "team/members/[id]", "PATCH", { params: { id: uid[tag] }, body: { isActive: false, firstName: "Revivida" } });
    await new Promise((r) => setTimeout(r, 400));
    soltar();
    await tenida;
    [d, p] = await Promise.all([del, patch]);
  } finally {
    console.error = errOrig;
    process.stderr.write = escOrig;
  }
  assert.deepEqual(ruido.filter((l) => /prisma:error|Record to update not found|P2025/.test(l)), [], "sin ruido de prisma en el log");
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(p.status, 404, `el PATCH llegó tarde: ${JSON.stringify(p.body)}`);
  const fila = await prisma.barberUser.findUniqueOrThrow({ where: { id: uid[tag] } });
  assert.ok(esCuentaEliminada(fila.supabaseId));
  assert.equal(fila.firstName, "Usuario eliminado", "nadie le cambió el nombre a la lápida");
  assert.equal(fila.isActive, false);
});

/** Una transacción aparte que tiene la fila de esa cuenta hasta que se suelte. */
function tenerFila(id: string): { soltar: () => void; listo: Promise<unknown> } {
  let soltar!: () => void;
  const suelta = new Promise<void>((res) => (soltar = res));
  const listo = prisma.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT "id" FROM "barber_users" WHERE "id" = $1 FOR UPDATE`, id);
    await suelta;
  }, { timeout: 15000 });
  return { soltar, listo };
}
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("r1 m3: carrera con «Sucursales»: un reparto de sedes que llega mientras se elimina da 404 y la lápida NO recibe accesos", { skip }, async () => {
  const tag = "sedes";
  await persona(shopA, tag, "RECEPTION");
  const t = tenerFila(uid[tag]);
  const del = borrar(tag);
  await espera(400);
  const put = como("dueno", "team/members/[id]/branches", "PUT", { params: { id: uid[tag] }, body: { branchIds: [sucA] } });
  await espera(400);
  t.soltar();
  await t.listo;
  const [d, p] = await Promise.all([del, put]);
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(p.status, 404, `el reparto llegó tarde: ${JSON.stringify(p.body)}`);
  assert.equal(await prisma.barberUserBranchAccess.count({ where: { userId: uid[tag] } }), 0, "la lápida sin accesos a otras sedes");
});

test("r1 m3: carrera del último administrador: eliminar a un Encargado mientras a otro le bajan el rol NO deja la sede sin nadie", { skip }, async () => {
  const sur = (await prisma.barbershop.create({
    data: { name: "Barbería Cuentas", slug: `${RUN}-sur`, plan: "PROFESIONAL", subscriptionStatus: "active", timezone: "America/Mexico_City", parentId: shopA, isMainBranch: false },
  })).id;
  extras.push(sur);
  await persona(sur, "gerX", "MANAGER");
  await persona(sur, "gerY", "MANAGER");
  const t = tenerFila(uid.gerY);
  const del = borrar("gerX");
  await espera(400);
  const bajar = como("dueno", "team/members/[id]", "PATCH", { params: { id: uid.gerY }, body: { role: "RECEPTION" } });
  await espera(400);
  t.soltar();
  await t.listo;
  const [d, b] = await Promise.all([del, bajar]);
  assert.deepEqual([d.status, b.status].sort(), [200, 409], `eliminar: ${d.status} ${JSON.stringify(d.body)} · bajar: ${b.status} ${JSON.stringify(b.body)}`);
  const admins = await prisma.barberUser.count({ where: { barbershopId: sur, isActive: true, role: "MANAGER" } });
  assert.equal(admins, 1, "queda exactamente un Encargado activo en la sucursal");
});

test("r1 m2: en /admin la cuenta eliminada sale «Eliminada», sin el correo inventado y con su último acceso", { skip }, async () => {
  const { getBarbershopDetailForAdmin } = await import("../admin");
  const det = await getBarbershopDetailForAdmin(shopA);
  const fila = det!.team.find((m) => m.id === uid.beto)!;
  assert.ok(fila, "la lápida sigue en la ficha de /admin");
  assert.equal(fila.eliminada, true);
  assert.equal(fila.email, "");
  assert.equal(fila.name, "Usuario eliminado (beto Prueba)");
  assert.equal(fila.lastLogin, "2026-11-20T18:00:00.000Z");
  const viva = det!.team.find((m) => m.id === uid.dueno)!;
  assert.equal(viva.eliminada, false);
  assert.ok(viva.email.endsWith("@test.local"));
  // Y la pantalla pinta «Eliminada» y no el correo (lectura de la fuente).
  const fuente = readFileSync(path.resolve(__dirname, "../../../app/admin/barberias/[id]/barbershop-detail-client.tsx"), "utf8");
  assert.ok(fuente.includes("m.eliminada ? \"—\" : m.email") && fuente.includes("Eliminada"));
});

test("rendimiento: con 200,000 ventas de OTRA barbería y 30,000 propias, contar y eliminar no recorren lo ajeno", { skip }, async () => {
  const tag = "pesado";
  await persona(shopA, tag, "RECEPTION");
  await ex(`INSERT INTO "barber_sales" ("id","barbershopId","subtotal","total","soldByUserId","updatedAt")
    SELECT $1 || g, $2, 10, 10, $3, now() FROM generate_series(1, 200000) g`, `${RUN}-ajena-`, shopB, uid.memoB);
  await ex(`INSERT INTO "barber_sales" ("id","barbershopId","subtotal","total","soldByUserId","updatedAt")
    SELECT $1 || g, $2, 10, 10, CASE WHEN g % 3 = 0 THEN $3 ELSE $4 END, now() FROM generate_series(1, 30000) g`, `${RUN}-propia-`, shopA, uid[tag], uid.dueno);
  await ex(`ANALYZE "barber_sales"`);
  const t0 = performance.now();
  const g = await como("dueno", "team/members/[id]", "GET", { params: { id: uid[tag] } });
  const tGet = performance.now() - t0;
  assert.equal(g.status, 200);
  assert.equal((g.body as { impacto: { registros: { ventas: number } } }).impacto.registros.ventas, 10000);
  const t1 = performance.now();
  const d = await borrar(tag);
  const tDel = performance.now() - t1;
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal((d.body as { registros: { ventas: number } }).registros.ventas, 10000);
  console.log(`[rendimiento] GET ${tGet.toFixed(0)} ms · DELETE ${tDel.toFixed(0)} ms`);
  assert.ok(tGet < 1000, `GET tardó ${tGet} ms`);
  assert.ok(tDel < 2000, `DELETE tardó ${tDel} ms`);
  // Las 10,000 ventas siguen, con su vendedor (la lápida).
  assert.equal(await prisma.barberSale.count({ where: { barbershopId: shopA, soldByUserId: uid[tag] } }), 10000);
});

test("en inglés la lápida dice «Deleted user (…)»", { skip }, async () => {
  await prisma.barbershop.update({ where: { id: shopA }, data: { locale: "en" } });
  try {
    const tag = "ingles";
    await persona(shopA, tag, "RECEPTION");
    assert.equal((await borrar(tag)).status, 200);
    const fila = await prisma.barberUser.findUniqueOrThrow({ where: { id: uid[tag] } });
    assert.equal(`${fila.firstName} ${fila.lastName}`, "Deleted user (ingles Prueba)");
  } finally {
    await prisma.barbershop.update({ where: { id: shopA }, data: { locale: "es" } });
  }
});

test("la baja (Activo apagado) sigue siendo por PATCH y reversible", { skip }, async () => {
  const baja = await como("dueno", "team/members/[id]", "PATCH", { params: { id: uid.nadie }, body: { isActive: false } });
  assert.equal(baja.status, 200);
  assert.equal((await como("nadie", "sales", "GET")).status, 401);
  assert.equal((await como("dueno", "team/members/[id]", "PATCH", { params: { id: uid.nadie }, body: { isActive: true } })).status, 200);
  assert.equal((await como("nadie", "sales", "GET")).status, 200);
});

// ── r2 (revisión de ws6-t5 + decisiones de Rafael) ───────────────────────

test("r2 M1: el rol de un Encargado lo cambia solo el dueño: la secuencia de t5 (403 → bajarlo → eliminar) se corta en el paso 2", { skip }, async () => {
  assert.equal(puedeCambiarRolDe("MANAGER", "MANAGER"), false);
  assert.equal(puedeCambiarRolDe("MANAGER", "OWNER"), true);
  assert.equal(puedeCambiarRolDe("RECEPTION", "MANAGER"), true);
  await persona(shopA, "enc3", "MANAGER");
  const vivo = () => prisma.barberUser.count({ where: { id: uid.enc3, supabaseId: sb.enc3, role: "MANAGER" } });
  // Paso 1: eliminarlo, 403.
  assert.equal((await borrar("enc3", "eliminar", "encargado")).status, 403);
  // Paso 2: bajarle el rol, 403 con el mensaje claro (a cualquier rol).
  for (const role of ["RECEPTION", "BARBER", "OWNER"]) {
    const p = await como("encargado", "team/members/[id]", "PATCH", { params: { id: uid.enc3 }, body: { role } });
    assert.equal(p.status, 403, `${role}: ${JSON.stringify(p.body)}`);
    assert.equal((p.body as { error: string }).error, MENSAJE_SOLO_DUENO_ROL_ENCARGADO);
  }
  // Paso 3: sigue sin poder eliminarlo.
  assert.equal((await borrar("enc3", "eliminar", "encargado")).status, 403);
  assert.equal(await vivo(), 1, "sigue siendo Encargado, con su acceso");

  // Permisos personales: aunque le quite TODO (también administrar el equipo), el rol sigue y eliminar sigue en 403.
  const sinNada = await como("encargado", "team/members/[id]/permissions", "PUT", { params: { id: uid.enc3 }, body: { permissions: [] } });
  assert.equal(sinNada.status, 200, JSON.stringify(sinNada.body));
  assert.equal((await borrar("enc3", "eliminar", "encargado")).status, 403, "sin permisos sigue siendo Encargado");
  await prisma.barberUser.update({ where: { id: uid.enc3 }, data: { permissionsOverride: [] } });

  // La baja (Activo apagado) sigue abierta: es reversible. Y de baja tampoco se elimina.
  assert.equal((await como("encargado", "team/members/[id]", "PATCH", { params: { id: uid.enc3 }, body: { isActive: false } })).status, 200);
  assert.equal((await borrar("enc3", "eliminar", "encargado")).status, 403, "de baja tampoco");
  assert.equal((await como("encargado", "team/members/[id]", "PATCH", { params: { id: uid.enc3 }, body: { isActive: true } })).status, 200);
  // Cambiarle el nombre sí (no es el rol).
  assert.equal((await como("encargado", "team/members/[id]", "PATCH", { params: { id: uid.enc3 }, body: { firstName: "enc3b" } })).status, 200);

  // Multi-sede: el Encargado de la matriz, entrando a la sucursal, tampoco le baja el rol al Encargado de ahí.
  const acc = await prisma.barberUserBranchAccess.create({ data: { userId: uid.encargado, barbershopId: sucA } });
  sesion.cookieSede = sucA; // entró a la sucursal con el selector de sede
  try {
    const p = await como("encargado", "team/members/[id]", "PATCH", { params: { id: uid.gerenteNorte }, body: { role: "RECEPTION" }, sede: sucA });
    assert.equal(p.status, 403, JSON.stringify(p.body));
    assert.equal((p.body as { error: string }).error, MENSAJE_SOLO_DUENO_ROL_ENCARGADO);
    const d = await como("encargado", "team/members/[id]", "DELETE", { params: { id: uid.gerenteNorte }, body: { confirmacion: "eliminar" }, sede: sucA });
    assert.equal(d.status, 403, JSON.stringify(d.body));
  } finally {
    sesion.cookieSede = null;
    await prisma.barberUserBranchAccess.delete({ where: { id: acc.id } });
  }
  assert.equal(await prisma.barberUser.count({ where: { id: uid.gerenteNorte, role: "MANAGER", isActive: true } }), 1);

  // El dueño sí.
  assert.equal((await como("dueno", "team/members/[id]", "PATCH", { params: { id: uid.enc3 }, body: { role: "RECEPTION" } })).status, 200);
  assert.equal((await como("dueno", "team/members/[id]", "PATCH", { params: { id: uid.enc3 }, body: { role: "MANAGER" } })).status, 200);
  assert.equal(await vivo(), 1);

  // La pantalla no ofrece el selector (misma regla).
  const ui = readFileSync(path.resolve(__dirname, "../../../components/barber/team/team-client.tsx"), "utf8");
  assert.ok(ui.includes("disabled={edit.id === team.selfUserId || rolBloqueado(edit.id)}"));
  assert.ok(ui.includes("!puedeCambiarRolDe(actual!, team.selfRole)"));
});

test("r2 M1: carrera: si el dueño lo sube a Encargado mientras un Encargado le cambia el rol, lo del Encargado NO se escribe (409)", { skip }, async () => {
  await persona(shopA, "rec3", "RECEPTION");
  const t = tenerFila(uid.rec3);
  const subir = como("dueno", "team/members/[id]", "PATCH", { params: { id: uid.rec3 }, body: { role: "MANAGER" } });
  await espera(400);
  const cambiar = como("encargado", "team/members/[id]", "PATCH", { params: { id: uid.rec3 }, body: { role: "BARBER" } });
  await espera(400);
  t.soltar();
  await t.listo;
  const [s, c] = await Promise.all([subir, cambiar]);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(c.status, 409, JSON.stringify(c.body));
  assert.equal((await prisma.barberUser.findUniqueOrThrow({ where: { id: uid.rec3 } })).role, "MANAGER");
});

const ENV_MP = {
  MERCADOPAGO_CLIENT_ID: "cliente-de-prueba",
  MERCADOPAGO_CLIENT_SECRET: "secreto-de-prueba",
  MERCADOPAGO_WEBHOOK_SECRET: "webhook-de-prueba",
  DATA_ENCRYPTION_KEY: "ab".repeat(32),
  NEXT_PUBLIC_APP_URL: "https://app.test",
};
async function conEnvMp<T>(fn: () => Promise<T>): Promise<T> {
  const antes = Object.fromEntries(Object.keys(ENV_MP).map((k) => [k, process.env[k]]));
  Object.assign(process.env, ENV_MP);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(antes)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
const filaMp = async () =>
  ((await prisma.$queryRawUnsafe(
    `SELECT mp_user_id, access_token, refresh_token, disconnected_at, connected_by_id FROM barber_mercadopago_accounts WHERE barbershop_id = $1`,
    shopA,
  )) as Array<{ mp_user_id: string; access_token: string | null; refresh_token: string | null; disconnected_at: Date | null; connected_by_id: string }>)[0];
async function conectarMp(por: string, token: string | null = null) {
  const { encryptField } = await import("@/lib/crypto/envelope");
  const acc = token ?? encryptField("APP_USR-prueba");
  const ref = token ?? encryptField("TG-prueba");
  await ex(
    `INSERT INTO barber_mercadopago_accounts (barbershop_id, mp_user_id, mp_nickname, live_mode, access_token, refresh_token, token_expires_at, connected_at, connected_by_id)
     VALUES ($1,'777','TIENDA',true,$2,$3,now() + interval '30 days',now(),$4)
     ON CONFLICT (barbershop_id) DO UPDATE SET mp_user_id = EXCLUDED.mp_user_id, access_token = EXCLUDED.access_token, refresh_token = EXCLUDED.refresh_token,
       token_expires_at = EXCLUDED.token_expires_at, connected_by_id = EXCLUDED.connected_by_id, disconnected_at = NULL`,
    shopA, acc, ref, por,
  );
}

test("r2 Mercado Pago: si la cuenta eliminada lo conectó, se DESCONECTA solo; el diálogo lo cuenta y lo destaca si es la cuenta de cobro", { skip }, async () => {
  await conEnvMp(async () => {
    // Un ex dueño (solo el dueño conecta Mercado Pago) al que ya le bajaron el rol.
    await persona(shopA, "exdueno", "MANAGER");
    await conectarMp(uid.exdueno);
    const { estadoCuentaMp, desconectarSiLaConecto } = await import("../mercadopago");
    assert.equal((await estadoCuentaMp(shopA)).connected, true, "la barbería cobra con ella");

    const g = await como("dueno", "team/members/[id]", "GET", { params: { id: uid.exdueno } });
    assert.equal(g.status, 200, JSON.stringify(g.body));
    assert.deepEqual((g.body as { impacto: { mercadoPago: unknown } }).impacto.mercadoPago, { cobro: true, pedidosEnCurso: 0 });
    // Quien no lo conectó: nada de Mercado Pago en su diálogo.
    const otro = await como("dueno", "team/members/[id]", "GET", { params: { id: uid.nadie } });
    assert.equal((otro.body as { impacto: { mercadoPago: unknown } }).impacto.mercadoPago, null);
    // Condicionado a connected_by_id: con OTRA cuenta no se toca.
    assert.equal(await desconectarSiLaConecto(uid.nadie, [shopA]), null);
    assert.ok((await filaMp()).access_token, "sigue conectada");

    const r = await borrar("exdueno");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((r.body as { mercadoPago: string }).mercadoPago, "desconectado");
    const f = await filaMp();
    assert.equal(f.access_token, null);
    assert.equal(f.refresh_token, null);
    assert.ok(f.disconnected_at, "con fecha de desconexión");
    assert.equal(f.mp_user_id, "777", "la fila dice con qué cuenta estuvo conectada");
    assert.equal((await estadoCuentaMp(shopA)).connected, false, "la tienda ya no ofrece pagar en línea");

    // Guardada pero hoy SIN cobrar (token ilegible: «vuelve a conectar»): se cuenta, sin destacar.
    await persona(shopA, "exdueno2", "MANAGER");
    await conectarMp(uid.exdueno2, "v1:roto");
    const g2 = await como("dueno", "team/members/[id]", "GET", { params: { id: uid.exdueno2 } });
    assert.deepEqual((g2.body as { impacto: { mercadoPago: unknown } }).impacto.mercadoPago, { cobro: false, pedidosEnCurso: 0 });
  });
  // El diálogo: destacado (Banner de peligro) solo si es la cuenta de cobro.
  const dlg = readFileSync(path.resolve(__dirname, "../../../components/barber/team/eliminar-cuenta-dialog.tsx"), "utf8");
  assert.ok(dlg.includes(`impacto.mercadoPago.cobro ? (`) && dlg.includes(`t("team.delete.goneMpCobro")`));
});

test("r2 Mercado Pago: si la base falla al desconectarlo: 3 intentos, el aviso dice «pendiente» y se reintenta solo al abrir Equipo", { skip }, async () => {
  const seq = `${RUN}_mp_intentos`;
  const fn = `${RUN}_mp_falla`;
  await conEnvMp(() => conectarMp(uid.exdueno2));
  await ex(`CREATE SEQUENCE ${seq}`);
  await ex(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM nextval('${seq}'); RAISE EXCEPTION 'falla simulada'; END $$`);
  await ex(`CREATE TRIGGER ${fn} BEFORE UPDATE ON barber_mercadopago_accounts FOR EACH ROW WHEN (OLD.connected_by_id = '${uid.exdueno2}') EXECUTE FUNCTION ${fn}()`);
  try {
    const r = await borrar("exdueno2");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((r.body as { mercadoPago: string }).mercadoPago, "pendiente");
    assert.equal(await n(`SELECT last_value::int AS n FROM ${seq}`), 3, "3 intentos");
    assert.ok((await filaMp()).access_token, "todavía conectada");
    assert.ok(esCuentaEliminada((await prisma.barberUser.findUniqueOrThrow({ where: { id: uid.exdueno2 } })).supabaseId), "la cuenta igual quedó eliminada");
  } finally {
    await ex(`DROP TRIGGER IF EXISTS ${fn} ON barber_mercadopago_accounts`);
    await ex(`DROP FUNCTION IF EXISTS ${fn}()`);
    await ex(`DROP SEQUENCE IF EXISTS ${seq}`);
  }
  // Alguien abre Equipo: se reintenta.
  const lista = await como("dueno", "team/members", "GET");
  assert.equal(lista.status, 200, JSON.stringify(lista.body));
  assert.equal((await filaMp()).access_token, null, "ya desconectada");
  const es = JSON.parse(readFileSync(path.resolve(__dirname, "../../../i18n/dictionaries/barber/admin.es.json"), "utf8"));
  assert.match(es.team.delete.doneMpPending, /NO se pudo desconectar/);
});

// ── r3 (revisión de ws6-t3: m1, «un pago que ya se cobró nunca se pierde») ─

async function pedidoTienda(sede: string, total: number, preferenceId: string | null): Promise<string> {
  const id = randomUUID();
  await ex(
    `INSERT INTO barber_product_orders (id, barbershop_id, branch_id, folio, client_name, client_phone, items, total, status, pay_method, mp_preference_id, created_at, updated_at)
     VALUES ($1,$2,$2,$3,'Cliente Prueba','5512345678',$4::jsonb,$5,'PENDING','MERCADOPAGO',$6,now() - interval '1 hour',now())`,
    id, sede, `F-${id.slice(0, 6)}`, JSON.stringify([{ name: "Cera", unitPrice: total, qty: 1 }]), total, preferenceId,
  );
  return id;
}
const pagoMp = (id: string, ref: string, monto: number) =>
  ({ id, status: "approved", externalReference: ref, transactionAmount: monto, currencyId: "MXN", transactionAmountRefunded: 0, collectorId: "777" }) as never;
const tokensOtra = { accessToken: "APP_USR-otra", refreshToken: "TG-otra", expiresIn: 3600, userId: "888", liveMode: true };

test("r3: un pago de la tienda EN CURSO al eliminar la cuenta se aplica igual: la cuenta pasa a «retiro» (no cobra, solo verifica) y se borra al terminar", { skip }, async () => {
  await conEnvMp(async () => {
    const { estadoCuentaMp, crearLinkDePedido, aplicarPagoDePedido, guardarConexion, BarberMpRetiroError } = await import("../mercadopago");
    await persona(shopA, "exdueno3", "MANAGER");
    await conectarMp(uid.exdueno3);
    // Un cliente ya está en el checkout de Mercado Pago (liga creada con ESA cuenta), en la sucursal.
    const enCheckout = await pedidoTienda(sucA, 250, `${RUN}-pref`);
    const sinLiga = await pedidoTienda(shopA, 120, null); // no ha tocado «Pagar»: no cuenta

    const g = await como("dueno", "team/members/[id]", "GET", { params: { id: uid.exdueno3 } });
    assert.deepEqual((g.body as { impacto: { mercadoPago: unknown } }).impacto.mercadoPago, { cobro: true, pedidosEnCurso: 1 });

    const red = fetchExternos.length;
    const r = await borrar("exdueno3");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((r.body as { mercadoPago: string }).mercadoPago, "retiro");
    // Ya NO cobra: la tienda no ofrece pagar, no hay ligas nuevas y la abierta se cierra en Mercado Pago.
    assert.equal((await estadoCuentaMp(shopA)).connected, false);
    const liga = await crearLinkDePedido(
      { orderId: sinLiga },
      { plataformaLista: () => true, baseUrl: () => "https://app.test", crearPreferencia: async () => ({ id: "nueva", initPoint: "https://mp.test/x" }) as never },
    );
    assert.deepEqual(liga, { ok: false, error: "sin_mp" });
    assert.ok(fetchExternos.slice(red).some((u) => u.includes(`/checkout/preferences/${RUN}-pref`)), "se intentó cerrar la liga abierta");
    // …pero guarda el token para verificar.
    const f = await filaMp();
    assert.ok(f.access_token && f.disconnected_at, "retiro: token guardado y fecha de desconexión");
    // Mientras tanto, conectar OTRA cuenta borraría el único token que verifica ese pago: espera.
    await assert.rejects(guardarConexion({ rootId: shopA, barberUserId: uid.dueno, tokens: tokensOtra, cuenta: null }), BarberMpRetiroError);

    // El aviso del pago llega (el cliente pagó en el checkout): se verifica con el token guardado y se aplica.
    const tokensUsados: string[] = [];
    const ap = await aplicarPagoDePedido(
      { orderId: enCheckout, paymentId: "9001", cuentaDelLink: "777" },
      { consultarPago: async (token, id) => { tokensUsados.push(token); return pagoMp(id, enCheckout, 250); } },
    );
    assert.deepEqual(ap, { aplicado: true, estado: "PAID_ONLINE" });
    assert.deepEqual(tokensUsados, ["APP_USR-prueba"], "verificado con SU cuenta (la que cobró)");
    const [pedido] = (await prisma.$queryRawUnsafe(`SELECT status::text AS status, mp_payment_id FROM barber_product_orders WHERE id = $1`, enCheckout)) as Array<{ status: string; mp_payment_id: string }>;
    assert.deepEqual(pedido, { status: "PAID_ONLINE", mp_payment_id: "9001" });
    // Era el último: el token ya se borró, y ahora sí se puede conectar otra cuenta.
    assert.equal((await filaMp()).access_token, null, "fin del retiro");
    await guardarConexion({ rootId: shopA, barberUserId: uid.dueno, tokens: tokensOtra, cuenta: null });
    assert.equal((await estadoCuentaMp(shopA)).connected, true);
  });
});

test("r3: el retiro también termina al abrir Equipo cuando los pedidos en curso se cancelan; reconectar la MISMA cuenta se puede al momento", { skip }, async () => {
  await conEnvMp(async () => {
    const { estadoCuentaMp, guardarConexion } = await import("../mercadopago");
    await persona(shopA, "exdueno4", "MANAGER");
    await conectarMp(uid.exdueno4);
    const p1 = await pedidoTienda(shopA, 300, `${RUN}-pref4`);
    const r = await borrar("exdueno4");
    assert.equal((r.body as { mercadoPago: string }).mercadoPago, "retiro");
    // La MISMA cuenta (777) sí se reconecta ya: el token nuevo verifica igual.
    await guardarConexion({ rootId: shopA, barberUserId: uid.dueno, tokens: { ...tokensOtra, userId: "777" }, cuenta: null });
    assert.equal((await estadoCuentaMp(shopA)).connected, true);
    // Otra vez en retiro (otra persona), y el pedido se cancela: al abrir Equipo, se borra.
    await persona(shopA, "exdueno5", "MANAGER");
    await conectarMp(uid.exdueno5);
    assert.equal(((await borrar("exdueno5")).body as { mercadoPago: string }).mercadoPago, "retiro");
    await ex(`UPDATE barber_product_orders SET status = 'CANCELLED' WHERE id = $1`, p1);
    assert.ok((await filaMp()).access_token, "sigue en retiro hasta que alguien abra Equipo");
    assert.equal((await como("dueno", "team/members", "GET")).status, 200);
    assert.equal((await filaMp()).access_token, null, "retiro terminado");
  });
});

test("r2 m2: el Google que una lápida dejó conectado (el proceso murió tras el commit) se desconecta al abrir Equipo; el de otra persona no", { skip }, async () => {
  const fichaPepe = (await prisma.barber.create({ data: { barbershopId: shopA, name: "Pepe", commissionType: "COMMISSION", commissionPct: new Prisma.Decimal(50) } })).id;
  // Beto ya es lápida (prueba «ELIMINAR a Beto»).
  assert.ok(esCuentaEliminada((await prisma.barberUser.findUniqueOrThrow({ where: { id: uid.beto } })).supabaseId));
  await ex(`INSERT INTO "barber_google_calendar_accounts" ("barber_id","barbershop_id","connected_by_id","google_email","access_token","refresh_token","token_expires_at") VALUES ($1,$2,$3,'beto2@gmail.test','acceso-pepe','refresco-pepe',now() + interval '1 hour')`, fichaPepe, shopA, uid.beto);
  const lista = await como("dueno", "team/members", "GET");
  assert.equal(lista.status, 200);
  const g = (id: string) => n(`SELECT COUNT(*)::int AS n FROM barber_google_calendar_accounts WHERE barber_id = $1 AND refresh_token IS NOT NULL`, id);
  assert.equal(await g(fichaPepe), 0, "la de la lápida se desconectó");
  assert.equal(await g(fichaLalo), 1, "la que conectó el dueño sigue");
});

test("r2 m1: si otra persona reconecta ese Google entre la lectura y el UPDATE, no se le desconecta", { skip }, async () => {
  const { desconectarGoogle, puertosPrisma } = await import("../google-calendar");
  const ficha = (await prisma.barber.create({ data: { barbershopId: shopA, name: "Quique", commissionType: "COMMISSION", commissionPct: new Prisma.Decimal(50) } })).id;
  await ex(`INSERT INTO "barber_google_calendar_accounts" ("barber_id","barbershop_id","connected_by_id","google_email","access_token","refresh_token","token_expires_at") VALUES ($1,$2,$3,'viejo@gmail.test','acceso-viejo','refresco-viejo',now() + interval '1 hour')`, ficha, shopA, uid.nadie);
  const reales = puertosPrisma(prisma);
  const puertos = {
    ...reales,
    async leerCuenta(id: string) {
      const f = await reales.leerCuenta(id);
      // Justo después de leer, el dueño la reconecta con SU Google.
      await ex(`UPDATE barber_google_calendar_accounts SET connected_by_id = $2, refresh_token = 'refresco-nuevo', google_email = 'dueno@gmail.test' WHERE barber_id = $1`, id, uid.dueno);
      return f;
    },
  };
  const hizo = await desconectarGoogle(ficha, { puertos, fetch: async () => new Response("{}") }, uid.nadie);
  assert.equal(hizo, false);
  const [f] = (await prisma.$queryRawUnsafe(`SELECT refresh_token, connected_by_id FROM barber_google_calendar_accounts WHERE barber_id = $1`, ficha)) as Array<{ refresh_token: string; connected_by_id: string }>;
  assert.deepEqual(f, { refresh_token: "refresco-nuevo", connected_by_id: uid.dueno }, "la conexión nueva sigue");
  // Y si ya al leer era de otra persona, ni se intenta.
  assert.equal(await desconectarGoogle(ficha, { fetch: async () => { throw new Error("no debía llamar"); } }, uid.nadie), false);
});

test("a la red solo se intentó revocar el Google de Beto (y el arnés lo cortó)", () => {
  // r3: más el intento de cerrar las ligas abiertas de una cuenta en retiro.
  assert.deepEqual(
    fetchExternos.filter((u) => !u.startsWith("https://oauth2.googleapis.com/revoke") && !u.startsWith("https://api.mercadopago.com/checkout/preferences/")),
    [],
  );
});
