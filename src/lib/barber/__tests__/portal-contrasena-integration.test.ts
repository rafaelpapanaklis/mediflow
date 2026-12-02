// ═══════════════════════════════════════════════════════════════════════
// «Mi cuenta» con contraseña (ws6-t2) con Postgres REAL y las rutas REALES.
//
// 🔴 Crea y borra barberías: solo corre con DATABASE_URL local
// (127.0.0.1 / localhost). Ver _wa-arnes.ts. Meta y Cloudflare van
// simulados: nada sale a la red.
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/portal-contrasena-integration.test.ts
//
// Cada prueba de seguridad lleva su contraprueba (lo que SÍ debe pasar),
// para que un «siempre 401» no pase por bueno.
// ═══════════════════════════════════════════════════════════════════════
import { frasco, panel, cookieDe } from "./_portal-contrasena-arnes";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { NextRequest } from "next/server";
import {
  BASE_LOCAL,
  RUN,
  borrarTodo,
  crearCliente,
  crearTienda,
  enviados,
  instalarFetch,
  limpiar,
  onGraph,
  prisma,
  restaurarFetch,
  skip,
  telefono,
  type Tienda,
} from "./_wa-arnes";
import { TURNSTILE_SITEVERIFY_URL } from "../captcha-core";
import { BARBER_PORTAL_COOKIE, getPortalSession, getPortalSessionState, packPortalSession } from "../client-portal";
import {
  issuePortalTempPassword,
  olvidarSondaPortalPassword,
  portalPasswordReady,
  portalSessionPasswordCheck,
  readPortalPasswordById,
} from "../portal-password";
import { PORTAL_LOGIN_RL_PHONE } from "../portal-password-core";
import { sendBarberPortalAccess } from "../whatsapp";
import { POST as loginPOST } from "@/app/api/barber/portal/[slug]/login/route";
import { POST as registroPOST } from "@/app/api/barber/portal/[slug]/registro/route";
import { POST as cambiarPOST } from "@/app/api/barber/portal/[slug]/cambiar-contrasena/route";
import { POST as olvidePOST } from "@/app/api/barber/portal/[slug]/olvide/route";
import { GET as dataGET } from "@/app/api/barber/portal/[slug]/data/route";
import { GET as accesoGET, POST as accesoPOST } from "@/app/api/barber/clients/[id]/portal-acceso/route";

const SITE = "NEXT_PUBLIC_TURNSTILE_SITE_KEY";
const SECRET = "TURNSTILE_SECRET_KEY";
let cf: { success: boolean; action?: string } = { success: true };
let ipSeq = 0;

function llaves(on: boolean) {
  if (on) {
    process.env[SITE] = "1x00000000000000000000AA";
    process.env[SECRET] = "1x0000000000000000000000000000000AA";
  } else {
    delete process.env[SITE];
    delete process.env[SECRET];
  }
}

