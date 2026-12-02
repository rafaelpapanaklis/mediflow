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
  ecoDelCelular,
  entrante,
  enviados,
  instalarFetch,
  limpiar,
  mensajes,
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
  changePortalPassword,
  issuePortalLink,
  issuePortalTempPassword,
  olvidarSondaPortalPassword,
  portalPasswordReady,
  portalSessionPasswordCheck,
  readPortalPasswordById,
} from "../portal-password";
import { PORTAL_LINK_RL_IP, PORTAL_LOGIN_RL_PHONE, packPortalLink, portalLinkUrl } from "../portal-password-core";
import {
  applyBarberDeliveryStatuses,
  LIGA_PREGUNTA_META_RL,
  barberiaTieneCodigoPortalAprobado,
  ingestBarberEchoes,
  ingestBarberInbound,
  sendBarberManualMessage,
  sendBarberPortalLink,
} from "../whatsapp";
import { POST as loginPOST } from "@/app/api/barber/portal/[slug]/login/route";
import { POST as registroPOST } from "@/app/api/barber/portal/[slug]/registro/route";
import { POST as cambiarPOST } from "@/app/api/barber/portal/[slug]/cambiar-contrasena/route";
import { POST as verifyPOST } from "@/app/api/barber/portal/[slug]/verify/route";
import { POST as olvidePOST } from "@/app/api/barber/portal/[slug]/olvide/route";
import { POST as ligaPOST } from "@/app/api/barber/portal/[slug]/liga/route";
import { POST as codePOST } from "@/app/api/barber/portal/[slug]/code/route";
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

const LIGA_TPL = "dc_barber_cuenta_liga";

test("WhatsApp de la liga: sale con la plantilla y 3 variables; la liga NO queda en barber_messages", { skip }, async () => {
  const phone = telefono();
  const url = `https://dalecontrol.test/b/${slugA}/mi-cuenta/entrar#tokentokentoken`;
  const r = await sendBarberPortalLink({ barbershopId: A.id, phone, clientName: "Luis Pérez", shopName: "Barbería A", url, token: "tokentokentoken" });
  assert.deepEqual(r, { ok: true, motivo: null });
  const out = enviados();
  assert.equal(out.length, 1);
  assert.equal(out[0].body.template.name, LIGA_TPL);
  const params = out[0].body.template.components[0].parameters.map((p: any) => p.text);
  assert.deepEqual(params, ["Luis", "Barbería A", url]);
  const filas = await prisma.barberMessage.findMany({ where: { barbershopId: A.id, templateName: LIGA_TPL } });
  assert.equal(filas.length, 1);
  assert.equal(filas[0].status, "SENT");
  assert.ok(!JSON.stringify(filas).includes("tokentokentoken"), "ni en el cuerpo ni en ningún campo");
});

test("WhatsApp de la liga: plantilla no aprobada (132001) → motivo «plantilla», y el error guardado no trae la liga", { skip }, async () => {
  onGraph((call) =>
    call.url.endsWith("/messages")
      ? { status: 400, json: { error: { code: 132001, message: "Template name does not exist (param zz9zz9zz)", type: "OAuthException" } } }
      : null,
  );
  const r = await sendBarberPortalLink({
    barbershopId: A.id, phone: telefono(), clientName: "Luis", shopName: "A", url: "https://x.test/b/a/mi-cuenta/entrar#zz9zz9zz", token: "zz9zz9zz",
  });
  assert.deepEqual(r, { ok: false, motivo: "plantilla" });
  const fila = await prisma.barberMessage.findFirst({
    where: { barbershopId: A.id, status: "FAILED", templateName: LIGA_TPL },
    orderBy: { createdAt: "desc" },
  });
  assert.ok(fila);
  assert.ok(!JSON.stringify(fila).includes("zz9zz9zz"));
  assert.match(fila!.errorMessage ?? "", /132001/);
});

test("WhatsApp de la liga: sin WhatsApp conectado → «sin_whatsapp», sin fila ni llamada a Meta", { skip }, async () => {
  const r = await sendBarberPortalLink({
    barbershopId: B.id, phone: telefono(), clientName: "Luis", shopName: "B", url: "https://x.test/b/b/mi-cuenta/entrar#t", token: "t",
  });
  assert.deepEqual(r, { ok: false, motivo: "sin_whatsapp" });
  assert.equal(enviados().length, 0);
  assert.equal(await prisma.barberMessage.count({ where: { barbershopId: B.id } }), 0);
});

// ── La liga de un solo uso (ws6-t2, 1-dic) ──────────────────────────────

const liga = (slug: string, body: unknown) => ligaPOST(req(`http://x/api/barber/portal/${slug}/liga`, body), ctxDe(slug));
const ponerCon = (slug: string, token: string, password: string) => liga(slug, { token, password, confirm: password });
async function emitir(t: Tienda, clientId: string, now?: Date): Promise<string> {
  const r = await issuePortalLink({ barbershopId: t.id, clientId, byUserId: "user-x", now });
  assert.equal(r.ok, true);
  return r.token!;
}
async function entraSesion(t: Tienda, res: Response) {
  const cookie = cookieDe(res, BARBER_PORTAL_COOKIE);
  assert.ok(cookie, "puso la cookie");
  frasco.set(BARBER_PORTAL_COOKIE, cookie!);
  return getPortalSessionState(t.id);
}

