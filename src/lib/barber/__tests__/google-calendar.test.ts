// GOOGLE CALENDAR POR BARBERO (ws6-t1 · idea 14).
//
//   npx tsx --test src/lib/barber/__tests__/google-calendar.test.ts
//
// Sin base y sin red: la base es un doble en memoria (los puertos del
// módulo) y Google es un fetch FALSO que anota cada llamada (método, URL,
// token, cuerpo) y contesta lo que la prueba le pida. El cifrado es el REAL
// (src/lib/crypto/envelope.ts) con una llave de prueba.
//
// Qué se fija: crear, mover, cambiar de barbero y cancelar mandan a Google
// exactamente lo que deben; el token vencido se renueva y se guarda cifrado;
// un refresh token muerto deja la cuenta en «vuelve a conectar» sin tumbar
// nada; desconectar revoca y deja de mandar; sin credenciales no se consulta
// ni la base; y los permisos/puerta de quién puede conectar.
import "./_sin-server-only";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

process.env.DATA_ENCRYPTION_KEY = "cd".repeat(32);

import { decryptField, encryptField } from "@/lib/crypto/envelope";
import {
  BARBER_GOOGLE_CALLBACK_PATH,
  BARBER_GOOGLE_SCOPE_EVENTS,
  configGoogleBarber,
  cuerpoEvento,
  desempacarIda,
  empacarIda,
  faltaParaGoogle,
  idEventoBarber,
  mismoState,
  pasosParaCita,
  permisoConcedido,
  retoPkce,
  urlDeAutorizacion,
  type ConfigGoogleBarber,
  type EventoGuardado,
} from "@/lib/barber/google-calendar-core";
import {
  ERROR_RECONECTAR,
  canjearCodigo,
  desconectarGoogle,
  estadoGoogleBarber,
  guardarConexionGoogle,
  sincronizarCitaGoogle,
  sincronizarCitaGoogleEnSegundoPlano,
  subirCitasFuturas,
  type CitaConTienda,
  type DepsGoogle,
  type FilaCuentaGoogle,
  type PuertosGoogle,
} from "@/lib/barber/google-calendar";
import { hasBarberPermission } from "@/lib/barber/permissions";
import { puertaGoogle } from "@/app/api/barber/google/_gate";

/* ═══════════════ Dobles ═══════════════ */

const CFG: ConfigGoogleBarber = {
  clientId: "cliente-barber.apps.googleusercontent.com",
  clientSecret: "secreto-barber",
  redirectUri: "https://app.dalecontrol.test/api/barber/google/callback",
};

const SHOP = "shop_1";
const OTRA = "shop_2";
const AHORA = new Date("2026-11-20T15:00:00.000Z");

interface Llamada {
  method: string;
  url: string;
  token: string | null;
  body: Record<string, unknown> | null;
  form: Record<string, string> | null;
}

type Respuesta = { status: number; json?: unknown };

