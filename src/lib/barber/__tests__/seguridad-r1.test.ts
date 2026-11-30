// Revisión r1 de los arreglos de seguridad (ws6-t3, 28-nov-2026), sin base:
//   · m1 — sin llave del portal, «Mi tarjeta» contesta un aviso claro (503
//     «closed») IGUAL para todos y ANTES de buscar el número; antes, a quien
//     sí era cliente le salía un 500 (y a quien no, «no encontrado»: oráculo).
//   · m2 — lo emitido con la llave SIN recortar (salto de línea o espacio al
//     final en Vercel) sigue verificando; firmar, solo con la recortada.
//   · m4 — la vuelta de la liga y el freno del checkout dicen qué pasa, en el
//     idioma del panel, sin el rojo ni los botones de soporte.
//
// La ruta de «Mi tarjeta» corre DE VERDAD; sus vecinos (freno, captcha, la
// barbería y la búsqueda) van por dobles para ver qué se llama y qué no.
import "./_sin-server-only";
import Module from "node:module";
import path from "node:path";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { BarberPortalCerradoError, packPortalSession, portalVerifySecrets, readPortalSession } from "../portal-core";
import { cardSignatureOk, parseCardToken, signCardToken } from "../stars-core";
import { avisoDeCorreo } from "../correo-confirmacion-core";

const RAIZ = path.resolve(__dirname, "../../../..");
const SRC = path.join(RAIZ, "src");
const leer = (r: string) => readFileSync(path.join(RAIZ, r), "utf8");

const LLAVES = ["BARBER_PORTAL_SECRET", "BARBER_PORTAL_SECRET_ANTERIOR", "COOKIE_SECRET", "SUPABASE_SERVICE_ROLE_KEY"];
const ANTES = Object.fromEntries(LLAVES.map((k) => [k, process.env[k]]));
function entorno(e: Partial<Record<string, string>>) {
  for (const k of LLAVES) delete process.env[k];
  Object.assign(process.env, e);
}
afterEach(() => {
  for (const k of LLAVES) {
    if (ANTES[k] === undefined) delete process.env[k];
    else process.env[k] = ANTES[k];
  }
});

/* ═══════════════ Dobles de los vecinos de la ruta de «Mi tarjeta» ═══════════════ */

const llamadas = { tienda: 0, buscar: 0 };
let buscarHace: () => Promise<unknown> = async () => ({ estado: "no" });
const dobles = new Map<string, unknown>([
  [path.join(SRC, "lib/failban.ts"), { __esModule: true, persistentRateLimit: async () => null }],
  [path.join(SRC, "lib/barber/captcha.ts"), { __esModule: true, checkBarberCaptcha: async () => ({ response: null }) }],
  [
    path.join(SRC, "lib/barber/client-portal.ts"),
    {
      __esModule: true,
      resolvePortalShop: async () => {
        llamadas.tienda++;
        return { id: "shop_bbbbbbbb", slug: "la-buena" };
      },
    },
  ],
  [
    path.join(SRC, "lib/barber/tarjeta-web.ts"),
    {
      __esModule: true,
      depsDeTarjeta: async () => ({}),
      buscarTarjeta: async () => {
        llamadas.buscar++;
        return buscarHace();
      },
    },
  ],
]);
const M = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown, isMain: boolean) => string;
};
const cargaOriginal = M._load;
M._load = function (request: string, parent: unknown, isMain: boolean) {
  try {
    const resuelto = M._resolveFilename(request, parent, isMain);
    if (dobles.has(resuelto)) return dobles.get(resuelto);
  } catch {
    // que lo resuelva el cargador normal
  }
  return cargaOriginal.call(this, request, parent, isMain);
};

let tarjeta: typeof import("@/app/api/barber/public/tarjeta/[slug]/route")["POST"];
before(async () => {
  ({ POST: tarjeta } = await import("@/app/api/barber/public/tarjeta/[slug]/route"));
});