test("liga: abrirla no la gasta; al poner la contraseña queda dentro y entra con ella", { skip }, async () => {
  const phone = telefono();
  const c = await crearCliente(A, phone, "Ana López");
  const token = await emitir(A, c.id);
  // Abrirla dos veces (la vista previa, o el cliente que vuelve): sigue viva.
  for (let k = 0; k < 2; k++) {
    const ver = await liga(slugA, { token });
    assert.equal(ver.status, 200);
    assert.deepEqual(await ver.json(), { ok: true, name: "Ana" });
    assert.equal(ver.headers.get("cache-control"), "no-store, max-age=0");
    assert.equal(cookieDe(ver, BARBER_PORTAL_COOKIE), null, "solo mirar no abre sesión");
  }
  // Un error de dedo NO gasta la liga.
  const corta = await ponerCon(slugA, token, "corta");
  assert.equal(corta.status, 400);
  assert.equal(((await corta.json()) as any).code, "PASSWORD_SHORT");
  assert.equal((await liga(slugA, { token, password: "una-buena-1", confirm: "otra-buena-1" })).status, 400);

  const ok = await ponerCon(slugA, token, "mi-clave-nueva");
  assert.equal(ok.status, 200);
  const st = await entraSesion(A, ok);
  assert.equal(st?.session.clientId, c.id);
  assert.equal(st?.mustChange, false, "ya puso la suya: no se le pide otra");
  assert.equal((await entrar(slugA, phone, "mi-clave-nueva")).status, 200);
  const fila = await readPortalPasswordById(A.id, c.id);
  assert.equal(fila?.mustChange, false);
  assert.match(fila?.hash ?? "", /^\$2/, "bcrypt");
});

test("liga USADA dos veces: la segunda no cambia nada ni abre sesión", { skip }, async () => {
  const phone = telefono();
  const c = await crearCliente(A, phone);
  const token = await emitir(A, c.id);
  assert.equal((await ponerCon(slugA, token, "la-primera-1")).status, 200, "contraprueba: la primera sí");
  const antes = await readPortalPasswordById(A.id, c.id);
  const otra = await ponerCon(slugA, token, "la-segunda-2");
  assert.equal(otra.status, 410);
  assert.equal(((await otra.json()) as any).code, "LINK");
  assert.equal(cookieDe(otra, BARBER_PORTAL_COOKIE), null);
  assert.equal((await liga(slugA, { token })).status, 410);
  assert.equal((await readPortalPasswordById(A.id, c.id))?.hash, antes?.hash, "no tocó la contraseña");
  assert.equal((await entrar(slugA, phone, "la-segunda-2")).status, 401);
  assert.equal((await entrar(slugA, phone, "la-primera-1")).status, 200);
});

test("liga: dos envíos A LA VEZ, gana uno", { skip }, async () => {
  const phone = telefono();
  const c = await crearCliente(A, phone);
  const token = await emitir(A, c.id);
  const claves = ["la-del-uno-1", "la-del-dos-2"];
  const rs = await Promise.all(claves.map((k) => ponerCon(slugA, token, k)));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 410]);
  const gano = rs[0].status === 200 ? 0 : 1;
  assert.equal((await entrar(slugA, phone, claves[gano])).status, 200);
  assert.equal((await entrar(slugA, phone, claves[1 - gano])).status, 401);
});

test("liga de OTRA barbería: no sirve aunque el mismo teléfono sea cliente en las dos", { skip }, async () => {
  const phone = telefono();
  const a = await crearCliente(A, phone, "Ana");
  const b = await crearCliente(B, phone, "Ana");
  const deA = await emitir(A, a.id);
  const ajena = await ponerCon(slugB, deA, "entro-donde-no");
  assert.equal(ajena.status, 410);
  assert.equal(cookieDe(ajena, BARBER_PORTAL_COOKIE), null);
  assert.equal((await liga(slugB, { token: deA })).status, 410);
  assert.equal((await readPortalPasswordById(B.id, b.id))?.hash, null, "B intacta");
  // Firmada por A con el id del cliente de B: tampoco (la firma no cuadra en B, y en A no existe).
  const cruzada = packPortalLink({ barbershopId: A.id, clientId: b.id, secret: "a".repeat(48), expiresAt: new Date(Date.now() + 86_400_000) });
  assert.equal((await ponerCon(slugB, cruzada, "entro-donde-no")).status, 410);
  assert.equal((await ponerCon(slugA, cruzada, "entro-donde-no")).status, 410);
  // Contraprueba: en la suya sí, y no la gastaron los intentos en la otra.
  assert.equal((await ponerCon(slugA, deA, "en-la-mia-si")).status, 200);
});

test("liga VENCIDA: a los 7 días no sirve (por la fecha firmada y por la de la base)", { skip }, async () => {
  const c = await crearCliente(A, telefono());
  const DIA = 86_400_000;
  const vieja = await emitir(A, c.id, new Date(Date.now() - 7 * DIA - 60_000));
  assert.equal((await ponerCon(slugA, vieja, "tarde-tarde-1")).status, 410);
  // Contraprueba: con 6 días y 23 horas sí.
  const justa = await emitir(A, c.id, new Date(Date.now() - 7 * DIA + 3_600_000));
  assert.equal((await liga(slugA, { token: justa })).status, 200);
  // La segunda llave: la fecha firmada viva, pero en la base ya pasaron 7 días.
  const fresca = await emitir(A, c.id);
  assert.equal((await liga(slugA, { token: fresca })).status, 200);
  await prisma.$executeRaw`UPDATE barber_clients SET "portalPasswordSetAt" = "portalPasswordSetAt" - interval '8 days' WHERE id = ${c.id}`;
  assert.equal((await ponerCon(slugA, fresca, "tarde-tarde-1")).status, 410);
});

test("liga: mandar OTRA apaga la anterior (contraprueba: la nueva sirve)", { skip }, async () => {
  const c = await crearCliente(A, telefono());
  const primera = await emitir(A, c.id);
  const segunda = await emitir(A, c.id);
  assert.equal((await ponerCon(slugA, primera, "con-la-vieja")).status, 410);
  assert.equal((await ponerCon(slugA, segunda, "con-la-nueva")).status, 200);
});

