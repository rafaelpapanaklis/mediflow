// «Mi cuenta» con contraseña (ws6-t2): lo puro, sin base.
//
//   npx tsx --test src/lib/barber/__tests__/portal-password-core.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  PORTAL_PASSWORD_MIN,
  PORTAL_TEMP_PASSWORD_ALPHABET,
  PORTAL_TEMP_PASSWORD_LENGTH,
  generatePortalTempPassword,
  portalAccessMotivoFromWaCode,
  portalAccessWaParams,
  portalAccountUrl,
  portalPasswordProblem,
  portalRegisterName,
  portalSessionPredatesPassword,
  portalTempPasswordExpired,
  PORTAL_TEMP_PASSWORD_DAYS,
  scrubPortalSecret,
  PORTAL_LINK_DAYS,
  generatePortalLinkSecret,
  hashPortalLinkSecret,
  isPortalLinkHash,
  packPortalLink,
  portalLinkSecretMatches,
  portalLinkUrl,
  portalLinkWaParams,
  readPortalLink,
} from "../portal-password-core";
import { PORTAL_SESSION_DAYS } from "../portal-core";
import {
  BARBER_WA_LANG,
  BARBER_WA_RETIRED_TEMPLATES,
  BARBER_WA_TEMPLATES,
  barberWaTemplate,
  barberWaTemplateByName,
  isBarberWaTemplateRetired,
  checkBarberWaTemplate,
  countBarberWaVariables,
} from "../whatsapp-core";
import { getBarberDict, getBarberT } from "@/i18n/dictionaries/barber";

const SRC = path.resolve(__dirname, "../../..");
const leer = (rel: string) => readFileSync(path.join(SRC, rel), "utf8");

test("temporal: 8 símbolos del alfabeto, sin 0/O/1/l/I, y sale del rand que se le da", () => {
  assert.equal(PORTAL_TEMP_PASSWORD_LENGTH, 8);
  assert.equal(PORTAL_TEMP_PASSWORD_ALPHABET.length, 32, "32 = 2^5: randomInt reparte parejo");
  assert.equal(new Set(PORTAL_TEMP_PASSWORD_ALPHABET).size, 32, "sin repetidos");
  for (const malo of ["0", "O", "o", "1", "l", "I"]) {
    assert.ok(!PORTAL_TEMP_PASSWORD_ALPHABET.includes(malo), `no debe llevar «${malo}»`);
  }
  for (let i = 0; i < 300; i++) {
    const p = generatePortalTempPassword();
    assert.equal(p.length, 8);
    assert.ok([...p].every((c) => PORTAL_TEMP_PASSWORD_ALPHABET.includes(c)), p);
  }
  // Determinista con un rand fijo: toma el símbolo que el rand pide.
  assert.equal(generatePortalTempPassword(() => 0), "aaaaaaaa");
  assert.equal(generatePortalTempPassword(() => 31), "99999999");
  // Contraprueba: dos al azar casi nunca coinciden (40 bits).
  const muchas = new Set(Array.from({ length: 200 }, () => generatePortalTempPassword()));
  assert.ok(muchas.size >= 199);
});

test("contraseña nueva: mínimo 8, confirmación igual, tope de bcrypt", () => {
  assert.equal(PORTAL_PASSWORD_MIN, 8);
  assert.equal(portalPasswordProblem("1234567"), "short");
  assert.equal(portalPasswordProblem("12345678"), null);
  assert.equal(portalPasswordProblem("12345678", "12345679"), "mismatch");
  assert.equal(portalPasswordProblem("12345678", "12345678"), null);
  assert.equal(portalPasswordProblem(undefined), "short");
  assert.equal(portalPasswordProblem({}), "short");
  assert.equal(portalPasswordProblem("ñ".repeat(37)), "long", "74 bytes en UTF-8");
  assert.equal(portalPasswordProblem("a".repeat(72)), null);
  assert.equal(portalRegisterName("  Luis   Pérez "), "Luis Pérez");
  assert.equal(portalRegisterName("L"), null);
  assert.equal(portalRegisterName(42), null);
  // La regla de la reserva: nada de ligas ni símbolos en el nombre del alta.
  assert.equal(portalRegisterName("bit.ly/premio gratis"), null);
  assert.equal(portalRegisterName("Ma. Fernanda"), "Ma. Fernanda");
});

