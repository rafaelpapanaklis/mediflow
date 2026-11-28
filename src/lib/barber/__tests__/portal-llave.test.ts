// Revisión de seguridad 28-nov-2026, m2: la firma del portal del cliente y de
// «Mi tarjeta» caía a la service-role y, sin ella, a una llave FIJA del código.
// Ahora: BARBER_PORTAL_SECRET → COOKIE_SECRET → nada (portal cerrado).
// BARBER_PORTAL_SECRET_ANTERIOR solo verifica, para cambiar de llave sin
// tirar las cookies y los enlaces ya emitidos.
//
// Sin base de datos.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BarberPortalCerradoError,
  packPortalSession,
  portalAbierto,
  portalSecret,
  portalVerifySecrets,
  readPortalSession,
} from "../portal-core";
import { cardSignatureOk, parseCardToken, signCardToken } from "../stars-core";

const RAIZ = join(__dirname, "..", "..", "..", "..");
const leer = (r: string) => readFileSync(join(RAIZ, r), "utf8");

const LLAVES = ["BARBER_PORTAL_SECRET", "BARBER_PORTAL_SECRET_ANTERIOR", "COOKIE_SECRET", "SUPABASE_SERVICE_ROLE_KEY"];
const ANTES = Object.fromEntries(LLAVES.map((k) => [k, process.env[k]]));
function entorno(e: Partial<Record<(typeof LLAVES)[number], string>>) {
  for (const k of LLAVES) delete process.env[k];
  Object.assign(process.env, e);
}
afterEach(() => {
  for (const k of LLAVES) {
    if (ANTES[k] === undefined) delete process.env[k];
    else process.env[k] = ANTES[k];
  }
});

const NUEVA = "llave-nueva-del-portal-0123456789";
const VIEJA = "service-role-que-se-usaba-antes-abcdef";
const FIJA = "dalecontrol-barber-portal-dev-only";
const CLIENTE = "cli_aaaaaaaa";
const SHOP = "shop_bbbbbbbb";

/** Una cookie como las firmaba el código de antes, con la llave que se diga. */
function cookieFirmadaCon(llave: string): string {
  const payload = `v1.${CLIENTE}.${SHOP}.${Date.now() + 86_400_000}`;
  return `${payload}.${createHmac("sha256", llave).update(payload).digest("hex")}`;
}
/** Un enlace de tarjeta como lo firmaba el código de antes. */
function tarjetaFirmadaCon(llave: string, version = 0): string {
  const mac = createHmac("sha256", llave).update(`dcb-card-v1|${SHOP}|${CLIENTE}|${version}`).digest("base64url").slice(0, 32);
  return `${CLIENTE}.${version}.${mac}`;
}

test("qué llave firma: la propia, luego COOKIE_SECRET, NUNCA la service-role ni una fija", () => {
  assert.equal(portalSecret({}), null, "sin nada: cerrado");
  assert.equal(portalSecret({ SUPABASE_SERVICE_ROLE_KEY: VIEJA }), null, "la service-role ya no firma");
  assert.equal(portalSecret({ COOKIE_SECRET: "corta" }), null, "una llave de menos de 16 no cuenta");
  assert.equal(portalSecret({ COOKIE_SECRET: NUEVA }), NUEVA, "COOKIE_SECRET de respaldo");
  assert.equal(portalSecret({ BARBER_PORTAL_SECRET: NUEVA, COOKIE_SECRET: VIEJA }), NUEVA, "la propia manda");
  assert.equal(portalSecret({ BARBER_PORTAL_SECRET: "   ", COOKIE_SECRET: NUEVA }), NUEVA);
  assert.equal(portalAbierto({}), false);
  assert.equal(portalAbierto({ BARBER_PORTAL_SECRET: NUEVA }), true);
  assert.deepEqual(portalVerifySecrets({ BARBER_PORTAL_SECRET_ANTERIOR: VIEJA }), [], "la anterior sola no abre el portal");
  assert.deepEqual(portalVerifySecrets({ BARBER_PORTAL_SECRET: NUEVA, BARBER_PORTAL_SECRET_ANTERIOR: VIEJA }), [NUEVA, VIEJA]);
  assert.deepEqual(portalVerifySecrets({ BARBER_PORTAL_SECRET: NUEVA, BARBER_PORTAL_SECRET_ANTERIOR: NUEVA }), [NUEVA]);
});

