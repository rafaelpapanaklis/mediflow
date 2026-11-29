// Arreglos r1 (ws6-t6, 28-nov-2026) — las piezas puras, sin base ni red.
//   npx tsx --test src/lib/barber/__tests__/arreglos-agenda-r1.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { barberTelHref, barberWaPhone, barberWaTo, portalLoginPhone, publicBookingPhone } from "../telefono-wa";
import { barberWaChatDestino, barberWaMeHref } from "../wa-chat-core";
import {
  REQUEST_EXPIRED_TEMPLATE_ON,
  REQUEST_EXPIRED_WA_TEMPLATE,
  buildOwnerRequestNotice,
  planOwnerNotice,
  requestExpiredTemplateParams,
  requestTimeLeft,
} from "../solicitudes-avisos-core";
import { BARBER_WA_TEMPLATES, barberOutboxStaleReason, checkBarberWaTemplate } from "../whatsapp-core";

const MIN = 60_000;
const ROOT = path.resolve(__dirname, "../../../..");
const dict = (f: string) => JSON.parse(fs.readFileSync(path.join(ROOT, "src/i18n/dictionaries/barber", f), "utf8"));

test("m2 · un «+lada» de otro país nunca se lee como México, aunque sume 10 dígitos", () => {
  assert.equal(barberWaPhone("+47 41234567"), "+4741234567", "Noruega");
  assert.equal(barberWaPhone("0045 1234 5678"), "+4512345678", "Dinamarca con 00");
  assert.equal(publicBookingPhone("MX", "+45 1234 5678"), "+4512345678");
  // México sigue igual.
  assert.equal(barberWaPhone("55 1234 5678"), "5512345678");
  assert.equal(barberWaPhone("+52 55 1234 5678"), "5512345678");
  assert.equal(barberWaPhone("+521 55 1234 5678"), "5512345678");
  assert.equal(barberWaPhone("4741234567"), "4741234567", "10 dígitos pelones = México, como siempre");
  assert.equal(barberWaPhone("+52 123"), null);
  // Al mandar: el noruego sale a Noruega, no a +52.
  assert.equal(barberWaTo("+4741234567"), "4741234567");
  assert.equal(barberWaTo("5512345678"), "525512345678");
  assert.equal(barberWaTo("+12025550123"), "12025550123");
  assert.equal(barberTelHref("+4741234567"), "tel:+4741234567");
  assert.equal(barberTelHref("5512345678"), "tel:+525512345678");
  assert.equal(barberTelHref(""), null);
  // wa.me y el botón de chat.
  assert.equal(barberWaMeHref("+4741234567"), "https://wa.me/4741234567");
  assert.equal(barberWaMeHref("5512345678"), "https://wa.me/525512345678");
  const acceso = { inbox: true, send: true } as never;
  assert.equal(barberWaChatDestino({ acceso, phone: "+4741234567" }).interno, false, "un número de fuera no abre el hilo de un mexicano");
  assert.deepEqual(barberWaChatDestino({ acceso, phone: "5512345678" }), { href: "/barber/mensajes?tel=5512345678", interno: true });
});

test("m1 · el portal entra con el país: el turista con su número, México como siempre", () => {
  assert.equal(portalLoginPhone("US", "(202) 555-0123"), "+12025550123");
  assert.equal(portalLoginPhone("ES", "612 345 678"), "+34612345678");
  assert.equal(portalLoginPhone("MX", "2025550123"), "2025550123");
  assert.equal(portalLoginPhone(null, "55 1234 5678"), "5512345678");
  assert.equal(portalLoginPhone("MX", "+1 202 555 0123"), "+12025550123", "con «+lada» pegada también entra");
  assert.equal(portalLoginPhone("US", "123"), null);
});

test("m5 · el asunto dice el tiempo real; la que entra a menos de 15 min avisa ya", () => {
  const now = new Date("2026-12-01T18:00:00Z");
  assert.equal(requestTimeLeft(new Date(now.getTime() + 25 * MIN), now), "En 25 min");
  assert.equal(requestTimeLeft(new Date(now.getTime() + 100 * MIN), now), "En 1 h 40 min");
  assert.equal(requestTimeLeft(new Date(now.getTime() + 120 * MIN), now), "En 2 horas");
  assert.equal(requestTimeLeft(new Date(now.getTime() + 60 * MIN), now), "En 1 hora");
  assert.equal(requestTimeLeft(new Date(now.getTime() + 2 * MIN), now), "Ya casi es la hora");

  const n = buildOwnerRequestNotice({
    kind: "OWNER_2H",
    now,
    clientName: "Ana",
    services: ["Corte"],
    startAt: new Date(now.getTime() + 25 * MIN),
    timezone: "America/Mexico_City",
    shopName: "El Corte",
    panelUrl: "https://x.test/barber/solicitudes",
  });
  assert.match(n.subject, /^En 25 min: Ana/);
  assert.doesNotMatch(n.text, /le avisamos que elija otra/, "ya no promete el aviso al cliente");

  // Entró 10 min antes de su hora: sale ya (sin esperar los 15 min).
  const start = new Date(now.getTime() + 9 * MIN);
  const p = planOwnerNotice({ createdAt: new Date(now.getTime() - MIN), startAt: start, now, done: new Map() });
  assert.equal(p.send, "OWNER_2H");
  // Con tiempo de sobra, se sigue esperando a los 15 min.
  const q = planOwnerNotice({ createdAt: new Date(now.getTime() - MIN), startAt: new Date(now.getTime() + 5 * 60 * MIN), now, done: new Map() });
  assert.equal(q.send, null);
});

