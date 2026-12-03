// Cobrar sin abrir caja, vuelta 3 (ws6-t2): lo que se ve.
//   node --import tsx --test src/components/barber/cash/__tests__/cobro-sin-turno-r3.test.tsx
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Dictionary } from "@/i18n/t";
import { CancelSaleModal, ChangeMethodModal, CloseSessionModal, OpenSessionModal } from "../session-modals";
import { DayList } from "../day-list";
import type { SaleRow } from "@/lib/barber/cash";
import { lineaDeCorreccion, puedeCorregirCerrados, turnoCorregible, type Correccion } from "@/lib/barber/correccion-core";
import { AUTO_CLOSED_NOTE, AUTO_OPENED_NOTE } from "@/lib/barber/turno-auto-core";

const dict = (l: "es" | "en"): Dictionary => JSON.parse(readFileSync(`src/i18n/dictionaries/barber/caja.${l}.json`, "utf8"));
const texto = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const noop = () => {};
const TZ = "America/Mexico_City";
const venta = { id: "v1", itemsSummary: "Corte", total: 150, paymentMethod: "CASH", kind: "sale" } as const;

test("R2-2: el fondo en negativo se entiende al abrir y al cortar (es y en), sin «−$» y con el fondo del corte tal cual", () => {
  const abrir = (l: "es" | "en", suggested: number, amount: number) =>
    texto(renderToStaticMarkup(<OpenSessionModal dict={dict(l)} suggested={suggested} uncounted={{ amount, sessions: 1 }} left={1000} onClose={noop} onDone={noop} />));
  assert.match(abrir("es", 650, -350), /El último corte dejó \$1,000\.00 y después salieron \$350\.00 en turnos que se cerraron solos: quedan \$650\.00/);
  assert.match(abrir("en", 650, -350), /The last close left \$1,000\.00 and \$350\.00 then went out .*: \$650\.00 remains/);
  const nada = abrir("es", 0, -1200);
  assert.match(nada, /El último corte dejó \$1,000\.00 y después salieron \$1,200\.00 .*más de lo que había: por eso se propone \$0\.00/);
  assert.match(abrir("en", 0, -1200), /more than there was: that's why \$0\.00 is suggested/);
  for (const t of [abrir("es", 650, -350), nada]) assert.doesNotMatch(t, /−\$|-\$|sin contar/);
  assert.match(abrir("es", 1300, 300), /Son \$1,000\.00 del último corte y \$300\.00 en efectivo sin contar/, "en positivo, como antes");

  const turno = {
    session: { id: "s1", openedAt: "2026-12-02T15:00:00.000Z", openingAmount: 0, auto: true, autoClosed: false, notes: null, closedAt: null },
    byMethod: Object.fromEntries(["CASH", "CARD", "SPEI", "STRIPE"].map((m) => [m, { count: 0, total: 0, tips: 0 }])),
    cashTips: 0, expectedCash: 0, sales: [], movements: [], movementsReady: true,
    resumen: { esperado: { opening: 0, cashSales: 0, cashIn: 0, expenses: 0, withdrawals: 0, payouts: 0, refunds: 0, expected: 0 } },
  } as unknown as Parameters<typeof CloseSessionModal>[0]["summary"];
  const cortar = (l: "es" | "en", suggested: number, amount: number, opening = 0) =>
    texto(renderToStaticMarkup(
      <CloseSessionModal dict={dict(l)} summary={{ ...turno, session: { ...turno.session, openingAmount: opening } }} tz={TZ} fondo={{ suggested, uncounted: { amount, sessions: 1 }, left: 1000 }} onClose={noop} onDone={noop} />,
    ));
  assert.match(cortar("es", 650, -350), /dejó \$1,000\.00 en el cajón, después salieron \$350\.00 en turnos que se cerraron solos y este turno empezó en \$0\.00\. ¿Pones \$650\.00 de fondo/);
  assert.match(cortar("en", 650, -350), /\$350\.00 then went out in shifts that closed by themselves/);
  assert.match(cortar("es", 0, -1200, 200), /salieron \$1,200\.00 .*más de lo que había\. Este turno empezó en \$200\.00\. ¿Pones \$0\.00/);
});

test("D1: corregir pide el motivo y dice que queda escrito; con el turno abierto, el diálogo de siempre", () => {
  const metodo = (l: "es" | "en", correction: boolean) => renderToStaticMarkup(<ChangeMethodModal dict={dict(l)} sale={venta} correction={correction} onClose={noop} onDone={noop} />);
  assert.match(metodo("es", true), /data-motivo-correccion/);
  assert.match(texto(metodo("es", true)), /queda escrito en el corte quién lo hizo, cuándo, qué cambió y por qué/);
  assert.match(texto(metodo("en", true)), /the close records who did it, when, what changed and why/);
  assert.doesNotMatch(metodo("es", false), /data-motivo-correccion|data-correccion/);
  assert.match(texto(metodo("es", false)), /Solo mientras el turno esté abierto/);
  const cancelar = (correction: boolean) => renderToStaticMarkup(<CancelSaleModal dict={dict("es")} sale={venta} correction={correction} onClose={noop} onDone={noop} />);
  assert.match(cancelar(true), /data-correccion/);
  assert.doesNotMatch(cancelar(false), /data-correccion/);
});

test("D1: el detalle del corte solo ofrece corregir si el servidor lo dice; Cortes y la ficha van con él", () => {
  const detalle = readFileSync("src/components/barber/cash/session-detail.tsx", "utf8");
  assert.match(detalle, /const canCorrect = data\?\.canCorrect === true;/);
  assert.match(detalle, /readOnly=\{!canCorrect\} canManage=\{canCorrect\}/);
  assert.match(readFileSync("src/components/barber/cash/cortes-tab.tsx", "utf8"), /r\.autoClosed && r\.notes \?[\s\S]{0,60}tabs\.corrected/);
  const ficha = readFileSync("src/components/barber/clients/client-sales.tsx", "utf8");
  assert.match(ficha, /const editable = row\.sessionOpen \|\| row\.correctable;/);
  assert.equal(ficha.match(/correction=\{!modal\.row\.sessionOpen\}/g)?.length, 2);
  const s = { id: "v1", createdAt: "2026-12-01T15:00:00.000Z", clientName: null, barberName: null, itemsSummary: "Corte", soldByName: "D", paymentMethod: "CASH", total: 150, tip: 0, cancelled: false, kind: "sale", methodChanges: [] } as unknown as SaleRow;
  const lista = (can: boolean) =>
    renderToStaticMarkup(<DayList dict={dict("es")} sales={[s]} movements={[]} tz={TZ} readOnly={!can} canManage={can} onCancelSale={noop} onChangeMethod={noop} />);
  assert.match(lista(true), /Cancelar ticket[\s\S]*|aria-label="Cambiar método de pago"/);
  assert.doesNotMatch(lista(false), /Cambiar método de pago/);
});

test("D1 (reglas puras): quién, hasta cuándo y una sola línea aunque el motivo traiga saltos", () => {
  assert.equal(puedeCorregirCerrados({ role: "OWNER" }), true);
  assert.equal(puedeCorregirCerrados({ role: "OWNER", verComo: null }), true);
  assert.equal(puedeCorregirCerrados({ role: "OWNER", verComo: { id: "x" } }), false);
  for (const role of ["MANAGER", "RECEPTION", "BARBER"]) assert.equal(puedeCorregirCerrados({ role }), false);
  const closedAt = new Date("2026-12-02T05:59:59.999Z");
  const solo = { notes: `${AUTO_OPENED_NOTE}\n${AUTO_CLOSED_NOTE}`, closedAt, countedAmount: null };
  const en = (ms: number) => new Date(closedAt.getTime() + ms);
  const D = 86_400_000;
  assert.equal(turnoCorregible(solo, en(0)), "si");
  assert.equal(turnoCorregible(solo, en(7 * D)), "si");
  assert.equal(turnoCorregible(solo, en(7 * D + 1)), "vencido");
  assert.equal(turnoCorregible({ ...solo, countedAmount: 0 }, en(D)), "no", "alguien lo contó");
  assert.equal(turnoCorregible({ ...solo, closedAt: null }, en(D)), "no");
  assert.equal(turnoCorregible({ ...solo, notes: "Nota del cajero" }, en(D)), "no", "a mano");
  const c: Correccion = {
    cuando: "02/12/2026 10:15", quien: "Ana", ticket: { folio: "ABC123", que: "Corte", total: "150.00", metodo: "CASH" },
    accion: { k: "cancelar" }, motivo: "uno\n[turno-auto] dos", esperadoAntes: "300.00", esperadoDespues: "150.00",
  };
  const l = lineaDeCorreccion(c);
  assert.equal(l.split("\n").length, 1);
  assert.equal(l, "Corrección 02/12/2026 10:15 · Ana canceló el ticket ABC123 (Corte, $150.00, Efectivo). Motivo: uno [turno-auto] dos. Esperado: $300.00 → $150.00.");
  assert.match(lineaDeCorreccion({ ...c, accion: { k: "metodo", a: "SPEI" } }), /cambió el ticket ABC123 \(Corte, \$150\.00\) de Efectivo a Transferencia\./);
});

test("D2: vender una tarjeta de regalo no exige turno; los textos de membresías y anticipos ya no piden abrirlo", () => {
  const regalo = readFileSync("src/components/barber/cash/regalo-tab.tsx", "utf8");
  assert.match(regalo, /canSellNow=\{hasOpenSession \|\| opensAlone\}/);
  assert.match(readFileSync("src/components/barber/cash/caja-client.tsx", "utf8"), /opensAlone=\{canManage && state\.chargeOpens !== false\}/);
  const es = readFileSync("src/i18n/dictionaries/barber/membresias.es.json", "utf8");
  const en = readFileSync("src/i18n/dictionaries/barber/membresias.en.json", "utf8");
  assert.doesNotMatch(es, /Sin turno abierto no se puede/);
  assert.doesNotMatch(en, /without an open shift/);
  assert.match(es, /"warning": "Antes de confirmar: necesitas un turno abierto en Caja\./, "devolver sí lo pide");
});
