// ═══════════════════════════════════════════════════════════════════════
// ALTA AUTOMÁTICA de plantillas y AVISO (ws6-t5) con Postgres REAL y Meta
// SIMULADO (_wa-arnes.ts): cero llamadas reales a graph.facebook.com.
//
// Necesita la tabla de sql/barber_wa_plantillas_auto.sql en la base local.
// 🔴 Solo con DATABASE_URL local (crea y borra barberías).
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/wa-plantillas-auto-integration.test.ts
// ═══════════════════════════════════════════════════════════════════════
import {
  borrarTodo,
  crearTienda,
  graph,
  instalarFetch,
  limpiar,
  onGraph,
  restaurarFetch,
  skip,
  BASE_LOCAL,
  prisma,
  telefono,
  type Tienda,
} from "./_wa-arnes";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { listBarberTemplates, sendBarberPortalLink, sendBarberPortalCode } from "../whatsapp";
import {
  loadBarberTemplateAlerts,
  runBarberTemplateAutoCron,
  runBarberTemplateAutoForShop,
} from "../wa-plantillas-auto";
import {
  __olvidarTablaPlantillas,
  dismissPlantillaAlert,
  readPlantillasEstado,
  setPlantillasMarketingWanted,
} from "../wa-plantillas-estado";
import { BARBER_WA_TEMPLATES } from "../whatsapp-core";

const CODIGO = "dc_barber_codigo_acceso";
const NO_OPCIONALES = BARBER_WA_TEMPLATES.filter((t) => !t.optional).map((t) => t.name);
const OPCIONALES = BARBER_WA_TEMPLATES.filter((t) => t.optional).map((t) => t.name);

/** Lo que Meta "tiene" en cada WABA: nombre → estado. */
let wabas = new Map<string, Map<string, { status: string; reason?: string }>>();
/** WABA cuya LISTA falla (Meta caído / token vencido). */
let listaRota = new Set<string>();

function metaSimulado() {
  onGraph((call) => {
    const u = new URL(call.url);
    const m = u.pathname.match(/\/([^/]+)\/message_templates$/);
    if (m) {
      const waba = decodeURIComponent(m[1]);
      const tiene = wabas.get(waba) ?? new Map();
      wabas.set(waba, tiene);
      if (call.method === "GET") {
        if (listaRota.has(waba)) return { status: 500, json: { error: { message: "boom", code: 1 } } };
        const name = u.searchParams.get("name");
        const data = [...tiene.entries()]
          .filter(([n]) => !name || n === name)
          .map(([n, v]) => ({ name: n, status: v.status, language: "es_MX", rejected_reason: v.reason ?? "NONE" }));
        return { status: 200, json: { data } };
      }
      if (call.method === "POST") {
        tiene.set(call.body.name, { status: "PENDING" });
        return { status: 200, json: { id: `tpl-${call.body.name}`, status: "PENDING" } };
      }
    }
    return null;
  });
}

const altas = (waba?: string) =>
  graph
    .filter((c) => c.method === "POST" && c.url.endsWith("/message_templates") && (!waba || c.url.includes(`/${waba}/`)))
    .map((c) => c.body.name as string);
const lecturas = (waba: string) =>
  graph.filter((c) => c.method === "GET" && c.url.includes(`/${waba}/message_templates`)).length;

function wabaCon(t: Tienda, names: string[], status = "APPROVED") {
  wabas.set(t.wabaId, new Map(names.map((n) => [n, { status }])));
}

const creadasEstado: string[] = [];
async function nueva(): Promise<Tienda> {
  const t = await crearTienda();
  creadasEstado.push(t.id);
  return t;
}

/** Deja la barbería «como recién vista hace 2 h» para que el tope no la frene. */
async function envejecer(t: Tienda) {
  await prisma.$executeRaw`
    UPDATE "barber_wa_plantillas_estado" SET "lastRunAt" = NOW() - INTERVAL '2 hours' WHERE "scope" = ${t.id}
  `;
}