async function pedirTarjeta(phone = "5512345678") {
  llamadas.tienda = 0;
  llamadas.buscar = 0;
  const req = new NextRequest("http://localhost/api/barber/public/tarjeta/la-buena", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ iso: "MX", phone }),
  });
  const res = await tarjeta(req, { params: Promise.resolve({ slug: "la-buena" }) });
  return { status: res.status, body: await res.json() };
}

const NUEVA = "llave-nueva-del-portal-0123456789";
const VIEJA = "service-role-que-se-usaba-antes-abcdef";
const CLIENTE = "cli_aaaaaaaa";
const SHOP = "shop_bbbbbbbb";
function cookieFirmadaCon(llave: string): string {
  const payload = `v1.${CLIENTE}.${SHOP}.${Date.now() + 86_400_000}`;
  return `${payload}.${createHmac("sha256", llave).update(payload).digest("hex")}`;
}
function tarjetaFirmadaCon(llave: string, version = 0): string {
  const mac = createHmac("sha256", llave).update(`dcb-card-v1|${SHOP}|${CLIENTE}|${version}`).digest("base64url").slice(0, 32);
  return `${CLIENTE}.${version}.${mac}`;
}

/* ═══════════════ m1 — «Mi tarjeta» sin llave ═══════════════ */

test("🔴 m1: sin llave, «Mi tarjeta» dice «no disponible» (503 closed) a TODOS y no busca el número", async () => {
  entorno({ SUPABASE_SERVICE_ROLE_KEY: VIEJA });
  buscarHace = async () => {
    throw new Error("no se debía buscar");
  };
  const cliente = await pedirTarjeta("5512345678");
  const otro = await pedirTarjeta("5598765432");
  assert.equal(cliente.status, 503);
  assert.equal(cliente.body.code, "closed");
  assert.match(cliente.body.error, /no está disponible/);
  assert.deepEqual(otro, cliente, "misma respuesta sea o no cliente: no dice quién lo es");
  assert.equal(llamadas.buscar, 0, "ni se mira la base");
});

test("m1: si la llave falta a media búsqueda (BarberPortalCerradoError), también «closed» y no un 500", async () => {
  entorno({ BARBER_PORTAL_SECRET: NUEVA });
  buscarHace = async () => {
    throw new BarberPortalCerradoError();
  };
  const r = await pedirTarjeta();
  assert.equal(r.status, 503);
  assert.equal(r.body.code, "closed");
});

test("m1: con llave, «Mi tarjeta» sigue igual (encontrada / no encontrada)", async () => {
  entorno({ BARBER_PORTAL_SECRET: NUEVA });
  buscarHace = async () => ({ estado: "encontrada", view: { enabled: true }, ruta: "/b/la-buena/tarjeta/x" });
  assert.deepEqual((await pedirTarjeta()).body, { ok: true, found: true, view: { enabled: true }, link: "/b/la-buena/tarjeta/x" });
  buscarHace = async () => ({ estado: "no" });
  assert.deepEqual((await pedirTarjeta()).body, { ok: true, found: false });
  assert.equal(llamadas.buscar, 1);
});

test("m1: el navegador pinta su propio texto (es/en) para «closed» y PORTAL_CLOSED", () => {
  const form = leer("src/components/barber/stars/mi-tarjeta-form.tsx");
  assert.match(form, /data\?\.code === "closed"[\s\S]{0,60}labels\.errorClosed/);
  assert.match(leer("src/app/b/[slug]/mi-tarjeta/page.tsx"), /errorClosed: t\("barber\.tarjeta\.errors\.closed"\)/);
  const login = leer("src/components/barber/portal/portal-login.tsx");
  // ws6-t2: TODAS las respuestas del login (código, verify, contraseña, registro,
  // olvidé) pasan por UN traductor de errores que pinta el texto propio.
  assert.equal(login.match(/case "PORTAL_CLOSED":\s*return t\("barber\.reserva\.portal\.login\.cerrado"\)/g)?.length, 1, "el traductor único");
  for (const ruta of ["code", "verify", "login", "registro", "olvide"]) {
    assert.match(login, new RegExp(`post\\("${ruta}"[\\s\\S]{0,400}serverError\\(data`), `${ruta} pasa por el traductor`);
  }
  for (const loc of ["es", "en"]) {
    const t = JSON.parse(leer(`src/i18n/dictionaries/barber/tarjeta.${loc}.json`));
    const r = JSON.parse(leer(`src/i18n/dictionaries/barber/reserva.${loc}.json`));
    assert.ok(t.errors.closed, `tarjeta.${loc}: errors.closed`);
    assert.ok(r.portal.login.cerrado, `reserva.${loc}: portal.login.cerrado`);
  }
});