/** Google falso: anota todo; `responder` decide (por defecto 200 con el id que se mandó). */
function googleFalso(responder?: (l: Llamada) => Respuesta | undefined) {
  const llamadas: Llamada[] = [];
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const auth = headers.Authorization ?? null;
    const raw = typeof init?.body === "string" ? init.body : null;
    const esForm = headers["Content-Type"] === "application/x-www-form-urlencoded";
    const l: Llamada = {
      method: init?.method ?? "GET",
      url,
      token: auth ? auth.replace(/^Bearer /, "") : null,
      body: raw && !esForm ? (JSON.parse(raw) as Record<string, unknown>) : null,
      form: raw && esForm ? Object.fromEntries(new URLSearchParams(raw)) : null,
    };
    llamadas.push(l);
    const r = responder?.(l) ?? { status: l.method === "DELETE" ? 204 : 200, json: { id: l.body?.id ?? "x" } };
    return new Response(r.status === 204 ? null : JSON.stringify(r.json ?? {}), {
      status: r.status,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { fetch, llamadas };
}

function cuenta(barberId: string, over: Partial<FilaCuentaGoogle> = {}): FilaCuentaGoogle {
  return {
    barber_id: barberId,
    barbershop_id: SHOP,
    google_email: `${barberId}@gmail.test`,
    access_token: encryptField(`access-${barberId}`),
    refresh_token: encryptField(`refresh-${barberId}`),
    token_expires_at: new Date(AHORA.getTime() + 30 * 60_000),
    connected_at: new Date("2026-11-01T00:00:00Z"),
    last_error: null,
    last_error_at: null,
    last_sync_at: null,
    ...over,
  };
}

function cita(over: Partial<CitaConTienda["cita"]> = {}): CitaConTienda {
  return {
    cita: {
      id: "appt_1",
      barbershopId: SHOP,
      barberId: "barb_A",
      status: "PENDING",
      startAt: new Date("2026-11-21T17:00:00.000Z"),
      endAt: new Date("2026-11-21T17:45:00.000Z"),
      clientName: "Juan Pérez",
      services: ["Corte", "Barba"],
      ...over,
    },
    tienda: { name: "Barbería QA Google", timezone: "America/Mexico_City", address: "Calle 1" },
    idioma: "es",
  };
}

/** Base en memoria. `citas` por id; cada cita es de UNA barbería (SHOP salvo que diga otra). */
function baseFalsa(init: { cuentas?: FilaCuentaGoogle[]; citas?: CitaConTienda[]; eventos?: Record<string, EventoGuardado> } = {}) {
  const cuentas = new Map((init.cuentas ?? []).map((c) => [c.barber_id, { ...c }]));
  const citas = new Map((init.citas ?? []).map((c) => [c.cita.id, c]));
  const eventos = new Map<string, EventoGuardado & { shop: string }>(
    Object.entries(init.eventos ?? {}).map(([id, e]) => [id, { ...e, shop: citas.get(id)?.cita.barbershopId ?? SHOP }]),
  );
  let consultas = 0;
  const puertos: PuertosGoogle = {
    async leerCuenta(id) { consultas++; return cuentas.get(id) ? { ...cuentas.get(id)! } : null; },
    async guardarConexion(c, ahora) {
      consultas++;
      cuentas.set(c.barberId, {
        barber_id: c.barberId, barbershop_id: c.barbershopId, google_email: c.email,
        access_token: c.accessToken, refresh_token: c.refreshToken, token_expires_at: c.expiresAt,
        connected_at: ahora, last_error: null, last_error_at: null, last_sync_at: null,
      });
    },
    async desconectar(id) {
      consultas++;
      const c = cuentas.get(id);
      if (!c?.refresh_token) return false;
      cuentas.set(id, { ...c, access_token: null, refresh_token: null, token_expires_at: null });
      return true;
    },
    async guardarAccessToken(id, refreshLeido, access, expiresAt) {
      consultas++;
      const c = cuentas.get(id);
      if (!c || c.refresh_token !== refreshLeido) return false;
      cuentas.set(id, { ...c, access_token: access, token_expires_at: expiresAt });
      return true;
    },
    async marcarError(id, error, ahora) {
      consultas++;
      const c = cuentas.get(id);
      if (c) cuentas.set(id, { ...c, last_error: error, last_error_at: error ? ahora : null, last_sync_at: error ? c.last_sync_at : ahora });
    },
    async leerCita(shop, id) {
      consultas++;
      const c = citas.get(id);
      return c && c.cita.barbershopId === shop ? c : null; // tenant
    },
    async leerEvento(shop, id) {
      consultas++;
      const e = eventos.get(id);
      return e && e.shop === shop ? { barberId: e.barberId, googleEventId: e.googleEventId, calendarId: e.calendarId } : null;
    },
    async guardarEvento(shop, id, ev) { consultas++; eventos.set(id, { ...ev, shop }); },
    async quitarEvento(shop, id) { consultas++; if (eventos.get(id)?.shop === shop) eventos.delete(id); },
    async quitarEventosDelBarbero(barberId) {
      consultas++;
      for (const [k, v] of eventos) if (v.barberId === barberId) eventos.delete(k);
    },
    async citasFuturas(shop, barberId, desde) {
      consultas++;
      return [...citas.values()]
        .filter((c) => c.cita.barbershopId === shop && c.cita.barberId === barberId && c.cita.startAt >= desde && c.cita.status !== "CANCELLED")
        .map((c) => c.cita.id);
    },
  };
  return { puertos, cuentas, citas, eventos, consultas: () => consultas };
}

function deps(base: ReturnType<typeof baseFalsa>, g: ReturnType<typeof googleFalso>, over: Partial<DepsGoogle> = {}): Partial<DepsGoogle> {
  return { puertos: base.puertos, fetch: g.fetch, ahora: () => AHORA, config: () => CFG, timeoutMs: 1000, ...over };
}

const EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

/* ═══════════════ Lo puro ═══════════════ */

test("variables: solo las BARBER_GOOGLE_*; las del dental no cuentan", () => {
  const llave = "ab".repeat(32);
  const dental = { GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "y", GOOGLE_REDIRECT_URI: "z", DATA_ENCRYPTION_KEY: llave, NEXT_PUBLIC_APP_URL: "https://a.test" };
  assert.equal(configGoogleBarber(dental), null);
  assert.deepEqual(faltaParaGoogle(dental), ["BARBER_GOOGLE_CLIENT_ID", "BARBER_GOOGLE_CLIENT_SECRET"]);

  const barber = { BARBER_GOOGLE_CLIENT_ID: "id", BARBER_GOOGLE_CLIENT_SECRET: "sec", DATA_ENCRYPTION_KEY: llave, NEXT_PUBLIC_APP_URL: "https://a.test/" };
  assert.deepEqual(configGoogleBarber(barber), { clientId: "id", clientSecret: "sec", redirectUri: `https://a.test${BARBER_GOOGLE_CALLBACK_PATH}` });
  // La redirect URI fija gana (tiene que ser IDÉNTICA a la de Google Cloud).
  assert.equal(configGoogleBarber({ ...barber, BARBER_GOOGLE_REDIRECT_URI: "https://otra.test/cb" })?.redirectUri, "https://otra.test/cb");
  // Sin llave de cifrado no hay Google: los tokens no se guardan en claro.
  assert.deepEqual(faltaParaGoogle({ ...barber, DATA_ENCRYPTION_KEY: "" }), ["DATA_ENCRYPTION_KEY"]);
});

test("URL de autorización: calendar.events, offline + consent, PKCE S256", () => {
  const u = new URL(urlDeAutorizacion(CFG, "estado-1", "verifier-1"));
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(u.searchParams.get("scope"), `openid email ${BARBER_GOOGLE_SCOPE_EVENTS}`);
  assert.equal(u.searchParams.get("access_type"), "offline");
  assert.equal(u.searchParams.get("prompt"), "consent");
  assert.equal(u.searchParams.get("redirect_uri"), CFG.redirectUri);
  assert.equal(u.searchParams.get("state"), "estado-1");
  assert.equal(u.searchParams.get("code_challenge"), retoPkce("verifier-1"));
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.ok(!u.searchParams.get("scope")!.includes("calendar.readonly"));
});

test("cookie del ida y vuelta: va y vuelve; rota o incompleta = nada; state en tiempo constante", () => {
  const ida = { state: "s", verifier: "v", barbershopId: SHOP, barberUserId: "u1", barberId: "barb_A" };
  assert.deepEqual(desempacarIda(empacarIda(ida)), ida);
  assert.equal(desempacarIda("no-es-base64-json"), null);
  assert.equal(desempacarIda(Buffer.from(JSON.stringify({ ...ida, barberId: "" })).toString("base64url")), null);
  assert.ok(mismoState("abc", "abc"));
  assert.ok(!mismoState("abc", "abd"));
  assert.ok(!mismoState("abc", null));
  assert.ok(permisoConcedido(`openid ${BARBER_GOOGLE_SCOPE_EVENTS} email`));
  assert.ok(!permisoConcedido("openid email"));
});

test("cuerpo del evento: nombre + servicios, sin teléfono ni precio; PENDING dice «por confirmar»", () => {
  const c = cita();
  const b = cuerpoEvento(c.cita, c.tienda, "es") as Record<string, any>;
  assert.equal(b.summary, "Juan Pérez · Corte, Barba (por confirmar)");
  assert.deepEqual(b.start, { dateTime: "2026-11-21T17:00:00.000Z", timeZone: "America/Mexico_City" });
  assert.deepEqual(b.end, { dateTime: "2026-11-21T17:45:00.000Z", timeZone: "America/Mexico_City" });
  assert.equal(b.status, "confirmed");
  assert.equal(b.attendees, undefined, "sin invitados: Google no le escribe a nadie");
  assert.deepEqual(b.extendedProperties.private, { dalecontrolBarbershopId: SHOP, dalecontrolAppointmentId: "appt_1" });
  const conf = cuerpoEvento({ ...c.cita, status: "CONFIRMED" }, c.tienda, "en") as Record<string, any>;
  assert.equal(conf.summary, "Juan Pérez · Corte, Barba");
  assert.match(conf.description, /^Client: Juan Pérez/);
});

test("id del evento: determinista, base32hex, distinto por barbero", () => {
  const a = idEventoBarber("barb_A", "appt_1");
  assert.equal(a, idEventoBarber("barb_A", "appt_1"));
  assert.notEqual(a, idEventoBarber("barb_B", "appt_1"));
  assert.match(a, /^[a-v0-9]{5,1024}$/);
});

test("pasos: crear, actualizar, cambio de barbero, cancelar, barbero sin Google", () => {
  const todos = () => true;
  const g: EventoGuardado = { barberId: "barb_A", googleEventId: "ev1", calendarId: "primary" };
  const c = { id: "appt_1", status: "CONFIRMED", barberId: "barb_A" };
  assert.deepEqual(pasosParaCita(c, null, todos).map((p) => p.tipo), ["crear"]);
  assert.deepEqual(pasosParaCita(c, g, todos).map((p) => p.tipo), ["actualizar"]);
  assert.deepEqual(pasosParaCita({ ...c, barberId: "barb_B" }, g, todos).map((p) => `${p.tipo}:${p.barberId}`), ["borrar:barb_A", "crear:barb_B"]);
  assert.deepEqual(pasosParaCita({ ...c, status: "CANCELLED" }, g, todos).map((p) => p.tipo), ["borrar"]);
  assert.deepEqual(pasosParaCita({ ...c, barberId: null }, g, todos).map((p) => p.tipo), ["borrar"]);
  assert.deepEqual(pasosParaCita(null, g, todos).map((p) => p.tipo), ["borrar"]);
  assert.deepEqual(pasosParaCita(c, null, () => false), []);
  // NO_SHOW y DONE se quedan en el calendario (ya pasaron).
  assert.deepEqual(pasosParaCita({ ...c, status: "NO_SHOW" }, g, todos).map((p) => p.tipo), ["actualizar"]);
});

/* ═══════════════ Crear, mover, cancelar ═══════════════ */

test("sin credenciales: ni una consulta a la base ni a Google", async () => {
  const base = baseFalsa({ cuentas: [cuenta("barb_A")], citas: [cita()] });
  const g = googleFalso();
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g, { config: () => null }));
  assert.deepEqual(r, { estado: "omitido", motivo: "plataforma" });
  await sincronizarCitaGoogleEnSegundoPlano(SHOP, ["appt_1"], { deps: deps(base, g, { config: () => null }) });
  assert.equal(base.consultas(), 0);
  assert.equal(g.llamadas.length, 0);
});