test("liga: bloqueado o con el portal apagado no entra (contraprueba: al quitarlo, sí)", { skip }, async () => {
  const c = await crearCliente(A, telefono());
  const token = await emitir(A, c.id);
  await prisma.barberClient.update({ where: { id: c.id }, data: { blockedAt: new Date() } });
  assert.equal((await ponerCon(slugA, token, "bloqueado-1")).status, 410);
  await prisma.barberClient.update({ where: { id: c.id }, data: { blockedAt: null, portalEnabled: false } });
  assert.equal((await ponerCon(slugA, token, "apagado-123")).status, 410);
  await prisma.barberClient.update({ where: { id: c.id }, data: { portalEnabled: true } });
  assert.equal((await ponerCon(slugA, token, "ya-se-puede")).status, 200);
});

test("liga: lo inválido contesta SIEMPRE lo mismo (no dice por qué)", { skip }, async () => {
  const c = await crearCliente(A, telefono());
  const usada = await emitir(A, c.id);
  assert.equal((await ponerCon(slugA, usada, "la-de-verdad")).status, 200);
  const vencida = packPortalLink({ barbershopId: A.id, clientId: c.id, secret: "b".repeat(48), expiresAt: new Date(Date.now() - 1) });
  const cuerpos = new Set<string>();
  for (const token of [usada, vencida, "basura", "", usada.slice(0, -1) + "z", null, 7]) {
    const r = await liga(slugA, { token });
    assert.equal(r.status, 410);
    cuerpos.add(JSON.stringify(await r.json()));
  }
  assert.equal(cuerpos.size, 1);
});

test("liga pendiente: en la base solo hay un hash, y nadie entra TECLEANDO el secreto, el hash o el token", { skip }, async () => {
  const phone = telefono();
  const c = await crearCliente(A, phone);
  const token = await emitir(A, c.id);
  const secreto = token.split(".")[2];
  const fila = await readPortalPasswordById(A.id, c.id);
  assert.ok(!JSON.stringify(fila).includes(secreto), "el secreto no está en la base");
  for (const clave of [secreto, fila!.hash!, token, token.split(".")[3]]) {
    const r = await entrar(slugA, phone, clave);
    assert.equal(r.status, 401);
    assert.equal(((await r.json()) as any).code, "INVALID");
  }
  // Registrarse con una liga pendiente no se la salta: «ya tienes cuenta».
  const reg = await registrar(slugA, phone, "me-registro-yo");
  assert.notEqual(reg.status, 200);
  assert.equal(cookieDe(reg, BARBER_PORTAL_COOKIE), null);
  assert.equal((await ponerCon(slugA, token, "con-mi-liga-1")).status, 200, "contraprueba");
});

test("liga: «Restablecer» apaga la contraseña y las sesiones de antes", { skip }, async () => {
  const phone = telefono();
  const r = await registrar(slugA, phone, "la-de-antes-1");
  frasco.set(BARBER_PORTAL_COOKIE, cookieDe(r, BARBER_PORTAL_COOKIE)!);
  assert.ok(await getPortalSessionState(A.id), "contraprueba: antes valía");
  const c = await prisma.barberClient.findUnique({ where: { barbershopId_phone: { barbershopId: A.id, phone } } });
  await espera(5);
  await emitir(A, c!.id);
  assert.equal(await getPortalSessionState(A.id), null);
  assert.equal((await entrar(slugA, phone, "la-de-antes-1")).status, 401);
});

