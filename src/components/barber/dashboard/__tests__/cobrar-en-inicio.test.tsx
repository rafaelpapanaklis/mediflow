// «Cobrar» en Inicio (ws6-t2, 3-dic-2026): el botón y el puente, sin base.
//   npx tsx --tsconfig tsconfig.test.json --test src/components/barber/dashboard/__tests__/cobrar-en-inicio.test.tsx
import Module from "node:module";
{
  const M = Module as unknown as { _load: (r: string, ...rest: unknown[]) => unknown };
  const real = M._load;
  M._load = function (r: string, ...rest: unknown[]) {
    if (r === "next/navigation") return { useRouter: () => ({ push() {}, refresh() {} }), usePathname: () => "/barber/inicio" };
    return real.call(this, r, ...rest);
  };
}
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { BarberRole } from "@prisma/client";
import { getBarberDict, getBarberT } from "@/i18n/dictionaries/barber";
import type { Dictionary } from "@/i18n/t";
import { canChargeAtRegister } from "@/lib/barber/permissions";

const leer = (f: string) => readFileSync(f, "utf8");
const CASH = { cash: true };

test("quién ve «Cobrar»: el mismo permiso que en Caja (ver caja + cobrar) y un plan con caja", () => {
  const puede = (role: BarberRole, permissionsOverride: string[] = [], features: Record<string, boolean> = CASH) =>
    canChargeAtRegister({ role, permissionsOverride }, features);
  for (const role of ["OWNER", "MANAGER", "RECEPTION"] as BarberRole[]) {
    assert.equal(puede(role), true, role);
    assert.equal(puede(role, [], { cash: false }), false, `${role} sin caja en el plan`);
    assert.equal(puede(role, [], {}), false);
  }
  assert.equal(puede("BARBER"), false, "el Barbero no cobra");
  assert.equal(puede("BARBER", ["cash.view", "cash.manage"]), true, "salvo que se lo prendan");
  assert.equal(puede("RECEPTION", ["cash.view"]), false, "solo ver la caja no basta");
  assert.equal(puede("RECEPTION", ["cash.manage"]), false, "sin «Ver caja» tampoco entra a Caja");
});

test("el botón sale a la izquierda de «Actualizar», chico y con ícono; sin permiso no sale nada", async () => {
  const { InicioAcciones } = await import("../inicio-acciones");
  for (const l of ["es", "en"] as const) {
    const d = getBarberDict(l).barber as Dictionary;
    const t = getBarberT(l);
    const labels = {
      charge: t("barber.inicio.charge"), opening: t("barber.inicio.chargeOpening"), chargeError: t("barber.inicio.chargeError"),
      refresh: t("barber.inicio.refresh"), refreshing: t("barber.inicio.refreshing"),
    };
    const cobro = { cajaDict: d.caja as Dictionary, starsDict: d.estrellas as Dictionary, cobrosDict: d.cobros as Dictionary, locale: l, timezone: "America/Mexico_City" };
    const con = renderToStaticMarkup(<InicioAcciones cobro={cobro} labels={labels} />);
    const boton = con.match(/<button[^>]*data-accion="cobrar-inicio"[^>]*>(.*?)<\/button>/);
    assert.ok(boton, "hay botón");
    assert.match(boton[0], /btn-new--sm/);
    assert.match(boton[1], /<svg/);
    assert.ok(con.indexOf("cobrar-inicio") < con.indexOf(labels.refresh), "a la izquierda");
    assert.equal(labels.charge, t("barber.caja.status.charge"), "la misma palabra que en Caja");
    assert.doesNotMatch(con, /href=/, "no navega");
    const sin = renderToStaticMarkup(<InicioAcciones cobro={null} labels={labels} />);
    assert.doesNotMatch(sin, /cobrar-inicio/);
    assert.match(sin, new RegExp(labels.refresh));
    for (const x of ["charge", "chargeIn", "chargeOpening", "chargeError"]) {
      const s = t(`barber.inicio.${x}`, { sede: "Norte" });
      assert.ok(s && !s.startsWith("barber."), x);
      assert.doesNotMatch(s, /cl[ií]nic/i);
    }
    assert.match(t("barber.inicio.chargeIn", { sede: "Norte" }), /Norte$/);
  }
});

test("abre el MISMO ticket que Caja → Cobrar: TicketModal sin cita ni cliente, por el puente de siempre", () => {
  const acciones = leer("src/components/barber/dashboard/inicio-acciones.tsx");
  assert.match(acciones, /import\("@\/components\/barber\/clients\/client-charge-bridge"\)/);
  assert.match(acciones, /clientId=\{null\}/);
  assert.match(acciones, /onCharged=\{\(\) => cobrado\(open\)\}/);
  assert.match(acciones, /function cobrado[\s\S]{0,220}\n    refresh\(\);\n  \}/, "al cobrar, Inicio se refresca");
  assert.doesNotMatch(acciones, /router\.push|href=/, "sin navegar a Caja");
  assert.doesNotMatch(acciones, /onDraftSaved/, "como en Caja: sin «Guardar sin cobrar»");
  const puente = leer("src/components/barber/clients/client-charge-bridge.tsx");
  assert.match(puente, /import \{ TicketModal \} from "@\/components\/barber\/cash\/ticket-modal"/);
  assert.match(puente, /appointment=\{null\}/);
  const caja = leer("src/components/barber/cash/caja-client.tsx");
  assert.match(caja, /import \{ TicketModal \} from "\.\/ticket-modal"/);
  assert.match(caja, /kind: "ticket", appointment: null/);
});

test("R3: cerrar o un error también refrescan, y un cobro que termina con la ventana cerrada avisa con el texto de Caja", () => {
  const a = leer("src/components/barber/dashboard/inicio-acciones.tsx");
  assert.match(a, /function cerrar\(\) \{\n    mostrar\(0\);\n    refreshWhenOnline\(\);/);
  assert.match(a, /onClose=\{cerrar\}/);
  assert.match(a, /if \(openRef\.current !== n && cobro\) toast\.success\(makeBarberT\(cobro\.cajaDict\)\("ticket\.success"\)\);/);
  assert.match(a, /if \(hay && !hubo\) refreshWhenOnline\(\);/);
  // El observador depende del error que pinta el ticket dentro de su diálogo.
  assert.match(leer("src/components/barber/cash/ticket-modal.tsx"), /\{error && <div className="bcaja-alert bcaja-alert--danger" role="alert">/);
  for (const l of ["es", "en"] as const) assert.ok(!getBarberT(l)("barber.caja.ticket.success").startsWith("barber."));
});

test("R2: el nombre de la sede se corta con «…» y va entero en el title", async () => {
  const { InicioAcciones } = await import("../inicio-acciones");
  const d = getBarberDict("es").barber as Dictionary;
  const charge = `Cobrar en ${"Barbería ".repeat(7).slice(0, 60)}`;
  const html = renderToStaticMarkup(
    <InicioAcciones
      cobro={{ cajaDict: d.caja as Dictionary, starsDict: {}, cobrosDict: {}, locale: "es", timezone: "America/Mexico_City" }}
      labels={{ charge, opening: "…", chargeError: "x", refresh: "Actualizar", refreshing: "…" }}
    />,
  );
  assert.ok(html.includes(`title="${charge}"`));
  assert.ok(html.includes(`<span class="bdash-cobrar__txt">${charge}</span>`));
  const css = leer("src/components/barber/dashboard/dashboard.css");
  assert.match(css, /\.bdash-cobrar \{ min-width: 0; max-width: 100%; \}/);
  assert.match(css, /\.bdash-cobrar__txt \{[^}]*overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/);
});