test("M1 · la plantilla «reserva vencida» está lista, válida para Meta y APAGADA", () => {
  assert.equal(REQUEST_EXPIRED_TEMPLATE_ON, false, "no se activa sin Rafael");
  assert.equal(checkBarberWaTemplate(REQUEST_EXPIRED_WA_TEMPLATE), null);
  assert.equal(REQUEST_EXPIRED_WA_TEMPLATE.category, "UTILITY");
  assert.ok(!BARBER_WA_TEMPLATES.some((t) => t.name === REQUEST_EXPIRED_WA_TEMPLATE.name), "fuera del catálogo: no se da de alta en Meta");
  const params = requestExpiredTemplateParams({
    shopName: "El Corte",
    startAt: new Date("2026-12-04T23:00:00Z"),
    timezone: "America/Mexico_City",
    url: "https://x.test/b/el-corte/reservar",
  });
  assert.equal(params.length, REQUEST_EXPIRED_WA_TEMPLATE.variables.length);
  assert.equal(params[0], "El Corte");
  assert.match(params[1], /diciembre/);
  // En la cola: ya resuelta o vieja, no sale.
  const now = new Date();
  const base = { kind: "requestExpired" as const, createdAt: now, now };
  assert.equal(barberOutboxStaleReason({ ...base, appointment: { status: "PENDING", startAt: now } }), null);
  assert.match(barberOutboxStaleReason({ ...base, appointment: { status: "CONFIRMED", startAt: now } }) ?? "", /ya se resolvió/);
  assert.match(barberOutboxStaleReason({ ...base, appointment: null }) ?? "", /no existe/);
  assert.match(
    barberOutboxStaleReason({ ...base, createdAt: new Date(now.getTime() - 7 * 60 * MIN), appointment: { status: "PENDING", startAt: now } }) ?? "",
    /caducó/,
  );
});

test("M1 · los textos dicen la verdad: el aviso solo sale si el cliente escribió en 24 h", () => {
  for (const [f, re] of [["ajustes.es.json", /últimas 24 h/], ["ajustes.en.json", /last 24 h/]] as const) {
    const hint: string = dict(f).configuracion.booking.manualHint;
    assert.match(hint, re, f);
    assert.doesNotMatch(hint, /al cliente le pedimos que elija otra\.$/);
  }
  for (const f of ["reserva.es.json", "reserva.en.json"]) {
    const s = dict(f).solicitudes;
    assert.doesNotMatch(s.vencidaHint, /WhatsApp/, `${f}: la línea fija ya no promete nada`);
    for (const k of ["avisoEnviado", "avisoEnviando", "avisoRevisando", "avisoNoEnviado"]) assert.ok(s[k], `${f} ${k}`);
    for (const k of ["no_window", "no_whatsapp", "no_phone", "failed", "too_old", "no_sql"]) assert.ok(s.avisoPorque[k], `${f} avisoPorque.${k}`);
    assert.equal(s.vencidaNoAceptar, undefined, "la llave sin uso se fue");
  }
});

test("m9 · la cabecera de la agenda dice «Servicios», no «Total»", () => {
  assert.equal(dict("agenda.es.json").summary.dayTotal, "Servicios del día");
  assert.equal(dict("agenda.es.json").summary.weekTotal, "Servicios de la semana");
  assert.equal(dict("agenda.en.json").summary.dayTotal, "Services today");
});

test("r2-m1 · el `from` de Meta: México EXACTAMENTE igual que antes; lada + número de 10 dígitos ya no es México", async () => {
  const { barberWaPhoneFromMeta } = await import("../telefono-wa");
  // México: para miles de números, el resultado nuevo = el de antes (barberWaPhone del `from` tal cual).
  for (let i = 0; i < 5000; i++) {
    const n = String(2_000_000_000 + Math.floor(Math.random() * 7_999_999_999)).slice(0, 10);
    for (const from of [`521${n}`, `52${n}`]) {
      assert.equal(barberWaPhoneFromMeta(from), barberWaPhone(from), from);
      assert.equal(barberWaPhoneFromMeta(from), n, from);
    }
  }
  assert.equal(barberWaPhoneFromMeta("5215512345678"), "5512345678");
  assert.equal(barberWaPhoneFromMeta(5215512345678), "5512345678");
  assert.equal(barberWaPhoneFromMeta("52123"), barberWaPhone("52123"), "un 52 mal formado: null, como antes");
  assert.equal(barberWaPhoneFromMeta(""), null);
  assert.equal(barberWaPhoneFromMeta(undefined), null);
  // Lada + número = 10 dígitos: ya no pasan por mexicanos.
  assert.equal(barberWaPhoneFromMeta("4741234567"), "+4741234567", "Noruega");
  assert.equal(barberWaPhoneFromMeta("4512345678"), "+4512345678", "Dinamarca");
  assert.equal(barberWaPhoneFromMeta("6581234567"), "+6581234567", "Singapur");
  assert.equal(barberWaTo(barberWaPhoneFromMeta("4741234567")!), "4741234567", "y la respuesta sale a Noruega, no a 52…");
  // Los de más de 10 dígitos, igual que antes.
  assert.equal(barberWaPhoneFromMeta("12025550123"), "+12025550123");
  assert.equal(barberWaPhoneFromMeta("34612345678"), "+34612345678");
});