test("código sin aprobar en Meta: /code no lo promete; aprobado, sí", { skip }, async () => {
  const fila = (status: string) => prisma.$executeRaw`
    INSERT INTO "barber_wa_plantillas_estado" ("scope", "statuses")
    VALUES (${A.id}, ${JSON.stringify({ dc_barber_codigo_acceso: { status } })}::jsonb)
    ON CONFLICT ("scope") DO UPDATE SET "statuses" = EXCLUDED."statuses", "missing" = '{}'::jsonb`;
  const phone = telefono();
  await crearCliente(A, phone);
  const pedir = (tel: string) => codePOST(req(`http://x/api/barber/portal/${slugA}/code`, { phone: tel }), ctxDe(slugA));
  try {
    await fila("MISSING");
    assert.equal(await barberiaTieneCodigoPortalAprobado(A.id), false);
    const no = await pedir(phone);
    assert.equal(no.status, 409);
    const cuerpo = await no.json();
    assert.equal((cuerpo as any).code, "CODE_OFF");
    // Igual para un teléfono que no existe: no dice quién está registrado.
    const nadie = await pedir(telefono());
    assert.equal(nadie.status, 409);
    assert.deepEqual(await nadie.json(), cuerpo);
    assert.equal(enviados().length, 0);
    assert.equal(await prisma.barberClientAuthToken.count({ where: { client: { barbershopId: A.id, phone } } as any }), 0);

    await fila("APPROVED");
    assert.equal(await barberiaTieneCodigoPortalAprobado(A.id), true);
    assert.equal((await pedir(phone)).status, 200, "contraprueba");
    assert.equal(await barberiaTieneCodigoPortalAprobado("no-existe"), false);
  } finally {
    await prisma.$executeRaw`DELETE FROM "barber_wa_plantillas_estado" WHERE "scope" = ${A.id}`;
  }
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
  assert.deepEqual(antes, { disponible: true, tieneContrasena: false, debeCambiarla: false, ligaPendiente: false, ligaVencida: false, sinEntregar: null, bloqueado: false });
  const crear = await accesoPOST(req(url), params);
  assert.equal(crear.status, 200);
  assert.equal(crear.headers.get("cache-control"), "no-store, max-age=0");
  const cuerpo = (await crear.json()) as any;
  assert.equal(cuerpo.enviado, true);
  assert.equal(cuerpo.accion, "creada");
  assert.equal(cuerpo.liga, undefined, "si salió por WhatsApp, la liga no viaja a la pantalla");
  assert.equal(cuerpo.credenciales, undefined);
  const st = await readPortalPasswordById(A.id, c.id);
  assert.equal(st?.mustChange, true);
  const despues = (await (await accesoGET(req(url, undefined, "GET"), params)).json()) as any;
  assert.deepEqual(despues, { disponible: true, tieneContrasena: false, debeCambiarla: false, ligaPendiente: true, ligaVencida: false, sinEntregar: null, bloqueado: false }, "liga sin abrir ≠ contraseña");
  // La liga que salió por WhatsApp es la que sirve.
  const mandada = enviados().at(-1)!.body.template.components[0].parameters[2].text as string;
  assert.match(mandada, new RegExp(`/b/${slugA}/mi-cuenta/entrar#`));
  assert.equal((await ponerCon(slugA, mandada.split("#")[1], "la-que-yo-puse")).status, 200);
  const ya = (await (await accesoGET(req(url, undefined, "GET"), params)).json()) as any;
  assert.equal(ya.tieneContrasena, true);
  assert.equal(ya.ligaPendiente, false);

  // Meta la rechaza → la pantalla recibe la liga UNA vez, para copiarla, y es la que entra.
  onGraph((call) => (call.url.endsWith("/messages") ? { status: 400, json: { error: { code: 132001, message: "no existe" } } } : null));
  const otra = (await (await accesoPOST(req(url), params)).json()) as any;
  assert.equal(otra.accion, "restablecida");
  assert.equal(otra.enviado, false);
  assert.equal(otra.motivo, "plantilla");
  assert.equal(otra.credenciales, undefined);
  assert.match(otra.liga, new RegExp(`/b/${slugA}/mi-cuenta/entrar#`));
  const token = otra.liga.split("#")[1];
  assert.equal((await entrar(slugA, phone, "la-que-yo-puse")).status, 401, "restablecer apagó la de antes");
  const filas = await prisma.barberMessage.findMany({ where: { barbershopId: A.id, templateName: LIGA_TPL } });
  assert.ok(!JSON.stringify(filas).includes(token));
  assert.ok(!JSON.stringify(filas).includes(token.split(".")[2]), "ni el secreto suelto");
  assert.equal((await ponerCon(slugA, token, "otra-vez-mia")).status, 200);
  // El #132001 de arriba quedó anotado: que no frene a las pruebas de abajo.
  await prisma.$executeRaw`DELETE FROM "barber_wa_plantillas_estado" WHERE "scope" = ${A.id}`;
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

// ── r2 del PR #437 (revisión de ws6-t3) ──────────────────────────────────

/** El vencimiento de una sesión que se abre en este momento. */
const sesionDe = () => packPortalSession("x", "y").expiresAt;

const fichaDe = (c: { id: string }) => {
  const params = { params: Promise.resolve({ id: c.id }) };
  const url = `http://x/api/barber/clients/${c.id}/portal-acceso`;
  return {
    get: async (q = "") => (await (await accesoGET(req(url + q, undefined, "GET"), params)).json()) as any,
    post: (body?: unknown) => accesoPOST(req(url, body), params),
  };
};
const estadoLiga = (t: Tienda, status: string | null) =>
  status === null
    ? prisma.$executeRaw`DELETE FROM "barber_wa_plantillas_estado" WHERE "scope" = ${t.id}`
    : prisma.$executeRaw`
        INSERT INTO "barber_wa_plantillas_estado" ("scope", "statuses")
        VALUES (${t.id}, ${JSON.stringify({ [LIGA_TPL]: { status } })}::jsonb)
        ON CONFLICT ("scope") DO UPDATE SET "statuses" = EXCLUDED."statuses", "missing" = '{}'::jsonb`;

test("r2 · 1: la liga mandada a mano (eco, Mensajes) o reenviada por el cliente NO queda viva; lo demás, igual", { skip }, async () => {
  const phone = telefono();
  const c = await crearCliente(A, phone, "Ana López");
  const token = await emitir(A, c.id);
  const secreto = token.split(".")[2];
  const url = portalLinkUrl("https://dalecontrol.test", slugA, token);
  const aMano = `Hola Ana, tu cuenta está lista.\nÁbrela aquí: ${url}\nEsta liga es personal.`;
  const otros = ["Te espero a las 5:30 #puntual", "https://dalecontrol.test/b/x/reservar#hoy", "Entra en /mi-cuenta cuando quieras"];

  // Entrante (el cliente la reenvía): abre también la ventana de 24 h.
  for (const texto of [`no me abre ${url}`, otros[0]]) {
    const { value, msg } = entrante(A, phone, texto);
    await ingestBarberInbound(value, msg);
  }
  // Eco de coexistencia.
  for (const texto of [aMano, otros[1]]) {
    assert.equal(await ingestBarberEchoes(ecoDelCelular(A, phone, { texto }).entry[0].changes[0].value), true);
  }
  // Desde Mensajes del panel: SALE entera, se guarda tapada.
  limpiar();
  assert.equal((await sendBarberManualMessage({ barbershopId: A.id, phone, body: aMano })).ok, true);
  assert.equal(enviados().at(-1)!.body.text.body, aMano, "al cliente le llega la liga completa");
  assert.equal((await sendBarberManualMessage({ barbershopId: A.id, phone, body: otros[2] })).ok, true);

  const filas = await mensajes(A, phone);
  const todo = JSON.stringify(filas);
  assert.ok(!todo.includes(secreto), "el secreto no está en ninguna fila");
  assert.ok(!todo.includes(token.slice(0, 40)));
  const cuerpos = filas.map((f: any) => f.body as string);
  assert.equal(cuerpos.filter((b) => (b ?? "").includes("entrar#•••")).length, 3, "eco, manual y entrante");
  assert.ok(cuerpos.includes(aMano.replace(token, "•••")), "el resto del mensaje se conserva");
  for (const o of otros) assert.ok(cuerpos.includes(o), `contraprueba: ${o}`);
  // Con lo leído de la base nadie entra; con la de verdad, sí.
  for (const b of cuerpos) {
    const leido = /entrar#(\S+)/.exec(b ?? "")?.[1];
    if (leido) assert.equal((await ponerCon(slugA, leido, "robada-123")).status, 410);
  }
  assert.equal((await ponerCon(slugA, token, "con-la-buena-1")).status, 200);
});

test("r2 · 2: Meta la acepta y luego NO la entrega → la ficha lo dice y da otra liga para copiar; el registro sigue cerrado", { skip }, async () => {
  const phone = telefono();
  const c = await crearCliente(A, phone, "Nolle Gó");
  panel.supabaseId = await usuario(A, "OWNER");
  const ficha = fichaDe(c);
  const r = (await (await ficha.post({ modo: "enviar" })).json()) as any;
  assert.deepEqual(r, { ok: true, accion: "creada", enviado: true });
  const vieja = (enviados().at(-1)!.body.template.components[0].parameters[2].text as string).split("#")[1];
  assert.equal((await ficha.get()).sinEntregar, null, "contraprueba: mientras Meta no diga nada, no se inventa");

  const fila = (await mensajes(A, phone)).at(-1) as any;
  for (const [code, motivo] of [[131049, "limite_meta"], [131026, "no_entregable"]] as const) {
    await prisma.barberMessage.update({ where: { id: fila.id }, data: { status: "SENT", errorMessage: null } });
    await applyBarberDeliveryStatuses(A.phoneNumberId, [{ id: fila.waMessageId, status: "failed", errors: [{ code, title: "Undeliverable" }] }]);
    const st = await ficha.get();
    assert.equal(st.sinEntregar, motivo);
    assert.equal(st.ligaPendiente, true);
  }
  // ⚠️ El registro NO se abre: ni pendiente, ni vencida.
  assert.notEqual((await registrar(slugA, phone, "me-cuelo-123")).status, 200);
  await prisma.$executeRaw`UPDATE barber_clients SET "portalPasswordSetAt" = "portalPasswordSetAt" - interval '30 days' WHERE id = ${c.id}`;
  assert.notEqual((await registrar(slugA, phone, "me-cuelo-123")).status, 200, "ni con la liga vencida");
  await prisma.$executeRaw`UPDATE barber_clients SET "portalPasswordSetAt" = "portalPasswordSetAt" + interval '30 days' WHERE id = ${c.id}`;

  // «Copiar una liga nueva»: sin WhatsApp, una vez, y mata la anterior.
  limpiar();
  const copia = (await (await ficha.post({ modo: "copiar" })).json()) as any;
  assert.equal(copia.enviado, false);
  assert.equal(copia.motivo, null);
  assert.equal(enviados().length, 0, "no mandó nada");
  const nueva = copia.liga.split("#")[1];
  assert.equal((await ficha.get()).sinEntregar, null, "la nueva todavía no ha fallado");
  assert.ok(!JSON.stringify(await mensajes(A, phone)).includes(nueva.split(".")[2]), "no se guarda en claro");
  assert.equal((await ponerCon(slugA, vieja, "con-la-vieja")).status, 410);
  assert.equal((await ponerCon(slugA, nueva, "con-la-nueva")).status, 200);
});

test("r2 · 2: el «no llegó» es de ESA barbería y de ESE teléfono", { skip }, async () => {
  const otra = await crearTienda({ name: "Barbería C" });
  const phone = telefono();
  const enA = await crearCliente(A, phone, "Ana");
  const enC = await crearCliente(otra, phone, "Ana");
  await emitir(A, enA.id);
  await emitir(otra, enC.id);
  await prisma.barberMessage.create({
    data: { barbershopId: otra.id, direction: "OUTBOUND", phone, body: "x", templateName: LIGA_TPL, status: "FAILED", waMessageId: `w-${RUN}-c`, errorMessage: "(#131026) x" },
  });
  panel.supabaseId = await usuario(A, "OWNER");
  assert.equal((await fichaDe(enA).get()).sinEntregar, null);
  panel.supabaseId = await usuario(otra, "OWNER");
  assert.equal((await fichaDe(enC).get()).sinEntregar, "no_entregable", "contraprueba");
  // El Barbero (sin clients.edit) no puede sacar una liga para copiar.
  panel.supabaseId = await usuario(otra, "BARBER");
  const antes = (await readPortalPasswordById(otra.id, enC.id))?.hash;
  assert.equal((await fichaDe(enC).post({ modo: "copiar" })).status, 403);
  assert.equal((await readPortalPasswordById(otra.id, enC.id))?.hash, antes);
  await prisma.barberUser.deleteMany({ where: { barbershopId: otra.id } });
});

test("r2 · 3: cambiar el teléfono de la ficha mata la liga (contraprueba: con el de siempre sirve)", { skip }, async () => {
  const malo = telefono();
  const bueno = telefono();
  const c = await crearCliente(A, malo, "Telé Fono");
  const token = await emitir(A, c.id);
  panel.supabaseId = await usuario(A, "OWNER");
  await prisma.barberClient.update({ where: { id: c.id }, data: { phone: bueno } });
  assert.equal((await liga(slugA, { token })).status, 410);
  assert.equal((await ponerCon(slugA, token, "del-equivocado")).status, 410);
  assert.equal((await entrar(slugA, bueno, "del-equivocado")).status, 401);
  const st = await fichaDe(c).get();
  assert.equal(st.ligaPendiente, false);
  assert.equal(st.ligaVencida, true, "la ficha la da por muerta");
  // Contraprueba: con el teléfono de siempre, y la que se emite con el nuevo.
  await prisma.barberClient.update({ where: { id: c.id }, data: { phone: malo } });
  assert.equal((await liga(slugA, { token })).status, 200);
  await prisma.barberClient.update({ where: { id: c.id }, data: { phone: bueno } });
  assert.equal((await ponerCon(slugA, await emitir(A, c.id), "ya-con-el-bueno")).status, 200);
});

test("r2 · 4: un cambio de contraseña EN VUELO no le gana a «Restablecer»", { skip }, async () => {
  const phone = telefono();
  await registrar(slugA, phone, "la-de-antes-1");
  const c = await prisma.barberClient.findUnique({ where: { barbershopId_phone: { barbershopId: A.id, phone } } });
  // Una sesión abierta AHORA (antes de cualquier liga que se emita después).
  const antes = packPortalSession(c!.id, A.id).expiresAt;
  await espera(5);
  // «Restablecer» cae mientras bcrypt trabaja (después de leer, antes de escribir).
  const compare = bcrypt.compare;
  let token = "";
  (bcrypt as any).compare = async (a: string, b: string) => {
    const r = await compare(a, b);
    if (!token) token = await emitir(A, c!.id);
    return r;
  };
  let r: Awaited<ReturnType<typeof changePortalPassword>>;
  try {
    r = await changePortalPassword({ barbershopId: A.id, clientId: c!.id, sessionExpiresAt: antes, password: "me-quedo-dentro", current: "la-de-antes-1" });
  } finally {
    (bcrypt as any).compare = compare;
  }
  assert.ok(token, "el doble sí se disparó");
  assert.deepEqual({ ok: r.ok, reason: r.reason }, { ok: false, reason: "session" });
  assert.equal((await entrar(slugA, phone, "me-quedo-dentro")).status, 401);
  // Y si el «Restablecer» cayó ANTES de leer, tampoco (la liga no se pisa).
  assert.equal((await changePortalPassword({ barbershopId: A.id, clientId: c!.id, sessionExpiresAt: antes, password: "me-quedo-dentro" })).reason, "session");
  assert.equal((await ponerCon(slugA, token, "la-del-cliente")).status, 200, "la liga de la barbería sobrevive");
  // Contraprueba: sin carrera cambia; con el portal apagado también, como antes; y sin contraseña la crea.
  assert.equal((await changePortalPassword({ barbershopId: A.id, clientId: c!.id, sessionExpiresAt: sesionDe(), password: "otra-normal-1", current: "la-del-cliente" })).ok, true);
  await prisma.barberClient.update({ where: { id: c!.id }, data: { portalEnabled: false } });
  assert.equal((await changePortalPassword({ barbershopId: A.id, clientId: c!.id, sessionExpiresAt: sesionDe(), password: "otra-normal-2", current: "otra-normal-1" })).ok, true);
  const sin = await crearCliente(A, telefono());
  assert.equal((await changePortalPassword({ barbershopId: A.id, clientId: sin.id, sessionExpiresAt: sesionDe(), password: "primera-vez-1" })).ok, true);
});

test("r2 · 7: si ya se sabe que no sale, NO se apaga la contraseña: se avisa y decide la barbería", { skip }, async () => {
  const phone = telefono();
  await registrar(slugA, phone, "la-que-tengo-1");
  const c = (await prisma.barberClient.findUnique({ where: { barbershopId_phone: { barbershopId: A.id, phone } } }))!;
  panel.supabaseId = await usuario(A, "OWNER");
  const ficha = fichaDe(c);
  try {
    // Sin nada guardado no se sabe: no frena (contraprueba).
    assert.equal((await ficha.get("?revisar=1")).noSale, null);
    assert.equal("noSale" in (await ficha.get()), false, "sin revisar no se pregunta");

    await estadoLiga(A, "PENDING");
    assert.equal((await ficha.get("?revisar=1")).noSale, "plantilla");
    const no = await ficha.post();
    assert.equal(no.status, 409);
    assert.deepEqual(await no.json(), { error: "La liga no va a salir por WhatsApp.", code: "NO_SALE", motivo: "plantilla" });
    assert.equal(enviados().length, 0);
    assert.equal((await entrar(slugA, phone, "la-que-tengo-1")).status, 200, "sigue entrando: no se tocó nada");

    // Meta ya la aprobó aunque lo guardado diga que no: se pregunta en vivo y sale.
    onGraph((call) =>
      call.url.includes("/message_templates")
        ? { status: 200, json: { data: [{ name: LIGA_TPL, status: "APPROVED", category: "MARKETING", language: "es_MX" }] } }
        : null,
    );
    assert.equal((await ficha.get("?revisar=1")).noSale, null);
    const guardado = await prisma.$queryRaw<any[]>`SELECT statuses FROM "barber_wa_plantillas_estado" WHERE "scope" = ${A.id}`;
    assert.equal(guardado[0].statuses[LIGA_TPL].category, "MARKETING", "se guarda la categoría de Meta");
    assert.equal(((await (await ficha.post()).json()) as any).enviado, true);
    assert.equal((await entrar(slugA, phone, "la-que-tengo-1")).status, 401, "ahora sí se restableció");

    // Meta no contesta: se queda con lo que se sabe.
    limpiar();
    await estadoLiga(A, "REJECTED");
    onGraph(() => ({ status: 500, json: {} }));
    assert.equal((await ficha.get("?revisar=1")).noSale, "plantilla");
  } finally {
    onGraph(null);
    await estadoLiga(A, null);
  }
  // Sin WhatsApp conectado: avisa, y «copiar» funciona igual.
  const enB = await crearCliente(B, telefono(), "Bea");
  panel.supabaseId = await usuario(B, "OWNER");
  assert.equal((await fichaDe(enB).get("?revisar=1")).noSale, "sin_whatsapp");
  assert.equal((await fichaDe(enB).post({ modo: "enviar" })).status, 409);
  assert.equal((await readPortalPasswordById(B.id, enB.id))?.hash, null);
  const copia = (await (await fichaDe(enB).post({ modo: "copiar" })).json()) as any;
  assert.equal((await ponerCon(slugB, copia.liga.split("#")[1], "desde-la-copia")).status, 200);
});

test("r2 · 8: el tope de la liga es por IP Y barbería", { skip }, async () => {
  const desde = (slug: string) =>
    ligaPOST(
      new NextRequest(`http://x/api/barber/portal/${slug}/liga`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "10.99.1.2" },
        body: JSON.stringify({ token: "x" }),
      }),
      ctxDe(slug),
    );
  for (let k = 0; k < PORTAL_LINK_RL_IP.limit; k++) assert.equal((await desde(slugA)).status, 410);
  assert.equal((await desde(slugA)).status, 429);
  assert.equal((await desde(slugB)).status, 410, "la misma IP en otra barbería no se ve afectada");
});

