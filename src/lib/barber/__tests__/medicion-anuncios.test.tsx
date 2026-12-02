/* ═══════════════════════════════════════════════════════════════════════
   MEDICIÓN DE ANUNCIOS de Barber (ws6-t2, 29-nov-2026).

     npx tsx --tsconfig tsconfig.test.json --test \
       "src/lib/barber/__tests__/medicion-anuncios.test.tsx"

   Sin base, sin red y sin Stripe: el píxel y gtag son espías en un `window`
   falso, Meta es un puerto falso y Stripe el doble de _doble-stripe-cobro.ts.
   ⛔ Nada sale a Meta, Google ni Stripe.

   Fija:
   1. Lead + generate_lead en cada WhatsApp de /barberias (marcados Barber),
      nada en rutas privadas, y los botones pintados llevan su origen.
   2. CompleteRegistration: el píxel y la CAPI llevan el MISMO event_id.
   3. Primer pago: solo la primera contratación pagada de ESTA barbería; valor
      SIN IVA con cupón; el Purchase del webhook NO sale dos veces (contraprueba);
      el del navegador tampoco; el navegador y el webhook comparten event_id.
   ═══════════════════════════════════════════════════════════════════════ */

import "../../../components/barber/templates/__tests__/_sin-css"; // ← PRIMERO: el flotante importa su .css
import "./_sin-server-only";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";

import {
  BARBER_KIND_SUSCRIPCION,
  ORIGENES_LEAD_BARBER,
  compraParaNavegador,
  decidirCompraBarber,
  eventIdRegistroValido,
  esPrimeraContratacion,
  nuevoEventIdRegistroBarber,
  type SesionCompraBarber,
} from "@/lib/barber/medicion-core";
import {
  medirCompraBarberNavegador,
  medirLeadWhatsappBarber,
  medirRegistroBarberNavegador,
} from "@/lib/barber/medicion-navegador";
import {
  enviarRegistroBarberMeta,
  enviarRegistroBarberMetaEnSegundoPlano,
  medirPrimerPagoBarber,
  navegadorPuedeMedirCompra,
  type PuertosMedicionBarber,
  type ResultadoReclamo,
} from "@/lib/barber/medicion-servidor";
import { BARBER_STRIPE_KIND, createBarberCheckoutSession, handleBarberStripeEvent, type BarberBillingDb } from "@/lib/barber/billing";
import { GA4_MEASUREMENT_ID } from "@/lib/analytics/ga4";
import { GADS_PAGO_COMPLETADO_LABEL } from "@/lib/gtag";
import { getBarberDict } from "@/i18n/dictionaries/barber";
import { makeBarberT } from "@/lib/barber/i18n";
import {
  BarberContactBand,
  BarberFooterWhatsapp,
  BarberHeroWhatsapp,
  BarberPriceWhatsapp,
} from "@/components/public/barberias/contact-whatsapp";
import { TASA, envIva, plan, sembrarPrecio, shop, stripeDoble } from "./_doble-stripe-cobro";

// ── Navegador falso ──────────────────────────────────────────────────────

type Llamada = unknown[];
let fbq: Llamada[] = [];
let gtag: Llamada[] = [];

function navegador(pathname = "/barberias", opts: { sinPixel?: boolean } = {}) {
  fbq = [];
  gtag = [];
  const datos = new Map<string, string>();
  (globalThis as any).window = {
    location: { pathname, origin: "https://dalecontrol.test" },
    ...(opts.sinPixel ? {} : { fbq: (...a: unknown[]) => fbq.push(a) }),
    gtag: (...a: unknown[]) => gtag.push(a),
    localStorage: {
      getItem: (k: string) => datos.get(k) ?? null,
      setItem: (k: string, v: string) => void datos.set(k, v),
    },
  };
}

beforeEach(() => {
  delete (globalThis as any).window;
});

// ── Sesiones de Stripe de ejemplo ────────────────────────────────────────