test("crear: POST al calendario principal del barbero, con su token, id propio y sin avisos", async () => {
  const base = baseFalsa({ cuentas: [cuenta("barb_A")], citas: [cita()] });
  const g = googleFalso();
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.deepEqual(r, { estado: "ok", pasos: ["crear"] });
  assert.equal(g.llamadas.length, 1);
  const l = g.llamadas[0];
  assert.equal(l.method, "POST");
  assert.equal(l.url, `${EVENTS}?sendUpdates=none`);
  assert.equal(l.token, "access-barb_A");
  assert.equal(l.body!.id, idEventoBarber("barb_A", "appt_1"));
  assert.equal(l.body!.summary, "Juan Pérez · Corte, Barba (por confirmar)");
  assert.deepEqual(l.body!.reminders, { useDefault: true });
  assert.deepEqual(base.eventos.get("appt_1"), { barberId: "barb_A", googleEventId: idEventoBarber("barb_A", "appt_1"), calendarId: "primary", shop: SHOP });
});

test("crear dos veces (reintento): Google dice 409 → se pone al día con PATCH, sin duplicar", async () => {
  const base = baseFalsa({ cuentas: [cuenta("barb_A")], citas: [cita()] });
  const g = googleFalso((l) => (l.method === "POST" ? { status: 409, json: { error: { errors: [{ reason: "duplicate" }] } } } : undefined));
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.equal(r.estado, "ok");
  assert.deepEqual(g.llamadas.map((l) => l.method), ["POST", "PATCH"]);
  assert.ok(g.llamadas[1].url.startsWith(`${EVENTS}/${idEventoBarber("barb_A", "appt_1")}?`));
});