test("r2 · 10: la ficha distingue la liga vencida de la pendiente", { skip }, async () => {
  const c = await crearCliente(A, telefono(), "Vence Pronto");
  panel.supabaseId = await usuario(A, "OWNER");
  await emitir(A, c.id);
  let st = await fichaDe(c).get();
  assert.deepEqual([st.ligaPendiente, st.ligaVencida], [true, false]);
  await prisma.$executeRaw`UPDATE barber_clients SET "portalPasswordSetAt" = "portalPasswordSetAt" - interval '8 days' WHERE id = ${c.id}`;
  st = await fichaDe(c).get();
  assert.deepEqual([st.ligaPendiente, st.ligaVencida, st.tieneContrasena], [false, true, false]);
  await emitir(A, c.id);
  st = await fichaDe(c).get();
  assert.deepEqual([st.ligaPendiente, st.ligaVencida], [true, false], "contraprueba: otra nueva");
});

// ── r3 del PR #437 (Revisión 2 de ws6-t3) ────────────────────────────────

/** Entra con el código de WhatsApp y deja su cookie en el frasco. */
async function entrarConCodigo(t: Tienda, slug: string, clientId: string, phone: string): Promise<string> {
  await prisma.barberClientAuthToken.create({
    data: { barbershopId: t.id, clientId, codeHash: await bcrypt.hash("482913", 10), expiresAt: new Date(Date.now() + 600_000) },
  });
  const r = await verifyPOST(req(`http://x/api/barber/portal/${slug}/verify`, { phone, code: "482913" }), ctxDe(slug));
  assert.equal(r.status, 200);
  const cookie = cookieDe(r, BARBER_PORTAL_COOKIE)!;
  frasco.set(BARBER_PORTAL_COOKIE, cookie);
  return cookie;
}
const cambiarA = (password: string) =>
  cambiarPOST(req(`http://x/api/barber/portal/${slugA}/cambiar-contrasena`, { password, confirm: password }), ctxDe(slugA));