function sesion(over: Partial<SesionCompraBarber> = {}, meta: Record<string, string> = {}): SesionCompraBarber {
  return {
    id: "cs_test_a1B2c3D4e5F6",
    payment_status: "paid",
    // 199 del primer mes (cupón ya aplicado) + 16 % de IVA = 230.84
    amount_total: 23084,
    total_details: { amount_tax: 3184 },
    currency: "mxn",
    metadata: {
      dc_vertical: "barber",
      dc_kind: "barber-subscription",
      barbershopId: "shop_1",
      dc_plan: "BASICO",
      dc_interval: "month",
      firstMonthCoupon: "cpn_1",
      dc_primera: "1",
      meta_ip: "201.141.0.9",
      meta_ua: "Mozilla/5.0 prueba",
      meta_fbp: "fb.1.1732900000000.123456789",
      ...meta,
    },
    customer_details: { email: "pago@prueba.local", phone: null },
    ...over,
  };
}

// ════════════════ 1. Lead ════════════════

test("el kind que mira la medición es el de la suscripción de barber (sin import circular)", () => {
  assert.equal(BARBER_KIND_SUSCRIPCION, BARBER_STRIPE_KIND);
});

test("Lead: cada origen manda Lead (píxel) y generate_lead (GA4) marcados como Barber", () => {
  for (const origen of ORIGENES_LEAD_BARBER) {
    navegador("/barberias");
    const r = medirLeadWhatsappBarber(origen);
    assert.equal(fbq.length, 1, origen);
    const [cmd, nombre, datos, opciones] = fbq[0] as [string, string, any, any];
    assert.equal(cmd, "track");
    assert.equal(nombre, "Lead");
    assert.deepEqual(datos, { content_name: `barber_whatsapp_${origen}`, content_category: "barber" });
    assert.equal(opciones.eventID, r.metaEventId);
    assert.match(String(r.metaEventId), new RegExp(`^wa\\.barber_${origen}\\.`));
    assert.equal(gtag.length, 1);
    assert.deepEqual(gtag[0], [
      "event",
      "generate_lead",
      { send_to: GA4_MEASUREMENT_ID, lead_source: "whatsapp", origen, vertical: "barber" },
    ]);
    assert.equal(r.ga4, true);
  }
});

test("Lead: dos clics son dos Lead con eventID distinto (no se deduplican entre sí)", () => {
  navegador("/barberias/blog/x");
  const a = medirLeadWhatsappBarber("blog");
  const b = medirLeadWhatsappBarber("blog");
  assert.notEqual(a.metaEventId, b.metaEventId);
  assert.equal(fbq.length, 2);
});

test("Lead: en ruta privada, con origen inventado o sin navegador no sale nada", () => {
  navegador("/dashboard/agenda");
  assert.deepEqual(medirLeadWhatsappBarber("hero"), { metaEventId: null, ga4: false });
  navegador("/barberias");
  assert.deepEqual(medirLeadWhatsappBarber("portada-dental" as any), { metaEventId: null, ga4: false });
  assert.equal(fbq.length + gtag.length, 0);
  delete (globalThis as any).window;
  assert.deepEqual(medirLeadWhatsappBarber("hero"), { metaEventId: null, ga4: false });
});

test("Lead: sin píxel (bloqueador) GA4 sale igual y no truena", () => {
  navegador("/barberias", { sinPixel: true });
  const r = medirLeadWhatsappBarber("precio");
  assert.equal(r.metaEventId, null);
  assert.equal(r.ga4, true);
});

test("botones de /barberias: hero, banda, precio y pie llevan su origen medido y siguen a wa.me", () => {
  const t = makeBarberT(getBarberDict("es"), "barber.landing");
  const html = renderToStaticMarkup(
    <>
      <BarberHeroWhatsapp t={t} />
      <BarberContactBand t={t} />
      <BarberPriceWhatsapp t={t} plan="Básico" />
      <BarberFooterWhatsapp t={t} />
    </>,
  );
  const origenes = [...html.matchAll(/data-medir-wa="([a-z_]+)"/g)].map((m) => m[1]);
  assert.deepEqual(origenes, ["hero", "banda", "precio", "pie"]);
  const ligas = [...html.matchAll(/href="(https:\/\/wa\.me\/[^"]+)"/g)];
  assert.equal(ligas.length, 4);
  assert.equal((html.match(/target="_blank"/g) ?? []).length, 4);
});

