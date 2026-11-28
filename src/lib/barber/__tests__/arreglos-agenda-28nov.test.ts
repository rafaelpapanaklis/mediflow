// Arreglos de agenda y solicitudes de la revisión completa (ws6-t6, 28-nov-2026).
// Piezas PURAS, sin base:
//   npx tsx --test src/lib/barber/__tests__/arreglos-agenda-28nov.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REQUEST_BEFORE_MS,
  REQUEST_EXPIRED_NOTICE_MAX_MS,
  REQUEST_UNANSWERED_MS,
  buildOwnerRequestNotice,
  clientExpiredText,
  isRequestExpired,
  planOwnerNotice,
  rebookUrl,
  shouldNotifyClientExpired,
} from "../solicitudes-avisos-core";
import { barberWaPhone, isForeignBarberPhone, publicBookingPhone } from "../telefono-wa";
import { totalDeLaCita, totalProductosCita } from "../cita-total";
import { cuentaEnElDia, resumenDelDia, visitaPuedeGanarEstrellas } from "../agenda-resumen";
import { statusAlLlegar } from "../cita-llegada";
import { BARBER_NEW_SHOP_BOOKING_POLICY } from "../booking-core";

const MIN = 60_000;
const NOW = new Date("2026-11-28T18:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);

// ── Grave 2: solicitudes ────────────────────────────────────────────────

test("barbería nueva nace en confirmación automática", () => {
  assert.equal(BARBER_NEW_SHOP_BOOKING_POLICY, "auto");
});

test("vencida = PENDIENTE y su hora ya llegó", () => {
  assert.equal(isRequestExpired({ status: "PENDING", startAt: at(-MIN) }, NOW), true);
  assert.equal(isRequestExpired({ status: "PENDING", startAt: at(MIN) }, NOW), false);
  assert.equal(isRequestExpired({ status: "CONFIRMED", startAt: at(-MIN) }, NOW), false);
});

test("aviso al dueño: nada antes de 15 min; luego el de 15 min", () => {
  const empty = new Map<string, Date>();
  assert.deepEqual(planOwnerNotice({ createdAt: at(-10 * MIN), startAt: at(5 * 60 * MIN), now: NOW, done: empty }), { send: null, skip: [] });
  assert.deepEqual(planOwnerNotice({ createdAt: at(-REQUEST_UNANSWERED_MS), startAt: at(5 * 60 * MIN), now: NOW, done: empty }), { send: "OWNER_15M", skip: [] });
  // Ya salió el de 15 min y faltan más de 2 h: nada.
  const d15 = new Map([["OWNER_15M", at(-60 * MIN)]]);
  assert.deepEqual(planOwnerNotice({ createdAt: at(-90 * MIN), startAt: at(5 * 60 * MIN), now: NOW, done: d15 }), { send: null, skip: [] });
});

test("aviso al dueño: a 2 h de la cita; si tocan los dos, sale uno; si el de 15 min es reciente, se salta", () => {
  const d15viejo = new Map([["OWNER_15M", at(-60 * MIN)]]);
  assert.deepEqual(planOwnerNotice({ createdAt: at(-3 * 60 * MIN), startAt: at(REQUEST_BEFORE_MS - MIN), now: NOW, done: d15viejo }), { send: "OWNER_2H", skip: [] });

  const ambos = planOwnerNotice({ createdAt: at(-20 * MIN), startAt: at(60 * MIN), now: NOW, done: new Map() });
  assert.equal(ambos.send, "OWNER_2H");
  assert.deepEqual(ambos.skip.map((s) => s.kind), ["OWNER_15M"]);

  const d15reciente = new Map([["OWNER_15M", at(-10 * MIN)]]);
  const r = planOwnerNotice({ createdAt: at(-30 * MIN), startAt: at(60 * MIN), now: NOW, done: d15reciente });
  assert.equal(r.send, null);
  assert.deepEqual(r.skip.map((s) => s.kind), ["OWNER_2H"]);

  // Ya vencida: nada al dueño.
  assert.deepEqual(planOwnerNotice({ createdAt: at(-60 * MIN), startAt: at(-MIN), now: NOW, done: new Map() }), { send: null, skip: [] });
});

test("al cliente: solo si venció hace poco y una vez", () => {
  const none = new Map<string, Date>();
  assert.equal(shouldNotifyClientExpired({ startAt: at(-20 * MIN), now: NOW, done: none }), true);
  assert.equal(shouldNotifyClientExpired({ startAt: at(-REQUEST_EXPIRED_NOTICE_MAX_MS - MIN), now: NOW, done: none }), false);
  assert.equal(shouldNotifyClientExpired({ startAt: at(MIN), now: NOW, done: none }), false);
  assert.equal(shouldNotifyClientExpired({ startAt: at(-20 * MIN), now: NOW, done: new Map([["CLIENT_EXPIRED", NOW]]) }), false);
});

test("textos: el del cliente dice lo que pidió Rafael y lleva la liga", () => {
  const url = rebookUrl("https://dalecontrol.com/", "el-corte");
  assert.equal(url, "https://dalecontrol.com/b/el-corte/reservar");
  const txt = clientExpiredText({ shopName: "El Corte", startAt: at(0), timezone: "America/Mexico_City", url });
  assert.match(txt, /^El Corte: no alcanzamos a confirmarte tu cita del .+\. Elige otra hora: https:\/\/dalecontrol\.com\/b\/el-corte\/reservar$/);

  const n = buildOwnerRequestNotice({
    kind: "OWNER_15M",
    clientName: "Ana <b>",
    services: ["Corte"],
    startAt: at(3 * 60 * MIN),
    timezone: "America/Mexico_City",
    shopName: "El Corte",
    panelUrl: "https://x/barber/solicitudes",
  });
  assert.match(n.subject, /^Solicitud sin contestar: Ana <b> — El Corte$/);
  assert.ok(!n.html.includes("Ana <b>"), "el HTML va escapado");
  assert.ok(n.html.includes("Ana &lt;b&gt;"));
  assert.ok(n.text.includes("https://x/barber/solicitudes"));
  assert.ok(n.whatsapp.includes("https://x/barber/solicitudes"));
});

// ── t1-m5: teléfonos de otros países ────────────────────────────────────

test("barberWaPhone: México igual que siempre; otro país en +E.164", () => {
  assert.equal(barberWaPhone("55 1234 5678"), "5512345678");
  assert.equal(barberWaPhone("5215512345678"), "5512345678", "el from de Meta de un mexicano");
  assert.equal(barberWaPhone("+52 55 1234 5678"), "5512345678");
  assert.equal(barberWaPhone("12025550123"), "+12025550123", "el from de Meta de un número de EE. UU.");
  assert.equal(barberWaPhone("+34 612 345 678"), "+34612345678");
  assert.equal(barberWaPhone("0034612345678"), "+34612345678");
  assert.equal(barberWaPhone("612345678"), null, "9 dígitos sin lada: no se adivina el país");
  assert.equal(barberWaPhone("52123"), null);
  assert.equal(barberWaPhone(""), null);
  assert.equal(isForeignBarberPhone("+34612345678"), true);
  assert.equal(isForeignBarberPhone("5512345678"), false);
});

test("publicBookingPhone: México por omisión (como antes); con país, su lada", () => {
  assert.equal(publicBookingPhone(undefined, "5512345678"), "5512345678");
  assert.equal(publicBookingPhone("MX", "1000000008"), null, "México sigue sin aceptar números inventados");
  assert.equal(publicBookingPhone("US", "2025550123"), "+12025550123");
  assert.equal(publicBookingPhone("ES", "612345678"), "+34612345678");
  assert.equal(publicBookingPhone("CO", "3001234567"), "+573001234567");
  assert.equal(publicBookingPhone("MX", "+34 612 345 678"), "+34612345678", "pegado con su +lada");
  assert.equal(publicBookingPhone("ES", "12"), null);
});

// ── Grave 3: el producto de la visita suma ─────────────────────────────

test("total de la visita = servicios + productos (sin los que ya no se venden)", () => {
  const services = [{ priceAtBooking: 200 }];
  assert.equal(totalDeLaCita(services, []), 200);
  assert.equal(totalDeLaCita(services, [{ qty: 1, unitPrice: 100 }]), 300);
  assert.equal(totalDeLaCita(services, [{ qty: 2, unitPrice: 199.5 }, { qty: 1, unitPrice: 50, unavailable: true }]), 599);
  assert.equal(totalProductosCita([{ qty: 3, unitPrice: 0.1 }]), 0.3, "sin error de punto flotante");
});

// ── t1-m10 ──────────────────────────────────────────────────────────────

test("el número de visitas del día cuenta igual que el dinero", () => {
  const r = resumenDelDia([
    { status: "CONFIRMED", services: [{ priceAtBooking: 180 }] },
    { status: "CANCELLED", services: [{ priceAtBooking: 180 }] },
    { status: "NO_SHOW", services: [{ priceAtBooking: 100 }] },
  ]);
  assert.deepEqual(r, { visitas: 1, total: 180 });
  assert.equal(cuentaEnElDia({ status: "DONE" }), true);
});

test("una visita cancelada no «gana su primera estrella»", () => {
  assert.equal(visitaPuedeGanarEstrellas("CANCELLED"), false);
  assert.equal(visitaPuedeGanarEstrellas("NO_SHOW"), false);
  assert.equal(visitaPuedeGanarEstrellas("CONFIRMED"), true);
});

// ── t1-m3 ───────────────────────────────────────────────────────────────

test("«Ya llegó» confirma una pendiente y no toca las demás", () => {
  assert.equal(statusAlLlegar("PENDING"), "CONFIRMED");
  assert.equal(statusAlLlegar("CONFIRMED"), null);
  assert.equal(statusAlLlegar("IN_PROGRESS"), null);
});
