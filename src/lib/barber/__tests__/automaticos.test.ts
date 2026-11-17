// ═══════════════════════════════════════════════════════════════════════
// Mensajes automáticos (ws6-t4): las reglas puras, sin base.
//
//   npx tsx --test src/lib/barber/__tests__/automaticos.test.ts
//
// Las horas van en America/Mexico_City (UTC-6 todo el año desde 2022): las
// 15:00Z son las 9:00 de México.
// ═══════════════════════════════════════════════════════════════════════
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_MSG_MARK_PREFIX,
  AUTO_TEMPLATE_KIND,
  REBOOK_GRACE_DAYS,
  REBOOK_MAX_OVERDUE_DAYS,
  REBOOK_MIN_VISITS,
  REVIEW_REPEAT_DAYS,
  autoMsgMark,
  pickRebookSends,
  rebookCycleKey,
  rebookDueDay,
  rebookParams,
  rebookSendState,
  rebookSkipReason,
  rebookUrl,
  rebookUrlSuffix,
  renderRebookText,
  visitIntervalDays,
  type RebookCandidate,
  cleanGoogleReviewUrl,
  inQuietHours,
  isAutoMsgRow,
  localDayOf,
  parseAutoMsgMark,
  pickReviewSends,
  readAutoSettings,
  renderReviewText,
  reviewParams,
  reviewSendState,
  reviewSkipReason,
  type ReviewCandidate,
} from "@/lib/barber/automaticos-core";
import {
  BARBER_WA_TEMPLATES,
  barberWaTemplate,
  checkBarberWaTemplate,
  countBarberWaVariables,
} from "@/lib/barber/whatsapp-core";
import { resolveBarberPermissions } from "@/lib/barber/permissions";
import { isStarsCardRow } from "@/lib/barber/tarjeta-cobro-core";

const TZ = "America/Mexico_City";
const H = 60 * 60 * 1000;
const D = 24 * H;

/** Hora de México → instante. */
function mx(iso: string): Date {
  return new Date(`${iso}-06:00`);
}

function cand(over: Partial<ReviewCandidate> = {}): ReviewCandidate {
  return {
    saleId: "venta1",
    clientId: "cli1",
    paidAt: mx("2026-11-17T12:00:00"),
    optedOut: false,
    blocked: false,
    phoneOk: true,
    badDay: false,
    alreadyQueued: false,
    lastAskAt: null,
    ...over,
  };
}

/* ── Marcas ─────────────────────────────────────────────────────────── */

test("marca auto:msg:<tipo>:<llave>, ida y vuelta", () => {
  const m = autoMsgMark("resena", "ckventa123");
  assert.equal(m, "auto:msg:resena:ckventa123");
  assert.ok(m.startsWith(AUTO_MSG_MARK_PREFIX));
  assert.equal(isAutoMsgRow(m), true);
  assert.deepEqual(parseAutoMsgMark(m), { kind: "resena", key: "ckventa123" });
});

test("marcas ajenas o rotas no se confunden con un automático", () => {
  assert.equal(isAutoMsgRow("dc_barber_recordatorio_cita"), false);
  assert.equal(isAutoMsgRow(null), false);
  assert.equal(isAutoMsgRow("auto:tarjeta:abc"), false);
  assert.equal(parseAutoMsgMark("auto:msg:otra:abc"), null);
  assert.equal(parseAutoMsgMark("auto:msg:resena:"), null);
  // Y al revés: la tarjeta de estrellas no lee nuestras filas como suyas.
  assert.equal(isStarsCardRow(autoMsgMark("resena", "x")), false);
});

test("la llave no puede meter «:» y romper el parseo", () => {
  assert.deepEqual(parseAutoMsgMark(autoMsgMark("resena", "a:b")), { kind: "resena", key: "ab" });
});

/* ── Ajustes: todo nace apagado ─────────────────────────────────────── */