// ════════════════ 2. Registro ════════════════

test("registro: el event_id del navegador tiene forma propia; basura no pasa", () => {
  const id = nuevoEventIdRegistroBarber(1732900000000, () => 0.5);
  assert.equal(eventIdRegistroValido(id), id);
  assert.notEqual(nuevoEventIdRegistroBarber(), nuevoEventIdRegistroBarber());
  for (const malo of [null, 12, "alta.c1", "barber.alta.<script>", "barber.alta.corto", `barber.alta.${"a".repeat(41)}`]) {
    assert.equal(eventIdRegistroValido(malo), null, String(malo));
  }
});

test("registro: píxel y CAPI llevan el MISMO event_id (Meta los junta en uno)", async () => {
  const eventId = nuevoEventIdRegistroBarber();
  navegador("/barber/registro");
  const r = medirRegistroBarberNavegador(eventId);
  assert.deepEqual(r, { meta: true, ga4: true });
  const [, nombre, datos, opciones] = fbq[0] as [string, string, any, any];
  assert.equal(nombre, "CompleteRegistration");
  assert.equal(datos.content_category, "barber");
  assert.equal(opciones.eventID, eventId);
  assert.deepEqual(gtag[0], ["event", "sign_up", { send_to: GA4_MEASUREMENT_ID, method: "email", vertical: "barber" }]);

  const { puertos, enviados } = puertosFalsos();
  const res = await enviarRegistroBarberMeta(
    {
      barbershopId: "shop_1",
      eventId,
      email: " Dueno@Prueba.Local ",
      phone: "5512345678",
      senales: { ip: "201.141.0.9", userAgent: "Mozilla/5.0", fbp: null, fbc: null },
      url: null,
    },
    puertos,
  );
  assert.equal(res, "enviado");
  assert.equal(enviados.length, 1);
  const ev = enviados[0] as any;
  assert.equal(ev.event_name, "CompleteRegistration");
  assert.equal(ev.event_id, eventId, "mismo id que el píxel");
  assert.equal(ev.action_source, "website");
  assert.equal(ev.custom_data.content_category, "barber");
  assert.match(ev.event_source_url, /\/barber\/registro$/);
  // Correo y teléfono SOLO en SHA-256.
  assert.match(ev.user_data.em[0], /^[0-9a-f]{64}$/);
  assert.match(ev.user_data.ph[0], /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(ev), /dueno@prueba|5512345678/i);
});

test("registro: sin event_id válido del navegador el servidor usa uno propio (y no truena)", () => {
  const { puertos } = puertosFalsos();
  const req = { headers: new Headers({ "user-agent": "UA", referer: "https://dalecontrol.test/barber/registro?plan=BASICO" }) };
  assert.equal(
    enviarRegistroBarberMetaEnSegundoPlano({ barbershopId: "shop_9", eventIdDelNavegador: "inyectado<>", email: null, phone: null, req }, puertos),
    "barber.alta.srv.shop_9",
  );
  const bueno = nuevoEventIdRegistroBarber();
  assert.equal(
    enviarRegistroBarberMetaEnSegundoPlano({ barbershopId: "shop_9", eventIdDelNavegador: bueno, email: null, phone: null, req }, puertos),
    bueno,
  );
});

// ════════════════ 3. Primer pago: la decisión ════════════════

test("primer pago: valor SIN IVA con el cupón descontado (amount_total − amount_tax), plan y ciclo", () => {
  const c = decidirCompraBarber(sesion(), "shop_1");
  assert.deepEqual(c, { transactionId: "cs_test_a1B2c3D4e5F6", valueMxn: 199, currency: "MXN", planId: "BASICO", interval: "month" });
});