test("la temporal vence a los PORTAL_TEMP_PASSWORD_DAYS; la propia no vence", () => {
  const dia = 86_400_000;
  const ahora = Date.UTC(2026, 10, 29);
  assert.equal(PORTAL_TEMP_PASSWORD_DAYS, 7);
  assert.equal(portalTempPasswordExpired(true, ahora - 6 * dia, ahora), false);
  assert.equal(portalTempPasswordExpired(true, ahora - 8 * dia, ahora), true);
  assert.equal(portalTempPasswordExpired(false, ahora - 400 * dia, ahora), false, "la que puso el cliente no vence");
  assert.equal(portalTempPasswordExpired(true, null, ahora), false);
});

test("sesión: vale si se abrió después del cambio; deja de valer si se abrió antes", () => {
  const emitida = Date.UTC(2026, 10, 29, 18, 0, 0);
  const vence = new Date(emitida + PORTAL_SESSION_DAYS * 86_400_000);
  assert.equal(portalSessionPredatesPassword(vence, null), false, "sin contraseña: vale");
  assert.equal(portalSessionPredatesPassword(vence, emitida - 1), false, "cambio anterior: vale");
  assert.equal(portalSessionPredatesPassword(vence, emitida), false, "la del mismo milisegundo (la que se abre al cambiar): vale");
  assert.equal(portalSessionPredatesPassword(vence, emitida + 1), true, "cambio posterior: NO vale");
  assert.equal(portalSessionPredatesPassword(vence, Number.NaN), false);
});

test("dc_barber_acceso_cuenta RETIRADA (Meta la rechaza): no se da de alta, pero se sigue encontrando", () => {
  const tpl = barberWaTemplate("portalAccess");
  assert.equal(isBarberWaTemplateRetired(tpl.name), true);
  assert.equal(barberWaTemplateByName("dc_barber_acceso_cuenta")?.kind, "portalAccess");
  assert.equal(BARBER_WA_RETIRED_TEMPLATES.find((t) => t.name === tpl.name)?.supersededBy, "portalLink");
  assert.equal(tpl.name, "dc_barber_acceso_cuenta");
  assert.equal(tpl.category, "UTILITY");
  assert.equal(tpl.lang, BARBER_WA_LANG);
  assert.equal(countBarberWaVariables(tpl.body), 5);
  assert.equal(BARBER_WA_TEMPLATES.filter((t) => t.kind === "portalAccess" || t.name === tpl.name).length, 0);
});

test("plantilla dc_barber_cuenta_liga: UTILITY, reglas de Meta y NINGUNA palabra de credencial", () => {
  const tpl = barberWaTemplate("portalLink");
  assert.equal(tpl.name, "dc_barber_cuenta_liga");
  assert.equal(tpl.category, "UTILITY");
  assert.equal(tpl.lang, BARBER_WA_LANG);
  assert.equal(tpl.optional, false, "se da de alta con las demás");
  assert.equal(isBarberWaTemplateRetired(tpl.name), false);
  assert.equal(checkBarberWaTemplate(tpl), null);
  assert.equal(countBarberWaVariables(tpl.body), 3);
  assert.equal(tpl.sample.length, 3);
  assert.equal(tpl.buttons, undefined);
  assert.equal(tpl.urlButton, undefined);
  for (const texto of [tpl.body, ...tpl.variables, ...tpl.sample]) {
    assert.doesNotMatch(texto, /clave|contrase|c[óo]digo|usuario|verifica|OTP|acceso|password/i, texto);
    assert.doesNotMatch(texto, /\p{Extended_Pictographic}/u);
  }
  assert.ok(tpl.body.length < 300, "texto corto");
  assert.equal(BARBER_WA_TEMPLATES.filter((t) => t.kind === "portalLink").length, 1);
  assert.equal(BARBER_WA_TEMPLATES[BARBER_WA_TEMPLATES.length - 1].kind, "ownerOrder");
  // El nombre de la plantilla en la pantalla de Plantillas, en los dos idiomas.
  for (const locale of ["es", "en"] as const) {
    const label = getBarberT(locale)("barber.whatsapp.templates.kind.portalLink");
    assert.ok(!label.includes("barber.whatsapp"), `${locale}: falta el nombre de la plantilla`);
  }
});

