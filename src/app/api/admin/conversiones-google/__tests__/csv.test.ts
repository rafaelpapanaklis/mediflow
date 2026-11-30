/**
 * CSV de conversiones para Google Ads (ws1-t5, «Importar conversiones de clics»).
 *
 * Run: npx tsx --test src/app/api/admin/conversiones-google/__tests__/csv.test.ts
 * (sin script en package.json: añadirlo queda fuera del alcance de la tarea).
 *
 * Fija, sin base ni red: la plantilla (parámetros + cabecera + columnas), la hora en -06:00, el valor SIN IVA,
 * lo que se descarta, y que la lectura es un SELECT que excluye a quien pasó por la página de éxito.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import {
  FILA_CABECERA,
  FILA_PARAMETROS,
  RUTA_EXITO,
  armarCsv,
  campoCsv,
  horaConversion,
  leerConversionesGoogle,
  nombreArchivoCsv,
  subtotalDeTotalConIva,
  valorSinIva,
  type FilaConversion,
} from "../csv";
import { ivaDeSubtotalCents } from "@/lib/billing/iva-cobro";
import { GADS_PAGO_COMPLETADO_IMPORTADO_NOMBRE } from "@/lib/gtag";

const NUEVA = "2026-11-01T10:00:00.000Z"; // después de IVA_FECHA_CORTE (26-sep-2026)
const VIEJA = "2026-05-01T10:00:00.000Z"; // antes

function fila(over: Partial<FilaConversion> = {}): FilaConversion {
  return {
    clinicId: "clinic_1",
    gclid: "Cj0KCQiA_FALSO_gclid-1234567890",
    clickedAt: "2026-11-10T15:00:00.000Z",
    clinicCreatedAt: NUEVA,
    paidAt: "2026-11-16T18:54:00.000Z",
    amount: 29,
    currency: "MXN",
    ...over,
  };
}

// ── Valor SIN IVA ────────────────────────────────────────────────────────────

test("subtotalDeTotalConIva: invierte exactamente total = subtotal + IVA 16 %", () => {
  assert.equal(subtotalDeTotalConIva(2900), 2500); // promo $29 con IVA → $25 + $4
  assert.equal(subtotalDeTotalConIva(116000), 100000);
  for (const total of [2900, 3900, 190000, 1999999, 1160, 1]) {
    const s = subtotalDeTotalConIva(total);
    assert.equal(s + ivaDeSubtotalCents(s), total, `total ${total}`);
  }
});

test("valorSinIva: clínica posterior al corte → quita el 16 %; anterior → tal cual; monto inválido → 0.00", () => {
  assert.equal(valorSinIva(29, NUEVA), "25.00");
  assert.equal(valorSinIva(1160, NUEVA), "1000.00");
  assert.equal(valorSinIva(29, VIEJA), "29.00");
  assert.equal(valorSinIva(0, NUEVA), "0.00");
  assert.equal(valorSinIva(-5, NUEVA), "0.00");
  assert.equal(valorSinIva("abc", NUEVA), "0.00");
  assert.equal(valorSinIva("2900.00", VIEJA), "2900.00"); // Decimal de Prisma llega como texto
});

// ── Hora ─────────────────────────────────────────────────────────────────────

test("horaConversion: hora de México con -06:00 (sin horario de verano)", () => {
  assert.equal(horaConversion("2026-11-16T18:54:00.000Z"), "2026-11-16 12:54:00-06:00");
  assert.equal(horaConversion(new Date("2026-07-01T05:59:59.000Z")), "2026-06-30 23:59:59-06:00"); // cruza de día
  assert.equal(horaConversion("2026-01-01T06:00:00.000Z"), "2026-01-01 00:00:00-06:00");
});

// ── Plantilla ────────────────────────────────────────────────────────────────

test("plantilla: fila de parámetros, cabecera exacta y una fila por conversión", () => {
  assert.equal(FILA_PARAMETROS, "Parameters:TimeZone=-0600");
  assert.equal(FILA_CABECERA, "Google Click ID,Conversion Name,Conversion Time,Conversion Value,Conversion Currency");
  const r = armarCsv([fila()]);
  assert.deepEqual(r.csv.split("\n"), [
    "Parameters:TimeZone=-0600",
    "Google Click ID,Conversion Name,Conversion Time,Conversion Value,Conversion Currency",
    "Cj0KCQiA_FALSO_gclid-1234567890,Pago completado (importado),2026-11-16 12:54:00-06:00,25.00,MXN",
    "",
  ]);
  assert.equal(r.filas, 1);
  assert.equal(r.descartadas, 0);
  assert.equal(GADS_PAGO_COMPLETADO_IMPORTADO_NOMBRE, "Pago completado (importado)");
});

test("sin conversiones: el CSV lleva solo las dos filas de plantilla (se puede revisar y no sube nada)", () => {
  const r = armarCsv([]);
  assert.equal(r.csv, `${FILA_PARAMETROS}\n${FILA_CABECERA}\n`);
  assert.equal(r.filas, 0);
});

test("descarta lo que Google rechazaría y lo cuenta: gclid raro, pago antes del clic, otra moneda, valor 0", () => {
  const r = armarCsv([
    fila(),
    fila({ gclid: "tiene espacios y, coma" }),
    fila({ gclid: "" }),
    fila({ clickedAt: "2026-11-20T00:00:00.000Z" }), // clic DESPUÉS del pago
    fila({ currency: "USD" }),
    fila({ amount: 0 }),
    fila({ paidAt: "no-es-fecha" }),
  ]);
  assert.equal(r.filas, 1);
  assert.equal(r.descartadas, 6);
});

test("clic sin fecha guardada no bloquea la fila; moneda nula cuenta como MXN", () => {
  const r = armarCsv([fila({ clickedAt: null, currency: null })]);
  assert.equal(r.filas, 1);
});

test("campoCsv: comillas solo cuando hacen falta", () => {
  assert.equal(campoCsv("abc"), "abc");
  assert.equal(campoCsv('a,b'), '"a,b"');
  assert.equal(campoCsv('di "hola"'), '"di ""hola"""');
  assert.equal(campoCsv("a\nb"), '"a\nb"');
});

test("nombreArchivoCsv: la fecha de HOY en México", () => {
  assert.equal(nombreArchivoCsv(new Date("2026-11-25T05:30:00.000Z")), "conversiones-google-ads-2026-11-24.csv");
  assert.equal(nombreArchivoCsv(new Date("2026-11-25T18:00:00.000Z")), "conversiones-google-ads-2026-11-25.csv");
});

// ── La lectura ───────────────────────────────────────────────────────────────

/** Doble de $queryRaw que arma el mismo SQL numerado que mandaría Prisma. */
function dbFalsa(devuelve: FilaConversion[] = []) {
  const llamadas: { text: string; values: unknown[] }[] = [];
  return {
    llamadas,
    db: {
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = Prisma.sql(strings, ...values);
        llamadas.push({ text: q.text, values: q.values });
        return devuelve as never;
      },
    },
  };
}