test("primer pago: lo que NO es primer pago de esta barbería no se mide", () => {
  const casos: Array<[string, SesionCompraBarber | null, string]> = [
    ["renovación / reactivación (dc_primera=0)", sesion({}, { dc_primera: "0" }), "shop_1"],
    ["sin pagar todavía", sesion({ payment_status: "unpaid" }), "shop_1"],
    ["de OTRA barbería", sesion(), "shop_2"],
    ["del dental (misma cuenta de Stripe)", sesion({}, { dc_kind: "", kind: "platform-subscription" }), "shop_1"],
    ["recarga de Saldo IA", sesion({}, { dc_kind: "barber-ia-topup" }), "shop_1"],
    ["id que no es de Checkout", sesion({ id: "in_123" }), "shop_1"],
    ["sin sesión", null, "shop_1"],
  ];
  for (const [nombre, s, shopId] of casos) assert.equal(decidirCompraBarber(s, shopId), null, nombre);
  assert.equal(decidirCompraBarber(sesion(), ""), null, "sin barbería no se decide");
});

test("primer pago: sesiones de antes de la marca valen por el cupón del primer mes; anual sin marca no", () => {
  assert.equal(esPrimeraContratacion({ firstMonthCoupon: "cpn_1" }), true);
  assert.equal(esPrimeraContratacion({ firstMonthCoupon: "" }), false);
  assert.equal(esPrimeraContratacion({ dc_primera: "0", firstMonthCoupon: "cpn_1" }), false, "la marca manda");
  assert.equal(esPrimeraContratacion({ dc_primera: "1", firstMonthCoupon: "" }), true, "anual: sin cupón pero primera");
});

test("primer pago: lo del navegador no lleva el correo en claro, solo SHA-256", () => {
  const c = decidirCompraBarber(sesion(), "shop_1")!;
  const n = compraParaNavegador(c, "Básico", "a".repeat(64));
  assert.deepEqual(n.plan, { id: "BASICO", name: "DaleControl Barber Básico", billing: "monthly" });
  assert.deepEqual(n.userData, { sha256_email_address: "a".repeat(64) });
  assert.equal(compraParaNavegador(c, null, "dueno@prueba.local").userData, undefined, "algo que no es hash no viaja");
});

// ════════════════ 3. Primer pago: el webhook (CAPI) ════════════════

function puertosFalsos(reclamos: ResultadoReclamo[] = []) {
  const enviados: unknown[] = [];
  const marcas = new Set<string>();
  const marcaDe = new Map<string, string>();
  const llamadasReclamo: string[] = [];
  /** Lo que medirPrimerPagoBarber soltó en segundo plano (vuelta 2, m1). */
  const fondo: Promise<unknown>[] = [];
  const puertos: PuertosMedicionBarber = {
    enviar: async (eventos) => {
      enviados.push(...eventos);
      return "enviado";
    },
    contactoBarberia: async (id) => (id === "shop_1" ? { email: "dueno@prueba.local", phone: "5512345678" } : null),
    // Por defecto se porta como la tabla: la segunda vez la fila ya existe.
    reclamar: async (id, evento, eventId) => {
      llamadasReclamo.push(`${id}:${evento}:${eventId}`);
      const forzado = reclamos.shift();
      if (forzado) return forzado;
      const k = `${id}:${evento}`;
      if (marcas.has(k)) return "ya-existia";
      marcas.add(k);
      marcaDe.set(k, eventId);
      return "reclamado";
    },
    leerMarca: async (id, evento) => marcaDe.get(`${id}:${evento}`) ?? null,
    ahora: () => 1_732_900_000_000,
    segundoPlano: (tarea) => void fondo.push(tarea),
  };
  /** Espera a que termine lo que quedó en segundo plano (lo que en Vercel hace waitUntil). */
  const esperarFondo = () => Promise.all(fondo.splice(0));
  return { puertos, enviados, llamadasReclamo, fondo, esperarFondo };
}