test("mover: PATCH del mismo evento con la hora nueva (nada de POST)", async () => {
  const ev = idEventoBarber("barb_A", "appt_1");
  const movida = cita({ status: "CONFIRMED", startAt: new Date("2026-11-22T19:00:00Z"), endAt: new Date("2026-11-22T19:30:00Z") });
  const base = baseFalsa({ cuentas: [cuenta("barb_A")], citas: [movida], eventos: { appt_1: { barberId: "barb_A", googleEventId: ev, calendarId: "primary" } } });
  const g = googleFalso();
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.deepEqual(r, { estado: "ok", pasos: ["actualizar"] });
  assert.equal(g.llamadas.length, 1);
  const l = g.llamadas[0];
  assert.equal(l.method, "PATCH");
  assert.equal(l.url, `${EVENTS}/${ev}?sendUpdates=none`);
  assert.deepEqual(l.body!.start, { dateTime: "2026-11-22T19:00:00.000Z", timeZone: "America/Mexico_City" });
  assert.deepEqual(l.body!.end, { dateTime: "2026-11-22T19:30:00.000Z", timeZone: "America/Mexico_City" });
  assert.equal(l.body!.summary, "Juan Pérez · Corte, Barba");
  assert.equal(l.body!.id, undefined);
});

test("mover a otro barbero: se borra del Google del primero (su token) y se crea en el del segundo (el suyo)", async () => {
  const evA = idEventoBarber("barb_A", "appt_1");
  const base = baseFalsa({
    cuentas: [cuenta("barb_A"), cuenta("barb_B")],
    citas: [cita({ barberId: "barb_B" })],
    eventos: { appt_1: { barberId: "barb_A", googleEventId: evA, calendarId: "primary" } },
  });
  const g = googleFalso();
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.deepEqual(r, { estado: "ok", pasos: ["borrar", "crear"] });
  assert.deepEqual(g.llamadas.map((l) => `${l.method} ${l.token}`), ["DELETE access-barb_A", "POST access-barb_B"]);
  assert.equal(g.llamadas[0].url, `${EVENTS}/${evA}?sendUpdates=none`);
  assert.equal(g.llamadas[1].body!.id, idEventoBarber("barb_B", "appt_1"));
  assert.equal(base.eventos.get("appt_1")!.barberId, "barb_B");
});