test("lectura: UN solo SELECT, ventana de 90 días y excluye a quien pasó por /dashboard/suspended/success", async () => {
  const { db, llamadas } = dbFalsa([fila()]);
  const ahora = new Date("2026-11-25T12:00:00.000Z");
  const filas = await leerConversionesGoogle(db, ahora);
  assert.equal(filas.length, 1);
  assert.equal(llamadas.length, 1);
  const { text, values } = llamadas[0];
  assert.match(text.trim(), /^SELECT/i);
  assert.ok(!/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|SET\s)\b/i.test(text), "solo lectura");
  assert.match(text, /clinic_ads_clicks/);
  assert.match(text, /NOT EXISTS[\s\S]*analytics_events[\s\S]*e\."clinicId" = c\.id[\s\S]*e\.path = \$/);
  assert.ok(values.includes(RUTA_EXITO));
  const desde = values.find((v) => v instanceof Date) as Date;
  assert.equal(Math.round((ahora.getTime() - desde.getTime()) / 86_400_000), 90);
});

test("lectura: la PRIMERA factura real pagada por clínica; sin activación manual de $0 ni excedente de CFDI", async () => {
  const { db, llamadas } = dbFalsa();
  await leerConversionesGoogle(db);
  const { text } = llamadas[0];
  assert.match(text, /DISTINCT ON \(s\."clinicId"\)/);
  assert.match(text, /ORDER BY s\."clinicId", s\."paidAt" ASC/);
  assert.match(text, /s\.status = 'paid' AND s\.amount > 0/);
  assert.match(text, /s\.method IS DISTINCT FROM 'cfdi_overage'/);
  assert.match(text, /s\.method IS DISTINCT FROM 'admin' OR s\.amount <> 0/); // sqlSinActivacionManual
  // la ventana de 90 días se aplica DESPUÉS de elegir la primera: una renovación reciente no se vuelve «primera»
  assert.ok(text.indexOf("DISTINCT ON") < text.indexOf('p."paidAt" >='));
});

// ── Cableado ─────────────────────────────────────────────────────────────────

const leer = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

test("la ruta exige sesión de admin, es GET y no escribe nada", () => {
  const src = leer("src/app/api/admin/conversiones-google/route.ts");
  assert.match(src, /isAdminAuthed\(\)/);
  assert.match(src, /status: 401/);
  assert.match(src, /export async function GET/);
  assert.ok(!/export async function (POST|PUT|PATCH|DELETE)/.test(src));
  assert.ok(!/\.(create|update|upsert|delete|deleteMany|updateMany|\$executeRaw|\$transaction)\b/.test(src));
  assert.ok(src.indexOf("isAdminAuthed") < src.indexOf("leerConversionesGoogle("), "primero la sesión, luego la base");
  assert.match(src, /text\/csv/);
  assert.match(src, /attachment; filename=/);
});

test("el botón vive en la tarjeta «Embudo de captación» y apunta a la ruta", () => {
  const src = leer("src/components/admin/portada/tarjeta-embudo.tsx");
  assert.match(src, /href="\/api\/admin\/conversiones-google"/);
  assert.match(src, /Descargar conversiones para Google Ads \(CSV\)/);
});