test("webhook: el primer pago manda UN Purchase con event_id = cs_…, valor sin IVA y la marca Barber", async () => {
  const { puertos, enviados, esperarFondo } = puertosFalsos();
  assert.equal(await medirPrimerPagoBarber(sesion(), "shop_1", puertos), "enviando");
  assert.deepEqual(await esperarFondo(), ["enviado"]);
  assert.equal(enviados.length, 1);
  const ev = enviados[0] as any;
  assert.equal(ev.event_name, "Purchase");
  assert.equal(ev.event_id, "cs_test_a1B2c3D4e5F6");
  assert.deepEqual(ev.custom_data, { value: 199, currency: "MXN", content_category: "barber", content_name: "DaleControl Barber BASICO" });
  // Con el user agent que estampó el checkout sale como evento de sitio web.
  assert.equal(ev.action_source, "website");
  assert.equal(ev.user_data.client_ip_address, "201.141.0.9");
  assert.equal(ev.user_data.fbp, "fb.1.1732900000000.123456789");
  assert.match(ev.user_data.em[0], /^[0-9a-f]{64}$/);
});

test("CONTRAPRUEBA webhook: Stripe reenvía el mismo evento (o llegan completed + async) → el Purchase NO sale dos veces", async () => {
  const { puertos, enviados, esperarFondo } = puertosFalsos();
  assert.equal(await medirPrimerPagoBarber(sesion(), "shop_1", puertos), "enviando");
  assert.equal(await medirPrimerPagoBarber(sesion(), "shop_1", puertos), "ya-medido");
  // Aun con OTRA sesión marcada como primera (dos pestañas pagadas), una sola vez por barbería.
  assert.equal(await medirPrimerPagoBarber(sesion({ id: "cs_test_Otra0000Sesion" }), "shop_1", puertos), "ya-medido");
  await esperarFondo();
  assert.equal(enviados.length, 1);
});

test("webhook: renovación no reclama marca ni manda nada", async () => {
  const { puertos, enviados, llamadasReclamo } = puertosFalsos();
  assert.equal(await medirPrimerPagoBarber(sesion({}, { dc_primera: "0" }), "shop_1", puertos), "no-aplica");
  assert.equal(llamadasReclamo.length, 0);
  assert.equal(enviados.length, 0);
});

test("webhook: sin la tabla (SQL sin pegar) sale igual; con error de base no se arriesga un segundo envío", async () => {
  const sinTabla = puertosFalsos(["sin-tabla"]);
  assert.equal(await medirPrimerPagoBarber(sesion(), "shop_1", sinTabla.puertos), "enviando");
  await sinTabla.esperarFondo();
  assert.equal(sinTabla.enviados.length, 1);
  const conError = puertosFalsos(["error"]);
  assert.equal(await medirPrimerPagoBarber(sesion(), "shop_1", conError.puertos), "error");
  assert.equal(conError.enviados.length, 0);
});

test("webhook: Meta que truena no hace tronar a medirPrimerPagoBarber ni deja un rechazo suelto", async () => {
  const { puertos, esperarFondo } = puertosFalsos();
  puertos.enviar = async () => {
    throw new Error("red caída");
  };
  assert.equal(await medirPrimerPagoBarber(sesion(), "shop_1", puertos), "enviando");
  // La tarea de fondo RESUELVE (con "error"), nunca rechaza: sin unhandledRejection.
  assert.deepEqual(await esperarFondo(), ["error"]);
});

// ── Vuelta 2 (revisión ws6-t3, m1): el webhook no espera a Meta ──────────

/** Meta colgada: su promesa no se resuelve hasta que la prueba la suelte. */
function metaColgada() {
  let soltar: (r: "enviado") => void = () => {};
  const enviar = () => new Promise<"enviado">((r) => (soltar = r));
  return { enviar, soltar: () => soltar("enviado") };
}