const verDatos = async () =>
  (await dataGET(req(`http://x/api/barber/portal/${slugA}/data`, undefined, "GET"), ctxDe(slugA))).status;

test("r3 · 1: con una liga SIN USAR, quien entra con el código pone su contraseña, llega a sus citas y la liga queda anulada", { skip }, async () => {
  const phone = telefono();
  const c = await crearCliente(A, phone, "Códi Go");
  const token = await emitir(A, c.id);
  await espera(5);
  await entrarConCodigo(A, slugA, c.id, phone);
  assert.equal((await getPortalSessionState(A.id))?.mustChange, true);
  assert.notEqual(await verDatos(), 200, "antes de poner la suya no ve nada");

  const r = await cambiarA("la-mia-por-codigo");
  assert.equal(r.status, 200, "no se queda atorado en «Sesión no válida»");
  frasco.set(BARBER_PORTAL_COOKIE, cookieDe(r, BARBER_PORTAL_COOKIE)!);
  assert.equal((await getPortalSessionState(A.id))?.mustChange, false);
  assert.equal(await verDatos(), 200, "llega a sus citas");
  assert.equal((await liga(slugA, { token })).status, 410, "la liga quedó anulada");
  assert.equal((await ponerCon(slugA, token, "alguien-mas-1")).status, 410);
  assert.equal((await entrar(slugA, phone, "la-mia-por-codigo")).status, 200);
  assert.equal((await entrar(slugA, phone, "alguien-mas-1")).status, 401);
});