test("variables EN ORDEN: cliente, barbería, usuario, clave, liga", () => {
  const p = portalAccessWaParams({
    clientName: "Luis Pérez",
    shopName: "El Corte",
    phone: "9991234567",
    password: "k7m2qx4p",
    url: portalAccountUrl("https://dalecontrol.com/", "el-corte"),
  });
  assert.deepEqual(p, ["Luis", "El Corte", "999 123 4567", "k7m2qx4p", "https://dalecontrol.com/b/el-corte/mi-cuenta"]);
  assert.equal(portalAccessWaParams({ clientName: "", shopName: "X", phone: "1", password: "p", url: "u" })[0], "cliente");
});

// ── La liga de un solo uso ──────────────────────────────────────────────

process.env.BARBER_PORTAL_SECRET ??= "llave-de-prueba-del-portal-barber";
const CLIENTE = "cmclienteprueba0000000001";
const ligaDe = (barbershopId = "shopA", secret = generatePortalLinkSecret(), expiresAt = new Date(Date.now() + 86_400_000)) => ({
  secret,
  token: packPortalLink({ barbershopId, clientId: CLIENTE, secret, expiresAt }),
});

test("liga: la buena se lee; la de OTRA barbería, no", () => {
  const { token, secret } = ligaDe("shopA");
  assert.deepEqual(readPortalLink(token, "shopA"), { clientId: CLIENTE, secret });
  assert.equal(readPortalLink(token, "shopB"), null, "otra barbería");
  assert.equal(readPortalLink(token, ""), null);
});

test("liga: vence (contraprueba: un instante antes sirve) y nadie le estira la fecha", () => {
  const exp = Date.now() + PORTAL_LINK_DAYS * 86_400_000;
  const { token } = ligaDe("shopA", undefined, new Date(exp));
  assert.ok(readPortalLink(token, "shopA", exp - 1));
  assert.equal(readPortalLink(token, "shopA", exp), null);
  const [c, , s, mac] = token.split(".");
  const estirada = [c, (exp + 30 * 86_400_000).toString(36), s, mac].join(".");
  assert.equal(readPortalLink(estirada, "shopA"), null, "la fecha va firmada");
});

test("liga: cambiarle cualquier parte la mata, y la basura no truena", () => {
  const { token } = ligaDe();
  const [c, e, s, mac] = token.split(".");
  const voltea = (x: string) => (x[0] === "0" ? "1" : "0") + x.slice(1);
  for (const malo of [
    ["cmotrocliente000000000001", e, s, mac].join("."),
    [c, e, voltea(s), mac].join("."),
    [c, e, s, voltea(mac)].join("."),
    [c, e, s].join("."),
    token + ".x",
    "",
    "....",
    "x".repeat(5000),
    null,
    {},
    42,
  ]) {
    assert.equal(readPortalLink(malo, "shopA"), null, String(malo).slice(0, 40));
  }
  assert.ok(readPortalLink(token, "shopA"), "contraprueba");
});

test("liga: en la base solo el hash del secreto, marcado para no confundirlo con una contraseña", () => {
  const a = generatePortalLinkSecret();
  const b = generatePortalLinkSecret();
  assert.notEqual(a, b);
  assert.match(a, /^[0-9a-f]{48}$/, "192 bits");
  const h = hashPortalLinkSecret(a);
  assert.ok(!h.includes(a));
  assert.equal(isPortalLinkHash(h), true);
  assert.equal(isPortalLinkHash("$2a$10$abcdefghijklmnopqrstuv"), false);
  assert.equal(isPortalLinkHash(null), false);
  assert.equal(portalLinkSecretMatches(a, h), true);
  assert.equal(portalLinkSecretMatches(b, h), false);
  assert.equal(portalLinkSecretMatches("", h), false);
  assert.equal(portalLinkSecretMatches(a, "$2a$10$abc"), false);
});

