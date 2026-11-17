/**
 * Lista de espera (ws6-t4) — reglas puras.
 *
 *   npx tsx --test src/lib/barber/__tests__/lista-espera.test.ts
 *
 * Qué fija:
 *   · cuando se libera un hueco, se le avisa a TODAS las entradas a las que
 *     les sirve (el motor de huecos es el de la reserva pública);
 *   · un aviso por hueco, sin repetir mientras el anterior siga libre, tope 3;
 *   · lo que dice la liga: libre / «ya lo tomaron» / esperando / cerrada;
 *   · caduca al pasar el día;
 *   · la plantilla y el texto libre dicen lo mismo;
 *   · permisos: Recepción sí, Barbero no (y si se lo dan, solo lo suyo).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  WAITLIST_MAX_OFFERS_PER_ENTRY,
  effectiveWaitlistStatus,
  isWaitlistOfferRow,
  offerIdOfWaitlistRow,
  pickWaitlistOffer,
  renderWaitlistOfferText,
  waitlistBookingErrorIsTaken,
  waitlistDayPassed,
  waitlistEntryVisible,
  waitlistGroupKey,
  waitlistLinkState,
  waitlistLinkUrl,
  waitlistOfferMark,
  waitlistOfferParams,
  waitlistScope,
  waitlistWhenText,
} from "../lista-espera-core";
import {
  barberTzLocalToUtc,
  computeFreeBarbersForDay,
  type AvailabilityData,
} from "../booking-core";
import { barberWaTemplate, checkBarberWaTemplate, countBarberWaVariables } from "../whatsapp-core";
import { STARS_CARD_MARK_PREFIX } from "../tarjeta-cobro-core";
import { BARBER_PERMISSION_KEYS, hasBarberPermission, resolveBarberPermissions } from "../permissions";

const TZ = "America/Mexico_City";
const DIA = "2026-11-20"; // viernes
const ANTES = new Date("2026-11-18T15:00:00Z");

// Un barbero que trabaja de 10:00 a 12:00 y tiene TODO ocupado con dos citas de 1 h.
function agendaLlena(): AvailabilityData {
  const cita = (h: number) => ({
    startMs: barberTzLocalToUtc(DIA, h, 0, TZ).getTime(),
    endMs: barberTzLocalToUtc(DIA, h + 1, 0, TZ).getTime(),
  });
  return {
    barberIds: ["memo"],
    schedules: [{ barberId: "memo", dayOfWeek: 5, startMinute: 600, endMinute: 720 }],
    busyByBarber: new Map([["memo", [cita(10), cita(11)]]]),
  };
}

function libres(data: AvailabilityData, durationMin: number): string[] {
  return Array.from(computeFreeBarbersForDay(data, DIA, durationMin, TZ, ANTES).keys()).sort();
}

// ── Choques de horario: el hueco aparece cuando se libera ───────────────

test("con la agenda llena no hay hueco y a nadie se le avisa", () => {
  const free = libres(agendaLlena(), 30);
  assert.deepEqual(free, []);
  assert.equal(pickWaitlistOffer({ freeTimes: free, offeredTimes: [] }), null);
});

test("al cancelarse la cita de las 11:00 se libera ese hueco y se le avisa a TODOS a los que les sirve", () => {
  const data = agendaLlena();
  data.busyByBarber.set("memo", data.busyByBarber.get("memo")!.slice(0, 1)); // se cancela la de las 11
  const corte30 = libres(data, 30);
  assert.deepEqual(corte30, ["11:00", "11:15", "11:30"]);
  // Tres apuntados al mismo día y barbero: los tres reciben el mismo hueco.
  const avisos = ["ana", "beto", "carla"].map(() => pickWaitlistOffer({ freeTimes: corte30, offeredTimes: [] }));
  assert.deepEqual(avisos, ["11:00", "11:00", "11:00"]);
});

test("al que pidió un servicio de 90 min no le sirve un hueco de 60: no se le avisa", () => {
  const data = agendaLlena();
  data.busyByBarber.set("memo", data.busyByBarber.get("memo")!.slice(0, 1));
  assert.deepEqual(libres(data, 90), []);
  assert.equal(pickWaitlistOffer({ freeTimes: libres(data, 90), offeredTimes: [] }), null);
});

test("un bloqueo encima del hueco liberado también lo tapa (mismo motor que la reserva)", () => {
  const data = agendaLlena();
  data.busyByBarber.set("memo", [
    data.busyByBarber.get("memo")![0],
    { startMs: barberTzLocalToUtc(DIA, 11, 0, TZ).getTime(), endMs: barberTzLocalToUtc(DIA, 12, 0, TZ).getTime() },
  ]);
  assert.deepEqual(libres(data, 30), []);
});

// ── Un aviso por hueco, sin repetir, con tope ───────────────────────────

test("si el hueco que se le avisó sigue libre, no se le manda otro", () => {
  assert.equal(pickWaitlistOffer({ freeTimes: ["11:00", "11:30"], offeredTimes: ["11:00"] }), null);
});

test("si el que se le avisó ya lo tomaron y se libera otro, se le avisa el nuevo", () => {
  assert.equal(pickWaitlistOffer({ freeTimes: ["16:00"], offeredTimes: ["11:00"] }), "16:00");
});

test("tope de avisos por entrada", () => {
  const ya = ["10:00", "11:00", "12:00"].slice(0, WAITLIST_MAX_OFFERS_PER_ENTRY);
  assert.equal(pickWaitlistOffer({ freeTimes: ["17:00"], offeredTimes: ya }), null);
  assert.equal(pickWaitlistOffer({ freeTimes: ["17:00"], offeredTimes: ya.slice(0, 2) }), "17:00");
});

test("se ofrece el primer hueco del día aunque lleguen desordenados", () => {
  assert.equal(pickWaitlistOffer({ freeTimes: ["13:00", "09:30", "11:00"], offeredTimes: [] }), "09:30");
});

test("entradas del mismo día, barbero y duración comparten cálculo; otra duración no", () => {
  const a = waitlistGroupKey({ date: DIA, barberId: null, durationMin: 30 });
  assert.equal(a, waitlistGroupKey({ date: DIA, barberId: null, durationMin: 30 }));
  assert.notEqual(a, waitlistGroupKey({ date: DIA, barberId: null, durationMin: 45 }));
  assert.notEqual(a, waitlistGroupKey({ date: DIA, barberId: "memo", durationMin: 30 }));
});

// ── Lo que dice la liga ─────────────────────────────────────────────────

test("la liga: libre, «ya lo tomaron», esperando, apartada y cerrada", () => {
  const base = { status: "WAITING" as const, dateISO: DIA, todayISO: "2026-11-18" };
  assert.equal(waitlistLinkState({ ...base, freeTimes: ["11:00"], offeredTimes: ["11:00"] }), "open");
  assert.equal(waitlistLinkState({ ...base, freeTimes: [], offeredTimes: ["11:00"] }), "taken");
  assert.equal(waitlistLinkState({ ...base, freeTimes: [], offeredTimes: [] }), "waiting");
  assert.equal(waitlistLinkState({ ...base, status: "BOOKED", freeTimes: ["11:00"], offeredTimes: [] }), "booked");
  assert.equal(waitlistLinkState({ ...base, status: "CANCELLED", freeTimes: ["11:00"], offeredTimes: [] }), "closed");
  assert.equal(
    waitlistLinkState({ ...base, todayISO: "2026-11-21", freeTimes: ["11:00"], offeredTimes: [] }),
    "closed",
  );
});

test("caduca al pasar el día (el mismo día todavía vale)", () => {
  assert.equal(waitlistDayPassed(DIA, DIA), false);
  assert.equal(waitlistDayPassed(DIA, "2026-11-21"), true);
  assert.equal(effectiveWaitlistStatus("WAITING", DIA, "2026-11-21"), "EXPIRED");
  assert.equal(effectiveWaitlistStatus("BOOKED", DIA, "2026-11-21"), "BOOKED");
  assert.equal(effectiveWaitlistStatus("WAITING", DIA, DIA), "WAITING");
});

test("si al apartar alguien se adelantó, se dice «ya lo tomaron»", () => {
  assert.equal(waitlistBookingErrorIsTaken("slotTaken"), true);
  assert.equal(waitlistBookingErrorIsTaken("pastDate"), true);
  assert.equal(waitlistBookingErrorIsTaken("tooManyOpen"), false);
  assert.equal(waitlistBookingErrorIsTaken("clientBlocked"), false);
});

// ── El WhatsApp ─────────────────────────────────────────────────────────

test("la plantilla del catálogo y el texto libre dicen exactamente lo mismo", () => {
  const tpl = barberWaTemplate("waitlistOffer");
  assert.equal(tpl.category, "UTILITY");
  assert.equal(checkBarberWaTemplate(tpl), null);
  assert.equal(countBarberWaVariables(tpl.body), tpl.variables.length);
  assert.equal(tpl.sample.length, tpl.variables.length);
  const params = waitlistOfferParams({
    firstName: "Luis",
    shopName: "El Corte",
    when: "viernes 20 de noviembre a las 11:00 a.m.",
    url: "https://x.mx/b/el-corte/espera/tok",
  });
  const desdePlantilla = tpl.body.replace(/\{\{(\d+)\}\}/g, (_, n) => params[Number(n) - 1]);
  assert.equal(renderWaitlistOfferText(params), desdePlantilla);
});

test("la marca de la cola se lee de vuelta y no se confunde con la de la tarjeta de estrellas", () => {
  const mark = waitlistOfferMark("of_123");
  assert.equal(isWaitlistOfferRow(mark), true);
  assert.equal(offerIdOfWaitlistRow(mark), "of_123");
  assert.equal(isWaitlistOfferRow(`${STARS_CARD_MARK_PREFIX}:x`), false);
  assert.equal(isWaitlistOfferRow(null), false);
  assert.equal(offerIdOfWaitlistRow("auto:espera:"), null);
});

test("la liga lleva el slug y el token escapados, sin diagonal doble", () => {
  assert.equal(waitlistLinkUrl("https://dalecontrol.com/", "el-corte", "abc_-1"), "https://dalecontrol.com/b/el-corte/espera/abc_-1");
});

test("la fecha del mensaje sale en la hora de la barbería", () => {
  const at = barberTzLocalToUtc(DIA, 17, 30, TZ);
  const es = waitlistWhenText(at, TZ, "es");
  assert.match(es, /viernes/);
  assert.match(es, /20 de noviembre/);
  assert.match(es, /5:30/);
  assert.match(waitlistWhenText(at, TZ, "en"), /Friday.*at 5:30/);
});

// ── Permisos ────────────────────────────────────────────────────────────

test("waitlist.manage: Recepción, Encargado y Dueño sí; Barbero no", () => {
  assert.ok(BARBER_PERMISSION_KEYS.includes("waitlist.manage"));
  assert.equal(hasBarberPermission({ role: "RECEPTION" }, "waitlist.manage"), true);
  assert.equal(hasBarberPermission({ role: "MANAGER" }, "waitlist.manage"), true);
  assert.equal(hasBarberPermission({ role: "OWNER" }, "waitlist.manage"), true);
  assert.equal(hasBarberPermission({ role: "BARBER" }, "waitlist.manage"), false);
  // Encender la lista (y su WhatsApp, que paga la barbería) es de Configuración: Recepción no.
  assert.equal(hasBarberPermission({ role: "RECEPTION" }, "settings.edit"), false);
});

test("a quien le quitaron el permiso a mano no ve la lista", () => {
  const set = resolveBarberPermissions("RECEPTION", ["agenda.view"]);
  assert.equal(set.has("waitlist.manage"), false);
  assert.equal(waitlistScope({ role: "RECEPTION", canManage: false, ownBarberId: null }), null);
});

test("un Barbero con el permiso puesto a mano solo ve las entradas que lo piden a él", () => {
  const scope = waitlistScope({ role: "BARBER", canManage: true, ownBarberId: "memo" });
  assert.deepEqual(scope, { barberId: "memo" });
  assert.equal(waitlistEntryVisible(scope, "memo"), true);
  assert.equal(waitlistEntryVisible(scope, "paco"), false);
  assert.equal(waitlistEntryVisible(scope, null), false);
  assert.equal(waitlistScope({ role: "BARBER", canManage: true, ownBarberId: null }), null);
  assert.equal(waitlistEntryVisible("all", null), true);
});