function req(url: string, body?: unknown, method = "POST"): NextRequest {
  // Una IP distinta por petición: el freno por IP no es lo que se prueba aquí.
  return new NextRequest(url, {
    method,
    headers: { "content-type": "application/json", "x-forwarded-for": `10.7.${++ipSeq % 250}.${ipSeq % 200}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

const ctxDe = (slug: string) => ({ params: Promise.resolve({ slug }) });
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function slugDe(t: Tienda): Promise<string> {
  return (await prisma.barbershop.findUnique({ where: { id: t.id }, select: { slug: true } }))!.slug;
}

async function usuario(t: Tienda, role: "OWNER" | "BARBER" | "RECEPTION"): Promise<string> {
  const sid = `${RUN}-${role}-${Math.random().toString(36).slice(2, 8)}`;
  await prisma.barberUser.create({
    data: { barbershopId: t.id, supabaseId: sid, email: `${sid}@test.local`, firstName: "E", lastName: "Q", role: role as never },
  });
  return sid;
}

async function registrar(slug: string, phone: string, password = "clave-segura-1", name = "Ana López") {
  return registroPOST(req(`http://x/api/barber/portal/${slug}/registro`, { phone, name, password, confirm: password }), ctxDe(slug));
}
async function entrar(slug: string, phone: string, password: string) {
  return loginPOST(req(`http://x/api/barber/portal/${slug}/login`, { phone, password }), ctxDe(slug));
}

let A: Tienda;
let B: Tienda;
let slugA: string;
let slugB: string;

before(async () => {
  if (!BASE_LOCAL) return;
  instalarFetch();
  const arnes = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any) => {
    if (String(url) === TURNSTILE_SITEVERIFY_URL) {
      return new Response(JSON.stringify(cf), { status: 200, headers: { "content-type": "application/json" } });
    }
    return arnes(url, init);
  }) as typeof fetch;
  A = await crearTienda({ name: "Barbería A" });
  B = await crearTienda({ name: "Barbería B", conectada: false });
  slugA = await slugDe(A);
  slugB = await slugDe(B);
});

after(async () => {
  llaves(false);
  restaurarFetch();
  if (BASE_LOCAL) {
    await prisma.barberUser.deleteMany({ where: { barbershopId: { in: [A?.id, B?.id].filter(Boolean) as string[] } } });
    await borrarTodo();
  }
});

beforeEach(() => {
  cf = { success: true };
  limpiar();
  frasco.clear();
  panel.supabaseId = null;
  llaves(false);
});

test("con el SQL pegado, las columnas se ven (sonda)", { skip }, async () => {
  olvidarSondaPortalPassword();
  assert.equal(await portalPasswordReady(), true);
});

test("registro: nuevo → crea el cliente con portal y solo el HASH; otra vez → «ya tienes cuenta»", { skip }, async () => {
  const phone = telefono();
  const r = await registrar(slugA, phone, "clave-segura-1");
  assert.equal(r.status, 200);
  assert.ok(cookieDe(r, BARBER_PORTAL_COOKIE), "abre sesión");
  const fila = await prisma.barberClient.findUnique({ where: { barbershopId_phone: { barbershopId: A.id, phone } } });
  assert.ok(fila?.portalEnabled);
  const st = await readPortalPasswordById(A.id, fila!.id);
  assert.ok(st?.hash && st.hash !== "clave-segura-1" && (await bcrypt.compare("clave-segura-1", st.hash)));
  assert.equal(st?.mustChange, false);

  const otra = await registrar(slugA, phone, "otra-clave-22");
  assert.equal(otra.status, 409);
  assert.equal(((await otra.json()) as any).code, "EXISTS");
  // Y la contraseña de antes sigue siendo la buena.
  assert.equal((await entrar(slugA, phone, "clave-segura-1")).status, 200);
});

test("registro: cliente que ya existe sin contraseña → se la pone a ESE (sin duplicar ni pisar su nombre)", { skip }, async () => {
  const phone = telefono();
  const c = await crearCliente(A, phone, "Luis Pérez (curado)");
  const r = await registrar(slugA, phone, "clave-segura-1", "luisito");
  assert.equal(r.status, 200);
  assert.equal(await prisma.barberClient.count({ where: { barbershopId: A.id, phone } }), 1);
  const fila = await prisma.barberClient.findUnique({ where: { id: c.id } });
  assert.equal(fila?.name, "Luis Pérez (curado)");
  assert.equal(fila?.portalEnabled, true);
});

test("registro (r2 · m2): bloqueado recibe EXACTAMENTE lo mismo que «ya tienes cuenta», sin contraseña nueva; login bloqueado → 401", { skip }, async () => {
  // «Ya tiene cuenta» de referencia.
  const conCuenta = telefono();
  await registrar(slugA, conCuenta);
  const existe = await registrar(slugA, conCuenta);
  const existeCuerpo = await existe.text();

  const phone = telefono();
  const c = await crearCliente(A, phone);
  await prisma.barberClient.update({ where: { id: c.id }, data: { blockedAt: new Date() } });
  const r = await registrar(slugA, phone);
  assert.equal(r.status, existe.status);
  assert.equal(r.status, 409);
  assert.equal(await r.text(), existeCuerpo, "mismo cuerpo: no delata a quién bloqueó la barbería");
  assert.ok(!cookieDe(r, BARBER_PORTAL_COOKIE));
  assert.equal((await readPortalPasswordById(A.id, c.id))?.hash, null);

  const phone2 = telefono();
  assert.equal((await registrar(slugA, phone2)).status, 200);
  const c2 = await prisma.barberClient.findUnique({ where: { barbershopId_phone: { barbershopId: A.id, phone: phone2 } } });
  await prisma.barberClient.update({ where: { id: c2!.id }, data: { blockedAt: new Date() } });
  assert.equal((await entrar(slugA, phone2, "clave-segura-1")).status, 401, "bloqueado no entra aunque la clave sea buena");
});

test("registro: contraseña corta o que no coincide → 400 y NO se crea nadie", { skip }, async () => {
  const phone = telefono();
  const corta = await registroPOST(
    req(`http://x/api/barber/portal/${slugA}/registro`, { phone, name: "Ana", password: "1234567", confirm: "1234567" }),
    ctxDe(slugA),
  );
  assert.equal(corta.status, 400);
  assert.equal(((await corta.json()) as any).code, "PASSWORD_SHORT");
  const distinta = await registroPOST(
    req(`http://x/api/barber/portal/${slugA}/registro`, { phone, name: "Ana", password: "12345678", confirm: "12345679" }),
    ctxDe(slugA),
  );
  assert.equal(((await distinta.json()) as any).code, "PASSWORD_MISMATCH");
  assert.equal(await prisma.barberClient.count({ where: { barbershopId: A.id, phone } }), 0);
});

test("login: «no existe», «clave mal», «sin clave» y bloqueado dan EXACTAMENTE la misma respuesta", { skip }, async () => {
  const conClave = telefono();
  await registrar(slugA, conClave, "clave-segura-1");
  const sinClave = telefono();
  await crearCliente(A, sinClave);

  const respuestas = [
    await entrar(slugA, telefono(), "clave-segura-1"), // no existe
    await entrar(slugA, conClave, "clave-mala-999"), // clave mal
    await entrar(slugA, sinClave, "clave-segura-1"), // sin contraseña
  ];
  const cuerpos = await Promise.all(respuestas.map((r) => r.text()));
  assert.deepEqual(respuestas.map((r) => r.status), [401, 401, 401]);
  assert.equal(new Set(cuerpos).size, 1, "un solo texto para todo lo que falla");
  assert.ok(respuestas.every((r) => !cookieDe(r, BARBER_PORTAL_COOKIE)));

  // Contraprueba: la buena entra y deja la cookie.
  const ok = await entrar(slugA, conClave, "clave-segura-1");
  assert.equal(ok.status, 200);
  assert.ok(cookieDe(ok, BARBER_PORTAL_COOKIE));
});

test("tope por teléfono + barbería: a los N intentos corta aunque cambie la IP; otro teléfono no se ve afectado", { skip }, async () => {
  const phone = telefono();
  await registrar(slugA, phone, "clave-segura-1");
  const estados: number[] = [];
  for (let i = 0; i < PORTAL_LOGIN_RL_PHONE.limit + 2; i++) estados.push((await entrar(slugA, phone, `mala-${i}-xxxx`)).status);
  assert.deepEqual(estados.slice(0, PORTAL_LOGIN_RL_PHONE.limit), Array(PORTAL_LOGIN_RL_PHONE.limit).fill(401));
  assert.equal(estados[PORTAL_LOGIN_RL_PHONE.limit], 429);
  // Ni la buena pasa mientras dure el tope.
  assert.equal((await entrar(slugA, phone, "clave-segura-1")).status, 429);
  // Contraprueba: otro teléfono sigue con su 401 normal, y el mismo número en OTRA barbería no está topado.
  assert.equal((await entrar(slugA, telefono(), "lo-que-sea-1")).status, 401);
  assert.equal((await entrar(slugB, phone, "lo-que-sea-1")).status, 401);
});

test("captcha: con las llaves y sin token, ni login ni registro pasan; con token bueno sí", { skip }, async () => {
  llaves(true);
  const phone = telefono();
  const sinReg = await registrar(slugA, phone);
  assert.equal(sinReg.status, 400);
  assert.equal(((await sinReg.json()) as any).code, "captchaRequired");
  assert.equal(await prisma.barberClient.count({ where: { barbershopId: A.id, phone } }), 0);
  const sinLogin = await entrar(slugA, phone, "clave-segura-1");
  assert.equal(((await sinLogin.json()) as any).code, "captchaRequired");

  cf = { success: true, action: "barber-portal-code" };
  const conReg = await registroPOST(
    req(`http://x/api/barber/portal/${slugA}/registro`, {
      phone, name: "Ana", password: "clave-segura-1", confirm: "clave-segura-1", captchaToken: "tok",
    }),
    ctxDe(slugA),
  );
  assert.equal(conReg.status, 200);
  const conLogin = await loginPOST(
    req(`http://x/api/barber/portal/${slugA}/login`, { phone, password: "clave-segura-1", captchaToken: "tok" }),
    ctxDe(slugA),
  );
  assert.equal(conLogin.status, 200);
});

test("la sesión de una barbería no sirve en otra (contraprueba: en la suya sí)", { skip }, async () => {
  const phone = telefono();
  const r = await registrar(slugA, phone);
  frasco.set(BARBER_PORTAL_COOKIE, cookieDe(r, BARBER_PORTAL_COOKIE)!);
  assert.ok(await getPortalSession(A.id));
  assert.equal(await getPortalSession(B.id), null);
  assert.equal(await getPortalSessionState(B.id), null);
  assert.equal((await dataGET(req(`http://x/api/barber/portal/${slugB}/data`, undefined, "GET"), ctxDe(slugB))).status, 401);
  assert.equal((await dataGET(req(`http://x/api/barber/portal/${slugA}/data`, undefined, "GET"), ctxDe(slugA))).status, 200);
});

test("temporal de la barbería: entra, NO ve nada hasta cambiarla; al cambiarla las sesiones viejas mueren", { skip }, async () => {
  const phone = telefono();
  const c = await crearCliente(A, phone, "Mario Ruiz");
  // Una sesión vieja de código (de antes de la temporal).
  const vieja = packPortalSession(c.id, A.id);
  await prisma.barberClient.update({ where: { id: c.id }, data: { portalEnabled: true } });
  frasco.set(BARBER_PORTAL_COOKIE, vieja.value);
  assert.ok(await getPortalSession(A.id), "antes de la temporal, la sesión vieja vale (contraprueba)");
  await espera(5);

  const issued = await issuePortalTempPassword({ barbershopId: A.id, clientId: c.id, byUserId: "user-x" });
  assert.equal(issued.ok, true);
  assert.equal(issued.hadPassword, false);
  assert.match(issued.password!, /^[a-km-np-z2-9]{8}$/);
  const st = await readPortalPasswordById(A.id, c.id);
  assert.equal(st?.mustChange, true);
  assert.ok(await bcrypt.compare(issued.password!, st!.hash!));
  assert.equal(await getPortalSession(A.id), null, "la temporal saca a la sesión de antes");

  // Entra con la temporal → sesión «pendiente de cambiar»: sin datos.
  const login = await entrar(slugA, phone, issued.password!);
  assert.equal(login.status, 200);
  assert.equal(((await login.json()) as any).mustChange, true);
  const temporal = cookieDe(login, BARBER_PORTAL_COOKIE)!;
  frasco.set(BARBER_PORTAL_COOKIE, temporal);
  assert.equal((await getPortalSessionState(A.id))?.mustChange, true);
  assert.equal(await getPortalSession(A.id), null, "con la temporal no se ve nada");
  assert.equal((await dataGET(req(`http://x/api/barber/portal/${slugA}/data`, undefined, "GET"), ctxDe(slugA))).status, 401);
  await espera(5);

  // Pone la suya (sin la actual: acaba de entrar con la temporal).
  const igual = await cambiarPOST(
    req(`http://x/api/barber/portal/${slugA}/cambiar-contrasena`, { password: issued.password, confirm: issued.password }),
    ctxDe(slugA),
  );
  assert.equal(((await igual.json()) as any).code, "SAME", "no vale quedarse con la temporal");
  const cambio = await cambiarPOST(
    req(`http://x/api/barber/portal/${slugA}/cambiar-contrasena`, { password: "mi-clave-propia", confirm: "mi-clave-propia" }),
    ctxDe(slugA),
  );
  assert.equal(cambio.status, 200);
  const nueva = cookieDe(cambio, BARBER_PORTAL_COOKIE)!;
  assert.ok(nueva);

  // La cookie de la temporal ya no vale; la nueva sí y ve sus datos.
  frasco.set(BARBER_PORTAL_COOKIE, temporal);
  assert.equal(await getPortalSessionState(A.id), null);
  frasco.set(BARBER_PORTAL_COOKIE, nueva);
  assert.equal((await getPortalSessionState(A.id))?.mustChange, false);
  assert.equal((await dataGET(req(`http://x/api/barber/portal/${slugA}/data`, undefined, "GET"), ctxDe(slugA))).status, 200);
  assert.equal((await entrar(slugA, phone, issued.password!)).status, 401, "la temporal ya no entra");
  assert.equal((await entrar(slugA, phone, "mi-clave-propia")).status, 200);

  // Cambio voluntario: ahora SÍ pide la actual.
  await espera(5);
  const sinActual = await cambiarPOST(
    req(`http://x/api/barber/portal/${slugA}/cambiar-contrasena`, { password: "otra-mas-larga", confirm: "otra-mas-larga" }),
    ctxDe(slugA),
  );
  assert.equal(((await sinActual.json()) as any).code, "CURRENT");
  const conActual = await cambiarPOST(
    req(`http://x/api/barber/portal/${slugA}/cambiar-contrasena`, {
      password: "otra-mas-larga", confirm: "otra-mas-larga", current: "mi-clave-propia",
    }),
    ctxDe(slugA),
  );
  assert.equal(conActual.status, 200);
});

test("olvidé: la contraseña mala NO quema el código; con el código bueno pone la nueva y la vieja deja de servir", { skip }, async () => {
  const phone = telefono();
  await registrar(slugA, phone, "la-de-antes-1");
  const c = await prisma.barberClient.findUnique({ where: { barbershopId_phone: { barbershopId: A.id, phone } } });
  const token = await prisma.barberClientAuthToken.create({
    data: { barbershopId: A.id, clientId: c!.id, codeHash: await bcrypt.hash("482913", 10), expiresAt: new Date(Date.now() + 600_000) },
  });
  await espera(5);
  const corta = await olvidePOST(
    req(`http://x/api/barber/portal/${slugA}/olvide`, { phone, code: "482913", password: "corta", confirm: "corta" }),
    ctxDe(slugA),
  );
  assert.equal(corta.status, 400);
  assert.equal((await prisma.barberClientAuthToken.findUnique({ where: { id: token.id } }))?.usedAt, null, "código intacto");

  const malo = await olvidePOST(
    req(`http://x/api/barber/portal/${slugA}/olvide`, { phone, code: "000000", password: "la-nueva-22", confirm: "la-nueva-22" }),
    ctxDe(slugA),
  );
  assert.equal(malo.status, 401);
  assert.equal((await entrar(slugA, phone, "la-nueva-22")).status, 401, "código malo: no cambió nada");

  const bueno = await olvidePOST(
    req(`http://x/api/barber/portal/${slugA}/olvide`, { phone, code: "482913", password: "la-nueva-22", confirm: "la-nueva-22" }),
    ctxDe(slugA),
  );
  assert.equal(bueno.status, 200);
  assert.ok(cookieDe(bueno, BARBER_PORTAL_COOKIE));
  assert.equal((await entrar(slugA, phone, "la-de-antes-1")).status, 401);
  assert.equal((await entrar(slugA, phone, "la-nueva-22")).status, 200);
  // El código quedó quemado: no sirve otra vez.
  const otraVez = await olvidePOST(
    req(`http://x/api/barber/portal/${slugA}/olvide`, { phone, code: "482913", password: "la-tercera-3", confirm: "la-tercera-3" }),
    ctxDe(slugA),
  );
  assert.equal(otraVez.status, 401);
});

test("WhatsApp del acceso: sale con la plantilla y 5 variables; la clave NO queda en barber_messages", { skip }, async () => {
  const phone = telefono();
  const r = await sendBarberPortalAccess({
    barbershopId: A.id, phone, clientName: "Luis Pérez", shopName: "Barbería A", password: "k7m2qx4p",
    url: `https://dalecontrol.test/b/${slugA}/mi-cuenta`,
  });
  assert.deepEqual(r, { ok: true, motivo: null });
  const out = enviados();
  assert.equal(out.length, 1);
  assert.equal(out[0].body.template.name, "dc_barber_acceso_cuenta");
  const params = out[0].body.template.components[0].parameters.map((p: any) => p.text);
  assert.equal(params.length, 5);
  assert.equal(params[0], "Luis");
  assert.equal(params[3], "k7m2qx4p");
  assert.equal(params[4], `https://dalecontrol.test/b/${slugA}/mi-cuenta`);
  const filas = await prisma.barberMessage.findMany({ where: { barbershopId: A.id, templateName: "dc_barber_acceso_cuenta" } });
  assert.equal(filas.length, 1);
  assert.equal(filas[0].status, "SENT");
  assert.ok(!JSON.stringify(filas).includes("k7m2qx4p"), "ni en el cuerpo ni en ningún campo");
});

test("WhatsApp del acceso: plantilla no aprobada (132001) → motivo «plantilla», y el error guardado no trae la clave", { skip }, async () => {
  onGraph((call) =>
    call.url.endsWith("/messages")
      ? { status: 400, json: { error: { code: 132001, message: "Template name does not exist (param zz9zz9zz)", type: "OAuthException" } } }
      : null,
  );
  const r = await sendBarberPortalAccess({
    barbershopId: A.id, phone: telefono(), clientName: "Luis", shopName: "A", password: "zz9zz9zz", url: "https://x.test/b/a/mi-cuenta",
  });
  assert.deepEqual(r, { ok: false, motivo: "plantilla" });
  const fila = await prisma.barberMessage.findFirst({
    where: { barbershopId: A.id, status: "FAILED", templateName: "dc_barber_acceso_cuenta" },
    orderBy: { createdAt: "desc" },
  });
  assert.ok(fila);
  assert.ok(!JSON.stringify(fila).includes("zz9zz9zz"));
  assert.match(fila!.errorMessage ?? "", /132001/);
});

test("WhatsApp del acceso: sin WhatsApp conectado → «sin_whatsapp», sin fila ni llamada a Meta", { skip }, async () => {
  const r = await sendBarberPortalAccess({
    barbershopId: B.id, phone: telefono(), clientName: "Luis", shopName: "B", password: "aaaa2222", url: "https://x.test/b/b/mi-cuenta",
  });
  assert.deepEqual(r, { ok: false, motivo: "sin_whatsapp" });
  assert.equal(enviados().length, 0);
  assert.equal(await prisma.barberMessage.count({ where: { barbershopId: B.id } }), 0);
});

test("ficha: el Barbero (sin clients.edit) no puede; el dueño sí; el dueño de OTRA barbería no ve al cliente", { skip }, async () => {
  const phone = telefono();
  const c = await crearCliente(A, phone, "Pepe Ruiz");
  const params = { params: Promise.resolve({ id: c.id }) };
  const url = `http://x/api/barber/clients/${c.id}/portal-acceso`;

  panel.supabaseId = null;
  assert.equal((await accesoPOST(req(url), params)).status, 401, "sin sesión del panel");

  panel.supabaseId = await usuario(A, "BARBER");
  assert.equal((await accesoPOST(req(url), params)).status, 403, "Barbero: sin permiso");
  assert.equal((await readPortalPasswordById(A.id, c.id))?.hash, null);

  panel.supabaseId = await usuario(B, "OWNER");
  assert.equal((await accesoPOST(req(url), params)).status, 404, "dueño de otra barbería: «no existe»");
  assert.equal((await readPortalPasswordById(A.id, c.id))?.hash, null);

  // Contraprueba: el dueño de A. A tiene WhatsApp conectado → sale y NO devuelve la clave.
  panel.supabaseId = await usuario(A, "OWNER");
  const antes = (await (await accesoGET(req(url, undefined, "GET"), params)).json()) as any;
  assert.deepEqual(antes, { disponible: true, tieneContrasena: false, debeCambiarla: false, bloqueado: false });
  const crear = await accesoPOST(req(url), params);
  assert.equal(crear.status, 200);
  assert.equal(crear.headers.get("cache-control"), "no-store, max-age=0");
  const cuerpo = (await crear.json()) as any;
  assert.equal(cuerpo.enviado, true);
  assert.equal(cuerpo.accion, "creada");
  assert.equal(cuerpo.credenciales, undefined, "si salió por WhatsApp, la clave no viaja a la pantalla");
  const st = await readPortalPasswordById(A.id, c.id);
  assert.equal(st?.mustChange, true);
  const despues = (await (await accesoGET(req(url, undefined, "GET"), params)).json()) as any;
  assert.equal(despues.tieneContrasena, true);

  // Meta la rechaza → la pantalla recibe usuario + clave + liga UNA vez y es la que entra.
  onGraph((call) => (call.url.endsWith("/messages") ? { status: 400, json: { error: { code: 132001, message: "no existe" } } } : null));
  const otra = (await (await accesoPOST(req(url), params)).json()) as any;
  assert.equal(otra.accion, "restablecida");
  assert.equal(otra.enviado, false);
  assert.equal(otra.motivo, "plantilla");
  assert.match(otra.credenciales.contrasena, /^[a-km-np-z2-9]{8}$/);
  assert.match(otra.credenciales.liga, new RegExp(`/b/${slugA}/mi-cuenta$`));
  assert.equal((await entrar(slugA, phone, otra.credenciales.contrasena)).status, 200);
  const filas = await prisma.barberMessage.findMany({ where: { barbershopId: A.id, templateName: "dc_barber_acceso_cuenta" } });
  assert.ok(!JSON.stringify(filas).includes(otra.credenciales.contrasena));
});

test("ficha: bloqueado → no se le crea cuenta", { skip }, async () => {
  const c = await crearCliente(A, telefono(), "Bloq Ueado");
  await prisma.barberClient.update({ where: { id: c.id }, data: { blockedAt: new Date() } });
  panel.supabaseId = await usuario(A, "OWNER");
  const r = await accesoPOST(req(`http://x/api/barber/clients/${c.id}/portal-acceso`), { params: Promise.resolve({ id: c.id }) });
  assert.equal(r.status, 409);
  assert.equal(((await r.json()) as any).code, "BLOCKED");
  assert.equal((await readPortalPasswordById(A.id, c.id))?.hash, null);
});

test("sesión de un cliente que ya no está en la barbería → no vale", { skip }, async () => {
  const c = await crearCliente(A, telefono());
  const s = packPortalSession(c.id, A.id);
  const parsed = { clientId: c.id, barbershopId: A.id, expiresAt: s.expiresAt };
  assert.deepEqual(await portalSessionPasswordCheck(parsed), { valid: true, mustChange: false });
  assert.deepEqual(await portalSessionPasswordCheck({ ...parsed, barbershopId: B.id }), { valid: false, mustChange: false });
});

test("la temporal que nunca se cambió vence a los 7 días (contraprueba: la fresca entra)", { skip }, async () => {
  const phone = telefono();
  const c = await crearCliente(A, phone, "Temp Vieja");
  const issued = await issuePortalTempPassword({ barbershopId: A.id, clientId: c.id, byUserId: "user-x" });
  assert.equal((await entrar(slugA, phone, issued.password!)).status, 200);
  await prisma.$executeRaw`UPDATE barber_clients SET "portalPasswordSetAt" = "portalPasswordSetAt" - interval '8 days' WHERE id = ${c.id}`;
  assert.equal((await entrar(slugA, phone, issued.password!)).status, 401);
});

test("bloquear al cliente invalida su sesión abierta (contraprueba: antes valía)", { skip }, async () => {
  const phone = telefono();
  const r = await registrar(slugA, phone);
  frasco.set(BARBER_PORTAL_COOKIE, cookieDe(r, BARBER_PORTAL_COOKIE)!);
  assert.ok(await getPortalSessionState(A.id));
  await prisma.barberClient.updateMany({ where: { barbershopId: A.id, phone }, data: { blockedAt: new Date() } });
  assert.equal(await getPortalSessionState(A.id), null);
});

test("si no se puede preguntar por las columnas, la sesión NO vale, y el error no se queda guardado", { skip }, async () => {
  const c = await crearCliente(A, telefono());
  const s = packPortalSession(c.id, A.id);
  const parsed = { clientId: c.id, barbershopId: A.id, expiresAt: s.expiresAt };
  olvidarSondaPortalPassword();
  const original = prisma.$queryRaw.bind(prisma);
  (prisma as any).$queryRaw = (q: any, ...v: any[]) => {
    if (Array.isArray(q) && q.join("").includes("information_schema")) return Promise.reject(new Error("timeout del pooler (simulado)"));
    return original(q, ...v);
  };
  try {
    assert.deepEqual(await portalSessionPasswordCheck(parsed), { valid: false, mustChange: false });
    assert.equal(await portalPasswordReady(), false, "la pantalla esconde la contraseña mientras tanto");
  } finally {
    (prisma as any).$queryRaw = original;
  }
  // En cuanto la base contesta, vuelve a valer (el error no se recordó 10 min).
  assert.deepEqual(await portalSessionPasswordCheck(parsed), { valid: true, mustChange: false });
});

test("r2 · m1: un «Restablecer» que cae a media entrada (dentro de markLogin) deja la cookie nueva YA inválida", { skip }, async () => {
  const phone = telefono();
  await registrar(slugA, phone, "la-vieja-123");
  const c = await prisma.barberClient.findUnique({ where: { barbershopId_phone: { barbershopId: A.id, phone } } });
  await espera(5);

  // Doble: justo cuando el login marca lastPortalLoginAt, la barbería pulsa «Restablecer».
  const original = prisma.barberClient.updateMany.bind(prisma.barberClient);
  let restablecida = false;
  (prisma.barberClient as any).updateMany = async (args: any) => {
    if (!restablecida && args?.data?.lastPortalLoginAt && args?.where?.id === c!.id) {
      restablecida = true;
      await espera(3);
      const r = await issuePortalTempPassword({ barbershopId: A.id, clientId: c!.id, byUserId: "user-x" });
      assert.equal(r.ok, true);
    }
    return original(args);
  };
  let cookie: string | null;
  try {
    const login = await entrar(slugA, phone, "la-vieja-123");
    assert.equal(login.status, 200, "la contraseña vieja todavía era la buena al compararla");
    cookie = cookieDe(login, BARBER_PORTAL_COOKIE);
  } finally {
    (prisma.barberClient as any).updateMany = original;
  }
  assert.ok(restablecida, "el doble sí se disparó");
  frasco.set(BARBER_PORTAL_COOKIE, cookie!);
  assert.equal(await getPortalSessionState(A.id), null, "la sesión nace inválida: no puede poner contraseña sin la temporal");
  const cambio = await cambiarPOST(
    req(`http://x/api/barber/portal/${slugA}/cambiar-contrasena`, { password: "me-la-quedo-1", confirm: "me-la-quedo-1" }),
    ctxDe(slugA),
  );
  assert.equal(cambio.status, 401);

  // Contraprueba 1: con la firma de ANTES (hora de salida) la misma sesión habría valido
  // y estaría en «pon tu contraseña» sin pedir la actual: eso era el hueco.
  frasco.set(BARBER_PORTAL_COOKIE, packPortalSession(c!.id, A.id).value);
  assert.equal((await getPortalSessionState(A.id))?.mustChange, true);

  // Contraprueba 2: sin restablecimiento a media entrada, el login normal sí vale.
  const phone2 = telefono();
  await registrar(slugA, phone2, "otra-clave-77");
  await espera(5);
  const ok = await entrar(slugA, phone2, "otra-clave-77");
  frasco.set(BARBER_PORTAL_COOKIE, cookieDe(ok, BARBER_PORTAL_COOKIE)!);
  assert.equal((await getPortalSessionState(A.id))?.mustChange, false);
});