test("liga: el token va DESPUÉS del «#» (no llega al servidor) y en caracteres que WhatsApp no corta", () => {
  const { token } = ligaDe();
  assert.match(token, /^[A-Za-z0-9.]+$/);
  const url = portalLinkUrl("https://dalecontrol.com/", "el-corte", token);
  assert.equal(url, `https://dalecontrol.com/b/el-corte/mi-cuenta/entrar#${token}`);
  const u = new URL(url);
  assert.ok(!u.pathname.includes(token) && u.search === "");
  assert.deepEqual(portalLinkWaParams({ clientName: "Luis Pérez", shopName: "El Corte", url }), ["Luis", "El Corte", url]);
});

test("motivos: los errores de plantilla de Meta se dicen como «plantilla»", () => {
  assert.equal(portalAccessMotivoFromWaCode(132001), "plantilla");
  assert.equal(portalAccessMotivoFromWaCode(132000), "plantilla");
  assert.equal(portalAccessMotivoFromWaCode(132015), "plantilla");
  assert.equal(portalAccessMotivoFromWaCode(131026), "no_entregable");
  assert.equal(portalAccessMotivoFromWaCode(190), "sin_whatsapp");
  assert.equal(portalAccessMotivoFromWaCode(null), "error");
  assert.equal(portalAccessMotivoFromWaCode(131000), "error");
});

test("la clave no se guarda en el error de Meta", () => {
  assert.equal(scrubPortalSecret("Parámetro k7m2qx4p inválido (k7m2qx4p)", "k7m2qx4p"), "Parámetro •••••••• inválido (••••••••)");
  assert.equal(scrubPortalSecret("sin nada", ""), "sin nada");
});

test("textos: es y en tienen las mismas claves del portal y de la ficha", () => {
  const llaves = (o: unknown, pre = ""): string[] =>
    o && typeof o === "object"
      ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => llaves(v, pre ? `${pre}.${k}` : k))
      : [pre];
  const es = getBarberDict("es").barber as Record<string, Record<string, unknown>>;
  const en = getBarberDict("en").barber as Record<string, Record<string, unknown>>;
  for (const [ns, key] of [["reserva", "portalCuenta"], ["clientes", "portalAcceso"]] as const) {
    const a = llaves(es[ns][key]).sort();
    const b = llaves(en[ns][key]).sort();
    assert.ok(a.length > 10, `${ns}.${key} existe`);
    assert.deepEqual(a, b, `${ns}.${key}: mismas claves en es y en`);
  }
  // Los motivos que devuelve el servidor tienen su texto.
  const motivos = (es.clientes.portalAcceso as Record<string, Record<string, string>>).motivos;
  for (const m of ["telefono", "sin_whatsapp", "sin_cupo", "plantilla", "no_entregable", "error"]) {
    assert.ok(motivos[m], `motivo ${m}`);
  }
  // Español neutro con tú: nada de voseo.
  const texto = JSON.stringify([es.reserva.portalCuenta, es.clientes.portalAcceso]);
  assert.doesNotMatch(texto, /\b(tenés|podés|querés|sos|elegí|escribí|entrá)\b/i);
});

