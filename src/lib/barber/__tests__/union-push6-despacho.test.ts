// ═══════════════════════════════════════════════════════════════════════
// UNIÓN push6 (ws6-t5, parte 3): lista de espera (idea 7) y automáticos
// (ideas 4, 5 y 6) en el MISMO despacho de WhatsApp.
//
//   npx tsx --test src/lib/barber/__tests__/union-push6-despacho.test.ts
// ═══════════════════════════════════════════════════════════════════════
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { WAITLIST_MARK_PREFIX, isWaitlistOfferRow, waitlistMayMessage, waitlistOfferMark } from "../lista-espera-core";
import { AUTO_MSG_MARK_PREFIX, isAutoMsgRow } from "../automaticos-core";
import { BARBER_WA_OPT_OUT_KEY, BARBER_WA_TEMPLATES } from "../whatsapp-core";

const WA = readFileSync(path.join(__dirname, "..", "whatsapp.ts"), "utf8");

test("marcas: cada fila es de UNA sola clase (nunca las dos), así no se reclama ni se cuenta dos veces", () => {
  assert.ok(!WAITLIST_MARK_PREFIX.startsWith(AUTO_MSG_MARK_PREFIX) && !AUTO_MSG_MARK_PREFIX.startsWith(WAITLIST_MARK_PREFIX));
  const espera = waitlistOfferMark("of_1");
  assert.equal(isWaitlistOfferRow(espera), true);
  assert.equal(isAutoMsgRow(espera), false);
  for (const auto of ["auto:msg:resena:s1", "auto:msg:yatetoca:c1_2026-10-01", "auto:msg:cumple:c1_2026"]) {
    assert.equal(isAutoMsgRow(auto), true, auto);
    assert.equal(isWaitlistOfferRow(auto), false, auto);
  }
  // Ninguna choca con la tarjeta de estrellas (auto:tarjeta:).
  assert.equal(isWaitlistOfferRow("auto:tarjeta:x"), false);
  assert.equal(isAutoMsgRow("auto:tarjeta:x"), false);
});

test("despacho: la pasada encola las dos (cada una con su puerta) y el emisor reconoce y relee las dos", () => {
  assert.match(WA, /queued \+= await scheduleWaitlistOffersFor\(shop\.id\);\s*\n[\s\S]{0,300}queued \+= await scheduleAutoMessagesFor\(shop\.id\);/);
  assert.match(WA, /if \(isWaitlistOfferRow\(templateName\)\) return "waitlistOffer";\s*\n[\s\S]{0,200}if \(isAutoMsgRow\(templateName\)\) return "autoMessage";/);
  assert.match(WA, /planDelivery\(shop, row, kind, appt, stars, waitlist, auto\)/);
  // La razón de «ya no aplica» mira las dos; la pausa de noche (automáticos) va ANTES del reclamo y del cupo.
  assert.match(WA, /kind === "waitlistOffer" && !waitlist\s*\n\s*\? "[^"]+"\s*\n\s*: autoPlan\?\.state === "stale"/);
  const hold = WA.indexOf('if (autoPlan?.state === "hold") return { outcome: "busy", error: null };');
  const quota = WA.indexOf('if (!opts.hasQuota) return { outcome: "noQuota", error: null };');
  const claim = WA.indexOf("// ── Reclamo: de aquí en adelante la fila es de ESTA pasada");
  assert.ok(hold > 0 && hold < quota && quota < claim, "hold → cupo → reclamo");
  // El cupo del plan se descuenta por cada envío, sea de la clase que sea.
  assert.match(WA, /hasQuota: room > 0,[\s\S]{0,120}if \(outcome === "sent"\) \{\s*\n\s*sent\+\+;\s*\n\s*room--;/);
});

test("catálogo: las plantillas de lista de espera y de automáticos, una vez cada una y antes del aviso al dueño", () => {
  const names = BARBER_WA_TEMPLATES.map((t) => t.name);
  for (const n of ["dc_barber_lista_espera", "dc_barber_resena_google", "dc_barber_ya_te_toca"]) {
    assert.equal(names.filter((x) => x === n).length, 1, n);
  }
  assert.equal(BARBER_WA_TEMPLATES[BARBER_WA_TEMPLATES.length - 1].kind, "ownerOrder");
});

test("bajas en la lista de espera: no a bloqueados ni a quien se dio de baja, al encolar Y al mandar", () => {
  assert.equal(waitlistMayMessage(null), true, "sin ficha: es un teléfono nuevo de la reserva o del mostrador");
  assert.equal(waitlistMayMessage({ blockedAt: null, preferences: null }), true);
  assert.equal(waitlistMayMessage({ blockedAt: new Date(), preferences: null }), false);
  assert.equal(waitlistMayMessage({ blockedAt: null, preferences: { [BARBER_WA_OPT_OUT_KEY]: { at: "2026-11-17T10:00:00Z" } } }), false);
  assert.equal(waitlistMayMessage({ blockedAt: null, preferences: { otra: true } }), true);
  const espera = readFileSync(path.join(__dirname, "..", "lista-espera.ts"), "utf8");
  // Encolado.
  assert.match(espera, /clients\.filter\(\(c\) => !waitlistMayMessage\(c\)\)/);
  // Envío (waitlistOfferForSend): se relee la ficha del teléfono de la entrada.
  const send = espera.slice(espera.indexOf("export async function waitlistOfferForSend"));
  assert.match(send, /where: \{ barbershopId: args\.barbershopId, phone: row\.clientPhone \}[\s\S]{0,120}if \(!waitlistMayMessage\(client\)\) return null;/);
});