test("r3 · 1: lo mismo con la liga VENCIDA", { skip }, async () => {
  const phone = telefono();
  const c = await crearCliente(A, phone, "Códi Go");
  const token = await emitir(A, c.id);
  await prisma.$executeRaw`UPDATE barber_clients SET "portalPasswordSetAt" = "portalPasswordSetAt" - interval '30 days' WHERE id = ${c.id}`;
  await entrarConCodigo(A, slugA, c.id, phone);
  assert.equal((await cambiarA("ya-con-la-vencida")).status, 200);
  assert.equal((await entrar(slugA, phone, "ya-con-la-vencida")).status, 200);
  assert.equal((await ponerCon(slugA, token, "alguien-mas-1")).status, 410);
});

test("r3 · 1: contraprueba — una sesión ANTERIOR a la liga no la pisa (por la ruta y por la función)", { skip }, async () => {
  const phone = telefono();
  const c = await crearCliente(A, phone, "Códi Go");
  await prisma.barberClient.update({ where: { id: c.id }, data: { portalEnabled: true } });
  const cookie = await entrarConCodigo(A, slugA, c.id, phone);
  assert.ok(await getPortalSessionState(A.id), "antes de la liga valía");
  const vieja = packPortalSession(c.id, A.id).expiresAt;
  await espera(5);
  const token = await emitir(A, c.id);
  frasco.set(BARBER_PORTAL_COOKIE, cookie);
  assert.equal((await cambiarA("me-quedo-dentro")).status, 401);
  // El hueco que cierra: la ruta ya la dio por buena y «Restablecer» cae entre eso y la lectura.
  assert.equal(
    (await changePortalPassword({ barbershopId: A.id, clientId: c.id, sessionExpiresAt: vieja, password: "me-quedo-dentro" })).reason,
    "session",
  );
  assert.equal((await entrar(slugA, phone, "me-quedo-dentro")).status, 401);
  assert.equal((await ponerCon(slugA, token, "la-del-cliente")).status, 200, "la liga sigue viva");
});