test("la contraseña NO viaja a barber_messages ni a un log (lectura del código)", () => {
  const wa = leer("lib/barber/whatsapp.ts");
  const fn = wa.slice(wa.indexOf("export async function sendBarberPortalAccess"));
  assert.ok(fn.length > 100, "la función existe al final de whatsapp.ts");
  // Solo la liga o la retirada lo usan: la ficha manda la liga.
  assert.match(wa, /export async function sendBarberPortalLink/);
  const alta = fn.slice(fn.indexOf("prisma.barberMessage.create"), fn.indexOf("rowId = row.id"));
  assert.doesNotMatch(alta, /args\.(password|secret|params|url|token)/, "el cuerpo de la fila no lleva ni la clave ni la liga");
  assert.doesNotMatch(fn, /console\./, "la función no escribe en el log");
  assert.match(fn, /scrubPortalSecret\(raw, args\.secret\)/, "el error de Meta se guarda sin el secreto");

  const ruta = leer("app/api/barber/clients/[id]/portal-acceso/route.ts");
  for (const linea of ruta.split("\n").filter((l) => /console\./.test(l))) {
    assert.doesNotMatch(linea, /password|contrasena|token|\burl\b/i, linea.trim());
  }
  // Lo de la consola de la ruta va en UNA línea con la plantilla de texto completa.
  const info = ruta.slice(ruta.indexOf("console.info("), ruta.indexOf(");", ruta.indexOf("console.info(")));
  assert.doesNotMatch(info, /issued\.token|\burl\b/);
  for (const rel of [
    "app/api/barber/portal/[slug]/login/route.ts",
    "app/api/barber/portal/[slug]/registro/route.ts",
    "app/api/barber/portal/[slug]/cambiar-contrasena/route.ts",
    "app/api/barber/portal/[slug]/olvide/route.ts",
    "app/api/barber/portal/[slug]/liga/route.ts",
    "lib/barber/portal-password.ts",
  ]) {
    for (const linea of leer(rel).split("\n").filter((l) => /console\./.test(l))) {
      // Sin la etiqueta «[barber/portal-password]», que no es un dato.
      assert.doesNotMatch(linea.replace(/\[barber\/[^\]]*\]/, ""), /\bpassword\b|\bbody\b|\btoken\b/, `${rel}: ${linea.trim()}`);
    }
  }
});

test("las rutas públicas usan el captcha del portal y los topes", () => {
  for (const rel of ["app/api/barber/portal/[slug]/login/route.ts", "app/api/barber/portal/[slug]/registro/route.ts"]) {
    const src = leer(rel);
    assert.match(src, /checkBarberCaptcha\(req, body\?\.captchaToken, BARBER_CAPTCHA_ACTIONS\.portalCode\)/, rel);
    assert.match(src, /persistentRateLimit\(req/, rel);
    assert.match(src, /portalAbierto\(\)/, `${rel}: sin llave, cerrado como hoy`);
  }
  assert.match(leer("app/api/barber/portal/[slug]/login/route.ts"), /persistentRateLimitKey\(\s*`barber-portal-login:\$\{shop\.id\}:\$\{phone\}`/);
  // «Cambiar mi contraseña»: tope por cliente además del de IP.
  assert.match(leer("app/api/barber/portal/[slug]/cambiar-contrasena/route.ts"), /persistentRateLimitKey\(\s*`barber-portal-cambiar:\$\{shop\.id\}:\$\{state\.session\.clientId\}`/);
  // «Ver como barbería» no da ni ve contraseñas de clientes: el POST se corta antes de todo.
  const acceso = leer("app/api/barber/clients/[id]/portal-acceso/route.ts");
  const post = acceso.slice(acceso.indexOf("export async function POST"));
  assert.ok(post.indexOf("respuestaSiVerComo(ctx)") > 0 && post.indexOf("respuestaSiVerComo(ctx)") < post.indexOf("issuePortalLink("));
  // La liga: topes, portal cerrado sin llave, y la contraseña se revisa ANTES de gastarla.
  const liga = leer("app/api/barber/portal/[slug]/liga/route.ts");
  assert.match(liga, /persistentRateLimit\(req/);
  assert.match(liga, /portalAbierto\(\)/);
  assert.ok(liga.indexOf("portalPasswordProblem(password") > 0 && liga.indexOf("portalPasswordProblem(password") < liga.indexOf("await redeemPortalLink("));
  assert.doesNotMatch(liga, /export async function GET/, "abrir una dirección no gasta nada");
  // La ficha: el mismo permiso que editar clientes.
  assert.match(leer("app/api/barber/clients/[id]/portal-acceso/route.ts"), /gateBarberClients\("clients\.edit"\)[\s\S]*gateBarberClients\("clients\.edit"\)/);
});