test("pasa a un barbero SIN Google: se borra del primero y no se crea nada", async () => {
  const base = baseFalsa({
    cuentas: [cuenta("barb_A")],
    citas: [cita({ barberId: "barb_C" })],
    eventos: { appt_1: { barberId: "barb_A", googleEventId: "evA", calendarId: "primary" } },
  });
  const g = googleFalso();
  await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.deepEqual(g.llamadas.map((l) => l.method), ["DELETE"]);
  assert.equal(base.eventos.has("appt_1"), false);
});

test("cancelar: DELETE del evento y se olvida el vínculo; si Google ya no lo tenía (404), igual queda bien", async () => {
  for (const status of [204, 404, 410]) {
    const base = baseFalsa({
      cuentas: [cuenta("barb_A")],
      citas: [cita({ status: "CANCELLED" })],
      eventos: { appt_1: { barberId: "barb_A", googleEventId: "evA", calendarId: "primary" } },
    });
    const g = googleFalso((l) => (l.method === "DELETE" ? { status } : undefined));
    const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
    assert.deepEqual(r, { estado: "ok", pasos: ["borrar"] }, `DELETE ${status}`);
    assert.equal(g.llamadas.length, 1);
    assert.equal(g.llamadas[0].url, `${EVENTS}/evA?sendUpdates=none`);
    assert.equal(base.eventos.has("appt_1"), false);
  }
});

test("cancelada que nunca llegó a Google: no se llama a Google", async () => {
  const base = baseFalsa({ cuentas: [cuenta("barb_A")], citas: [cita({ status: "CANCELLED" })] });
  const g = googleFalso();
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.deepEqual(r, { estado: "omitido", motivo: "sin_cambios" });
  assert.equal(g.llamadas.length, 0);
});

test("tenant: con el id de una cita de OTRA barbería no se manda nada", async () => {
  const base = baseFalsa({ cuentas: [cuenta("barb_A")], citas: [cita({ barbershopId: OTRA })] });
  const g = googleFalso();
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.equal(r.estado, "omitido");
  assert.equal(g.llamadas.length, 0);
  assert.equal(base.eventos.size, 0);
});

test("sin el SQL pegado: se calla («sin tabla») y no toca Google", async () => {
  const base = baseFalsa({ cuentas: [cuenta("barb_A")], citas: [cita()] });
  base.puertos.leerEvento = async () => {
    throw Object.assign(new Error('relation "barber_google_calendar_events" does not exist'), { code: "P2010", meta: { code: "42P01" } });
  };
  const g = googleFalso();
  assert.deepEqual(await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g)), { estado: "omitido", motivo: "sin_tabla" });
  assert.equal(g.llamadas.length, 0);
});

test("Google caído (500): no lanza, deja el error para la tarjeta y no guarda vínculo", async () => {
  const base = baseFalsa({ cuentas: [cuenta("barb_A")], citas: [cita()] });
  const g = googleFalso(() => ({ status: 500, json: { error: { status: "INTERNAL" } } }));
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.deepEqual(r, { estado: "fallo", motivo: "google" });
  assert.match(base.cuentas.get("barb_A")!.last_error ?? "", /500/);
  assert.equal(base.eventos.has("appt_1"), false);
  const estado = await estadoGoogleBarber("barb_A", deps(base, g));
  assert.equal(estado.connected, true);
  assert.equal(estado.needsReconnect, false);
  assert.ok(estado.lastError);
});

/* ═══════════════ Tokens ═══════════════ */

test("token vencido: se renueva con el refresh token, se usa el nuevo y se guarda CIFRADO", async () => {
  const base = baseFalsa({
    cuentas: [cuenta("barb_A", { token_expires_at: new Date(AHORA.getTime() - 1000) })],
    citas: [cita()],
  });
  const g = googleFalso((l) =>
    l.url === "https://oauth2.googleapis.com/token" ? { status: 200, json: { access_token: "access-nuevo", expires_in: 3599 } } : undefined,
  );
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.equal(r.estado, "ok");
  assert.deepEqual(g.llamadas.map((l) => l.method + " " + new URL(l.url).host), ["POST oauth2.googleapis.com", "POST www.googleapis.com"]);
  assert.deepEqual(g.llamadas[0].form, {
    client_id: CFG.clientId,
    client_secret: CFG.clientSecret,
    refresh_token: "refresh-barb_A",
    grant_type: "refresh_token",
  });
  assert.equal(g.llamadas[1].token, "access-nuevo");
  const guardado = base.cuentas.get("barb_A")!;
  assert.ok(guardado.access_token!.startsWith("v1:"), "cifrado, nunca en claro");
  assert.equal(decryptField(guardado.access_token), "access-nuevo");
  assert.equal(guardado.token_expires_at!.getTime(), AHORA.getTime() + 3599_000);
});