test("CONTRAPRUEBA m1: con Meta colgada medirPrimerPagoBarber vuelve en seguida, ya con la marca puesta", async () => {
  const { puertos, enviados, fondo, esperarFondo, llamadasReclamo } = puertosFalsos();
  const meta = metaColgada();
  puertos.enviar = async (eventos) => {
    enviados.push(...eventos);
    return meta.enviar();
  };
  const t0 = Date.now();
  assert.equal(await medirPrimerPagoBarber(sesion(), "shop_1", puertos), "enviando");
  assert.ok(Date.now() - t0 < 200, "no esperó a Meta");
  assert.equal(llamadasReclamo.length, 1, "la marca se reclamó DENTRO del webhook");
  assert.equal(fondo.length, 1, "el envío quedó en segundo plano");
  // Un reenvío de Stripe mientras Meta sigue colgada: ya está marcado, no hay segundo envío.
  assert.equal(await medirPrimerPagoBarber(sesion(), "shop_1", puertos), "ya-medido");
  meta.soltar();
  assert.deepEqual(await esperarFondo(), ["enviado"]);
  assert.equal(enviados.length, 1, "un solo Purchase");
});

test("CONTRAPRUEBA m1: el webhook completo responde aunque Meta tarde o falle, y el Purchase sale una vez", async () => {
  const s = { ...sesion(), mode: "subscription", subscription: "sub_A" };
  const ev = { id: "evt_1", type: "checkout.session.completed", data: { object: { id: s.id } } };
  for (const caso of ["colgada", "falla"] as const) {
    const { puertos, enviados, esperarFondo } = puertosFalsos();
    const meta = metaColgada();
    puertos.enviar = async (eventos) => {
      enviados.push(...eventos);
      if (caso === "falla") throw new Error("Meta 500");
      return meta.enviar();
    };
    const medir = (ses: unknown, id: string) => medirPrimerPagoBarber(ses, id, puertos);
    const t0 = Date.now();
    const a = await handleBarberStripeEvent(stripeWebhook(s), dbWebhook(), ev, { medirPrimerPago: medir });
    assert.ok(Date.now() - t0 < 500, `${caso}: el webhook no esperó a Meta`);
    assert.deepEqual(a, { handled: true, action: "checkout:ok", shopId: "shop_1" }, caso);
    // Stripe reenvía el mismo evento: misma respuesta y ningún Purchase nuevo.
    const b = await handleBarberStripeEvent(stripeWebhook(s), dbWebhook(), ev, { medirPrimerPago: medir });
    assert.deepEqual(b, a, caso);
    meta.soltar();
    await esperarFondo();
    assert.equal(enviados.length, 1, `${caso}: un solo Purchase`);
  }
});

test("puertos reales: el envío de fondo va por mantenerVivo (waitUntil de Vercel)", async () => {
  const { puertosMedicionReales } = await import("@/lib/barber/medicion-servidor");
  const { mantenerVivo } = await import("@/lib/analytics/meta-capi.server");
  assert.equal(puertosMedicionReales.segundoPlano, mantenerVivo);
});

/** Doble de Stripe del webhook (relee sesión y suscripción). */
function stripeWebhook(session: unknown) {
  const sub = {
    id: "sub_A",
    status: "active",
    customer: "cus_1",
    metadata: { dc_vertical: "barber", dc_kind: "barber-subscription", barbershopId: "shop_1", dc_plan: "BASICO" },
    cancel_at_period_end: false,
    items: { data: [{ id: "si_1", current_period_end: 1_735_000_000, price: { id: "p", unit_amount: 19900, recurring: { interval: "month" }, metadata: { dc_vertical: "barber", dc_plan: "BASICO" } } }] },
  };
  return {
    subscriptions: { async retrieve() { return sub; } },
    invoices: { async retrieve() { throw Object.assign(new Error("x"), { code: "resource_missing" }); } },
    checkout: { sessions: { async retrieve() { return session; } } },
  };
}

function dbWebhook(): BarberBillingDb {
  return {
    barbershop: {
      async findFirst() { return { id: "shop_1", stripeCustomerId: "cus_1", stripeSubscriptionId: null }; },
      async update() { return {}; },
      async updateMany() { return { count: 0 }; },
    },
  };
}