before(async () => {
  if (!BASE_LOCAL) return;
  instalarFetch();
  // Que en esta base no haya OTRAS barberías con número propio que el cron
  // recorra con un Meta que no conoce: el arnés solo crea las suyas.
});
after(async () => {
  onGraph(null);
  restaurarFetch();
  if (!BASE_LOCAL) return;
  await prisma.$executeRaw`DELETE FROM "barber_wa_plantillas_estado" WHERE "scope" = ANY(${[...creadasEstado, "platform"]}::text[])`;
  await borrarTodo();
});
beforeEach(() => {
  limpiar();
  wabas = new Map();
  listaRota = new Set();
  metaSimulado();
  delete process.env.BARBER_WA_PLATFORM_SENDER;
});

test("el cron da de alta SOLO las no opcionales que faltan; la 2.ª corrida no vuelve a llamar a Meta", { skip }, async () => {
  const t = await nueva();
  // Como en producción: reserva y recordatorio sí están, el código NO.
  wabaCon(t, NO_OPCIONALES.filter((n) => n !== CODIGO && !/pedido|lista|regalo|estrellas/.test(n)));
  const faltan = NO_OPCIONALES.filter((n) => !wabas.get(t.wabaId)!.has(n));

  const r1 = await runBarberTemplateAutoCron();
  assert.ok(r1.shops.some((s) => s.scope === t.id && s.ran), JSON.stringify(r1.shops));
  assert.deepEqual(new Set(altas(t.wabaId)), new Set(faltan));
  assert.ok(altas(t.wabaId).includes(CODIGO));
  for (const n of OPCIONALES) assert.ok(!altas(t.wabaId).includes(n), `${n} es de promoción y no la pidió`);

  // La de código va con la forma que Meta exige para AUTHENTICATION.
  const auth = graph.find((c) => c.method === "POST" && c.body?.name === CODIGO)!.body;
  assert.deepEqual(auth.components, [
    { type: "BODY", add_security_recommendation: true },
    { type: "FOOTER", code_expiration_minutes: 10 },
    { type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE", text: "Copiar código" }] },
  ]);

  // Registro de la pasada.
  const e = await readPlantillasEstado(t.id);
  assert.ok(e.lastRunAt);
  assert.equal(e.statuses[CODIGO]?.status, "PENDING");

  // Encimada / repetida en la misma hora: ni una llamada a Meta.
  limpiar();
  metaSimulado();
  const r2 = await runBarberTemplateAutoCron();
  assert.equal(lecturas(t.wabaId), 0);
  assert.deepEqual(altas(t.wabaId), []);
  assert.equal(r2.shops.find((s) => s.scope === t.id)?.skipped, "throttled");

  // Pasada la hora: lee, pero ya no pide nada (idempotente).
  await envejecer(t);
  limpiar();
  metaSimulado();
  await runBarberTemplateAutoForShop(t.id, { source: "cron" });
  assert.equal(lecturas(t.wabaId), 1);
  assert.deepEqual(altas(t.wabaId), []);
});

test("dos pantallas abiertas a la vez: solo UNA llama a Meta", { skip }, async () => {
  const t = await nueva();
  wabaCon(t, []);
  const [a, b] = await Promise.all([
    runBarberTemplateAutoForShop(t.id, { source: "screen" }),
    runBarberTemplateAutoForShop(t.id, { source: "screen" }),
  ]);
  assert.equal([a, b].filter((r) => r.ran).length, 1, JSON.stringify([a, b]));
  assert.equal(lecturas(t.wabaId), 1);
  assert.equal(altas(t.wabaId).length, NO_OPCIONALES.length);
});

test("si Meta no deja LEER la lista, no se pide nada (no se piden todas a ciegas)", { skip }, async () => {
  const t = await nueva();
  listaRota.add(t.wabaId);
  const r = await runBarberTemplateAutoForShop(t.id, { source: "screen" });
  assert.equal(r.ran, true);
  assert.equal(r.ok, false);
  assert.deepEqual(altas(t.wabaId), []);
});

test("de promoción: entran solo cuando la barbería marcó la casilla", { skip }, async () => {
  const t = await nueva();
  wabaCon(t, NO_OPCIONALES);
  await runBarberTemplateAutoForShop(t.id, { source: "screen" });
  assert.deepEqual(altas(t.wabaId), []);

  await setPlantillasMarketingWanted(t.id);
  await envejecer(t);
  // «Ya te toca» lleva botón de liga: sin el dominio de la app no se pide.
  const antes = process.env.NEXT_PUBLIC_APP_URL;
  process.env.NEXT_PUBLIC_APP_URL = "https://app.ejemplo.test";
  try {
    await runBarberTemplateAutoForShop(t.id, { source: "screen" });
  } finally {
    if (antes === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = antes;
  }
  assert.deepEqual(new Set(altas(t.wabaId)), new Set(OPCIONALES));
});

test("#132001 al mandar el código: se anota, la siguiente pasada la da de alta y se desanota", { skip }, async () => {
  const t = await nueva();
  wabaCon(t, NO_OPCIONALES.filter((n) => n !== CODIGO));
  // Ya hubo pasada hace poco: el tope está corriendo.
  await runBarberTemplateAutoForShop(t.id, { source: "screen" });
  wabas.get(t.wabaId)!.delete(CODIGO); // como si Meta la hubiera perdido
  limpiar();
  onGraph((call) => {
    if (call.method === "POST" && call.url.endsWith("/messages")) {
      return {
        status: 400,
        json: { error: { message: "(#132001) Template name does not exist in the translation", code: 132001 } },
      };
    }
    return null;
  });

  const ok = await sendBarberPortalCode({ barbershopId: t.id, phone: telefono(), code: "123456" });
  assert.equal(ok, false);
  // Un solo intento de envío: nada de reintentar en bucle.
  assert.equal(graph.filter((c) => c.url.endsWith("/messages")).length, 1);
  assert.equal(altas().length, 0, "el envío no da de alta por su cuenta");
  let e = await readPlantillasEstado(t.id);
  assert.ok(e.missing[CODIGO], JSON.stringify(e.missing));

  // Otro fallo igual no reescribe la marca (misma fecha).
  const antes = e.missing[CODIGO];
  await sendBarberPortalCode({ barbershopId: t.id, phone: telefono(), code: "654321" });
  e = await readPlantillasEstado(t.id);
  assert.equal(e.missing[CODIGO], antes);

  // La siguiente pasada (cron, ya pasado el tope): la pide y la desanota.
  await envejecer(t);
  limpiar();
  metaSimulado();
  const r = await runBarberTemplateAutoCron();
  assert.ok(r.shops.find((s) => s.scope === t.id)?.ran);
  assert.ok(altas(t.wabaId).includes(CODIGO));
  e = await readPlantillasEstado(t.id);
  assert.deepEqual(e.missing, {});
});

// ws6-t6 (unión push12): el acceso a «Mi cuenta» (ws6-t2) anota el #132001
// igual que el código: la siguiente pasada la da de alta y la desanota.
test("#132001 al mandar el acceso a «Mi cuenta»: se anota, sin reintento ni alta propia, y la pasada la desanota", { skip }, async () => {
  const ACCESO = "dc_barber_cuenta_liga";
  assert.ok(NO_OPCIONALES.includes(ACCESO), "el acceso es de utilidad, no opcional");
  const t = await nueva();
  wabaCon(t, NO_OPCIONALES.filter((n) => n !== ACCESO));
  await runBarberTemplateAutoForShop(t.id, { source: "screen" });
  wabas.get(t.wabaId)!.delete(ACCESO);
  limpiar();
  onGraph((call) =>
    call.method === "POST" && call.url.endsWith("/messages")
      ? { status: 400, json: { error: { message: "(#132001) Template name does not exist in the translation", code: 132001 } } }
      : null,
  );

  const r = await sendBarberPortalLink({
    barbershopId: t.id,
    phone: telefono(),
    clientName: "Cliente Prueba",
    shopName: "Barbería Prueba",
    url: "https://example.test/b/x/mi-cuenta/entrar#zz9zz9zz",
    token: "zz9zz9zz",
  });
  assert.equal(r.ok, false);
  assert.equal(r.motivo, "plantilla");
  assert.equal(graph.filter((c) => c.url.endsWith("/messages")).length, 1, "un solo intento");
  assert.equal(altas().length, 0, "el envío no da de alta por su cuenta");
  let e = await readPlantillasEstado(t.id);
  assert.ok(e.missing[ACCESO], JSON.stringify(e.missing));
  assert.ok(!JSON.stringify(e).includes("zz9zz9zz"), "la clave no queda en el estado");

  await envejecer(t);
  limpiar();
  metaSimulado();
  const c = await runBarberTemplateAutoCron();
  assert.ok(c.shops.find((s) => s.scope === t.id)?.ran);
  assert.ok(altas(t.wabaId).includes(ACCESO));
  e = await readPlantillasEstado(t.id);
  assert.deepEqual(e.missing, {});
});

// Contraste: otro error de Meta (no #132001) no anota nada.
test("acceso a «Mi cuenta» con otro error de Meta: no se anota", { skip }, async () => {
  const t = await nueva();
  wabaCon(t, NO_OPCIONALES);
  limpiar();
  onGraph((call) =>
    call.method === "POST" && call.url.endsWith("/messages")
      ? { status: 400, json: { error: { message: "(#131026) Message undeliverable", code: 131026 } } }
      : null,
  );
  const r = await sendBarberPortalLink({
    barbershopId: t.id,
    phone: telefono(),
    clientName: "Cliente Prueba",
    shopName: "Barbería Prueba",
    url: "https://example.test/b/x/mi-cuenta/entrar#zz9zz9zz",
    token: "zz9zz9zz",
  });
  assert.equal(r.ok, false);
  assert.deepEqual((await readPlantillasEstado(t.id)).missing, {});
});

// ws6-t2 (1-dic, Fénix): Meta no habilita AUTHENTICATION en la cuenta, pero
// con el mismo token las demás sí se crean.
test("código sin habilitar en la cuenta de Meta: no cuenta como fallida, las demás se crean y queda lo que dijo Meta", { skip }, async () => {
  const t = await nueva();
  wabaCon(t, []);
  const error = { message: "Application does not have permission for this action", code: 10, error_subcode: 2388185 };
  onGraph((call) => {
    if (call.method === "GET" && call.url.includes("/message_templates")) return { status: 200, json: { data: [] } };
    if (call.method === "POST" && call.url.endsWith("/message_templates")) {
      return call.body?.category === "AUTHENTICATION" ? { status: 400, json: { error } } : { status: 200, json: { id: "1", status: "PENDING" } };
    }
    return null;
  });
  const r = await runBarberTemplateAutoForShop(t.id, { source: "screen" });
  assert.equal(r.ran, true);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.limited.map((f) => [f.name, f.key, f.code, f.subcode]), [[CODIGO, "authLocked", 10, 2388185]]);
  assert.deepEqual(new Set(r.created), new Set(NO_OPCIONALES.filter((n) => n !== CODIGO)), "no frena a las demás");
  const [fila] = await prisma.$queryRaw<Array<{ lastResult: any }>>`SELECT "lastResult" FROM "barber_wa_plantillas_estado" WHERE "scope" = ${t.id}`;
  assert.match(JSON.stringify(fila.lastResult), /2388185/, "se puede diagnosticar después");

  // Contraprueba: sin permiso en UNA de utilidad sí es un fallo de los de reconectar.
  const t2 = await nueva();
  onGraph((call) => {
    if (call.method === "GET" && call.url.includes("/message_templates")) return { status: 200, json: { data: [] } };
    if (call.method === "POST" && call.url.endsWith("/message_templates")) {
      return call.body?.name === "dc_barber_cuenta_liga" ? { status: 400, json: { error } } : { status: 200, json: { id: "1", status: "PENDING" } };
    }
    return null;
  });
  const r2 = await runBarberTemplateAutoForShop(t2.id, { source: "screen" });
  assert.deepEqual(r2.failed.map((f) => [f.name, f.key]), [["dc_barber_cuenta_liga", "permission"]]);
  assert.deepEqual(r2.limited, []);
});

test("ws6-t2 (1-dic): la de usuario + clave rechazada en Meta ya no avisa ni se vuelve a pedir", { skip }, async () => {
  const t = await nueva();
  wabaCon(t, NO_OPCIONALES);
  wabas.get(t.wabaId)!.set("dc_barber_acceso_cuenta", { status: "REJECTED", reason: "INCORRECT_CATEGORY" });
  await listBarberTemplates(t.id);
  // Como Fénix: el rechazo ya estaba guardado de una pasada anterior.
  await prisma.$executeRaw`
    UPDATE "barber_wa_plantillas_estado"
    SET "statuses" = "statuses" || '{"dc_barber_acceso_cuenta":{"status":"REJECTED","reason":"INCORRECT_CATEGORY"}}'::jsonb
    WHERE "scope" = ${t.id}`;
  assert.equal((await readPlantillasEstado(t.id)).statuses.dc_barber_acceso_cuenta?.status, "REJECTED", "sembrado");
  assert.deepEqual((await loadBarberTemplateAlerts(t.id)).alerts, []);
  wabas.get(t.wabaId)!.delete("dc_barber_acceso_cuenta");
  await envejecer(t);
  await runBarberTemplateAutoForShop(t.id, { source: "screen" });
  assert.deepEqual(altas(t.wabaId), []);
});

test("aviso: rechazada → se ve con qué deja de funcionar; cerrada no vuelve; otro estado sí", { skip }, async () => {
  const t = await nueva();
  const otra = await nueva();
  wabaCon(t, NO_OPCIONALES);
  wabas.get(t.wabaId)!.set(CODIGO, { status: "REJECTED", reason: "INVALID_FORMAT" });
  wabaCon(otra, NO_OPCIONALES);

  // La pantalla lee de Meta en vivo y eso deja el estado guardado.
  await listBarberTemplates(t.id);
  await listBarberTemplates(otra.id);

  let a = await loadBarberTemplateAlerts(t.id);
  assert.equal(a.storageReady, true);
  assert.equal(a.alerts.length, 1);
  assert.equal(a.alerts[0].kind, "portalCode");
  assert.equal(a.alerts[0].status, "REJECTED");
  assert.equal(a.alerts[0].reason, "INVALID_FORMAT");

  // Aislamiento: la otra barbería no ve el aviso ajeno.
  assert.deepEqual((await loadBarberTemplateAlerts(otra.id)).alerts, []);
  // …y cerrar el aviso con el id de otra barbería no cierra el de ésta.
  await dismissPlantillaAlert(otra.id, CODIGO, "REJECTED");
  assert.equal((await loadBarberTemplateAlerts(t.id)).alerts.length, 1);

  // Volver a leer al día siguiente: el MISMO aviso, no uno nuevo.
  await listBarberTemplates(t.id);
  a = await loadBarberTemplateAlerts(t.id);
  assert.equal(a.alerts.length, 1);

  assert.equal(await dismissPlantillaAlert(t.id, CODIGO, "REJECTED"), true);
  assert.deepEqual((await loadBarberTemplateAlerts(t.id)).alerts, []);
  await listBarberTemplates(t.id);
  assert.deepEqual((await loadBarberTemplateAlerts(t.id)).alerts, [], "cerrado y con el mismo estado: no vuelve");

  wabas.get(t.wabaId)!.set(CODIGO, { status: "PAUSED" });
  await listBarberTemplates(t.id);
  a = await loadBarberTemplateAlerts(t.id);
  assert.equal(a.alerts.length, 1);
  assert.equal(a.alerts[0].status, "PAUSED");
});

test("plataforma: con BARBER_WA_PLATFORM_SENDER=1 el cron atiende su WABA UNA vez", { skip }, async () => {
  process.env.BARBER_WA_PLATFORM_SENDER = "1";
  process.env.BARBER_WA_PLATFORM_PHONE_NUMBER_ID = "pn-plataforma";
  process.env.BARBER_WA_PLATFORM_TOKEN = "token-plataforma";
  process.env.BARBER_WA_PLATFORM_WABA_ID = "waba-plataforma";
  await prisma.$executeRaw`DELETE FROM "barber_wa_plantillas_estado" WHERE "scope" = 'platform'`;
  try {
    wabas.set("waba-plataforma", new Map());
    const r = await runBarberTemplateAutoCron();
    assert.equal(r.platform?.ran, true, JSON.stringify(r.platform));
    assert.equal(lecturas("waba-plataforma"), 1);
    assert.deepEqual(new Set(altas("waba-plataforma")), new Set(NO_OPCIONALES));
    const again = await runBarberTemplateAutoCron();
    assert.equal(again.platform?.skipped, "throttled");
    assert.equal(lecturas("waba-plataforma"), 1);
  } finally {
    delete process.env.BARBER_WA_PLATFORM_SENDER;
    delete process.env.BARBER_WA_PLATFORM_PHONE_NUMBER_ID;
    delete process.env.BARBER_WA_PLATFORM_TOKEN;
    delete process.env.BARBER_WA_PLATFORM_WABA_ID;
  }
});

test("sin la tabla (SQL sin pegar): la pantalla NO llama a Meta; el cron sí da de alta", { skip }, async () => {
  const t = await nueva();
  wabaCon(t, []);
  await prisma.$executeRawUnsafe(`ALTER TABLE "barber_wa_plantillas_estado" RENAME TO "barber_wa_plantillas_estado_x"`);
  __olvidarTablaPlantillas();
  try {
    const s = await runBarberTemplateAutoForShop(t.id, { source: "screen" });
    assert.equal(s.ran, false);
    assert.equal(s.skipped, "noTable");
    assert.equal(lecturas(t.wabaId), 0);
    assert.deepEqual((await loadBarberTemplateAlerts(t.id)).alerts, []);

    const c = await runBarberTemplateAutoForShop(t.id, { source: "cron" });
    assert.equal(c.ran, true);
    assert.equal(altas(t.wabaId).length, NO_OPCIONALES.length);
  } finally {
    await prisma.$executeRawUnsafe(`ALTER TABLE "barber_wa_plantillas_estado_x" RENAME TO "barber_wa_plantillas_estado"`);
    __olvidarTablaPlantillas();
  }
});

/* ═══════ Revisión (revisor ws6-t5): los cinco casos que se arreglaron ═══════ */

test("revisión 1: al conectar (o con el botón) la pasada queda reclamada y la pantalla no la repite", { skip }, async () => {
  const t = await nueva();
  wabaCon(t, []);
  await envejecer(t).catch(() => {});
  // Lo que hacen connect/route.ts y templates/route.ts antes de pedir nada.
  const { claimPlantillasRun } = await import("../wa-plantillas-estado");
  assert.equal(await claimPlantillasRun(t.id, { throttleMs: 0 }), "claimed");
  assert.equal(await claimPlantillasRun(t.id, { throttleMs: 0 }), "claimed", "el botón siempre corre");
  const s = await runBarberTemplateAutoForShop(t.id, { source: "screen" });
  assert.equal(s.skipped, "throttled");
  assert.equal(lecturas(t.wabaId), 0);
});

test("revisión 2: aviso cerrado → se arregla → recae en el MISMO estado: vuelve a avisar", { skip }, async () => {
  const t = await nueva();
  wabaCon(t, NO_OPCIONALES);
  wabas.get(t.wabaId)!.set(CODIGO, { status: "PAUSED" });
  await listBarberTemplates(t.id);
  assert.equal((await loadBarberTemplateAlerts(t.id)).alerts.length, 1);
  await dismissPlantillaAlert(t.id, CODIGO, "PAUSED");
  assert.equal((await loadBarberTemplateAlerts(t.id)).alerts.length, 0);

  wabas.get(t.wabaId)!.set(CODIGO, { status: "APPROVED" });
  await listBarberTemplates(t.id);
  wabas.get(t.wabaId)!.set(CODIGO, { status: "PAUSED" });
  await listBarberTemplates(t.id);
  const a = await loadBarberTemplateAlerts(t.id);
  assert.equal(a.alerts.length, 1, "antes: el cierre viejo lo tapaba para siempre");
  assert.equal(a.alerts[0].status, "PAUSED");
});

test("revisión 3: si la pasada no pudo leer la lista, las marcas #132001 se quedan", { skip }, async () => {
  const t = await nueva();
  const { markPlantillasMissing } = await import("../wa-plantillas-estado");
  await markPlantillasMissing(t.id, ["dc_barber_te_extranamos"]);
  listaRota.add(t.wabaId);
  const r = await runBarberTemplateAutoForShop(t.id, { source: "cron" });
  assert.equal(r.ok, false);
  assert.ok((await readPlantillasEstado(t.id)).missing.dc_barber_te_extranamos, "no se perdió la marca");

  listaRota.delete(t.wabaId);
  wabaCon(t, NO_OPCIONALES);
  await envejecer(t);
  await runBarberTemplateAutoForShop(t.id, { source: "cron" });
  assert.ok(altas(t.wabaId).includes("dc_barber_te_extranamos"));
  assert.deepEqual((await readPlantillasEstado(t.id)).missing, {});
});

test("revisión 4: si la tabla desaparece (se deshizo el SQL) se deja de consultarla", { skip }, async () => {
  const t = await nueva();
  wabaCon(t, NO_OPCIONALES);
  await listBarberTemplates(t.id);
  assert.equal((await loadBarberTemplateAlerts(t.id)).storageReady, true);
  await prisma.$executeRawUnsafe(`ALTER TABLE "barber_wa_plantillas_estado" RENAME TO "barber_wa_plantillas_estado_y"`);
  try {
    // La primera lectura choca con la tabla que ya no está y lo recuerda…
    await readPlantillasEstado(t.id);
    // …y la siguiente ya ni pregunta por ella.
    assert.equal((await loadBarberTemplateAlerts(t.id)).storageReady, false);
  } finally {
    await prisma.$executeRawUnsafe(`ALTER TABLE "barber_wa_plantillas_estado_y" RENAME TO "barber_wa_plantillas_estado"`);
    __olvidarTablaPlantillas();
  }
});

test("revisión 5: leer la pantalla otra vez sin cambios en Meta no escribe en la base", { skip }, async () => {
  const t = await nueva();
  wabaCon(t, NO_OPCIONALES);
  await listBarberTemplates(t.id);
  const [{ u: u1 }] = await prisma.$queryRaw<Array<{ u: Date }>>`SELECT "updatedAt" AS "u" FROM "barber_wa_plantillas_estado" WHERE "scope" = ${t.id}`;
  await new Promise((r) => setTimeout(r, 20));
  await listBarberTemplates(t.id);
  const [{ u: u2 }] = await prisma.$queryRaw<Array<{ u: Date }>>`SELECT "updatedAt" AS "u" FROM "barber_wa_plantillas_estado" WHERE "scope" = ${t.id}`;
  assert.equal(u2.getTime(), u1.getTime());
});