test("Google contesta 401 con un token «vigente»: renueva UNA vez y reintenta", async () => {
  const base = baseFalsa({ cuentas: [cuenta("barb_A")], citas: [cita()] });
  let primera = true;
  const g = googleFalso((l) => {
    if (l.url.startsWith("https://oauth2.googleapis.com/token")) return { status: 200, json: { access_token: "access-2", expires_in: 3600 } };
    if (primera) { primera = false; return { status: 401, json: { error: { status: "UNAUTHENTICATED" } } }; }
    return undefined;
  });
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.equal(r.estado, "ok");
  assert.deepEqual(g.llamadas.map((l) => l.token), ["access-barb_A", null, "access-2"]);
});

test("refresh token revocado (invalid_grant): «vuelve a conectar», sin tocar el calendario ni lanzar", async () => {
  const base = baseFalsa({
    cuentas: [cuenta("barb_A", { token_expires_at: new Date(AHORA.getTime() - 1000) })],
    citas: [cita()],
  });
  const g = googleFalso((l) =>
    l.url.startsWith("https://oauth2.googleapis.com/token") ? { status: 400, json: { error: "invalid_grant", error_description: "Token has been expired or revoked." } } : undefined,
  );
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.deepEqual(r, { estado: "fallo", motivo: "reconectar" });
  assert.equal(g.llamadas.length, 1, "solo el intento de renovar");
  assert.equal(base.cuentas.get("barb_A")!.last_error, ERROR_RECONECTAR);
  const estado = await estadoGoogleBarber("barb_A", deps(base, g));
  assert.equal(estado.connected, false);
  assert.equal(estado.needsReconnect, true);

  // Mientras no reconecte, sus citas no van a Google (ni un intento más).
  g.llamadas.length = 0;
  const r2 = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.equal(r2.estado, "omitido");
  assert.equal(g.llamadas.length, 0);
});

test("credenciales de DaleControl mal puestas (invalid_client 401): NO se culpa al barbero", async () => {
  const base = baseFalsa({
    cuentas: [cuenta("barb_A", { token_expires_at: new Date(AHORA.getTime() - 1000) })],
    citas: [cita()],
  });
  const g = googleFalso((l) =>
    l.url.startsWith("https://oauth2.googleapis.com/token") ? { status: 401, json: { error: "invalid_client" } } : undefined,
  );
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.deepEqual(r, { estado: "fallo", motivo: "google" });
  assert.notEqual(base.cuentas.get("barb_A")!.last_error, ERROR_RECONECTAR);
  assert.equal((await estadoGoogleBarber("barb_A", deps(base, g))).needsReconnect, false);
});

test("cuenta en «reconectar» con una cita cancelada: se olvida el vínculo y SIGUE en «reconectar»", async () => {
  const base = baseFalsa({
    cuentas: [cuenta("barb_A", { last_error: ERROR_RECONECTAR })],
    citas: [cita({ status: "CANCELLED" })],
    eventos: { appt_1: { barberId: "barb_A", googleEventId: "evA", calendarId: "primary" } },
  });
  const g = googleFalso();
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.deepEqual(r, { estado: "ok", pasos: ["borrar"] });
  assert.equal(g.llamadas.length, 0);
  assert.equal(base.eventos.has("appt_1"), false);
  assert.equal(base.cuentas.get("barb_A")!.last_error, ERROR_RECONECTAR);
});

test("token ilegible (cambió DATA_ENCRYPTION_KEY): «vuelve a conectar», nunca un error de página", async () => {
  const base = baseFalsa({ cuentas: [cuenta("barb_A", { refresh_token: "v1:roto.roto.roto" })], citas: [cita()] });
  const g = googleFalso();
  const estado = await estadoGoogleBarber("barb_A", deps(base, g));
  assert.equal(estado.needsReconnect, true);
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.deepEqual(r, { estado: "fallo", motivo: "reconectar" });
  assert.equal(g.llamadas.length, 0);
});

/* ═══════════════ Conectar y desconectar ═══════════════ */

test("conectar: el canje manda code + verifier + redirect URI; se guarda cifrado con el correo del id_token", async () => {
  const base = baseFalsa();
  const idToken = ["h", Buffer.from(JSON.stringify({ email: "barbero@gmail.test" })).toString("base64url"), "f"].join(".");
  const g = googleFalso(() => ({
    status: 200,
    json: { access_token: "acc", refresh_token: "ref", expires_in: 3600, scope: `openid ${BARBER_GOOGLE_SCOPE_EVENTS}`, id_token: idToken },
  }));
  const tokens = await canjearCodigo("code-1", "verifier-1", deps(base, g));
  assert.deepEqual(g.llamadas[0].form, {
    code: "code-1",
    client_id: CFG.clientId,
    client_secret: CFG.clientSecret,
    redirect_uri: CFG.redirectUri,
    grant_type: "authorization_code",
    code_verifier: "verifier-1",
  });
  await guardarConexionGoogle({ barberId: "barb_A", barbershopId: SHOP, barberUserId: "u1", tokens }, deps(base, g));
  const c = base.cuentas.get("barb_A")!;
  assert.equal(c.google_email, "barbero@gmail.test");
  assert.equal(decryptField(c.access_token), "acc");
  assert.equal(decryptField(c.refresh_token), "ref");
  assert.ok(c.refresh_token!.startsWith("v1:"));
  // Sin refresh token (Google no lo dio) no se guarda una conexión que moriría en una hora.
  await assert.rejects(
    guardarConexionGoogle({ barberId: "barb_B", barbershopId: SHOP, barberUserId: "u2", tokens: { ...tokens, refreshToken: null } }, deps(base, g)),
  );
});

