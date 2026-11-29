/**
 * ws1-t11 arreglos1 — «los montos no cambian según la pantalla», cuando la cifra NO llega.
 *
 * M1 (t12): con d216dd028, si «lo que aún no se debe» fallaba o se colgaba, la cabecera se quedaba en
 * «Cobrar …» gris para siempre y los «Estado de cuenta» en «…». Ahora, con la lectura fallida:
 *   · la cabecera dice «Cobrar» SIN cifra y ACTIVO (cobra la factura con saldo, o abre «Cobrar hoy»);
 *   · los tres «Estado de cuenta» (lateral, Facturación, Resumen) dicen «—» y «No se pudo calcular lo que
 *     se debe · Reintentar».
 * m3 (t12): el riel de Ortodoncia dice «Saldo del tratamiento» en neutro y «Vencido $Y» en rojo debajo
 * (como PatientHeaderG16), no «Saldo $25,000» en rojo.
 *
 * Se PINTAN los componentes de verdad (renderToStaticMarkup). Con d216dd028 fallan.
 * Run: npx tsx --tsconfig tsconfig.test.json --test src/components/dashboard/patient-detail/__tests__/montos-sin-cifra.test.tsx
 */
import Module from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

const SRC = join(__dirname, "..", "..", "..", "..");
const dict = JSON.parse(readFileSync(join(SRC, "i18n/dictionaries/es.json"), "utf8")) as Record<string, unknown>;
function t(clave: string, vars?: Record<string, unknown>): string {
  let nodo: unknown = dict;
  for (const parte of clave.split(".")) nodo = (nodo as Record<string, unknown> | undefined)?.[parte];
  if (nodo && typeof nodo === "object") nodo = (nodo as Record<string, string>)[Number(vars?.count) === 1 ? "one" : "other"];
  if (typeof nodo !== "string") return clave;
  return nodo.replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? ""));
}

const M = Module as unknown as { _load: (request: string, parent: unknown, isMain: boolean) => unknown };
const cargarOriginal = M._load;
const clasesTalCual = new Proxy({}, { get: (_, k) => String(k) });
const Nada = () => null;
M._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.endsWith(".module.css")) return { __esModule: true, default: clasesTalCual };
  if (request.endsWith("i18n/i18n-provider")) return { useT: () => t, useLocale: () => "es" };
  if (request === "next/navigation") return { useRouter: () => ({ push() {}, refresh() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() };
  if (request.endsWith("portales-rediseno/ropa")) return { ROPA_MENU_FICHA: { caja: "ropaMenuFicha" } };
  if (request.endsWith("inbox/start-conversation-modal")) return { StartConversationModal: Nada };
  return cargarOriginal.call(this, request, parent, isMain);
};

const { botonCobrarCabecera } = require("../boton-cobrar-cabecera") as typeof import("../boton-cobrar-cabecera");
const { HeroCard } = require("../hero-card") as typeof import("../hero-card");
const { SideCards } = require("../side-cards") as typeof import("../side-cards");
const { BillingTab } = require("../billing-tab") as typeof import("../billing-tab");
const { RightRail } = require("../../../specialties/orthodontics/redesign/sidebar/RightRail") as typeof import("../../../specialties/orthodontics/redesign/sidebar/RightRail");

const nada = () => {};
const NO_SE_CALCULO = t("patients.sideCards.noSeCalculoDebe");
const REINTENTAR = t("patients.sideCards.reintentar");
const COBRAR = t("patients.heroCard.charge");
const sinEtiquetas = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;| /g, " ").replace(/\s+/g, " ");

// ── La decisión del botón (pura) ─────────────────────────────────────────
test("botón de la cabecera: con la cifra, mientras llega y cuando FALLA", () => {
  assert.deepEqual(botonCobrarCabecera({ pendingBalance: 5000, hayCobrarHoy: true }), { texto: "monto", accion: "cobrar", desactivado: false, destacado: true });
  assert.deepEqual(botonCobrarCabecera({ pendingBalance: 0, hayCobrarHoy: true }), { texto: "cobrarHoy", accion: "cobrarHoy", desactivado: false, destacado: false });
  assert.deepEqual(botonCobrarCabecera({ pendingBalance: null, hayCobrarHoy: true, haySaldoDeFacturas: true }), { texto: "cargando", accion: null, desactivado: true, destacado: false }, "mientras llega: espera");
  // M1: falló → ACTIVO, sin cifra; cobra la factura con saldo, o «Cobrar hoy» si no hay saldo.
  assert.deepEqual(botonCobrarCabecera({ pendingBalance: null, saldoNoCalculado: true, haySaldoDeFacturas: true, hayCobrarHoy: true }), { texto: "cobrar", accion: "cobrar", desactivado: false, destacado: false });
  assert.deepEqual(botonCobrarCabecera({ pendingBalance: null, saldoNoCalculado: true, haySaldoDeFacturas: false, hayCobrarHoy: true }), { texto: "cobrar", accion: "cobrarHoy", desactivado: false, destacado: false });
});

