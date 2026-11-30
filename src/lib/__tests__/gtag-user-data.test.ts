/**
 * Conversiones mejoradas de Google (ws1-t5): `gtag("set","user_data",{sha256_email_address, sha256_phone_number})`
 * ANTES de cada `gtag("event","conversion")`, con los datos normalizados como pide Google y SHA-256 en el navegador.
 *
 * Run: npx tsx --test src/lib/__tests__/gtag-user-data.test.ts
 * (sin script en package.json: añadirlo queda fuera del alcance de la tarea).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ESPERA_MAX_USER_DATA_MS,
  GADS_PAGO_COMPLETADO_IMPORTADO_NOMBRE,
  GADS_PAGO_COMPLETADO_LABEL,
  hashesUserDataGoogle,
  normalizarCorreoGoogle,
  normalizarTelefonoGoogle,
  prepararUserDataGoogle,
  sendPaymentCompletedConversion,
  trackSignupConversionAndRedirect,
  userDataValido,
} from "../gtag";
import { medirPagoCompletado } from "@/app/dashboard/suspended/success/medicion-pago";

const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
type Llamada = unknown[];

function conVentana(
  opciones: { gtag?: boolean },
  fn: (ctx: { llamadas: Llamada[]; win: Record<string, unknown> }) => void | Promise<void>,
): Promise<void> {
  const llamadas: Llamada[] = [];
  const store = new Map<string, string>();
  const win: Record<string, unknown> = {
    location: { href: "" },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  if (opciones.gtag !== false) win.gtag = (...a: unknown[]) => llamadas.push(a);
  const g = globalThis as unknown as { window?: unknown };
  const antes = g.window;
  g.window = win;
  const info = console.info;
  console.info = () => {};
  const limpiar = () => { g.window = antes; console.info = info; };
  try {
    const r = fn({ llamadas, win });
    return Promise.resolve(r).finally(limpiar);
  } catch (e) {
    limpiar();
    throw e;
  }
}

// ── Normalización ────────────────────────────────────────────────────────────

test("correo: minúsculas y sin espacios; gmail sin puntos en la parte local; basura → null", () => {
  assert.equal(normalizarCorreoGoogle("  Dra.Perez@Clinica.MX "), "dra.perez@clinica.mx");
  assert.equal(normalizarCorreoGoogle("Ana.Maria@Gmail.com"), "anamaria@gmail.com");
  assert.equal(normalizarCorreoGoogle("a.b@googlemail.com"), "ab@googlemail.com");
  assert.equal(normalizarCorreoGoogle("no es correo"), null);
  assert.equal(normalizarCorreoGoogle(""), null);
  assert.equal(normalizarCorreoGoogle(null), null);
  assert.equal(normalizarCorreoGoogle(undefined), null);
});

test("teléfono: E.164 +52…; 10 dígitos, 52+10, +521+10 y con signos", () => {
  assert.equal(normalizarTelefonoGoogle("55 1234 5678"), "+525512345678");
  assert.equal(normalizarTelefonoGoogle("(999) 123-4567"), "+529991234567");
  assert.equal(normalizarTelefonoGoogle("+52 55 1234 5678"), "+525512345678");
  assert.equal(normalizarTelefonoGoogle("+521 55 1234 5678"), "+525512345678");
  assert.equal(normalizarTelefonoGoogle("525512345678"), "+525512345678");
  assert.equal(normalizarTelefonoGoogle("+1 415 555 2671"), "+14155552671");
  assert.equal(normalizarTelefonoGoogle("123"), null);
  assert.equal(normalizarTelefonoGoogle(null), null);
});

// ── Hash en el navegador ─────────────────────────────────────────────────────

test("hashesUserDataGoogle: SHA-256 del dato NORMALIZADO, nunca el dato en claro", async () => {
  const h = await hashesUserDataGoogle({ email: " Dra.Perez@Clinica.MX ", phone: "55 1234 5678" });
  assert.deepEqual(h, {
    sha256_email_address: sha("dra.perez@clinica.mx"),
    sha256_phone_number: sha("+525512345678"),
  });
  const texto = JSON.stringify(h);
  assert.ok(!texto.includes("@") && !texto.includes("5512345678"), "ningún dato en claro");
});

test("hashesUserDataGoogle: manda el que haya; sin ninguno válido → null", async () => {
  assert.deepEqual(await hashesUserDataGoogle({ email: "a@b.co", phone: "x" }), { sha256_email_address: sha("a@b.co") });
  assert.deepEqual(await hashesUserDataGoogle({ email: "", phone: "5512345678" }), { sha256_phone_number: sha("+525512345678") });
  assert.equal(await hashesUserDataGoogle({ email: "", phone: "" }), null);
});

test("userDataValido: solo hashes con forma de SHA-256; un correo en claro NO pasa", () => {
  assert.equal(userDataValido({ sha256_email_address: "dra@clinica.mx" }), null);
  assert.equal(userDataValido(null), null);
  const ok = sha("a@b.co");
  assert.deepEqual(userDataValido({ sha256_email_address: ok, sha256_phone_number: "no" }), { sha256_email_address: ok });
});

// ── Orden: set user_data ANTES de la conversión ──────────────────────────────

test("alta: set user_data (hasheado) y DESPUÉS la conversión de «Registro completado»", async () => {
  await conVentana({}, async ({ llamadas, win }) => {
    const ok = await prepararUserDataGoogle({ email: "Dra.Perez@Clinica.mx", phone: "5512345678" });
    assert.equal(ok, true);
    trackSignupConversionAndRedirect("/dashboard/suspended");
    assert.equal(llamadas.length, 2);
    assert.deepEqual(llamadas[0], [
      "set",
      "user_data",
      { sha256_email_address: sha("dra.perez@clinica.mx"), sha256_phone_number: sha("+525512345678") },
    ]);
    assert.equal(llamadas[1][0], "event");
    assert.equal(llamadas[1][1], "conversion");
    assert.ok(!JSON.stringify(llamadas).includes("clinica.mx"), "nada en claro en ninguna llamada a gtag");
    void win;
  });
});

test("alta: sin gtag (bloqueador) o sin datos no manda `set` y no lanza", async () => {
  await conVentana({ gtag: false }, async () => {
    assert.equal(await prepararUserDataGoogle({ email: "a@b.co", phone: "5512345678" }), false);
  });
  await conVentana({}, async ({ llamadas }) => {
    assert.equal(await prepararUserDataGoogle({ email: "", phone: "" }), false);
    assert.equal(llamadas.length, 0);
  });
});

test("alta: si el hash tardara demasiado, sigue sin él (tope de espera)", async () => {
  await conVentana({}, async ({ llamadas }) => {
    assert.ok(ESPERA_MAX_USER_DATA_MS <= 500, "el tope no puede atorar la redirección del alta");
    const original = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
    const sub = globalThis.crypto.subtle as unknown as { digest: unknown };
    sub.digest = () => new Promise(() => {}); // nunca responde
    try {
      const ok = await prepararUserDataGoogle({ email: "a@b.co", phone: "5512345678" }, 20);
      assert.equal(ok, false);
      assert.equal(llamadas.length, 0);
    } finally {
      sub.digest = original;
    }
  });
});

test("pago: set user_data justo ANTES del evento «Pago completado»; sin datos, solo el evento", async () => {
  await conVentana({}, async ({ llamadas }) => {
    const userData = { sha256_email_address: sha("a@b.co"), sha256_phone_number: sha("+525512345678") };
    const salio = sendPaymentCompletedConversion("ETIQ", { transactionId: "cs_test_1", valueMxn: 25, userData });
    assert.equal(salio, true);
    assert.deepEqual(llamadas.map((l) => l[0]), ["set", "event"]);
    assert.deepEqual(llamadas[0], ["set", "user_data", userData]);
    assert.equal((llamadas[1][2] as { send_to: string }).send_to, "AW-18276007996/ETIQ");
  });
  await conVentana({}, async ({ llamadas }) => {
    sendPaymentCompletedConversion("ETIQ", { transactionId: "cs_test_2", valueMxn: 25 });
    assert.deepEqual(llamadas.map((l) => l[0]), ["event"]);
  });
});

test("pago: sin etiqueta no hay ni `set` ni evento (nada a medias)", async () => {
  await conVentana({}, async ({ llamadas }) => {
    const userData = { sha256_email_address: sha("a@b.co") };
    assert.equal(sendPaymentCompletedConversion("", { transactionId: "cs_test_3", valueMxn: 25, userData }), false);
    assert.equal(llamadas.length, 0);
  });
});

test("pago: un correo en claro colado como «hash» se descarta; el evento sale igual", async () => {
  await conVentana({}, async ({ llamadas }) => {
    sendPaymentCompletedConversion("ETIQ", { transactionId: "cs_test_4", valueMxn: 25, userData: { sha256_email_address: "dra@clinica.mx" } });
    assert.deepEqual(llamadas.map((l) => l[0]), ["event"]);
    assert.ok(!JSON.stringify(llamadas).includes("dra@clinica.mx"));
  });
});

test("página de éxito: medirPagoCompletado pasa los hashes y el set va antes del evento de Ads", async () => {
  await conVentana({}, async ({ llamadas }) => {
    const userData = { sha256_email_address: sha("a@b.co") };
    const r = medirPagoCompletado({ transactionId: "cs_test_5", valueMxn: 25, currency: "MXN" }, userData);
    assert.equal(r, "enviada");
    const i = llamadas.findIndex((l) => l[0] === "set" && l[1] === "user_data");
    const j = llamadas.findIndex((l) => l[0] === "event" && l[1] === "conversion");
    assert.ok(i >= 0 && j > i, "set user_data antes del evento conversion");
    // la segunda llamada (recarga) no repite nada: la marca local manda
    const antes = llamadas.length;
    assert.equal(medirPagoCompletado({ transactionId: "cs_test_5", valueMxn: 25, currency: "MXN" }, userData), "ya-enviada");
    assert.equal(llamadas.length, antes);
  });
});

test("el nombre de la acción importada vive junto a la etiqueta de «Pago completado»", () => {
  assert.equal(GADS_PAGO_COMPLETADO_IMPORTADO_NOMBRE, "Pago completado (importado)");
  assert.notEqual(GADS_PAGO_COMPLETADO_LABEL, "");
});

// ── Cableado ─────────────────────────────────────────────────────────────────

const leer = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

test("signup-form: prepararUserDataGoogle (con await) va ANTES de trackSignupConversionAndRedirect", () => {
  const src = leer("src/components/public/auth/signup/signup-form.tsx");
  const i = src.indexOf("await prepararUserDataGoogle(");
  const j = src.indexOf('trackSignupConversionAndRedirect("/dashboard/suspended")');
  assert.ok(i > 0 && j > i);
});

test("página de éxito: pasa el hash del correo y del teléfono al componente de Ads, sin texto en claro", () => {
  const page = leer("src/app/dashboard/suspended/success/page.tsx");
  assert.match(page, /<ConversionPagoCompletadoGads[\s\S]*?emailSha256=\{hashHex\(normalizarCorreoGoogle\(user\.email\)\)\}[\s\S]*?phoneSha256=\{hashHex\(normalizarTelefonoGoogle\(telefono\)\)\}/);
  const cliente = leer("src/app/dashboard/suspended/success/conversion-pago-cliente.tsx");
  assert.ok(!/user\.email|\.phone\b/.test(cliente), "el componente de navegador no recibe correo ni teléfono en claro");
});