test("sin SQL o con la columna vacía: APAGADO", () => {
  for (const raw of [null, undefined, {}, "basura", [], { review: "x" }]) {
    assert.deepEqual(readAutoSettings(raw).review, { enabled: false, url: null }, JSON.stringify(raw));
  }
});

test("no se puede estar encendido sin liga (aunque la columna diga enabled)", () => {
  assert.equal(readAutoSettings({ review: { enabled: true } }).review.enabled, false);
  assert.equal(readAutoSettings({ review: { enabled: true, url: "https://evil.example/x" } }).review.enabled, false);
  const ok = readAutoSettings({ review: { enabled: true, url: "https://g.page/r/abc/review" } });
  assert.deepEqual(ok.review, { enabled: true, url: "https://g.page/r/abc/review" });
});

/* ── La liga de Google ──────────────────────────────────────────────── */

test("ligas de Google válidas (y se normalizan a https)", () => {
  assert.equal(cleanGoogleReviewUrl("https://g.page/r/CbX123/review"), "https://g.page/r/CbX123/review");
  assert.equal(cleanGoogleReviewUrl("g.page/r/CbX123/review"), "https://g.page/r/CbX123/review");
  assert.equal(cleanGoogleReviewUrl("http://maps.app.goo.gl/abc"), "https://maps.app.goo.gl/abc");
  assert.ok(cleanGoogleReviewUrl("https://search.google.com/local/writereview?placeid=ChIJ123"));
  assert.ok(cleanGoogleReviewUrl("https://www.google.com.mx/maps/place/x"));
  assert.ok(cleanGoogleReviewUrl("https://www.google.com/maps/place/x"));
  assert.ok(cleanGoogleReviewUrl("  https://g.page/r/abc/review  "));
});

test("cualquier otra liga se rechaza (sale del número de la barbería a todos sus clientes)", () => {
  for (const bad of [
    "",
    "   ",
    "https://evil.example/review",
    "https://google.com.evil.example/x",
    "https://notgoogle.com/x",
    "https://g.page.evil.example/x",
    "javascript:alert(1)",
    "ftp://g.page/x",
    "https://user:pass@g.page/x",
    "https://g.page:8443/x",
    "https://g.page/r/a b",
    `https://g.page/${"x".repeat(600)}`,
    42,
    null,
  ]) {
    assert.equal(cleanGoogleReviewUrl(bad), null, String(bad));
  }
});

/* ── Horas de México ────────────────────────────────────────────────── */

test("horas de silencio: de 21:00 a 9:00 de MÉXICO, no del servidor", () => {
  assert.equal(inQuietHours(mx("2026-11-17T08:59:00"), TZ), true);
  assert.equal(inQuietHours(mx("2026-11-17T09:00:00"), TZ), false);
  assert.equal(inQuietHours(mx("2026-11-17T20:59:00"), TZ), false);
  assert.equal(inQuietHours(mx("2026-11-17T21:00:00"), TZ), true);
  // 02:30Z del 18 = 20:30 del 17 en México: todavía se puede.
  assert.equal(inQuietHours(new Date("2026-11-18T02:30:00Z"), TZ), false);
  // Tijuana va dos horas atrás: a esa misma hora allá son las 18:30.
  assert.equal(inQuietHours(new Date("2026-11-18T03:30:00Z"), "America/Tijuana"), false);
  assert.equal(inQuietHours(new Date("2026-11-18T03:30:00Z"), TZ), true);
});

test("el día local es el de la barbería (las 23:30 de México ya son mañana en UTC)", () => {
  assert.equal(localDayOf(mx("2026-11-17T23:30:00"), TZ), "2026-11-17");
  assert.equal(new Date(mx("2026-11-17T23:30:00")).toISOString().slice(0, 10), "2026-11-18");
});

/* ── 4 · Reseña: 2 h después, 1 cada 90 días, nunca tras un «no llegó» ── */

test("antes de las 2 h del cobro no sale; a las 2 h sí", () => {
  const c = cand();
  assert.equal(reviewSkipReason(c, mx("2026-11-17T13:59:00"), TZ), "tooSoon");
  assert.equal(reviewSkipReason(c, mx("2026-11-17T14:00:00"), TZ), null);
});