test("al conectar se suben sus citas futuras (no las canceladas ni las de otro barbero)", async () => {
  const base = baseFalsa({
    cuentas: [cuenta("barb_A")],
    citas: [
      cita({ id: "a1" }),
      cita({ id: "a2", status: "CANCELLED" }),
      cita({ id: "a3", barberId: "barb_B" }),
      cita({ id: "a4", startAt: new Date("2026-11-01T10:00:00Z"), endAt: new Date("2026-11-01T10:30:00Z") }),
    ],
  });
  const g = googleFalso();
  const r = await subirCitasFuturas(SHOP, "barb_A", deps(base, g));
  assert.deepEqual(r, { subidas: 1, fallos: 0 });
  assert.equal(g.llamadas.length, 1);
  assert.equal(g.llamadas[0].body!.id, idEventoBarber("barb_A", "a1"));
});

test("desconectar: revoca en Google, borra los tokens y desde ahí no se manda nada", async () => {
  const base = baseFalsa({
    cuentas: [cuenta("barb_A")],
    citas: [cita({ status: "CONFIRMED" })],
    eventos: { appt_1: { barberId: "barb_A", googleEventId: "evA", calendarId: "primary" } },
  });
  const g = googleFalso();
  assert.equal(await desconectarGoogle("barb_A", deps(base, g)), true);
  assert.equal(g.llamadas.length, 1);
  assert.equal(g.llamadas[0].url, "https://oauth2.googleapis.com/revoke");
  assert.deepEqual(g.llamadas[0].form, { token: "refresh-barb_A" });
  const c = base.cuentas.get("barb_A")!;
  assert.equal(c.access_token, null);
  assert.equal(c.refresh_token, null);
  assert.equal(base.eventos.size, 0, "se olvidan los vínculos (los eventos se quedan en su Google)");

  g.llamadas.length = 0;
  const r = await sincronizarCitaGoogle(SHOP, "appt_1", deps(base, g));
  assert.equal(r.estado, "omitido");
  assert.equal(g.llamadas.length, 0);
  const estado = await estadoGoogleBarber("barb_A", deps(base, g));
  assert.deepEqual([estado.connected, estado.needsReconnect], [false, false]);
  // Dos veces no truena.
  assert.equal(await desconectarGoogle("barb_A", deps(base, g)), false);
});

test("desconectar con Google caído: el token se borra de aquí igual", async () => {
  const base = baseFalsa({ cuentas: [cuenta("barb_A")] });
  const g = googleFalso(() => { throw new Error("red caída"); });
  assert.equal(await desconectarGoogle("barb_A", deps(base, g)), true);
  assert.equal(base.cuentas.get("barb_A")!.refresh_token, null);
});

/* ═══════════════ Quién puede ═══════════════ */

test("permiso google.own: Barbero, Encargado y Dueño sí; Recepción no", () => {
  for (const [rol, ve] of [["OWNER", true], ["MANAGER", true], ["BARBER", true], ["RECEPTION", false]] as const) {
    assert.equal(hasBarberPermission({ role: rol, permissionsOverride: null }, "google.own"), ve, rol);
  }
});

test("puerta: hace falta ficha de barbero activa; el barbero sale de la sesión; nada en «ver como»", () => {
  const base = {
    barberUserId: "u1",
    barbershopId: "sucursal_operada",
    role: "BARBER",
    user: { permissionsOverride: [] },
    barber: { id: "barb_A", isActive: true, barbershopId: SHOP },
    verComo: null,
  } as unknown as Parameters<typeof puertaGoogle>[0];
  assert.deepEqual(puertaGoogle(base), { ok: true, barberId: "barb_A", barbershopId: SHOP, barberUserId: "u1" });
  assert.deepEqual(puertaGoogle({ ...base, barber: null }), { ok: false, motivo: "sin_barbero" });
  assert.deepEqual(puertaGoogle({ ...base, barber: { ...base.barber!, isActive: false } }), { ok: false, motivo: "sin_barbero" });
  assert.deepEqual(puertaGoogle({ ...base, role: "RECEPTION" }), { ok: false, motivo: "permiso" });
  assert.deepEqual(puertaGoogle({ ...base, verComo: { id: "v", adminEmail: "a@b", expiresAt: "" } }), { ok: false, motivo: "ver_como" });
});

