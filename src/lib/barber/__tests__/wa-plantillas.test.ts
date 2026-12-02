/* ═══════════════════════════════════════════════════════════════════════
   Plantillas de WhatsApp de barber: lo que se le enseña a la barbería.

     npx tsx --test src/lib/barber/__tests__/wa-plantillas.test.ts

   15-nov-2026, prueba real de Rafael: bajo cada plantilla «En revisión»
   salía en ROJO la palabra «NONE» (Meta la manda cuando NO hay rechazo).
   ═══════════════════════════════════════════════════════════════════════ */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  shownBarberTemplateCategory,
  BARBER_TEMPLATE_REJECTION_CODES,
  barberTemplateRejection,
  barberTemplateRejectionKey,
  explainBarberTemplateFailure,
  readBarberTemplateFailure,
  barberTemplateUsable,
  decideBarberTemplateNameTaken,
  isBarberTemplateNameTaken,
  pickBarberTemplateRow,
  isBarberTemplateAccountLimit,
} from "../wa-plantillas-core";

test("«NONE», vacío o nulo: no se enseña nada, esté como esté la plantilla", () => {
  for (const status of ["PENDING", "APPROVED", "REJECTED", "MISSING", "pending"]) {
    for (const raw of ["NONE", "none", " NONE ", "", null, undefined, 3]) {
      assert.equal(barberTemplateRejection(status, raw), null, `${status} / ${String(raw)}`);
    }
  }
});

test("un motivo real SOLO se enseña si la plantilla está rechazada", () => {
  assert.equal(barberTemplateRejection("PENDING", "INVALID_FORMAT"), null);
  assert.equal(barberTemplateRejection("APPROVED", "PROMOTIONAL"), null);
  assert.equal(barberTemplateRejection("REJECTED", "invalid_format"), "INVALID_FORMAT");
  assert.equal(barberTemplateRejection("rejected", "ALGO_NUEVO"), "ALGO_NUEVO");
});

test("cada motivo conocido tiene su texto es/en; lo desconocido cae en «other» con el código", () => {
  const es = JSON.parse(readFileSync("src/i18n/dictionaries/barber/whatsapp.es.json", "utf8"));
  const en = JSON.parse(readFileSync("src/i18n/dictionaries/barber/whatsapp.en.json", "utf8"));
  for (const code of BARBER_TEMPLATE_REJECTION_CODES) {
    assert.equal(barberTemplateRejectionKey(code), `templates.rejected.${code}`);
    assert.ok(es.templates.rejected[code], `es: ${code}`);
    assert.ok(en.templates.rejected[code], `en: ${code}`);
    assert.doesNotMatch(es.templates.rejected[code], /[A-Z]{4,}_/, "el texto no repite la constante en inglés");
  }
  assert.equal(barberTemplateRejectionKey("ALGO_NUEVO"), "templates.rejected.other");
  assert.match(es.templates.rejected.other, /\{code\}/);
  assert.match(en.templates.rejected.other, /\{code\}/);
});

test("la pantalla ya no pinta el motivo crudo", () => {
  const panel = readFileSync("src/components/barber/whatsapp/templates-panel.tsx", "utf8");
  assert.doesNotMatch(panel, /\{row\.reason\}/);
  assert.match(panel, /barberTemplateRejection\(row\.status, row\.reason\)/);
  const wa = readFileSync("src/lib/barber/whatsapp.ts", "utf8");
  assert.match(wa, /pickBarberTemplateRow\(rows, t\.name, t\.lang\)/);
});

// ── cuando Meta NO deja dar de alta una plantilla ──────────────────────

/** Como contesta Meta un alta rechazada: lo útil va en error_user_msg. */
const META_400 = {
  error: {
    message: "Invalid parameter",
    type: "OAuthException",
    code: 100,
    error_subcode: 2388042,
    error_user_title: "Plantilla no válida",
    error_user_msg: "Este tipo de plantilla no está disponible para esta cuenta.",
    fbtrace_id: "Axyz",
  },
};

test("se guarda TODO lo que dijo Meta, no solo «Invalid parameter»", () => {
  const f = readBarberTemplateFailure("dc_barber_codigo_acceso", "AUTHENTICATION", META_400);
  assert.deepEqual(f, {
    name: "dc_barber_codigo_acceso",
    category: "AUTHENTICATION",
    code: 100,
    subcode: 2388042,
    message: "Invalid parameter",
    userTitle: "Plantilla no válida",
    userMsg: "Este tipo de plantilla no está disponible para esta cuenta.",
  });
  // Basura: no truena.
  assert.equal(readBarberTemplateFailure("x", null, null).code, null);
  assert.equal(readBarberTemplateFailure("x", null, "<html>").message, null);
});