/* ═══════════════ m2 — llave con espacio o salto de línea al final ═══════════════ */

test("🔴 m2: la ANTERIOR con «\\n» al final (como la firmaba la base) sigue verificando cookies y tarjetas", () => {
  const cruda = `${VIEJA}\n`;
  entorno({ BARBER_PORTAL_SECRET: NUEVA, BARBER_PORTAL_SECRET_ANTERIOR: cruda });
  assert.equal(readPortalSession(cookieFirmadaCon(cruda))?.clientId, CLIENTE);
  assert.equal(cardSignatureOk(parseCardToken(tarjetaFirmadaCon(cruda))!, SHOP), true);
  // …y pegada limpia también.
  assert.equal(readPortalSession(cookieFirmadaCon(VIEJA))?.clientId, CLIENTE);
  // Firmar, solo con la nueva.
  assert.equal(signCardToken(SHOP, CLIENTE, 0), tarjetaFirmadaCon(NUEVA));
});

test("🔴 m2: COOKIE_SECRET con un espacio al final y sin tocar nada: lo emitido sigue abriendo", () => {
  const cruda = `${NUEVA} `;
  entorno({ COOKIE_SECRET: cruda });
  assert.equal(readPortalSession(cookieFirmadaCon(cruda))?.clientId, CLIENTE);
  assert.equal(cardSignatureOk(parseCardToken(tarjetaFirmadaCon(cruda))!, SHOP), true);
  // Lo nuevo se firma con la recortada (y la recortada lo verifica).
  const nueva = packPortalSession(CLIENTE, SHOP).value;
  const payload = nueva.slice(0, nueva.lastIndexOf("."));
  assert.equal(nueva.slice(nueva.lastIndexOf(".") + 1), createHmac("sha256", NUEVA).update(payload).digest("hex"));
  assert.equal(signCardToken(SHOP, CLIENTE, 0), tarjetaFirmadaCon(NUEVA));
});

test("m2: las crudas solo se suman cuando difieren, y COOKIE_SECRET cruda solo si es ella la que firma", () => {
  assert.deepEqual(portalVerifySecrets({ BARBER_PORTAL_SECRET: NUEVA, BARBER_PORTAL_SECRET_ANTERIOR: VIEJA }), [NUEVA, VIEJA]);
  assert.deepEqual(portalVerifySecrets({ BARBER_PORTAL_SECRET: NUEVA, BARBER_PORTAL_SECRET_ANTERIOR: ` ${VIEJA}\n` }), [
    NUEVA,
    VIEJA,
    ` ${VIEJA}\n`,
  ]);
  assert.deepEqual(portalVerifySecrets({ COOKIE_SECRET: `${NUEVA}\n` }), [NUEVA, `${NUEVA}\n`]);
  // Con la propia puesta, COOKIE_SECRET no verifica (ni cruda): para eso está la anterior.
  assert.deepEqual(portalVerifySecrets({ BARBER_PORTAL_SECRET: NUEVA, COOKIE_SECRET: `${VIEJA} ` }), [NUEVA]);
  // Una cruda corta (menos de 16 al recortar) no cuenta, y la anterior sola no abre.
  assert.deepEqual(portalVerifySecrets({ BARBER_PORTAL_SECRET: NUEVA, BARBER_PORTAL_SECRET_ANTERIOR: "corta \n" }), [NUEVA]);
  assert.deepEqual(portalVerifySecrets({ BARBER_PORTAL_SECRET_ANTERIOR: `${VIEJA}\n` }), []);
  // Una llave nueva con espacio: firma recortada; la cruda no se suma (no hay nada emitido con ella).
  assert.deepEqual(portalVerifySecrets({ BARBER_PORTAL_SECRET: `${NUEVA} ` }), [NUEVA]);
});