/* ═══════════════ Unión push6: sitios de otras ramas ═══════════════ */

test("unión push6 · grupo: la lista de citas va cada una al Google de SU barbero; cancelar el grupo las borra todas", async () => {
  // Grupo «juntos» de 3: quien reservó con A, un acompañante con B, otro con A.
  const base = baseFalsa({
    cuentas: [cuenta("barb_A"), cuenta("barb_B")],
    citas: [
      cita({ id: "g_0", barberId: "barb_A", clientName: "Ana" }),
      cita({ id: "g_1", barberId: "barb_B", clientName: "Luis" }),
      cita({ id: "g_2", barberId: "barb_A", clientName: "Beto", startAt: new Date("2026-11-21T17:45:00Z"), endAt: new Date("2026-11-21T18:30:00Z") }),
    ],
  });
  const g = googleFalso();
  await sincronizarCitaGoogleEnSegundoPlano(SHOP, ["g_0", "g_1", "g_2"], { deps: deps(base, g), esperarMs: 1000 });
  assert.deepEqual(g.llamadas.map((l) => `${l.method} ${l.token}`), ["POST access-barb_A", "POST access-barb_B", "POST access-barb_A"]);
  assert.deepEqual([...base.eventos.keys()].sort(), ["g_0", "g_1", "g_2"]);

  for (const id of ["g_0", "g_1", "g_2"]) base.citas.get(id)!.cita.status = "CANCELLED";
  const g2 = googleFalso();
  await sincronizarCitaGoogleEnSegundoPlano(SHOP, ["g_0", "g_1", "g_2"], { deps: deps(base, g2), esperarMs: 1000 });
  assert.deepEqual(g2.llamadas.map((l) => `${l.method} ${l.token}`), ["DELETE access-barb_A", "DELETE access-barb_B", "DELETE access-barb_A"]);
  assert.equal(base.eventos.size, 0);
});

test("unión push6 · cada sitio que crea, mueve o cancela citas desde otras ramas avisa a Google con TODOS sus ids", () => {
  const raiz = path.join(__dirname, "..", "..", "..", "..");
  const leer = (p: string) => readFileSync(path.join(raiz, p), "utf8");
  const SYNC = "sincronizarCitaGoogleEnSegundoPlano";
  const casos: Array<[string, RegExp]> = [
    // Reserva pública (también la liga de la lista de espera y el bot, que pasan por aquí) con acompañantes (idea 12).
    ["src/lib/barber/booking.ts", /sincronizarCitaGoogleEnSegundoPlano\(shop\.id, \[created\.id, \.\.\.created\.people\.map\(\(p\) => p\.id\)\]\)/],
    // Aceptar / rechazar la solicitud: el grupo entero.
    ["src/lib/barber/booking.ts", /sincronizarCitaGoogleEnSegundoPlano\(current\.barbershopId, \[current\.id, \.\.\.companions\]\)/],
    // «Mi cuenta»: cancelar arrastra a los acompañantes.
    ["src/lib/barber/client-portal.ts", /acompanantes = await cancelarAcompanantes\([\s\S]*sincronizarCitaGoogleEnSegundoPlano\(args\.barbershopId, \[appointment\.id, \.\.\.acompanantes\]\)/],
    // Reagendar desde «Mi cuenta» y aceptar el cambio (idea 8): moveAppointment.
    ["src/lib/barber/reagendar.ts", /if \(r\.moved\) await sincronizarCitaGoogleEnSegundoPlano\(shop\.id, appt\.id\)/],
    // Citas que se repiten (idea 11): crear y «esta y las siguientes».
    ["src/app/api/barber/appointments/[id]/serie/route.ts", /sincronizarCitaGoogleEnSegundoPlano\(shopId, created\.map\(\(c\) => c\.id\)\)/],
    ["src/app/api/barber/appointments/[id]/serie/route.ts", /sincronizarCitaGoogleEnSegundoPlano\(shopId, cancelled\)/],
    // Cancelar todo el grupo desde la agenda (idea 12).
    ["src/app/api/barber/appointments/[id]/grupo/route.ts", /sincronizarCitaGoogleEnSegundoPlano\(shopId, cancelled\)/],
  ];
  for (const [archivo, patron] of casos) {
    const src = leer(archivo);
    assert.ok(src.includes(`import { ${SYNC} } from "@/lib/barber/google-calendar"`), `${archivo}: falta el import`);
    assert.match(src, patron, archivo);
  }
  // La liga de la lista de espera (idea 7) reserva con createPublicBooking: hereda el aviso de arriba.
  assert.match(leer("src/lib/barber/lista-espera.ts"), /await createPublicBooking\(/);
});
