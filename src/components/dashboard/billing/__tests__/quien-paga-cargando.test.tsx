/**
 * «¿Quién paga?» no deja cobrar antes de que cargue (QA en vivo ws1-t11, nota 2).
 *
 * Run: npm run test:paga-otra-persona
 *
 *   · lógica pura de la carga (carga-pagadores.ts);
 *   · el selector REAL pintado con react-dom/server en sus estados (cargando, fallo,
 *     función apagada, listo);
 *   · los tres botones que registran dinero nuevo esperan con «Cargando…».
 * El reloj (tope de 5 s), la red y el «Reintentar» se comprueban en el arnés de Playwright
 * (capturas-t10/sel-*), porque este repo no trae DOM para pruebas.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "@/i18n/i18n-provider";
import es from "@/i18n/dictionaries/es.json";
import en from "@/i18n/dictionaries/en.json";
import { SelectorQuienPaga } from "../paga-otra-persona";
import {
  ESPERA_MAXIMA_PAGADORES_MS, cargaAlFallar, cargaAlPedir, clasificarRespuestaPagadores, cobroEsperaPagadores, estadoDelSelector,
} from "@/lib/invoices/carga-pagadores";

// ── Lógica pura ────────────────────────────────────────────────────────────

test("el cobro espera SOLO en la primera carga y si la función puede estar activa", () => {
  assert.equal(cobroEsperaPagadores("cargando", null), true, "sin saber aún: espera");
  assert.equal(cobroEsperaPagadores("cargando", true), true);
  assert.equal(cobroEsperaPagadores("cargando", false), false, "sin el SQL (ya sabido): como hoy, no espera");
  assert.equal(cobroEsperaPagadores("fallo", null), false, "falló o tardó: nunca bloquear el cobro");
  assert.equal(cobroEsperaPagadores("fallo", true), false);
  assert.equal(cobroEsperaPagadores("listo", true), false);
});

test("tope de ~5 s; un fallo solo cuenta si no había datos; «Reintentar» vuelve a cargar", () => {
  assert.equal(ESPERA_MAXIMA_PAGADORES_MS, 5000);
  assert.equal(cargaAlFallar("cargando"), "fallo");
  assert.equal(cargaAlFallar("listo"), "listo", "una recarga que falla deja los datos de antes");
  assert.equal(cargaAlFallar("fallo"), "fallo");
  assert.equal(cargaAlPedir("fallo"), "cargando", "Reintentar");
  assert.equal(cargaAlPedir("listo"), "listo", "una recarga con datos no vuelve a hacer esperar");
  assert.equal(cargaAlPedir("cargando"), "cargando");
});

test("respuesta: 2xx con cuerpo = datos; 4xx = aquí no se elige (sin aviso); 5xx/408/429/cuerpo malo = fallo", () => {
  assert.equal(clasificarRespuestaPagadores(200, { activo: true }), "datos");
  assert.equal(clasificarRespuestaPagadores(200, null), "fallo");
  for (const s of [400, 401, 403, 404]) assert.equal(clasificarRespuestaPagadores(s, null), "sin-datos", String(s));
  for (const s of [408, 429, 500, 502, 503, 504]) assert.equal(clasificarRespuestaPagadores(s, null), "fallo", String(s));
});

test("qué pinta el selector", () => {
  const base = { activo: false, patientId: null };
  assert.equal(estadoDelSelector({ ...base, carga: "cargando", funcionSabida: null }), "cargando");
  assert.equal(estadoDelSelector({ ...base, carga: "fallo", funcionSabida: true }), "fallo");
  assert.equal(estadoDelSelector({ ...base, carga: "cargando", funcionSabida: false }), "oculto", "sin el SQL: como hoy");
  assert.equal(estadoDelSelector({ ...base, carga: "fallo", funcionSabida: false }), "oculto");
  assert.equal(estadoDelSelector({ ...base, carga: "listo", funcionSabida: false }), "oculto");
  assert.equal(estadoDelSelector({ ...base, carga: undefined, funcionSabida: undefined }), "oculto", "llamadas viejas sin carga");
  assert.equal(estadoDelSelector({ activo: true, patientId: "p1", carga: "fallo", funcionSabida: true }), "listo", "los datos llegaron tarde: se pintan");
});

// ── El selector real ───────────────────────────────────────────────────────

const VACIO = { activo: false, patientId: null, personas: [], porPago: {}, deLaFactura: { tipo: "paciente" as const }, receptorTimbrado: null, recargar: () => {}, reintentar: () => {} };
const MAMA = { id: "cmama0000000000000000000a", nombre: "María Pérez", parentesco: "madre", relacion: "", parentescoTexto: "Madre", telefono: null, correo: null, fiscales: { rfc: "", nombre: "", regimen: "", cp: "" }, responsableOrtodoncia: false, delPaciente: true, tutorPrincipal: false };

function pintar(datos: any, idioma: "es" | "en" = "es") {
  return renderToStaticMarkup(
    <I18nProvider locale={idioma} dict={(idioma === "en" ? en : es) as any}>
      <SelectorQuienPaga datos={datos} valor="" alCambiar={() => {}} />
    </I18nProvider>,
  );
}

test("cargando: la fila ya está en su sitio, con un select deshabilitado «Cargando…» (mismo tamaño)", () => {
  const html = pintar({ ...VACIO, carga: "cargando", funcionSabida: null });
  assert.match(html, /data-quien-paga-estado="cargando"/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /¿Quién paga\?/);
  assert.match(html, /<select[^>]*disabled=""[^>]*>/);
  assert.match(html, /<option value=""[^>]*>Cargando…<\/option>/);
  // Mismas clases que el select con datos: no hay salto de diseño al llegar la lista.
  const conDatos = pintar({ ...VACIO, activo: true, patientId: "p1", personas: [MAMA], carga: "listo", funcionSabida: true });
  const clases = (h: string) => /<select[^>]*class="([^"]+)"/.exec(h)?.[1];
  assert.equal(clases(html), clases(conDatos));
  assert.doesNotMatch(html, /Reintentar/);
});

test("fallo: «El paciente» + aviso + Reintentar (es y en)", () => {
  const html = pintar({ ...VACIO, carga: "fallo", funcionSabida: true });
  assert.match(html, /data-quien-paga-estado="fallo"/);
  assert.match(html, /<option value=""[^>]*>El paciente<\/option>/);
  assert.match(html, /No se pudo cargar quién paga; se registrará a nombre del paciente/);
  assert.match(html, /data-quien-paga-reintentar[^>]*>Reintentar</);
  const htmlEn = pintar({ ...VACIO, carga: "fallo", funcionSabida: null }, "en");
  assert.match(htmlEn, /Couldn&#x27;t load who pays; it will be recorded under the patient&#x27;s name/);
  assert.match(htmlEn, />Retry</);
});

test("función apagada (sin el SQL) o sin datos de carga: no pinta nada, como hoy", () => {
  assert.equal(pintar({ ...VACIO, carga: "cargando", funcionSabida: false }), "");
  assert.equal(pintar({ ...VACIO, carga: "fallo", funcionSabida: false }), "");
  assert.equal(pintar({ ...VACIO, carga: "listo", funcionSabida: false }), "");
  assert.equal(pintar({ ...VACIO }), "");
});

test("listo: el selector de siempre con «El paciente», la persona y «+ Agregar persona…»", () => {
  const html = pintar({ ...VACIO, activo: true, patientId: "p1", personas: [MAMA], carga: "listo", funcionSabida: true });
  assert.doesNotMatch(html, /data-quien-paga-estado/);
  assert.match(html, /<option value=""[^>]*>El paciente<\/option>/);
  assert.match(html, /María Pérez \(madre\)/);
  assert.match(html, /Agregar persona/);
});

// ── Los botones que registran dinero nuevo ─────────────────────────────────

const fuente = (f: string) => readFileSync(join(__dirname, "..", f), "utf8");

test("factura (un popup), ventana de pago clásica y «Abonar a otra factura» esperan con «Cargando…»", () => {
  for (const [archivo, espera] of [["invoice-detail-modal.tsx", "pagadores.esperando"], ["payment-modal.tsx", "pagadores.esperando"], ["dialogo-abonar.tsx", "esperaPagadores"]] as const) {
    const s = fuente(archivo);
    const i = s.indexOf("data-cobro-espera-pagadores");
    assert.ok(i > 0, `${archivo}: el botón no marca la espera`);
    const boton = s.slice(s.lastIndexOf("<ButtonNew", i), s.indexOf("</ButtonNew>", i));
    assert.match(boton, new RegExp(`disabled=\\{[^}]*${espera.replace(".", "\\.")}`), `${archivo}: deshabilitado mientras espera`);
    assert.match(boton, new RegExp(`${espera.replace(".", "\\.")} \\? t\\("pagaOtraPersona\\.cargandoBoton"\\)`), `${archivo}: dice «Cargando…»`);
  }
  // El abono a otra factura usa la lista que YA pidió la ventana de la factura (en paralelo al abrir).
  assert.match(fuente("invoice-detail-modal.tsx"), /<DialogoAbonar[\s\S]{0,300}pagadores=\{pagadores\}/);
  assert.match(fuente("dialogo-abonar.tsx"), /pagadorId: pagadorId \|\| undefined/);
  assert.equal((es as any).pagaOtraPersona.cargandoBoton, "Cargando…");
  assert.equal((en as any).pagaOtraPersona.cargandoBoton, "Loading…");
});