test("handleBarberStripeEvent: el medidor recibe la sesión releída y la matriz resuelta; si truena, la respuesta no cambia", async () => {
  const s = { ...sesion(), mode: "subscription", subscription: "sub_A" };
  const vistas: Array<[unknown, string]> = [];
  const ev = { id: "evt_1", type: "checkout.session.completed", data: { object: { id: s.id } } };
  const r = await handleBarberStripeEvent(stripeWebhook(s), dbWebhook(), ev, {
    medirPrimerPago: async (ses, id) => {
      vistas.push([ses, id]);
    },
  });
  assert.equal(r.handled, true);
  assert.equal(vistas.length, 1);
  assert.equal(vistas[0][1], "shop_1");
  assert.equal((vistas[0][0] as any).id, s.id);

  const r2 = await handleBarberStripeEvent(stripeWebhook(s), dbWebhook(), ev, {
    medirPrimerPago: async () => {
      throw new Error("medir truena");
    },
  });
  assert.deepEqual(r2, r);
});

test("handleBarberStripeEvent: sesiones ajenas (dental) y facturas no llegan al medidor", async () => {
  let llamadas = 0;
  const medir = async () => void (llamadas += 1);
  const dental = { id: "cs_test_dental000001", metadata: { kind: "platform-subscription", clinicId: "c1" }, subscription: "sub_d" };
  await handleBarberStripeEvent(stripeWebhook(dental), dbWebhook(), { id: "e", type: "checkout.session.completed", data: { object: { id: dental.id } } }, { medirPrimerPago: medir });
  await handleBarberStripeEvent(stripeWebhook(sesion()), dbWebhook(), { id: "e2", type: "checkout.session.expired", data: { object: { id: "cs_test_a1B2c3D4e5F6" } } }, { medirPrimerPago: medir });
  assert.equal(llamadas, 0);
});

// ════════════════ 3. Primer pago: el checkout estampa la marca ════════════════

test("checkout: la sesión lleva dc_primera=1 en la primera contratación y 0 si ya tuvo suscripción", async () => {
  envIva({ STRIPE_IVA_TAX_RATE_ID: TASA });
  for (const [subId, esperado] of [[null, "1"], ["sub_cancelada", "0"]] as const) {
    const { stripe, llamadas, precios } = stripeDoble();
    sembrarPrecio(precios, "price_b", "BASICO", 19900);
    const p = plan("BASICO", { stripePriceIdMonthly: "price_b", firstMonthPrice: null });
    // Una suscripción vieja que ya no existe en Stripe: contratación normal, pero no «primera».
    stripe.subscriptions.retrieve = async () => {
      throw Object.assign(new Error("No such subscription"), { code: "resource_missing" });
    };
    await createBarberCheckoutSession({ stripe, shop: shop({ stripeSubscriptionId: subId }), plan: p, interval: "month", baseUrl: "https://x.test" });
    const s = llamadas.sessions[0];
    assert.equal(s.metadata.dc_primera, esperado);
    assert.equal(s.subscription_data.metadata.dc_primera, esperado);
    // Fuera de una petición no hay señales del navegador: nada de meta_* en la sesión.
    assert.equal(Object.keys(s.metadata).some((k) => k.startsWith("meta_")), false);
    assert.equal(Object.keys(s.subscription_data.metadata).some((k) => k.startsWith("meta_")), false);
  }
});

// ════════════════ 3. Primer pago: el navegador ════════════════