test("r3 · 1: código y liga A LA VEZ, gana uno y solo una contraseña queda", { skip }, async () => {
  const phone = telefono();
  const c = await crearCliente(A, phone, "Códi Go");
  const token = await emitir(A, c.id);
  await espera(5);
  await entrarConCodigo(A, slugA, c.id, phone);
  const [porCodigo, porLiga] = await Promise.all([cambiarA("por-el-codigo-1"), ponerCon(slugA, token, "por-la-liga-22")]);
  assert.equal([porCodigo.status, porLiga.status].filter((x) => x === 200).length, 1, `${porCodigo.status} ${porLiga.status}`);
  const gano = porCodigo.status === 200 ? "por-el-codigo-1" : "por-la-liga-22";
  const perdio = porCodigo.status === 200 ? "por-la-liga-22" : "por-el-codigo-1";
  assert.equal((await entrar(slugA, phone, gano)).status, 200);
  assert.equal((await entrar(slugA, phone, perdio)).status, 401);
});

test("r3 · 2: la pregunta en vivo a Meta tiene tope por barbería (GET y POST); pasado, vale lo guardado", { skip }, async () => {
  const t = await crearTienda({ name: "Tope Meta" });
  const otra = await crearTienda({ name: "Sin Tope" });
  const cliente = await crearCliente(t, telefono(), "Meta Tope");
  const cliente2 = await crearCliente(t, telefono(), "Otro Cliente");
  const ajeno = await crearCliente(otra, telefono(), "De Otra");
  let estadoMeta = "REJECTED";
  let preguntas = 0;
  onGraph((call) => {
    if (!call.url.includes("/message_templates")) return null;
    preguntas++;
    return { status: 200, json: { data: [{ name: LIGA_TPL, status: estadoMeta, category: "UTILITY", language: "es_MX" }] } };
  });
  try {
    panel.supabaseId = await usuario(t, "OWNER");
    // Lo que se guarda tras cada pregunta es lo mismo: sigue sin estar lista.
    await estadoLiga(t, "REJECTED");
    for (let k = 0; k < LIGA_PREGUNTA_META_RL.limit; k++) {
      const f = fichaDe(k % 2 ? cliente : cliente2);
      if (k % 2) assert.equal((await f.post()).status, 409);
      else assert.equal((await f.get("?revisar=1")).noSale, "plantilla");
    }
    const hechas = preguntas;
    assert.ok(hechas >= LIGA_PREGUNTA_META_RL.limit, "contraprueba: hasta el tope sí se pregunta");
    // Pasado el tope: ni una más, aunque cambie el cliente; contesta con lo guardado.
    for (const f of [fichaDe(cliente), fichaDe(cliente2)]) {
      assert.equal((await f.get("?revisar=1")).noSale, "plantilla");
      const r = await f.post();
      assert.equal(r.status, 409);
      assert.equal(((await r.json()) as any).motivo, "plantilla");
    }
    assert.equal(preguntas, hechas, "sin preguntarle a Meta");
    // Lo guardado manda: si ahí ya está aprobada, sale sin preguntar…
    await estadoLiga(t, "APPROVED");
    assert.equal((await fichaDe(cliente).get("?revisar=1")).noSale, null);
    assert.equal(((await (await fichaDe(cliente).post()).json()) as any).enviado, true, "y los 5 por hora no se gastaron en los 409");
    // …y copiar a mano nunca dependió de Meta.
    assert.equal((await fichaDe(cliente2).post({ modo: "copiar" })).status, 200);
    assert.equal(preguntas, hechas);
    // Otra barbería tiene su propio tope.
    estadoMeta = "APPROVED";
    panel.supabaseId = await usuario(otra, "OWNER");
    await estadoLiga(otra, "PENDING");
    assert.equal((await fichaDe(ajeno).get("?revisar=1")).noSale, null);
    assert.ok(preguntas > hechas);
  } finally {
    onGraph(null);
    await estadoLiga(t, null);
    await estadoLiga(otra, null);
    await prisma.barberUser.deleteMany({ where: { barbershopId: { in: [t.id, otra.id] } } });
  }
});

test("r3 · 3: si le cambian el teléfono justo al emitir, se dice ESO (contraprueba: bloqueado dice bloqueado)", { skip }, async () => {
  panel.supabaseId = await usuario(A, "OWNER");
  const original = prisma.$executeRaw;
  /** Corre `antes` justo antes del UPDATE de la contraseña de ESTE cliente. */
  const alEscribir = async (id: string, antes: () => Promise<unknown>, hacer: () => Promise<Response>) => {
    let disparo = false;
    (prisma as any).$executeRaw = async (q: any, ...v: any[]) => {
      if (!disparo && Array.isArray(q) && q.join("").includes('"portalPasswordHash" =') && JSON.stringify(v).includes(id)) {
        disparo = true;
        await antes();
      }
      return (original as any).call(prisma, q, ...v);
    };
    try {
      const r = await hacer();
      assert.ok(disparo, "el doble sí se disparó");
      return r;
    } finally {
      (prisma as any).$executeRaw = original;
    }
  };
  const c = await crearCliente(A, telefono(), "Telé Carrera");
  const r = await alEscribir(
    c.id,
    () => prisma.barberClient.update({ where: { id: c.id }, data: { phone: telefono() } }),
    () => fichaDe(c).post({ modo: "copiar" }),
  );
  assert.equal(r.status, 409);
  assert.equal(((await r.json()) as any).code, "PHONE_CHANGED");
  assert.equal((await readPortalPasswordById(A.id, c.id))?.hash, null, "no se emitió nada");
  // Al volver a intentarlo (ya con el teléfono nuevo), sale.
  assert.equal((await fichaDe(c).post({ modo: "copiar" })).status, 200);

  const b = await crearCliente(A, telefono(), "Bloq Carrera");
  const rb = await alEscribir(
    b.id,
    () => prisma.barberClient.update({ where: { id: b.id }, data: { blockedAt: new Date() } }),
    () => fichaDe(b).post({ modo: "copiar" }),
  );
  assert.equal(rb.status, 409);
  assert.equal(((await rb.json()) as any).code, "BLOCKED");
  const x = await crearCliente(A, telefono(), "Borra Carrera");
  const rx = await alEscribir(x.id, () => prisma.barberClient.delete({ where: { id: x.id } }), () => fichaDe(x).post({ modo: "copiar" }));
  assert.equal(rx.status, 404);
});