test("la de código de acceso rechazada: texto entendible + lo crudo de Meta con su código", () => {
  const ex = explainBarberTemplateFailure(readBarberTemplateFailure("dc_barber_codigo_acceso", "AUTHENTICATION", META_400));
  assert.equal(ex.key, "authNotAccepted");
  assert.match(ex.raw, /Este tipo de plantilla no está disponible para esta cuenta\./);
  assert.match(ex.raw, /#100 · sub 2388042/);
  assert.doesNotMatch(ex.raw, /Axyz/, "nada de fbtrace ni de otros campos");
});

test("cada causa con su texto", () => {
  const k = (e: Record<string, unknown>, cat = "UTILITY") =>
    explainBarberTemplateFailure(readBarberTemplateFailure("t", cat, { error: e })).key;
  assert.equal(k({ code: 190, message: "Error validating access token" }), "token");
  assert.equal(k({ code: 190 }, "AUTHENTICATION"), "token", "el token vencido manda aunque sea la de código");
  assert.equal(k({ code: 200, message: "Permissions error" }), "permission");
  assert.equal(k({ code: 10 }), "permission");
  // Sin permiso SOLO en la de código: es la cuenta de Meta, no la conexión (Fénix, 1-dic).
  assert.equal(k({ code: 10, error_subcode: 2388185 }, "AUTHENTICATION"), "authLocked");
  assert.equal(k({ code: 10 }, "AUTHENTICATION"), "authLocked");
  assert.equal(k({ code: 200 }, "AUTHENTICATION"), "authLocked");
  assert.equal(k({ code: 100, error_subcode: 2388185 }, "AUTHENTICATION"), "authLocked");
  assert.equal(k({ code: 10, error_subcode: 2388185 }), "permission", "en las demás sí es permiso");
  assert.equal(isBarberTemplateAccountLimit("authLocked"), true);
  assert.equal(isBarberTemplateAccountLimit("permission"), false);
  assert.equal(isBarberTemplateAccountLimit("authNotAccepted"), false);
  assert.equal(k({ code: 80008 }), "rateLimit");
  assert.equal(k({ code: 4 }), "rateLimit");
  assert.equal(k({ code: 100, error_user_msg: "New English content can't be added while the existing English content is being deleted. Try again in 4 weeks." }), "deleting");
  assert.equal(k({ code: 100, message: "Invalid parameter" }), "invalid");
  assert.equal(k({ code: 999, message: "algo" }), "other");
  assert.equal(explainBarberTemplateFailure({ name: "t", network: true }).key, "network");
});

test("cada causa tiene su texto es/en, y la pantalla ya no enseña solo los nombres", () => {
  const es = JSON.parse(readFileSync("src/i18n/dictionaries/barber/whatsapp.es.json", "utf8"));
  const en = JSON.parse(readFileSync("src/i18n/dictionaries/barber/whatsapp.en.json", "utf8"));
  for (const key of ["token", "permission", "rateLimit", "deleting", "authNotAccepted", "authLocked", "invalid", "network", "other", "metaSaid"]) {
    assert.ok(es.templates.failure[key], "es " + key);
    assert.ok(en.templates.failure[key], "en " + key);
  }
  // El de la cuenta de Meta no manda a reconectar ni a «aceptar permisos».
  assert.match(es.templates.failure.authLocked, /no hace falta reconectar/);
  assert.match(es.templates.failure.authLocked, /las demás plantillas funcionan igual/);
  assert.doesNotMatch(es.templates.failure.authLocked, /acepta todos los permisos|vuelve a conectar/i);
  assert.doesNotMatch(en.templates.failure.authLocked, /accept all|reconnect and/i);
  const panel = readFileSync("src/components/barber/whatsapp/templates-panel.tsx", "utf8");
  assert.match(panel, /explainBarberTemplateFailure\(f\)/);
  assert.match(panel, /templates\.failure\.metaSaid/);
  assert.doesNotMatch(panel, /result\.failed\.map\(\(f\) => f\.name\)/);
});

test("la conexión ya no ignora los fallos del alta en segundo plano", () => {
  const ruta = readFileSync("src/app/api/barber/whatsapp/connect/route.ts", "utf8");
  assert.match(ruta, /for \(const f of r\.failed\)/);
  assert.match(ruta, /Meta no aceptó la plantilla/);
});

// ── «ya existe» en el alta pero «Sin dar de alta» en la lista ───────────

test("de las filas con ese nombre cuenta la de es_MX; si solo hay otro idioma, se marca", () => {
  const rows = [
    { name: "dc_barber_codigo_acceso", status: "APPROVED", language: "es" },
    { name: "dc_barber_codigo_acceso", status: "PENDING", language: "es_MX", rejectedReason: "NONE" },
    { name: "otra", status: "APPROVED", language: "es_MX" },
  ];
  assert.deepEqual(pickBarberTemplateRow(rows, "dc_barber_codigo_acceso", "es_MX"), {
    status: "PENDING", reason: null, language: "es_MX", otherLanguage: false, category: null,
  });
  assert.deepEqual(pickBarberTemplateRow(rows.slice(0, 1), "dc_barber_codigo_acceso", "es_MX"), {
    status: "APPROVED", reason: null, language: "es", otherLanguage: true, category: null,
  });
  assert.equal(pickBarberTemplateRow(rows, "no_esta", "es_MX"), null);
});

test("se puede mandar solo aprobada o en revisión, y en nuestro idioma", () => {
  assert.equal(barberTemplateUsable({ status: "APPROVED" }), true);
  assert.equal(barberTemplateUsable({ status: "PENDING" }), true);
  for (const s of ["REJECTED", "PAUSED", "DISABLED", "PENDING_DELETION", "DELETED", "IN_APPEAL", "MISSING"]) {
    assert.equal(barberTemplateUsable({ status: s }), false, s);
  }
  assert.equal(barberTemplateUsable({ status: "APPROVED", otherLanguage: true }), false);
});

test("«ese nombre ya está»: por SUBCÓDIGO (el code es 100) o por el texto de Meta", () => {
  const f = (e: Record<string, unknown>) => readBarberTemplateFailure("t", "AUTHENTICATION", { error: e });
  assert.equal(isBarberTemplateNameTaken(f({ code: 100, error_subcode: 2388023, message: "Invalid parameter" })), true);
  assert.equal(isBarberTemplateNameTaken(f({ code: 100, error_subcode: 2388024, message: "Invalid parameter" })), true);
  assert.equal(isBarberTemplateNameTaken(f({ code: 100, message: "Invalid parameter", error_user_msg: "Content in this language already exists" })), true);
  assert.equal(isBarberTemplateNameTaken(f({ code: 100, error_user_msg: "New Spanish (MEX) content can't be added while the existing Spanish (MEX) content is being deleted." })), true);
  assert.equal(isBarberTemplateNameTaken(f({ code: 100, message: "Invalid parameter" })), false);
  assert.equal(isBarberTemplateNameTaken(f({ code: 190 })), false);
});

test("nunca un «ya existe» silencioso: solo se calla si Meta la tiene y sirve", () => {
  assert.equal(decideBarberTemplateNameTaken(null), "hidden");
  assert.equal(decideBarberTemplateNameTaken({ status: "PENDING_DELETION", otherLanguage: false }), "notUsable");
  assert.equal(decideBarberTemplateNameTaken({ status: "APPROVED", otherLanguage: true }), "notUsable");
  assert.equal(decideBarberTemplateNameTaken({ status: "APPROVED", otherLanguage: false }), "ok");
  assert.equal(explainBarberTemplateFailure({ name: "t", taken: "hidden", code: 100, subcode: 2388023 }).key, "nameHidden");
  const nu = explainBarberTemplateFailure({ name: "t", taken: "notUsable", foundStatus: "DISABLED", foundLanguage: "es_MX" });
  assert.equal(nu.key, "notUsable");
  assert.match(nu.raw, /Meta: DISABLED · es_MX/);
});

// ── la categoría que se pinta es la de Meta (ws6-t2, #437 r2) ───────────

test("categoría: se pinta la de Meta y se avisa si la cambió", () => {
  assert.deepEqual(shownBarberTemplateCategory({ category: "UTILITY", metaCategory: "MARKETING" }), { category: "MARKETING", changed: true });
  assert.deepEqual(shownBarberTemplateCategory({ category: "UTILITY", metaCategory: "utility" }), { category: "UTILITY", changed: false });
  // Sin dato de Meta (no está dada de alta) o con una que no conocemos: la nuestra.
  assert.deepEqual(shownBarberTemplateCategory({ category: "UTILITY", metaCategory: null }), { category: "UTILITY", changed: false });
  assert.deepEqual(shownBarberTemplateCategory({ category: "UTILITY", metaCategory: "OTRA" }), { category: "UTILITY", changed: false });
  const row = pickBarberTemplateRow([{ name: "x", status: "APPROVED", language: "es_MX", category: "marketing" }], "x", "es_MX");
  assert.equal(row?.category, "MARKETING");
  assert.equal(pickBarberTemplateRow([{ name: "x", status: "APPROVED", language: "es_MX" }], "x", "es_MX")?.category, null);
  for (const l of ["es", "en"]) {
    const d = JSON.parse(readFileSync(`src/i18n/dictionaries/barber/whatsapp.${l}.json`, "utf8"));
    assert.match(d.templates.categoryChanged, /\{meta\}[\s\S]*\{ours\}/);
  }
});