test("navegador: Purchase (píxel), purchase (GA4) y «Pago completado» (Ads) con el mismo id que el webhook", () => {
  navegador("/barber/suscripcion");
  const c = compraParaNavegador(decidirCompraBarber(sesion(), "shop_1")!, "Básico", "b".repeat(64));
  const r = medirCompraBarberNavegador(c);
  assert.deepEqual(r, { estado: "medida", meta: true, ga4: true, ads: true });

  const [, nombre, datos, opciones] = fbq[0] as [string, string, any, any];
  assert.equal(nombre, "Purchase");
  assert.equal(opciones.eventID, "cs_test_a1B2c3D4e5F6", "mismo event_id que el Purchase del webhook");
  // Mismo content_name que el Purchase del webhook (id del plan): Meta junta los dos.
  assert.deepEqual(datos, { value: 199, currency: "MXN", content_category: "barber", content_name: "DaleControl Barber BASICO" });

  const purchase = gtag.find((g) => g[1] === "purchase") as [string, string, any];
  assert.equal(purchase[2].send_to, GA4_MEASUREMENT_ID);
  assert.equal(purchase[2].transaction_id, "cs_test_a1B2c3D4e5F6");
  assert.equal(purchase[2].value, 199);
  assert.equal(purchase[2].vertical, "barber");
  assert.equal(purchase[2].items[0].item_category, "barber");
  assert.equal(purchase[2].items[0].item_id, "barber_BASICO");
  assert.equal(purchase[2].page_location, "https://dalecontrol.test/barber/suscripcion");

  const conversion = gtag.find((g) => g[1] === "conversion") as [string, string, any];
  assert.equal(conversion[2].send_to, `AW-18276007996/${GADS_PAGO_COMPLETADO_LABEL}`);
  assert.equal(conversion[2].value, 199);
  assert.equal(conversion[2].transaction_id, "cs_test_a1B2c3D4e5F6");
  const set = gtag.find((g) => g[0] === "set") as [string, string, any];
  assert.deepEqual(set[2], { sha256_email_address: "b".repeat(64) });
});

test("CONTRAPRUEBA navegador: recargar la página de vuelta no vuelve a medir", () => {
  navegador("/barber/suscripcion");
  const c = compraParaNavegador(decidirCompraBarber(sesion(), "shop_1")!, "Básico", null);
  assert.equal(medirCompraBarberNavegador(c).estado, "medida");
  const antes = fbq.length + gtag.length;
  assert.deepEqual(medirCompraBarberNavegador(c), { estado: "ya-medida" });
  assert.equal(fbq.length + gtag.length, antes);
});

test("navegador: sin `medicion` del servidor (renovación, otra barbería) o con basura no sale nada", () => {
  navegador("/barber/suscripcion");
  for (const v of [null, undefined, {}, { transactionId: "cs_test_a1B2c3D4e5F6" }, { transactionId: "pi_1", valueMxn: 1, currency: "MXN" }]) {
    assert.deepEqual(medirCompraBarberNavegador(v), { estado: "no-aplica" });
  }
  assert.equal(fbq.length + gtag.length, 0);
});

test("CONTRAPRUEBA navegador: dos pestañas pagadas → solo la sesión marcada por el webhook se mide en el navegador", async () => {
  const { puertos } = puertosFalsos();
  // Antes de que llegue el webhook: se puede medir (comparte event_id con el que vendrá).
  assert.equal(await navegadorPuedeMedirCompra("shop_1", "cs_test_a1B2c3D4e5F6", puertos), true);
  assert.equal(await medirPrimerPagoBarber(sesion(), "shop_1", puertos), "enviando");
  assert.equal(await navegadorPuedeMedirCompra("shop_1", "cs_test_a1B2c3D4e5F6", puertos), true, "la misma sesión sí");
  assert.equal(await navegadorPuedeMedirCompra("shop_1", "cs_test_Otra0000Sesion", puertos), false, "otra sesión de la misma barbería no");
  assert.equal(await navegadorPuedeMedirCompra("", "cs_test_a1B2c3D4e5F6", puertos), false);
  // Sin el SQL o con la base caída no se bloquea (como el dental: marca local + dedup de Google y Meta).
  assert.equal(await navegadorPuedeMedirCompra("shop_1", "cs_x", { leerMarca: async () => "sin-tabla" }), true);
  assert.equal(await navegadorPuedeMedirCompra("shop_1", "cs_x", { leerMarca: async () => { throw new Error("db"); } }), true);
});

test("el content_name del Purchase es el mismo en el píxel y en la CAPI", async () => {
  const { puertos, enviados, esperarFondo } = puertosFalsos();
  await medirPrimerPagoBarber(sesion(), "shop_1", puertos);
  await esperarFondo();
  navegador("/barber/suscripcion");
  medirCompraBarberNavegador(compraParaNavegador(decidirCompraBarber(sesion(), "shop_1")!, "Básico", null));
  const pixel = (fbq[0] as [string, string, any])[2];
  assert.equal(pixel.content_name, (enviados[0] as any).custom_data.content_name);
});