/* ═══════════════ m4 — avisos de «confirma tu correo» ═══════════════ */

test("🔴 m4: qué aviso enseña Suscripción (manda la marca de la sesión, no la URL)", () => {
  const e = "duena@prueba.local";
  assert.deepEqual(avisoDeCorreo({ param: "confirmado", pendiente: false, email: e }), { estado: "confirmado" });
  assert.deepEqual(avisoDeCorreo({ param: "liga_vencida", pendiente: true, email: e }), { estado: "pendiente", email: e, ligaVencida: true });
  // Un escáner de correo abrió la liga antes que la persona: le salió «vencida», pero ya está confirmado.
  assert.deepEqual(avisoDeCorreo({ param: "liga_vencida", pendiente: false, email: e }), { estado: "confirmado" });
  // Sin parámetro: con la marca, el aviso de que falta el paso; sin ella, nada.
  assert.deepEqual(avisoDeCorreo({ param: undefined, pendiente: true, email: e }), { estado: "pendiente", email: e, ligaVencida: false });
  assert.equal(avisoDeCorreo({ param: undefined, pendiente: false, email: e }), null);
  // ?correo=confirmado falso con la marca puesta: no se le dice «confirmado».
  assert.equal(avisoDeCorreo({ param: ["confirmado", "x"], pendiente: true, email: e })?.estado, "pendiente");
  assert.equal(avisoDeCorreo({ param: "<script>", pendiente: false, email: e }), null);
});

test("🔴 m4: EMAIL_NOT_CONFIRMED es un aviso informativo SIN botones de soporte, y la página pasa el aviso", () => {
  const pantalla = leer("src/components/barber/billing/billing-screen.tsx");
  const i = pantalla.indexOf('if (code === "EMAIL_NOT_CONFIRMED")');
  assert.ok(i > -1, "failWith conoce EMAIL_NOT_CONFIRMED");
  const rama = pantalla.slice(i, pantalla.indexOf("return;", i));
  assert.match(rama, /tone: "info"/);
  assert.match(rama, /barber\.suscripcion\.errors\.emailNotConfirmed/);
  assert.doesNotMatch(rama, /supportActions/);
  assert.ok(i < pantalla.indexOf('tone: "danger",\n        text: typeof data?.error'), "antes de la rama genérica (roja)");
  assert.match(pantalla, /\{correo && <AvisoCorreo aviso=\{correo\} t=\{t\} \/>\}/);
  const pagina = leer("src/app/barber/(panel)/suscripcion/page.tsx");
  assert.match(pagina, /correo=\{avisoDeCorreo\(\{ param: searchParams\?\.correo, \.\.\.correoSesion \}\)\}/);
  const aviso = leer("src/components/barber/billing/aviso-correo.tsx");
  assert.match(aviso, /fetch\("\/api\/barber\/auth\/confirmar-correo", \{ method: "POST" \}\)/);
  assert.doesNotMatch(aviso, /\/barber\/soporte|supportActions|wa\.me|DaleControlWhatsapp/);
});

test("m4: llaves es/en de los avisos de correo, con {email} donde va el correo", () => {
  const llaves = ["confirmado", "pendiente", "ligaVencida", "reenviar", "reenviando", "reenviada", "espera", "sinRed"];
  for (const loc of ["es", "en"]) {
    const s = JSON.parse(leer(`src/i18n/dictionaries/barber/suscripcion.${loc}.json`));
    for (const k of llaves) assert.ok(typeof s.correo?.[k] === "string" && s.correo[k].length > 0, `${loc}: correo.${k}`);
    assert.match(s.correo.pendiente, /\{email\}/);
    assert.match(s.correo.reenviada, /\{email\}/);
    assert.ok(s.errors.emailNotConfirmed, `${loc}: errors.emailNotConfirmed`);
  }
});