test("pasadas 24 h del cobro ya no sale (el cron estuvo caído, sin cupo…)", () => {
  const c = cand();
  assert.equal(reviewSkipReason(c, new Date(c.paidAt.getTime() + 24 * H + 60_000), TZ), "tooLate");
});

test("cobro a las 20:30: a las 22:30 es de noche → espera a las 9:00 (sigue en las 24 h)", () => {
  const c = cand({ paidAt: mx("2026-11-17T20:30:00") });
  assert.equal(reviewSkipReason(c, mx("2026-11-17T22:30:00"), TZ), "quietHours");
  assert.equal(reviewSkipReason(c, mx("2026-11-18T08:55:00"), TZ), "quietHours");
  assert.equal(reviewSkipReason(c, mx("2026-11-18T09:00:00"), TZ), null);
});

test("máximo 1 pedido por cliente cada 90 días", () => {
  const now = mx("2026-11-17T15:00:00");
  const hace89 = new Date(now.getTime() - 89 * D);
  const hace91 = new Date(now.getTime() - 91 * D);
  assert.equal(REVIEW_REPEAT_DAYS, 90);
  assert.equal(reviewSkipReason(cand({ lastAskAt: hace89 }), now, TZ), "recentAsk");
  assert.equal(reviewSkipReason(cand({ lastAskAt: hace91 }), now, TZ), null);
});

test("nunca a quien ese día tuvo «no llegó» o cancelación, ni a dados de baja o bloqueados", () => {
  const now = mx("2026-11-17T15:00:00");
  assert.equal(reviewSkipReason(cand({ badDay: true }), now, TZ), "badDay");
  assert.equal(reviewSkipReason(cand({ optedOut: true }), now, TZ), "optOut");
  assert.equal(reviewSkipReason(cand({ blocked: true }), now, TZ), "blocked");
  assert.equal(reviewSkipReason(cand({ phoneOk: false }), now, TZ), "noPhone");
  assert.equal(reviewSkipReason(cand({ alreadyQueued: true }), now, TZ), "alreadyQueued");
});

test("dos cortes el mismo día = UN pedido; y nunca más que el cupo del plan", () => {
  const now = mx("2026-11-17T16:00:00");
  const list = [
    cand({ saleId: "v1", clientId: "a", paidAt: mx("2026-11-17T12:00:00") }),
    cand({ saleId: "v2", clientId: "a", paidAt: mx("2026-11-17T13:00:00") }),
    cand({ saleId: "v3", clientId: "b", paidAt: mx("2026-11-17T12:30:00") }),
    cand({ saleId: "v4", clientId: "c", paidAt: mx("2026-11-17T13:30:00"), optedOut: true }),
    cand({ saleId: "v5", clientId: "d", paidAt: mx("2026-11-17T11:00:00") }),
  ];
  assert.deepEqual(
    pickReviewSends(list, now, TZ, 10).map((c) => c.saleId),
    ["v5", "v1", "v3"],
  );
  // Cupo para 2: los más viejos primero, nadie repetido.
  assert.deepEqual(pickReviewSends(list, now, TZ, 2).map((c) => c.saleId), ["v5", "v1"]);
  // Sin cupo no se encola nada (y nadie pierde su turno).
  assert.deepEqual(pickReviewSends(list, now, TZ, 0), []);
});

test("el texto dice lo mismo que la plantilla y lleva la liga", () => {
  const params = reviewParams({ firstName: "Luis", shopName: "El Corte", url: "https://g.page/r/x/review" });
  const tpl = barberWaTemplate("autoReview");
  const fromTemplate = tpl.body.replace(/\{\{(\d+)\}\}/g, (_m, n) => params[Number(n) - 1]);
  assert.equal(renderReviewText(params), fromTemplate);
  assert.match(renderReviewText(params), /https:\/\/g\.page\/r\/x\/review/);
  // Sin nombre no se manda «Hola ,».
  assert.equal(reviewParams({ firstName: "", shopName: "X", url: "u" })[0], "👋");
});