// ── Cabecera ─────────────────────────────────────────────────────────────
const paciente = {
  id: "p1", firstName: "Diego", lastName: "Hernández", patientNumber: "00002", gender: "M", dob: "1995-05-05",
  phone: null, email: null, bloodType: null, status: "ACTIVE", allergies: [], chronicConditions: [], currentMedications: [],
};
const cabecera = (props: Record<string, unknown>) =>
  renderToStaticMarkup(
    <HeroCard
      patient={paciente as any} nextAppointment={null} lastVisitDate={null} visitCount={0} portalUrl={null}
      onEdit={nada} onStartConsult={nada} onReschedule={nada} onCharge={nada} onCobrarHoy={nada}
      pendingBalance={null} {...(props as any)}
    />,
  );
const botonCobrar = (html: string) => html.match(/<button[^>]*data-cobrar-cabecera[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";

test("cabecera: con la lectura FALLIDA, «Cobrar» activo y sin cifra (antes: «Cobrar …» gris para siempre)", () => {
  const b = botonCobrar(cabecera({ pendingBalance: null, saldoNoCalculado: true, haySaldoDeFacturas: true }));
  assert.ok(b, "está el botón");
  assert.doesNotMatch(b, /disabled/, "activo");
  assert.equal(sinEtiquetas(b).trim(), COBRAR, "dice «Cobrar», sin «…» y sin cifra");
  assert.doesNotMatch(b, /\$/);
});

test("cabecera: mientras llega, «Cobrar …» desactivado; con la cifra, «Cobrar $5,000»", () => {
  const cargando = botonCobrar(cabecera({ pendingBalance: null }));
  assert.match(cargando, /disabled/);
  assert.match(sinEtiquetas(cargando), /Cobrar …/);
  const listo = botonCobrar(cabecera({ pendingBalance: 5000 }));
  assert.doesNotMatch(listo, /disabled/);
  assert.match(sinEtiquetas(listo), /Cobrar \$5,000/);
});

// ── Estado de cuenta: lateral ────────────────────────────────────────────
const lateral = (finance: Record<string, unknown>) =>
  renderToStaticMarkup(
    <SideCards
      finance={{ total: 35000, paid: 10000, balance: 0, pct: 29, ...finance } as any}
      patientId="p1" patientName="Diego" patientPhone={null}
      onCharge={nada} onOpenBilling={nada} onCobrarHoy={nada} puedeCobrar canViewBilling
      {...({} as any)}
    />,
  );

test("Estado de cuenta (lateral): con FALLO, «—» y «No se pudo calcular lo que se debe · Reintentar»; nunca un número", () => {
  const html = lateral({ fallo: true, onReintentar: nada, aunNoSeDebe: 0 });
  const fila = html.match(/data-saldo-pendiente[\s\S]*?<\/div>/)?.[0] ?? "";
  assert.match(sinEtiquetas(fila), /Saldo pendiente — /);
  assert.match(html, /data-debe-sin-calcular/);
  assert.ok(sinEtiquetas(html).includes(`${NO_SE_CALCULO} · ${REINTENTAR}`));
  assert.match(html, new RegExp(`<button type="button"[^>]*>${REINTENTAR}</button>`), "«Reintentar» es un botón");
});

test("Estado de cuenta (lateral): mientras carga «…» y sin aviso de fallo", () => {
  const html = lateral({ cargando: true });
  assert.match(sinEtiquetas(html.match(/data-saldo-pendiente[\s\S]*?<\/div>/)?.[0] ?? ""), /Saldo pendiente … /);
  assert.doesNotMatch(html, /data-debe-sin-calcular/);
});

// ── Estado de cuenta: Facturación (sin rediseño) ─────────────────────────
test("Facturación: con FALLO, «—» en «Saldo pendiente» y «No se pudo calcular lo que se debe · Reintentar»", () => {
  const html = renderToStaticMarkup(
    <BillingTab
      patientId="p1" invoices={[]} facturApiEnabled={false}
      summary={{ total: 35000, paid: 10000, balance: 0, fallo: true, onReintentar: nada }}
      onNewInvoice={nada} onOpenInvoice={nada} onChargeInvoice={nada} onStampInvoice={nada}
    />,
  );
  const texto = sinEtiquetas(html);
  assert.match(texto, /Saldo pendiente —/);
  assert.ok(texto.includes(`${NO_SE_CALCULO} · ${REINTENTAR}`));
  assert.doesNotMatch(texto, /Saldo pendiente \$/);
});

// ── Estado de cuenta: Resumen (rediseño) — el componente es grande: se lee su cableado ──
test("Resumen (rediseño): con FALLO, «—» + «No se pudo calcular lo que se debe · Reintentar» (cableado)", () => {
  const r = readFileSync(join(SRC, "components/dashboard/pacientes-rediseno/resumen.tsx"), "utf8");
  assert.match(r, /\{finanzas\.fallo \? "—" : finanzas\.cargando \? "…" : fmtMXNdec\(finanzas\.saldo\)\}/);
  assert.match(r, /\{finanzas\.fallo && \([\s\S]{0,200}data-debe-sin-calcular[\s\S]{0,200}patients\.sideCards\.noSeCalculoDebe[\s\S]{0,300}onClick=\{finanzas\.onReintentar\}/);
  const ficha = readFileSync(join(SRC, "app/dashboard/patients/[id]/patient-detail-client.tsx"), "utf8");
  assert.equal((ficha.match(/cargando: montosCargando, fallo: montosFallo, onReintentar: reintentarMontos/g) ?? []).length, 3, "los tres «Estado de cuenta» reciben el fallo y «Reintentar»");
  // rev2 m2: desde el PRIMER intento fallido (no al tercero), «Cobrar» sin cifra.
  assert.match(ficha, /saldoNoCalculado=\{montosFallo \|\| montosIntentoFallido\}\n\s*haySaldoDeFacturas=\{totalBalance > 0\}/, "la cabecera sabe que falló y si hay saldo en las facturas");
  const hook = readFileSync(join(SRC, "components/dashboard/patient-detail/use-lo-que-aun-no-se-debe.ts"), "utf8");
  assert.match(hook, /alFallarIntento: \(\) => \{ if \(!ctrl\.signal\.aborted\) setIntentoFallidoDe\(deAhora\); \}/);
  assert.match(hook, /intentoFallido: intentoFallidoDe === deAhora \|\| falloDe === deAhora/);
});

// ── m3: riel de Ortodoncia ───────────────────────────────────────────────
test("riel de Ortodoncia: «Saldo del tratamiento» en neutro y «Vencido $5,000» en rojo (como la cabecera G16)", () => {
  const panel = {
    invoice: { id: "f1" }, billingMode: "PRECIO_TOTAL", cobranza: null, saldoAFavor: 0,
    deuda: { porCobrar: 25000, delPlan: 25000, extras: 0, extrasCantidad: 0, vencido: 5000, facturado: 35000, pagado: 10000 },
  };
  const html = renderToStaticMarkup(
    <RightRail treatment={{} as any} panel={panel as any} nextAppointment={null} patientFlow={null} aiSuggestions={[]} whatsappRecent={[]} />,
  );
  const saldo = html.match(/Saldo del tratamiento<\/span><span class="([^"]*)">([^<]*)</);
  assert.ok(saldo, "dice «Saldo del tratamiento»");
  assert.equal(saldo![2], "$25,000");
  assert.doesNotMatch(saldo![1], /tonoPeligro/, "en neutro: no es lo que se debe hoy");
  const vencido = html.match(/>Vencido<\/span><span class="([^"]*)">([^<]*)</);
  assert.ok(vencido, "dice «Vencido»");
  assert.equal(vencido![2], "$5,000");
  assert.match(vencido![1], /tonoPeligro/, "lo vencido, en rojo");
  assert.doesNotMatch(html, />Saldo<\/span>/, "ya no «Saldo» a secas");
});

test("riel de Ortodoncia: al corriente (nada vencido) no pinta «Vencido» ni rojo", () => {
  const panel = { invoice: { id: "f1" }, billingMode: "PRECIO_TOTAL", cobranza: null, saldoAFavor: 0,
    deuda: { porCobrar: 20000, delPlan: 20000, extras: 0, extrasCantidad: 0, vencido: 0, facturado: 30000, pagado: 10000 } };
  const html = renderToStaticMarkup(<RightRail treatment={{} as any} panel={panel as any} nextAppointment={null} patientFlow={null} aiSuggestions={[]} whatsappRecent={[]} />);
  assert.doesNotMatch(html, />Vencido</);
  assert.doesNotMatch(html, /tonoPeligro/);
});
