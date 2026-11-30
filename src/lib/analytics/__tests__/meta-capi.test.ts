/**
 * Píxel de Meta + API de Conversiones (WS1-T4).
 *
 * Run: npm run test:meta-capi
 *
 * Todo con Meta y Stripe FALSOS (fetch inyectado, puertos de base falsos y un
 * `window` simulado): ninguna prueba sale a la red ni toca la base.
 *   1. Hash y normalización de correo / teléfono como los pide Meta.
 *   2. Evento: website con user agent, system_generated sin él; fbp/fbc solo
 *      con forma válida; Purchase con value y MXN.
 *   3. Envío: sin token se apaga; el token va en el CUERPO (nunca en la URL) y
 *      jamás en el log; test_event_code solo si está configurado.
 *   4. CompleteRegistration: event_id alta.<clinicId>, señales de la petición.
 *   5. Purchase del webhook: solo primera contratación pagada, event_id = cs_…,
 *      value sin IVA con cupón, señales de la metadata y respaldo de la base.
 *   6. SPEI directo: primera contratación leída antes de confirmar.
 *   7. Navegador: CompleteRegistration y Purchase con eventID, UNA vez.
 *   8. Cableado: alta, checkout, webhook, SPEI, página de éxito, signup.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  _reiniciarAvisoSinToken,
  construirEventoCapi,
  enviarEventosCapi,
  eventIdRegistro,
  META_GRAPH_VERSION,
  normalizarCorreo,
  normalizarTelefono,
  sha256,
  type EventoCapi,
} from "../meta-capi";
import {
  ENLACE_ADMIN_METADATA,
  enviarCompraMetaDeSesion,
  enviarCompraMetaManual,
  enviarCompraMetaSpei,
  eventIdPagoManual,
  metadataMedicionEnlaceAdmin,
  prepararCompraMetaManual,
  type PuertosManual,
  enviarRegistroMeta,
  esCompraMeta,
  metadataMetaDePeticion,
  prepararCompraMetaSpei,
  senalesDePeticion,
  type PuertosMeta,
  type PuertosSpei,
  type SesionCompraMeta,
} from "../meta-capi.server";
import { decidirVentaManual, parsearArgumentos, parsearFecha, principal as principalVenta } from "../../../../scripts/venta-manual-meta";
import { claveMarcaMeta, medirCompraMeta, trackMetaCompleteRegistration } from "../meta-pixel-eventos";
import { META_PIXEL_ID } from "../meta-pixel";

const TOKEN = "TOKEN-FALSO-de-prueba-123";
const SESION = "cs_test_a1B2c3D4e5F6g7H8i9J0";
const CLINICA = "clinic_abc";
const FBP = "fb.1.1759300000000.1234567890";
const FBC = "fb.1.1759300000000.IwAR0abcdefghijKLMNOP";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)";

function capturarConsola<T>(fn: () => Promise<T>): Promise<{ r: T; log: string }> {
  const orig = { warn: console.warn, info: console.info, error: console.error };
  let log = "";
  const tomar = (...a: unknown[]) => { log += a.map(String).join(" ") + "\n"; };
  console.warn = tomar; console.info = tomar; console.error = tomar;
  return fn().then(
    (r) => { Object.assign(console, orig); return { r, log }; },
    (e) => { Object.assign(console, orig); throw e; },
  );
}

function puertosFalsos(over: Partial<PuertosMeta> = {}) {
  const enviados: EventoCapi[][] = [];
  const p: PuertosMeta = {
    enviar: async (ev) => { enviados.push(ev); return "enviado"; },
    contactoClinica: async () => ({ email: "Dra.Ana@Clinica.MX ", phone: "525512345678" }),
    clickMetaGuardado: async () => ({ fbc: FBC, fbp: FBP }),
    ahora: () => 1_759_300_123_456,
    ...over,
  };
  return { p, enviados };
}

function cabeceras(h: Record<string, string>) {
  return { headers: { get: (n: string) => h[n.toLowerCase()] ?? null } };
}

// ── 1. Normalización ────────────────────────────────────────────────────────

test("correo: minúsculas y sin espacios; basura → null", () => {
  assert.equal(normalizarCorreo("  Dra.Ana@Clinica.MX "), "dra.ana@clinica.mx");
  assert.equal(normalizarCorreo("no-es-correo"), null);
  assert.equal(normalizarCorreo(null), null);
});

test("teléfono: dígitos con lada 52; 10 dígitos → 52…; 521… → 52…", () => {
  assert.equal(normalizarTelefono("55 1234 5678"), "525512345678");
  assert.equal(normalizarTelefono("+52 55-1234-5678"), "525512345678");
  assert.equal(normalizarTelefono("5215512345678"), "525512345678");
  assert.equal(normalizarTelefono("123"), null);
});

test("sha256 en hex minúsculas (vector conocido)", () => {
  assert.equal(sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

// ── 2. Evento ───────────────────────────────────────────────────────────────

test("evento web: correo/teléfono en hash, IP/UA/fbp/fbc en claro, nunca el correo en claro", () => {
  const e = construirEventoCapi({
    eventName: "CompleteRegistration", eventId: "alta.x", eventTime: 1759300123.9,
    eventSourceUrl: "https://www.dalecontrol.com/signup",
    email: "Dra.Ana@Clinica.MX", phone: "5512345678", ip: "201.1.2.3", userAgent: UA, fbp: FBP, fbc: FBC,
  });
  assert.equal(e.action_source, "website");
  assert.equal(e.event_time, 1759300123);
  assert.deepEqual(e.user_data.em, [sha256("dra.ana@clinica.mx")]);
  assert.deepEqual(e.user_data.ph, [sha256("525512345678")]);
  assert.equal(e.user_data.client_ip_address, "201.1.2.3");
  assert.equal(e.user_data.client_user_agent, UA);
  assert.equal(e.user_data.fbp, FBP);
  assert.equal(e.user_data.fbc, FBC);
  assert.equal(e.custom_data, undefined);
  assert.ok(!JSON.stringify(e).includes("clinica.mx"));
});

test("sin user agent → system_generated y sin event_source_url; fbp/fbc con mala forma se descartan", () => {
  const e = construirEventoCapi({
    eventName: "Purchase", eventId: SESION, eventTime: 1, eventSourceUrl: "https://x", fbp: "basura", fbc: "fb.1.x.y", value: 419, currency: "mxn",
  });
  assert.equal(e.action_source, "system_generated");
  assert.equal(e.event_source_url, undefined);
  assert.equal(e.user_data.fbp, undefined);
  assert.equal(e.user_data.fbc, undefined);
  assert.deepEqual(e.custom_data, { value: 419, currency: "MXN" });
});

// ── 3. Envío ────────────────────────────────────────────────────────────────

test("sin META_CAPI_TOKEN: no hay red, 'sin-token' y el aviso no trae token", async () => {
  _reiniciarAvisoSinToken();
  let llamadas = 0;
  const { r, log } = await capturarConsola(() =>
    enviarEventosCapi([construirEventoCapi({ eventName: "Purchase", eventId: SESION, eventTime: 1 })], { token: "" }, async () => {
      llamadas++;
      return { ok: true, status: 200, text: async () => "" };
    }),
  );
  assert.equal(r, "sin-token");
  assert.equal(llamadas, 0);
  assert.match(log, /META_CAPI_TOKEN no está configurada/);
});

test("con token: POST al píxel correcto, token en el CUERPO y no en la URL; test_event_code solo si hay", async () => {
  const vistas: { url: string; body: any }[] = [];
  const fakeFetch = async (url: string, init: { body: string }) => {
    vistas.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, text: async () => '{"events_received":1}' };
  };
  const ev = [construirEventoCapi({ eventName: "Purchase", eventId: SESION, eventTime: 1, value: 10 })];
  assert.equal(await enviarEventosCapi(ev, { token: TOKEN }, fakeFetch), "enviado");
  assert.equal(await enviarEventosCapi(ev, { token: TOKEN, testEventCode: "TEST12345" }, fakeFetch), "enviado");
  assert.equal(vistas[0].url, `https://graph.facebook.com/${META_GRAPH_VERSION}/${META_PIXEL_ID}/events`);
  assert.ok(!vistas[0].url.includes(TOKEN));
  assert.equal(vistas[0].body.access_token, TOKEN);
  assert.equal(vistas[0].body.data[0].event_id, SESION);
  assert.equal(vistas[0].body.test_event_code, undefined);
  assert.equal(vistas[1].body.test_event_code, "TEST12345");
});

test("Meta responde error o la red truena: 'error', nunca lanza y el log no trae el token", async () => {
  const ev = [construirEventoCapi({ eventName: "Purchase", eventId: SESION, eventTime: 1 })];
  const a = await capturarConsola(() =>
    enviarEventosCapi(ev, { token: TOKEN }, async () => ({ ok: false, status: 400, text: async () => `{"error":{"message":"Invalid token ${TOKEN}"}}` })),
  );
  assert.equal(a.r, "error");
  assert.match(a.log, /400/);
  assert.ok(!a.log.includes(TOKEN));
  const b = await capturarConsola(() =>
    enviarEventosCapi(ev, { token: TOKEN }, async () => { throw new Error(`fallo con ${TOKEN}`); }),
  );
  assert.equal(b.r, "error");
  assert.ok(!b.log.includes(TOKEN));
});

// ── 4. CompleteRegistration ─────────────────────────────────────────────────

test("señales de la petición: IP del primer x-forwarded-for, UA, fbp de _fbp y fbc de dc_meta (respaldo _fbc)", () => {
  const req = cabeceras({ "x-forwarded-for": "201.1.2.3, 10.0.0.1", "user-agent": UA });
  // La cookie del clic vale 90 días: el fbc de prueba tiene que ser reciente.
  const fbcReciente = `fb.1.${Date.now() - 86_400_000}.IwAR0abcdefghijKLMNOP`;
  const cookies: Record<string, string> = { _fbp: FBP, _fbc: fbcReciente };
  const s = senalesDePeticion(req, (n) => cookies[n]);
  assert.equal(s.ip, "201.1.2.3");
  assert.equal(s.userAgent, UA);
  assert.equal(s.fbp, FBP);
  assert.equal(s.fbc, fbcReciente);
  const sin = senalesDePeticion(cabeceras({}), () => undefined);
  assert.equal(sin.ip, null);
  assert.equal(sin.fbp, null);
  assert.equal(sin.fbc, null);
});

test("CompleteRegistration: event_id alta.<clinicId> (el mismo que vuelve al navegador)", async () => {
  const { p, enviados } = puertosFalsos();
  const r = await enviarRegistroMeta(
    { clinicId: CLINICA, email: "a@b.mx", phone: "5512345678", senales: { ip: "1.2.3.4", userAgent: UA, fbp: FBP, fbc: FBC } },
    p,
  );
  assert.equal(r, "enviado");
  const e = enviados[0][0];
  assert.equal(e.event_name, "CompleteRegistration");
  assert.equal(e.event_id, eventIdRegistro(CLINICA));
  assert.equal(e.event_id, `alta.${CLINICA}`);
  assert.equal(e.event_time, 1_759_300_123);
  assert.equal(e.event_source_url, "https://www.dalecontrol.com/signup");
  assert.equal(e.user_data.fbc, FBC);
});

// ── 5. Purchase desde el webhook ────────────────────────────────────────────

function sesion(over: Partial<SesionCompraMeta> = {}, meta: Record<string, string> = {}): SesionCompraMeta {
  return {
    id: SESION,
    payment_status: "paid",
    // $19 de la promo con IVA dentro: 1638 + 262 de IVA. El cupón ya está en amount_total.
    amount_total: 1900,
    total_details: { amount_tax: 262 },
    currency: "mxn",
    metadata: { clinicId: CLINICA, kind: "platform-subscription", firstContract: "1", plan: "PRO", ...meta },
    ...over,
  };
}

test("Purchase: solo primera contratación de la plataforma, pagada y con sesión cs_", () => {
  assert.equal(esCompraMeta(sesion()), true);
  assert.equal(esCompraMeta(sesion({}, { firstContract: "0" })), false);
  assert.equal(esCompraMeta(sesion({}, { kind: "module-subscription" })), false);
  assert.equal(esCompraMeta(sesion({ payment_status: "unpaid" })), false);
  assert.equal(esCompraMeta(sesion({ metadata: null })), false);
});

test("Purchase del webhook: event_id = cs_…, value SIN IVA con cupón, MXN, señales de la metadata del checkout", async () => {
  const { p, enviados } = puertosFalsos({ clickMetaGuardado: async () => { throw new Error("no debería leer la base"); } });
  const r = await enviarCompraMetaDeSesion(
    sesion({}, { meta_ip: "201.1.2.3", meta_ua: UA, meta_fbp: FBP, meta_fbc: FBC }),
    p,
  );
  assert.equal(r, "enviado");
  const e = enviados[0][0];
  assert.equal(e.event_name, "Purchase");
  assert.equal(e.event_id, SESION);
  assert.deepEqual(e.custom_data, { value: 16.38, currency: "MXN" });
  assert.equal(e.action_source, "website");
  assert.equal(e.user_data.client_ip_address, "201.1.2.3");
  assert.equal(e.user_data.fbp, FBP);
  assert.equal(e.user_data.fbc, FBC);
  assert.deepEqual(e.user_data.em, [sha256("dra.ana@clinica.mx")]);
  assert.deepEqual(e.user_data.ph, [sha256("525512345678")]);
});

test("Purchase sin señales en la metadata (sesión vieja): fbc/fbp del alta guardada, system_generated", async () => {
  const { p, enviados } = puertosFalsos();
  assert.equal(await enviarCompraMetaDeSesion(sesion(), p), "enviado");
  const e = enviados[0][0];
  assert.equal(e.action_source, "system_generated");
  assert.equal(e.user_data.fbc, FBC);
  assert.equal(e.user_data.fbp, FBP);
});

test("Purchase: renovación → no-aplica sin red; base caída → igual sale con lo que haya; nunca lanza", async () => {
  const { p, enviados } = puertosFalsos();
  assert.equal(await enviarCompraMetaDeSesion(sesion({}, { firstContract: "0" }), p), "no-aplica");
  assert.equal(enviados.length, 0);
  const caida = puertosFalsos({
    contactoClinica: async () => { throw new Error("db"); },
    clickMetaGuardado: async () => { throw new Error("db"); },
  });
  assert.equal(await enviarCompraMetaDeSesion(sesion({ customer_details: { email: "pago@x.mx" } }), caida.p), "enviado");
  assert.deepEqual(caida.enviados[0][0].user_data.em, [sha256("pago@x.mx")]);
  const rota = puertosFalsos({ enviar: async () => { throw new Error("red"); } });
  assert.equal(await enviarCompraMetaDeSesion(sesion(), rota.p), "error");
});

test("metadata del checkout: solo las señales que existen, recortadas a 500", () => {
  const largo = "x".repeat(800);
  const m = metadataMetaDePeticion(cabeceras({ "x-forwarded-for": "201.1.2.3", "user-agent": largo }), (n) => (n === "_fbp" ? FBP : undefined));
  assert.deepEqual(Object.keys(m).sort(), ["meta_fbp", "meta_ip", "meta_ua"]);
  assert.equal(m.meta_ua.length, 500);
  assert.deepEqual(metadataMetaDePeticion(cabeceras({}), () => undefined), {});
});

// ── 6. SPEI directo ─────────────────────────────────────────────────────────

function puertosSpei(clinica: { stripeSubscriptionId: string | null; subscriptionId: string | null; nextBillingDate: Date | null } | null, status = "pending") {
  const base = puertosFalsos();
  const p: PuertosSpei = {
    ...base.p,
    leerSolicitud: async () => ({ clinicId: CLINICA, subtotalCents: 41900, status, clinica }),
    senalesDeSolicitud: async () => ({ ip: "201.9.9.9", userAgent: UA }),
  };
  return { p, enviados: base.enviados };
}

test("SPEI directo, primera contratación: Purchase spei.<id>, value = subtotal sin IVA, señales de la bitácora", async () => {
  const { p, enviados } = puertosSpei({ stripeSubscriptionId: null, subscriptionId: null, nextBillingDate: null });
  const previa = await prepararCompraMetaSpei("sol_1", p);
  assert.deepEqual(previa, { solicitudId: "sol_1", clinicId: CLINICA, subtotalCents: 41900, primeraContratacion: true });
  assert.equal(await enviarCompraMetaSpei(previa, p), "enviado");
  const e = enviados[0][0];
  assert.equal(e.event_id, "spei.sol_1");
  assert.deepEqual(e.custom_data, { value: 419, currency: "MXN" });
  assert.equal(e.user_data.client_ip_address, "201.9.9.9");
  assert.equal(e.user_data.fbc, FBC);
});

test("SPEI directo de renovación o ya resuelta → no se manda nada", async () => {
  const renov = puertosSpei({ stripeSubscriptionId: null, subscriptionId: null, nextBillingDate: new Date() });
  assert.equal(await enviarCompraMetaSpei(await prepararCompraMetaSpei("sol_1", renov.p), renov.p), "no-aplica");
  const resuelta = puertosSpei({ stripeSubscriptionId: null, subscriptionId: null, nextBillingDate: null }, "confirmed");
  assert.equal(await prepararCompraMetaSpei("sol_1", resuelta.p), null);
  assert.equal(await enviarCompraMetaSpei(null, resuelta.p), "no-aplica");
  assert.equal(renov.enviados.length + resuelta.enviados.length, 0);
});

// ── 6b. Enlaces de /admin, pago manual y venta cerrada a mano (ws1-t4, 25-nov) ─────────────────────────────

test("enlace de /admin: kind + firstContract como el checkout propio; la primera contratación se lee de la clínica", () => {
  const nueva = { stripeSubscriptionId: null, subscriptionId: null, nextBillingDate: null };
  assert.deepEqual(metadataMedicionEnlaceAdmin(nueva), { kind: "platform-subscription", firstContract: "1", [ENLACE_ADMIN_METADATA]: "1" });
  assert.equal(ENLACE_ADMIN_METADATA, "adminLink", "el webhook lee esta marca literal");
  for (const ya of [
    { ...nueva, stripeSubscriptionId: "sub_1" },
    { ...nueva, subscriptionId: "sub_legacy" },
    { ...nueva, nextBillingDate: new Date() },
  ]) {
    assert.equal(metadataMedicionEnlaceAdmin(ya).firstContract, "0", "renovación/reactivación: no cuenta");
  }
  // Dato ausente → no se afirma nada (nunca se cuenta de más).
  assert.equal(metadataMedicionEnlaceAdmin(undefined).firstContract, "0");
  assert.equal(metadataMedicionEnlaceAdmin(null).firstContract, "0");
  assert.equal(metadataMedicionEnlaceAdmin({ stripeSubscriptionId: null, subscriptionId: null }).firstContract, "0", "sin nextBillingDate en la fila no se sabe");
});

test("una sesión de enlace de /admin pagada con firstContract 1 SÍ es compra de Meta; con 0 no (renovación → ninguno)", () => {
  const base: SesionCompraMeta = { id: SESION, payment_status: "paid", amount_total: 68900, currency: "mxn", metadata: { clinicId: CLINICA, plan: "PRO", ...metadataMedicionEnlaceAdmin({ stripeSubscriptionId: null, subscriptionId: null, nextBillingDate: null }) } };
  assert.equal(esCompraMeta(base), true);
  assert.equal(esCompraMeta({ ...base, metadata: { ...base.metadata!, ...metadataMedicionEnlaceAdmin({ stripeSubscriptionId: "sub_1", subscriptionId: null, nextBillingDate: new Date() }) } }), false);
});

function puertosManual(estado: { stripeSubscriptionId: string | null; subscriptionId: string | null; nextBillingDate: Date | null } | null) {
  const base = puertosFalsos();
  const p: PuertosManual = { ...base.p, estadoClinica: async () => estado };
  return { p, enviados: base.enviados };
}

test("pago manual, primera contratación: Purchase manual.<id>, value sin IVA, MXN, sin navegador (system_generated)", async () => {
  const { p, enviados } = puertosManual({ stripeSubscriptionId: null, subscriptionId: null, nextBillingDate: null });
  const previa = await prepararCompraMetaManual(CLINICA, p);
  assert.deepEqual(previa, { clinicId: CLINICA, primeraContratacion: true });
  assert.equal(await enviarCompraMetaManual(previa, { id: "inv_77", montoSinIva: 689 }, p), "enviado");
  assert.equal(enviados.length, 1);
  const e = enviados[0][0];
  assert.equal(e.event_name, "Purchase");
  assert.equal(e.event_id, "manual.inv_77");
  assert.equal(eventIdPagoManual("inv_77"), "manual.inv_77");
  assert.deepEqual(e.custom_data, { value: 689, currency: "MXN" });
  assert.equal(e.action_source, "system_generated");
  assert.equal(e.user_data.fbc, FBC);
  assert.equal(e.event_time, 1_759_300_123, "sin fecha de pago: ahora");
});

test("pago manual de renovación, sin lectura, sin monto o de $0 (cortesía) → no se manda nada", async () => {
  const renov = puertosManual({ stripeSubscriptionId: null, subscriptionId: null, nextBillingDate: new Date() });
  assert.equal(await enviarCompraMetaManual(await prepararCompraMetaManual(CLINICA, renov.p), { id: "inv_1", montoSinIva: 689 }, renov.p), "no-aplica");
  const tarjeta = puertosManual({ stripeSubscriptionId: "sub_1", subscriptionId: null, nextBillingDate: null });
  assert.equal(await enviarCompraMetaManual(await prepararCompraMetaManual(CLINICA, tarjeta.p), { id: "inv_1", montoSinIva: 689 }, tarjeta.p), "no-aplica");
  const nueva = puertosManual({ stripeSubscriptionId: null, subscriptionId: null, nextBillingDate: null });
  const previa = await prepararCompraMetaManual(CLINICA, nueva.p);
  assert.equal(await enviarCompraMetaManual(previa, { id: "inv_0", montoSinIva: 0 }, nueva.p), "no-aplica", "activación sin cobro");
  assert.equal(await enviarCompraMetaManual(previa, { id: "", montoSinIva: 689 }, nueva.p), "no-aplica");
  assert.equal(await enviarCompraMetaManual(null, { id: "inv_1", montoSinIva: 689 }, nueva.p), "no-aplica");
  assert.equal(await prepararCompraMetaManual("", nueva.p), null, "sin clínica no se consulta");
  const sinClinica = puertosManual(null);
  assert.equal(await prepararCompraMetaManual(CLINICA, sinClinica.p), null);
  assert.equal(renov.enviados.length + tarjeta.enviados.length + nueva.enviados.length + sinClinica.enviados.length, 0);
});

test("pago manual: si Meta o la base fallan, nunca lanza", async () => {
  const roto = puertosManual({ stripeSubscriptionId: null, subscriptionId: null, nextBillingDate: null });
  roto.p.enviar = async () => { throw new Error("red caída"); };
  assert.equal(await enviarCompraMetaManual({ clinicId: CLINICA, primeraContratacion: true }, { id: "inv_1", montoSinIva: 100 }, roto.p), "error");
  roto.p.estadoClinica = async () => { throw new Error("base caída"); };
  assert.equal(await prepararCompraMetaManual(CLINICA, roto.p), null);
});

test("pago manual con fecha de pago: event_time = cuándo se pagó (no cuándo corre el script)", async () => {
  const { p, enviados } = puertosManual({ stripeSubscriptionId: null, subscriptionId: null, nextBillingDate: null });
  const pagadoEn = Date.UTC(2026, 10, 24, 18, 30, 0);
  await enviarCompraMetaManual({ clinicId: CLINICA, primeraContratacion: true }, { id: "REF-1", montoSinIva: 1000, pagadoEn }, p);
  assert.equal(enviados[0][0].event_time, Math.floor(pagadoEn / 1000));
});

const AHORA = Date.UTC(2026, 10, 25, 20, 0, 0);
const PAGO = AHORA - 2 * 24 * 3600 * 1000;
const sinHistorial = { clinica: { stripeSubscriptionId: null, subscriptionId: null }, pagos: [] };
const venta = (over: object = {}) => ({ clinicId: CLINICA, montoConIva: 5376, pagadoEn: PAGO, referencia: "pi_3Abc", ahora: AHORA, ...over });

test("venta a mano: primera contratación con el pago ≤ 7 días → ok, event_id manual.<referencia>, monto SIN IVA", () => {
  const d = decidirVentaManual(venta({ montoConIva: 5376 }), sinHistorial);
  assert.deepEqual(d, { ok: true, eventId: "manual.pi_3Abc", montoSinIva: 4634.48 });
  // 689 + IVA 16 % = 799.24
  const d2 = decidirVentaManual(venta({ montoConIva: 799.24 }), sinHistorial);
  assert.deepEqual(d2, { ok: true, eventId: "manual.pi_3Abc", montoSinIva: 689 });
});

test("venta a mano: la fila del PROPIO pago (misma referencia, o mismo monto y hora) no cuenta como «pago anterior»; la cuenta ya activa tampoco molesta", () => {
  const propio = { amount: 5376, status: "paid", method: "stripe", reference: "pi_3Abc", paidAt: new Date(PAGO) };
  assert.equal(decidirVentaManual(venta(), { ...sinHistorial, pagos: [propio] }).ok, true);
  const sinRef = { ...propio, reference: null, paidAt: new Date(PAGO + 10 * 60_000) };
  assert.equal(decidirVentaManual(venta(), { ...sinHistorial, pagos: [sinRef] }).ok, true, "el script del gerente guarda la fila con el monto y la hora del pago");
  const activacion = { amount: 0, status: "paid", method: "admin", reference: null, paidAt: new Date(PAGO - 3600_000) };
  assert.equal(decidirVentaManual(venta(), { ...sinHistorial, pagos: [propio, activacion] }).ok, true, "la activación de $0 no es un pago");
});

test("venta a mano: se rechaza si ya hubo otro pago, hay suscripción, pasaron más de 7 días, la fecha es futura o faltan datos", () => {
  const anterior = { amount: 799, status: "paid", method: "transfer", reference: "OTRA", paidAt: new Date(PAGO - 40 * 24 * 3600 * 1000) };
  const r1 = decidirVentaManual(venta(), { ...sinHistorial, pagos: [anterior] });
  assert.equal(r1.ok, false);
  assert.match((r1 as any).motivo, /ya tiene 1 pago/);
  const pendiente = { ...anterior, status: "pending" };
  assert.equal(decidirVentaManual(venta(), { ...sinHistorial, pagos: [pendiente] }).ok, true, "un pago pendiente no cuenta");
  assert.equal(decidirVentaManual(venta(), { clinica: { stripeSubscriptionId: "sub_1", subscriptionId: null }, pagos: [] }).ok, false);
  assert.equal(decidirVentaManual(venta(), { clinica: { stripeSubscriptionId: null, subscriptionId: "sub_legacy" }, pagos: [] }).ok, false);
  const vieja = decidirVentaManual(venta({ pagadoEn: AHORA - 9 * 24 * 3600 * 1000 }), sinHistorial);
  assert.equal(vieja.ok, false);
  assert.match((vieja as any).motivo, /7 días/);
  assert.equal(decidirVentaManual(venta({ pagadoEn: AHORA - (7 * 24 * 3600 * 1000 - 60_000) }), sinHistorial).ok, true, "justo dentro de la ventana");
  assert.equal(decidirVentaManual(venta({ pagadoEn: AHORA + 3600_000 }), sinHistorial).ok, false, "futura");
  assert.equal(decidirVentaManual(venta({ pagadoEn: Number.NaN }), sinHistorial).ok, false);
  assert.equal(decidirVentaManual(venta({ montoConIva: 0 }), sinHistorial).ok, false);
  assert.equal(decidirVentaManual(venta({ referencia: "  " }), sinHistorial).ok, false);
  assert.equal(decidirVentaManual(venta({ clinicId: "" }), sinHistorial).ok, false);
  assert.equal(decidirVentaManual(venta(), { clinica: null, pagos: [] }).ok, false);
});

test("script de venta a mano: argumentos, fecha sin zona = CDMX, seco por omisión", () => {
  assert.equal(parsearFecha("2026-11-25T14:30:00-06:00"), Date.UTC(2026, 10, 25, 20, 30, 0));
  assert.equal(parsearFecha("2026-11-25T14:30"), Date.UTC(2026, 10, 25, 20, 30, 0), "sin zona: hora de CDMX");
  assert.equal(parsearFecha("2026-11-25"), Date.UTC(2026, 10, 25, 18, 0, 0), "solo el día: mediodía de CDMX");
  assert.ok(Number.isNaN(parsearFecha("ayer")));
  const ok = parsearArgumentos(["--clinic", CLINICA, "--monto", "5,376.00", "--fecha", "2026-11-25T14:30", "--ref=pi_3Abc"]);
  assert.deepEqual(ok, { clinicId: CLINICA, montoConIva: 5376, pagadoEn: Date.UTC(2026, 10, 25, 20, 30, 0), referencia: "pi_3Abc", enviar: false });
  assert.equal((parsearArgumentos(["--clinic", CLINICA, "--monto", "5376", "--fecha", "2026-11-25", "--ref", "x", "--enviar"]) as any).enviar, true);
  assert.ok("error" in parsearArgumentos(["--clinic", CLINICA]));
  assert.ok("error" in parsearArgumentos(["--clinic", CLINICA, "--monto", "mucho", "--fecha", "2026-11-25", "--ref", "x"]));
  assert.ok("error" in parsearArgumentos(["--clinic", CLINICA, "--monto", "100", "--fecha", "nunca", "--ref", "x"]));
  const fuente = leer("scripts/venta-manual-meta.ts");
  assert.match(fuente, /if \(require\.main === module\)/, "importarlo en una prueba no ejecuta nada");
  assert.doesNotMatch(fuente, /\.(create|update|upsert|delete|deleteMany|updateMany|createMany)\(|\$executeRaw|\$queryRaw/, "el script solo LEE la base");
  assert.doesNotMatch(fuente, /testEventCode\s*:|TEST_EVENT_CODE\s*=/, "nunca fija un código de prueba");
});

test("script de venta a mano: en SECO no manda nada; con --enviar manda UNO; si no es primera o está vencida, nada", async () => {
  const ahora = Date.now();
  const pagado = new Date(ahora - 2 * 24 * 3600 * 1000).toISOString();
  const base = puertosManual(null);
  const deps = (pagos: any[] = [], clinica: any = { stripeSubscriptionId: null, subscriptionId: null }) => ({
    leer: async () => ({ clinica, pagos }),
    puertos: base.p,
  });
  const args = (...extra: string[]) => ["--clinic", CLINICA, "--monto", "799.24", "--fecha", pagado, "--ref", "pi_demo", ...extra];
  const callar = async <T,>(f: () => Promise<T>): Promise<T> => { const l = console.log; console.log = () => {}; try { return await f(); } finally { console.log = l; } };

  assert.equal(await callar(() => principalVenta(args(), deps())), 0);
  assert.equal(base.enviados.length, 0, "seco: la API de Conversiones no se toca");
  assert.equal(await callar(() => principalVenta(args("--enviar"), deps())), 0);
  assert.equal(base.enviados.length, 1, "con --enviar: un solo evento");
  const e = base.enviados[0][0];
  assert.equal(e.event_id, "manual.pi_demo");
  assert.deepEqual(e.custom_data, { value: 689, currency: "MXN" });
  assert.equal(e.event_time, Math.floor(Date.parse(pagado) / 1000), "la hora del pago, no la de la corrida");
  const otroPago = [{ amount: 799, status: "paid", method: "transfer", reference: "otro", paidAt: new Date(ahora - 90 * 24 * 3600 * 1000) }];
  assert.equal(await callar(() => principalVenta(args("--enviar"), deps(otroPago))), 1);
  assert.equal(await callar(() => principalVenta(["--clinic", CLINICA, "--monto", "799", "--fecha", new Date(ahora - 8 * 24 * 3600 * 1000).toISOString(), "--ref", "r", "--enviar"], deps())), 1);
  assert.equal(base.enviados.length, 1, "ni con otro pago ni vencida se manda");
});

test("cableado de medición (ws1-t4): enlaces de /admin, webhook y pago manual", () => {
  const sub = leer("src/lib/stripe-subscriptions.ts");
  assert.match(sub, /\.\.\.metadataMedicionEnlaceAdmin\(params\.clinic\)/);
  const cs = leer("src/app/api/admin/stripe/create-subscription/route.ts");
  assert.match(cs, /\.\.\.metadataMedicionEnlaceAdmin\(clinic\)/);
  assert.match(leer("src/app/api/admin/billing/stripe/route.ts"), /nextBillingDate: true/, "el enlace necesita leer el periodo para saber si es la primera");
  const webhook = leer("src/app/api/webhooks/stripe/route.ts");
  assert.ok(webhook.includes(`session.metadata?.${ENLACE_ADMIN_METADATA} !== "1"`), "el webhook lee la misma marca que se estampa");
  const adminBilling = leer("src/app/api/admin/billing/route.ts");
  assert.ok(adminBilling.indexOf("prepararCompraMetaManual(") < adminBilling.indexOf("manualPeriodFields(current, nextBilling)"), "primera contratación ANTES de escribir el periodo");
  assert.ok(adminBilling.indexOf("enviarCompraMetaManual(") > adminBilling.indexOf('op: "verify_payment", invoiceId, amount: invoice.amount, subscriptionStatus: "active"'), "el aviso va con la activación ya hecha");
  assert.equal((adminBilling.match(/enviarCompraMetaManual\(/g) ?? []).length, 1, "solo verify_payment; activate_clinic (cortesía) no avisa");
  const subs = leer("src/app/api/admin/subscriptions/route.ts");
  assert.ok(subs.indexOf("prepararCompraMetaManual(") < subs.indexOf("subscriptionInvoice.create("), "«Registrar pago»: primera contratación ANTES de escribir");
  assert.ok(subs.indexOf("enviarCompraMetaManual(") > subs.indexOf("logAdminClinicMutation({"), "el aviso va con todo ya hecho");
  assert.equal((subs.match(/enviarCompraMetaManual\(/g) ?? []).length, 1);
  for (const r of [adminBilling, subs]) assert.match(r, /montoSinIvaDePagoManual\(invoice\.amount\)/, "el valor sale de UNA función");
});

// ── 7. Navegador ────────────────────────────────────────────────────────────

function ventanaFalsa(conFbq: boolean) {
  const llamadas: unknown[][] = [];
  const storage = new Map<string, string>();
  const scripts: string[] = [];
  const w: any = {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, v); },
    },
  };
  if (conFbq) w.fbq = (...a: unknown[]) => { llamadas.push(a); };
  (globalThis as any).window = w;
  (globalThis as any).document = {
    createElement: () => ({}),
    head: { appendChild: (s: { src: string }) => { scripts.push(s.src); } },
  };
  return { w, llamadas, storage, scripts };
}

function limpiarVentana() {
  delete (globalThis as any).window;
  delete (globalThis as any).document;
}

test("CompleteRegistration del píxel con eventID; sin fbq o sin id no hace nada", () => {
  const { llamadas } = ventanaFalsa(true);
  assert.equal(trackMetaCompleteRegistration(`alta.${CLINICA}`), true);
  assert.deepEqual(llamadas[0], ["track", "CompleteRegistration", {}, { eventID: `alta.${CLINICA}` }]);
  assert.equal(trackMetaCompleteRegistration(undefined), false);
  ventanaFalsa(false);
  assert.equal(trackMetaCompleteRegistration("alta.x"), false);
  limpiarVentana();
});

test("Purchase del píxel en la página de éxito: arranca el píxel (autoConfig apagado), eventID = cs_… y UNA sola vez", () => {
  const { w, scripts, storage } = ventanaFalsa(false);
  const compra = { transactionId: SESION, valueMxn: 16.38, currency: "MXN" };
  assert.equal(medirCompraMeta(compra), "enviada");
  assert.deepEqual(scripts, ["https://connect.facebook.net/en_US/fbevents.js"]);
  const cola = w.fbq.queue as unknown[][];
  assert.deepEqual(cola[0], ["set", "autoConfig", false, META_PIXEL_ID]);
  assert.deepEqual(cola[1], ["init", META_PIXEL_ID]);
  assert.deepEqual(cola[2], ["track", "Purchase", { value: 16.38, currency: "MXN" }, { eventID: SESION }]);
  assert.ok(storage.get(claveMarcaMeta(SESION)));
  assert.equal(medirCompraMeta(compra), "ya-enviada");
  assert.equal(cola.length, 3);
  limpiarVentana();
});

test("Purchase con el píxel ya cargado: no se vuelve a cargar ni a hacer init", () => {
  const { llamadas, scripts } = ventanaFalsa(true);
  assert.equal(medirCompraMeta({ transactionId: SESION, valueMxn: 419, currency: "mxn" }), "enviada");
  assert.deepEqual(scripts, []);
  assert.deepEqual(llamadas, [["track", "Purchase", { value: 419, currency: "MXN" }, { eventID: SESION }]]);
  limpiarVentana();
});

// ── 8. Cableado ─────────────────────────────────────────────────────────────

const RAIZ = join(__dirname, "..", "..", "..", "..");
const leer = (r: string) => readFileSync(join(RAIZ, r), "utf8");

test("cableado: alta (2 rutas), checkout, webhook (tarjeta y SPEI/OXXO), SPEI directo, página de éxito y signup", () => {
  for (const r of ["src/app/api/auth/register/route.ts", "src/app/api/auth/register-oauth/route.ts"]) {
    const s = leer(r);
    assert.match(s, /enviarRegistroMetaEnSegundoPlano\(/, r);
    assert.match(s, /metaEventId/, r);
    // Después de crear la clínica y del guardado del clic de Ads.
    assert.ok(s.indexOf("enviarRegistroMetaEnSegundoPlano(") > s.indexOf("await guardarClickAdsDeLaAlta("), r);
  }
  const checkout = leer("src/app/api/billing/checkout/route.ts");
  assert.equal((checkout.match(/metadata: sessionMeta,/g) ?? []).length, 2);
  assert.match(checkout, /subscription_data: \{ metadata: meta \}/);
  assert.match(checkout, /payment_intent_data: \{ metadata: meta \}/);
  const webhook = leer("src/app/api/webhooks/stripe/route.ts");
  assert.equal((webhook.match(/await enviarCompraMetaDeSesion\(session\);/g) ?? []).length, 2);
  const spei = leer("src/app/api/admin/spei-transferencias/[id]/confirmar/route.ts");
  assert.ok(spei.indexOf("prepararCompraMetaSpei(") < spei.indexOf("confirmarSolicitudSpei(params.id"));
  assert.match(spei, /enviarCompraMetaSpei\(/);
  const pagina = leer("src/app/dashboard/suspended/success/page.tsx");
  assert.match(pagina, /<ConversionPagoCompletadoMeta\s+\{\.\.\.conversion\}/); // con o sin emailSha256 (el de TikTok lo añadió)
  const signup = leer("src/components/public/auth/signup/signup-form.tsx");
  assert.match(signup, /trackMetaCompleteRegistration\(data\.metaEventId\)/);
  assert.ok(signup.indexOf("trackMetaCompleteRegistration(") < signup.indexOf('trackSignupConversionAndRedirect("/dashboard/suspended")'));
});

test("ningún token en el código: solo se lee de process.env.META_CAPI_TOKEN", () => {
  const server = leer("src/lib/analytics/meta-capi.server.ts");
  assert.match(server, /process\.env\.META_CAPI_TOKEN/);
  assert.match(server, /process\.env\.META_CAPI_TEST_EVENT_CODE/);
  for (const r of ["src/lib/analytics/meta-capi.ts", "src/lib/analytics/meta-capi.server.ts", "src/lib/analytics/meta-pixel-eventos.ts"]) {
    assert.doesNotMatch(leer(r), /EAA[A-Za-z0-9]{20,}/, r); // forma de un token de Meta
  }
});