test("al mandar se vuelve a mirar: apagado, baja, ticket cancelado, caducado, de noche", () => {
  const base = {
    enabled: true,
    url: "https://g.page/r/x/review",
    optedOut: false,
    blocked: false,
    saleCancelled: false,
    queuedAt: mx("2026-11-17T14:00:00"),
    now: mx("2026-11-17T14:05:00"),
    timezone: TZ,
  };
  assert.deepEqual(reviewSendState(base), { state: "send" });
  assert.equal(reviewSendState({ ...base, enabled: false }).state, "stale");
  assert.equal(reviewSendState({ ...base, url: null }).state, "stale");
  assert.equal(reviewSendState({ ...base, optedOut: true }).state, "stale");
  assert.equal(reviewSendState({ ...base, blocked: true }).state, "stale");
  assert.equal(reviewSendState({ ...base, saleCancelled: true }).state, "stale");
  assert.equal(reviewSendState({ ...base, now: mx("2026-11-18T13:00:00") }).state, "stale");
  // De noche se queda en cola (no se reclama ni se gasta cupo).
  assert.deepEqual(reviewSendState({ ...base, queuedAt: mx("2026-11-17T20:50:00"), now: mx("2026-11-17T21:10:00") }), {
    state: "hold",
  });
});

/* ── 5 · «Ya te toca» ───────────────────────────────────────────────── */

function reb(over: Partial<RebookCandidate> = {}): RebookCandidate {
  return {
    clientId: "cli1",
    // Cada 21 días: 1 sep, 22 sep, 13 oct → le toca el 13 oct + 21 + 7 = 10 nov.
    visitDays: ["2026-09-01", "2026-09-22", "2026-10-13"],
    hasFuture: false,
    optedOut: false,
    blocked: false,
    phoneOk: true,
    alreadySent: false,
    ...over,
  };
}

test("su intervalo es el promedio entre visitas (días distintos, hasta las últimas 8)", () => {
  assert.equal(visitIntervalDays(["2026-09-01", "2026-09-22", "2026-10-13"]), 21);
  // Desordenadas y con un día repetido (la cita y su ticket): mismo resultado.
  assert.equal(visitIntervalDays(["2026-10-13", "2026-09-01", "2026-10-13", "2026-09-22"]), 21);
  // Menos de 3 visitas: no se conoce su ritmo.
  assert.equal(visitIntervalDays(["2026-09-01", "2026-09-22"]), null);
  assert.equal(REBOOK_MIN_VISITS, 3);
  // Lo de hace años no cuenta: solo las últimas 8.
  const viejas = ["2020-01-01", "2020-06-01"];
  const recientes = Array.from({ length: 8 }, (_, i) => `2026-0${1 + Math.floor(i / 2)}-${i % 2 ? "20" : "05"}`);
  assert.equal(visitIntervalDays([...viejas, ...recientes]), visitIntervalDays(recientes));
  // Dos cortes en tres días no hacen un ritmo de 1 día: mínimo 7.
  assert.equal(visitIntervalDays(["2026-11-01", "2026-11-02", "2026-11-03"]), 7);
});

test("le toca desde última visita + intervalo + 7 días (hora de México)", () => {
  assert.equal(REBOOK_GRACE_DAYS, 7);
  assert.equal(rebookDueDay(reb().visitDays), "2026-11-10");
  // El 9 de nov todavía no; el 10 (a las 9:00 de México) sí.
  assert.equal(rebookSkipReason(reb(), mx("2026-11-09T12:00:00"), TZ), "notYet");
  assert.equal(rebookSkipReason(reb(), mx("2026-11-10T09:00:00"), TZ), null);
  // A las 23:30 del 9 en México ya es 10 en UTC: no por eso le toca.
  assert.equal(rebookSkipReason(reb(), mx("2026-11-09T23:30:00"), TZ), "notYet");
});

