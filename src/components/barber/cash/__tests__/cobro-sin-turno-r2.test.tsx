/* ═══════════════════════════════════════════════════════════════════════
   Cobrar sin abrir caja · vuelta 2 (revisión ws6-t3): los diálogos.

     npx tsx --tsconfig tsconfig.test.json --test \
       "src/components/barber/cash/__tests__/cobro-sin-turno-r2.test.tsx"

   Sin base de datos ni navegador: componentes pintados en node.
   ═══════════════════════════════════════════════════════════════════════ */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { getBarberDict } from "@/i18n/dictionaries/barber";
import type { Dictionary } from "@/i18n/t";
import { CloseSessionModal, OpenSessionModal } from "../session-modals";

function cajaDict(locale: "es" | "en"): Dictionary {
  return (getBarberDict(locale) as unknown as { barber: { caja: Dictionary } }).barber.caja;
}
const texto = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const noop = () => {};
const TZ = "America/Mexico_City";

function turno(over: Record<string, unknown> = {}) {
  return {
    session: {
      id: "s1", openedAt: "2026-12-02T15:00:00.000Z", closedAt: null, openedByName: "Rita", closedByName: null,
      openingAmount: 0, expectedAmount: null, countedAmount: null, difference: null, notes: null,
      ticketCount: 2, cancelledCount: 0, salesTotal: 300, tipsTotal: 0, auto: true, autoClosed: false, ...over,
    },
    byMethod: {
      CASH: { count: 2, subtotal: 300, tip: 0, total: 300 },
      CARD: { count: 0, subtotal: 0, tip: 0, total: 0 },
      SPEI: { count: 0, subtotal: 0, tip: 0, total: 0 },
      STRIPE: { count: 0, subtotal: 0, tip: 0, total: 0 },
    },
    cashTips: 0,
    expectedCash: 300,
    sales: [],
  } as unknown as Parameters<typeof CloseSessionModal>[0]["summary"];
}
const cerrar = (locale: "es" | "en", fondo: Parameters<typeof CloseSessionModal>[0]["fondo"], summary = turno()) =>
  renderToStaticMarkup(<CloseSessionModal dict={cajaDict(locale)} summary={summary} tz={TZ} fondo={fondo} onClose={noop} onDone={noop} />);

test("M1: cortar un turno que se abrió solo pregunta por el fondo del último corte y ofrece ponerlo (es y en)", () => {
  const es = cerrar("es", { suggested: 1000, uncounted: null });
  assert.match(texto(es), /El último corte dejó \$1,000\.00 en el cajón y este turno empezó en \$0\.00\. ¿Pones ese fondo antes de cortar\?/);
  assert.match(texto(es), /Poner \$1,000\.00 de fondo/);
  assert.match(es, /data-poner-fondo-al-cortar/);
  assert.match(texto(cerrar("en", { suggested: 1000, uncounted: null })), /The last close left \$1,000\.00 in the drawer.*Set a float of \$1,000\.00/);
  const suma = texto(cerrar("es", { suggested: 1300, uncounted: { amount: 300, sessions: 2 }, left: 1000 }));
  assert.match(suma, /dejó \$1,000\.00 en el cajón, quedaron \$300\.00 en efectivo sin contar .*¿Pones \$1,300\.00 de fondo antes de cortar\?/);
});

test("M1: sin fondo que cuidar, o en un turno a mano, no pregunta nada", () => {
  for (const html of [
    cerrar("es", null),
    cerrar("es", { suggested: null, uncounted: null }),
    cerrar("es", { suggested: 0, uncounted: null }),
    cerrar("es", { suggested: 1000, uncounted: null }, turno({ auto: false })),
  ]) {
    assert.doesNotMatch(html, /data-cortar-sin-fondo/);
  }
});

test("m2: el corte avisa del efectivo sin contar (singular y plural); sin nada, no", () => {
  const uno = cerrar("es", { suggested: null, uncounted: { amount: 300, sessions: 1 } });
  assert.match(uno, /data-sin-contar/);
  assert.match(texto(uno), /Hay \$300\.00 en efectivo sin contar, de 1 turno que se cerró solo/);
  assert.match(texto(cerrar("es", { suggested: null, uncounted: { amount: 300, sessions: 2 } })), /de 2 turnos que se cerraron solos/);
  assert.match(texto(cerrar("en", { suggested: null, uncounted: { amount: 300, sessions: 2 } })), /from 2 shifts that closed by themselves/);
  assert.doesNotMatch(cerrar("es", { suggested: null, uncounted: null }), /data-sin-contar/);
  assert.doesNotMatch(cerrar("es", { suggested: null, uncounted: { amount: -20, sessions: 1 } }), /data-sin-contar/, "si salió más de lo que entró no hay efectivo que avisar");
});

test("m2: Caja enseña lo no contado y el cobro tras el corte; el ticket se lo dice a quien cobra", () => {
  const caja = readFileSync("src/components/barber/cash/caja-client.tsx", "utf8");
  assert.match(caja, /state\.uncounted && state\.uncounted\.amount > 0[\s\S]{0,200}data-sin-contar/);
  assert.match(caja, /state\.afterCutAt &&[\s\S]{0,160}data-tras-corte/);
  assert.match(readFileSync("src/components/barber/cash/ticket-modal.tsx", "utf8"), /result\.newSessionAfterCut \?[\s\S]{0,200}t\("ticket\.afterCut"/);
  assert.match(readFileSync("src/app/api/barber/cash-sessions/close/route.ts", "utf8"), /confirmDifference: body\.confirmDifference/);
});

test("m5: «Poner fondo» tiene título, explicación y botón propios y dice que los tickets se conservan", () => {
  const pinta = (locale: "es" | "en", adopt: { tickets: number } | null) =>
    renderToStaticMarkup(<OpenSessionModal dict={cajaDict(locale)} suggested={1000} adopt={adopt} onClose={noop} onDone={noop} />);
  const es = texto(pinta("es", { tickets: 3 }));
  assert.match(es, /^Poner fondo /);
  assert.match(es, /Los 3 tickets ya cobrados se conservan y entran a tu corte: no se abre otro turno\./);
  assert.match(es, /Poner fondo$/);
  assert.doesNotMatch(es, /Abrir turno/);
  assert.match(texto(pinta("es", { tickets: 1 })), /El ticket ya cobrado se conserva/);
  const en = texto(pinta("en", { tickets: 3 }));
  assert.match(en, /The 3 tickets already charged are kept/);
  assert.doesNotMatch(en, /Open shift/);
  const abrir = texto(pinta("es", null));
  assert.match(abrir, /Abrir turno/);
  assert.doesNotMatch(abrir, /se conserva/);
});

test("m5: la propuesta explica de dónde sale cuando suma efectivo sin contar", () => {
  const html = texto(
    renderToStaticMarkup(<OpenSessionModal dict={cajaDict("es")} suggested={1300} uncounted={{ amount: 300, sessions: 1 }} left={1000} onClose={noop} onDone={noop} />),
  );
  assert.match(html, /Son \$1,000\.00 del último corte y \$300\.00 en efectivo sin contar .*: \$1,300\.00/);
});
