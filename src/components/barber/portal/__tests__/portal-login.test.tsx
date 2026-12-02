// La entrada de «Mi cuenta» pintada de verdad (ws6-t2): qué ve el cliente
// con y sin contraseñas, y con y sin WhatsApp.
//
//   npx tsx --tsconfig tsconfig.test.json --test src/components/barber/portal/__tests__/portal-login.test.tsx
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { PortalLogin } from "../portal-login";
import { PortalCambiarContrasena } from "../portal-cambiar-contrasena";

const SHOP = {
  id: "s1", name: "Barbería Uno", slug: "uno", phone: "55 1234 5678", address: null, city: null, state: null,
  timezone: "America/Mexico_City", locale: "es", logoUrl: null, branchName: null,
};

const pintar = (p: Partial<Parameters<typeof PortalLogin>[0]>) =>
  renderToStaticMarkup(<PortalLogin slug="uno" shop={SHOP} codeTtlMin={10} {...p} />);

test("con contraseñas: teléfono + contraseña, «Crear mi cuenta», «olvidé» y el código como segunda opción", () => {
  const html = pintar({ passwordEnabled: true, codeEnabled: true });
  assert.match(html, /data-portal-modo="password"/);
  assert.match(html, /Entra a tu cuenta/);
  assert.match(html, /type="password"/);
  assert.match(html, /autoComplete="current-password"|autocomplete="current-password"/i);
  assert.match(html, /data-portal-link="olvide"/);
  assert.match(html, /data-portal-link="crear"/);
  assert.match(html, /data-portal-link="codigo"/);
  assert.match(html, /Entrar con un código por WhatsApp/);
});

test("con contraseñas y SIN código que llegue: no ofrece código; «olvidé» manda a pedirle una liga a la barbería", () => {
  const html = pintar({ passwordEnabled: true, codeEnabled: false });
  assert.match(html, /data-portal-link="olvide"/);
  assert.doesNotMatch(html, /data-portal-link="codigo"/);
  assert.match(html, /data-portal-link="crear"/);
  // La pantalla de «olvidé» sin código (el clic se prueba en navegador): su texto, en los dos idiomas.
  const es = JSON.parse(readFileSync("src/i18n/dictionaries/barber/reserva.es.json", "utf8"));
  const en = JSON.parse(readFileSync("src/i18n/dictionaries/barber/reserva.en.json", "utf8"));
  assert.match(es.portalCuenta.olvide.sinCodigo, /^Pídele a tu barbería que te mande una liga para entrar\./);
  assert.match(en.portalCuenta.olvide.sinCodigo, /^Ask your barbershop to send you a link/);
  assert.doesNotMatch(es.portalCuenta.login.muchosSinCodigo, /código/);
});

test("sin el SQL (contraseñas apagadas): la pantalla de siempre, solo código", () => {
  const html = pintar({ passwordEnabled: false });
  assert.match(html, /data-portal-modo="code"/);
  assert.match(html, /Entra con tu WhatsApp/);
  assert.match(html, /Mandarme el código/);
  assert.doesNotMatch(html, /type="password"/);
  assert.doesNotMatch(html, /Crear mi cuenta/);
});

test("en inglés también", () => {
  const html = renderToStaticMarkup(
    <PortalLogin slug="uno" shop={{ ...SHOP, locale: "en" }} codeTtlMin={10} passwordEnabled codeEnabled />,
  );
  assert.match(html, /Sign in to your account/);
  assert.match(html, /Create my account/);
  assert.doesNotMatch(html, /barber\.reserva\./, "ninguna clave sin traducir");
});

test("temporal: pide la nueva y su confirmación, sin la actual; voluntario con contraseña: pide la actual", () => {
  const temporal = renderToStaticMarkup(<PortalCambiarContrasena slug="uno" shop={SHOP} mode="temporal" passwordMin={8} />);
  assert.match(temporal, /Pon tu propia contraseña/);
  assert.match(temporal, /Barbería Uno/);
  assert.doesNotMatch(temporal, /dcb-portal-contrasena-actual/);
  assert.match(temporal, /dcb-portal-contrasena-nueva/);
  assert.match(temporal, /dcb-portal-contrasena-confirmar/);
  assert.doesNotMatch(temporal, /barber\.reserva\./);

  const voluntario = renderToStaticMarkup(
    <PortalCambiarContrasena slug="uno" shop={SHOP} mode="voluntario" passwordMin={8} askCurrent onCancel={() => {}} />,
  );
  assert.match(voluntario, /dcb-portal-contrasena-actual/);
  const sinActual = renderToStaticMarkup(
    <PortalCambiarContrasena slug="uno" shop={SHOP} mode="voluntario" passwordMin={8} askCurrent={false} />,
  );
  assert.doesNotMatch(sinActual, /dcb-portal-contrasena-actual/, "quien entró con código y nunca puso una");
});