test("nunca si ya tiene cita; uno por ciclo; bajas y bloqueados fuera", () => {
  const now = mx("2026-11-12T11:00:00");
  assert.equal(rebookSkipReason(reb({ hasFuture: true }), now, TZ), "hasFuture");
  assert.equal(rebookSkipReason(reb({ alreadySent: true }), now, TZ), "alreadySent");
  assert.equal(rebookSkipReason(reb({ optedOut: true }), now, TZ), "optOut");
  assert.equal(rebookSkipReason(reb({ blocked: true }), now, TZ), "blocked");
  assert.equal(rebookSkipReason(reb({ phoneOk: false }), now, TZ), "noPhone");
  assert.equal(rebookSkipReason(reb({ visitDays: ["2026-10-13"] }), now, TZ), "fewVisits");
  // De noche espera.
  assert.equal(rebookSkipReason(reb(), mx("2026-11-12T22:00:00"), TZ), "quietHours");
});

test("el ciclo es la última visita: si vuelve, empieza otro (otra llave)", () => {
  assert.equal(rebookCycleKey("cli1", "2026-10-13"), "cli1_2026-10-13");
  assert.notEqual(rebookCycleKey("cli1", "2026-10-13"), rebookCycleKey("cli1", "2026-11-20"));
  // Y la marca entera se parsea con un id que trae «_» (siembras).
  const m = autoMsgMark("yatetoca", rebookCycleKey("seed_cli_9", "2026-10-13"));
  assert.deepEqual(parseAutoMsgMark(m), { kind: "yatetoca", key: "seed_cli_9_2026-10-13" });
});

test("más de 30 días tarde ya no (encenderlo no le escribe de golpe a todos los que se fueron)", () => {
  assert.equal(REBOOK_MAX_OVERDUE_DAYS, 30);
  assert.equal(rebookSkipReason(reb(), mx("2026-12-10T12:00:00"), TZ), null);
  assert.equal(rebookSkipReason(reb(), mx("2026-12-11T12:00:00"), TZ), "tooOld");
});

test("se encola como mucho el cupo, primero los de menos retraso, sin repetir cliente", () => {
  const now = mx("2026-11-20T12:00:00");
  const a = reb({ clientId: "a" }); // le tocó el 10 nov
  const b = reb({ clientId: "b", visitDays: ["2026-09-10", "2026-10-01", "2026-10-22"] }); // 19 nov
  const c = reb({ clientId: "c", hasFuture: true });
  assert.deepEqual(pickRebookSends([a, b, c], now, TZ, 10).map((x) => x.clientId), ["b", "a"]);
  assert.deepEqual(pickRebookSends([a, b, c], now, TZ, 1).map((x) => x.clientId), ["b"]);
  assert.deepEqual(pickRebookSends([a, b, c], now, TZ, 0), []);
});

test("texto, liga y botón de «Ya te toca»", () => {
  const params = rebookParams({ firstName: "Luis", shopName: "El Corte", daysSince: 28 });
  assert.deepEqual(params, ["Luis", "El Corte", "28"]);
  const url = rebookUrl("https://dalecontrol.com/", "el-corte");
  assert.equal(url, "https://dalecontrol.com/b/el-corte/reservar");
  assert.equal(rebookUrlSuffix("el-corte"), "el-corte/reservar");
  const text = renderRebookText(params, url);
  // Mismas palabras que la plantilla hasta «Aparta tu lugar», y con la liga.
  const tpl = barberWaTemplate("autoRebook");
  const fromTemplate = tpl.body.replace(/\{\{(\d+)\}\}/g, (_m, n) => params[Number(n) - 1]);
  assert.equal(text.split("Aparta tu lugar")[0], fromTemplate.split("Aparta tu lugar")[0]);
  assert.ok(text.endsWith(url));
});