test("🔒 sin llave: no se firma nada y NINGUNA cookie vale (tampoco la de la llave fija de antes)", () => {
  entorno({ SUPABASE_SERVICE_ROLE_KEY: VIEJA });
  assert.throws(() => packPortalSession(CLIENTE, SHOP), BarberPortalCerradoError);
  assert.equal(readPortalSession(cookieFirmadaCon(FIJA)), null, "la llave fija del código ya no abre nada");
  assert.equal(readPortalSession(cookieFirmadaCon(VIEJA)), null, "ni la service-role");
  assert.throws(() => signCardToken(SHOP, CLIENTE, 0), BarberPortalCerradoError);
  const t = parseCardToken(tarjetaFirmadaCon(FIJA));
  assert.ok(t);
  assert.equal(cardSignatureOk(t, SHOP), false);
});

test("🔒 con la llave propia, una cookie fabricada con la service-role o con la fija no entra", () => {
  entorno({ BARBER_PORTAL_SECRET: NUEVA, SUPABASE_SERVICE_ROLE_KEY: VIEJA });
  assert.equal(readPortalSession(cookieFirmadaCon(VIEJA)), null);
  assert.equal(readPortalSession(cookieFirmadaCon(FIJA)), null);
  const buena = packPortalSession(CLIENTE, SHOP).value;
  const payload = buena.slice(0, buena.lastIndexOf("."));
  assert.equal(buena.slice(buena.lastIndexOf(".") + 1), createHmac("sha256", NUEVA).update(payload).digest("hex"), "firma con la propia");
  assert.equal(readPortalSession(buena)?.clientId, CLIENTE);
});

test("cambio de llave sin tirar a nadie: con la ANTERIOR puesta, lo viejo sigue abriendo y lo nuevo sale con la nueva", () => {
  // Sin la anterior, lo firmado con la llave vieja muere: es lo que pasa si se
  // cambia la llave sin más (por eso el reporte pide ponerla en el deploy).
  entorno({ BARBER_PORTAL_SECRET: NUEVA });
  assert.equal(readPortalSession(cookieFirmadaCon(VIEJA)), null);
  assert.equal(cardSignatureOk(parseCardToken(tarjetaFirmadaCon(VIEJA))!, SHOP), false);

  entorno({ BARBER_PORTAL_SECRET: NUEVA, BARBER_PORTAL_SECRET_ANTERIOR: VIEJA });
  assert.equal(readPortalSession(cookieFirmadaCon(VIEJA))?.clientId, CLIENTE, "la cookie de antes sigue");
  assert.equal(cardSignatureOk(parseCardToken(tarjetaFirmadaCon(VIEJA))!, SHOP), true, "el enlace de antes sigue");
  // Lo que se firma de aquí en adelante, con la NUEVA (y la vieja no lo fabrica).
  assert.equal(signCardToken(SHOP, CLIENTE, 0), tarjetaFirmadaCon(NUEVA));
  assert.notEqual(signCardToken(SHOP, CLIENTE, 0), tarjetaFirmadaCon(VIEJA));
  // La anterior no sirve para otra barbería ni otro cliente.
  assert.equal(cardSignatureOk(parseCardToken(tarjetaFirmadaCon(VIEJA))!, "shop_otraaaaa"), false);
});

test("misma llave que antes = nada se invalida (COOKIE_SECRET puesta y BARBER_PORTAL_SECRET sin poner)", () => {
  entorno({ COOKIE_SECRET: NUEVA });
  assert.equal(readPortalSession(cookieFirmadaCon(NUEVA))?.clientId, CLIENTE);
  assert.equal(cardSignatureOk(parseCardToken(tarjetaFirmadaCon(NUEVA))!, SHOP), true);
});

test("fuente: ni service-role ni llave fija en la firma; code y verify se cierran ANTES de mandar o quemar el código", () => {
  const core = leer("src/lib/barber/portal-core.ts").replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(core, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.doesNotMatch(core, /dev-only/);
  const stars = leer("src/lib/barber/stars-core.ts");
  assert.doesNotMatch(stars, /portalSecret\(\)/, "la tarjeta firma con portalSecretOrThrow y verifica con portalVerifySecrets");

  const code = leer("src/app/api/barber/portal/[slug]/code/route.ts");
  const iCerrado = code.indexOf("if (!portalAbierto())");
  assert.ok(iCerrado > -1 && iCerrado < code.indexOf("await requestPortalCode("), "code: cerrado antes de mandar");
  const verify = leer("src/app/api/barber/portal/[slug]/verify/route.ts");
  const iV = verify.indexOf("if (!portalAbierto())");
  assert.ok(iV > -1 && iV < verify.indexOf("await verifyPortalCode("), "verify: cerrado antes de quemar el código");

  const panel = leer("src/lib/barber/stars.ts");
  const iRev = panel.indexOf("export async function revokeClientCard");
  assert.ok(panel.indexOf("assertCardLinksOn();", iRev) < panel.indexOf("prisma.$transaction", iRev), "revocar sin llave no sube la versión");
});
