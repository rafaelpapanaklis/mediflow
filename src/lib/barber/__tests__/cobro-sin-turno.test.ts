// Cobrar sin abrir caja (ws6-t2, 2-dic-2026): lo puro y las pantallas (sin base).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { AUTO_CLOSED_NOTE, AUTO_OPENED_NOTE, isAutoClosedSession, isAutoSession, stripAutoNotes } from "@/lib/barber/turno-auto-core";

const leer = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8");

test("la marca: solo cuenta como primera línea; una nota normal nunca es automática", () => {
  assert.equal(isAutoSession(null), false);
  assert.equal(isAutoSession("turno mañana"), false);
  assert.equal(isAutoSession(`mañana\n${AUTO_OPENED_NOTE}`), false);
  assert.equal(isAutoSession(AUTO_OPENED_NOTE), true);
  assert.equal(isAutoSession(`${AUTO_OPENED_NOTE}\nfaltó cambio`), true);
});

test("lo que ve la gente: sin las líneas del sistema, con su nota intacta", () => {
  assert.equal(stripAutoNotes(null), null);
  assert.equal(stripAutoNotes("una\ndos"), "una\ndos");
  assert.equal(stripAutoNotes(AUTO_OPENED_NOTE), null);
  assert.equal(stripAutoNotes(`${AUTO_OPENED_NOTE}\nfaltó cambio\n${AUTO_CLOSED_NOTE}`), "faltó cambio");
});

test("cerrado solo = cerrado, sin conteo y con su marca; un corte contado a mano no lo es", () => {
  const notes = `${AUTO_OPENED_NOTE}\n${AUTO_CLOSED_NOTE}`;
  assert.equal(isAutoClosedSession({ notes, closedAt: new Date(), countedAmount: null }), true);
  assert.equal(isAutoClosedSession({ notes, closedAt: null, countedAmount: null }), false);
  assert.equal(isAutoClosedSession({ notes: AUTO_OPENED_NOTE, closedAt: new Date(), countedAmount: 100 }), false);
  assert.equal(isAutoClosedSession({ notes: null, closedAt: new Date(), countedAmount: null }), false);
});

test("los tres caminos de cobro (y «Entregar y cobrar») no preguntan por el turno ni ofrecen abrirlo", () => {
  for (const f of [
    "src/components/barber/clients/client-charge-bridge.tsx",
    "src/components/barber/agenda/charge-bridge.tsx",
    "src/components/barber/products/pedidos.tsx",
  ]) {
    const src = leer(f);
    for (const prohibido of ["cash-sessions", "OpenSessionModal", "noSession", "openSession"]) {
      assert.ok(!src.includes(prohibido), `${f} ya no usa ${prohibido}`);
    }
  }
  const caja = leer("src/components/barber/cash/caja-client.tsx");
  assert.ok(!/canManage && open && \(\s*<button[^>]*data-accion="cobrar"/.test(caja), "«Cobrar» de Caja no depende del turno");
  assert.ok(!caja.includes("disabled={!open}"), "«Cobrar» de una cita tampoco");
  assert.match(caja, /data-turno-auto/);
});

test("textos: existen en es y en, y el aviso «No hay turno abierto» ya no está en esos flujos", () => {
  for (const l of ["es", "en"]) {
    const caja = JSON.parse(leer(`src/i18n/dictionaries/barber/caja.${l}.json`));
    for (const k of ["auto", "setFloat", "autoClosed", "autoClosedBody"]) assert.ok(caja.status[k], `${l} status.${k}`);
    for (const k of ["auto", "autoClosed"]) assert.ok(caja.csv.cortes[k], `${l} csv.cortes.${k}`);
    assert.equal(caja.ticket.errorNoSession, undefined);
    assert.equal(caja.caja.needsSession, undefined);
    const cobros = JSON.parse(leer(`src/i18n/dictionaries/barber/cobros.${l}.json`));
    assert.equal(cobros.noSession, undefined);
    assert.ok(cobros.goCaja);
    const agenda = JSON.parse(leer(`src/i18n/dictionaries/barber/agenda.${l}.json`));
    const charge = agenda.charge;
    assert.ok(charge && charge.notPendingTitle);
    assert.equal(charge.noSessionTitle, undefined);
  }
});