test("al mandar se vuelve a mirar: apagado, ya tiene cita, ya volvió, sin dominio, caducó, de noche", () => {
  const base = {
    enabled: true,
    optedOut: false,
    blocked: false,
    hasFuture: false,
    cycleChanged: false,
    hasOrigin: true,
    queuedAt: mx("2026-11-12T11:00:00"),
    now: mx("2026-11-12T11:05:00"),
    timezone: TZ,
  };
  assert.deepEqual(rebookSendState(base), { state: "send" });
  for (const over of [
    { enabled: false },
    { optedOut: true },
    { blocked: true },
    { hasFuture: true },
    { cycleChanged: true },
    { hasOrigin: false },
    { now: mx("2026-11-14T11:06:00") },
  ]) {
    assert.equal(rebookSendState({ ...base, ...over }).state, "stale", JSON.stringify(over));
  }
  assert.deepEqual(rebookSendState({ ...base, now: mx("2026-11-12T21:30:00") }), { state: "hold" });
});

test("ajustes: «Ya te toca» nace apagado y no depende de la liga de Google", () => {
  assert.equal(readAutoSettings(null).rebook.enabled, false);
  assert.equal(readAutoSettings({ rebook: { enabled: true } }).rebook.enabled, true);
  assert.equal(readAutoSettings({ rebook: { enabled: "yes" } }).rebook.enabled, false);
});

test("plantilla «Ya te toca»: marketing, botón de liga Reservar al final del dominio, pasa las reglas", () => {
  const tpl = barberWaTemplate("autoRebook");
  assert.equal(tpl.name, "dc_barber_ya_te_toca");
  assert.equal(tpl.category, "MARKETING");
  assert.equal(tpl.optional, true);
  assert.deepEqual(tpl.urlButton, { text: "Reservar", path: "/b/{{1}}", sample: "barberia-el-corte/reservar" });
  assert.equal(checkBarberWaTemplate(tpl), null);
  assert.equal(AUTO_TEMPLATE_KIND.yatetoca, "autoRebook");
});

test("checkBarberWaTemplate delata un botón de liga mal armado", () => {
  const tpl = barberWaTemplate("autoRebook");
  const bad = (urlButton: NonNullable<typeof tpl.urlButton>) => checkBarberWaTemplate({ ...tpl, urlButton });
  assert.match(String(bad({ ...tpl.urlButton!, path: "/b/{{1}}/reservar" })), /final/);
  assert.match(String(bad({ ...tpl.urlButton!, path: "https://otro.com/{{1}}" })), /final/);
  assert.match(String(bad({ ...tpl.urlButton!, text: "Reservar ✂️" })), /letras/);
  assert.match(String(bad({ ...tpl.urlButton!, text: "x".repeat(26) })), /25/);
  assert.match(String(bad({ ...tpl.urlButton!, sample: "" })), /ejemplo/);
  assert.match(String(checkBarberWaTemplate({ ...tpl, buttons: ["Sí"] })), /mezcla/);
});

/* ── Plantilla y permisos ───────────────────────────────────────────── */

test("plantilla de la reseña: marketing, opcional, 3 variables, pasa las reglas de Meta", () => {
  const tpl = barberWaTemplate("autoReview");
  assert.equal(tpl.name, "dc_barber_resena_google");
  assert.equal(tpl.category, "MARKETING");
  assert.equal(tpl.optional, true);
  assert.equal(countBarberWaVariables(tpl.body), 3);
  assert.equal(checkBarberWaTemplate(tpl), null);
  assert.equal(AUTO_TEMPLATE_KIND.resena, "autoReview");
  // El aviso al dueño sigue al final del catálogo (lo pide la pantalla).
  assert.equal(BARBER_WA_TEMPLATES[BARBER_WA_TEMPLATES.length - 1].kind, "ownerOrder");
});

test("encender automáticos: Dueño y Encargado sí; Recepción y Barbero no", () => {
  assert.equal(resolveBarberPermissions("OWNER").has("campaigns.auto"), true);
  assert.equal(resolveBarberPermissions("MANAGER").has("campaigns.auto"), true);
  assert.equal(resolveBarberPermissions("RECEPTION").has("campaigns.auto"), false);
  assert.equal(resolveBarberPermissions("BARBER").has("campaigns.auto"), false);
});
