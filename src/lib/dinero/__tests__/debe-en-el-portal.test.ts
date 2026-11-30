/**
 * ws1-t11 arreglos1 (m2 de t12) — lo que el paciente ve que debe en sus DOS portales, con UNA regla.
 *
 * Con d216dd028 el portal viejo por enlace (`/portal/[token]`) sumaba en el navegador el saldo de todas las
 * facturas no canceladas (borradores incluidos): a Diego le decía «Saldo pendiente $25,000» mientras su ficha,
 * el portal con cuenta (`api/paciente/summary`) y los avisos decían $5,000.
 *
 * Run: npx tsx --tsconfig tsconfig.test.json --test src/lib/dinero/__tests__/debe-en-el-portal.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { debeEnElPortal, exigibleDeFactura, seDebeEnElPortal } from "../debe-en-el-portal";

const RAIZ = join(__dirname, "..", "..", "..", "..");
const leer = (rel: string) => readFileSync(join(RAIZ, rel), "utf8");

test("Diego: $25,000 de saldo, $20,000 aún no vencen → debe $5,000", () => {
  const noSeDebe = new Map([["prueba-orto-inv-02", 20000]]);
  assert.equal(debeEnElPortal([{ id: "prueba-orto-inv-02", status: "PARTIAL", balance: 25000 }], noSeDebe), 5000);
});

test("ni borradores ni canceladas; nunca negativo; centavos exactos", () => {
  assert.equal(seDebeEnElPortal({ status: "DRAFT" }), false);
  assert.equal(seDebeEnElPortal({ status: "CANCELLED" }), false);
  assert.equal(seDebeEnElPortal({ status: "PAID" }), false);
  for (const s of ["PENDING", "PARTIAL", "OVERDUE"]) assert.equal(seDebeEnElPortal({ status: s }), true, s);
  const noSeDebe = new Map([["b", 900]]);
  assert.equal(
    debeEnElPortal([
      { id: "a", status: "PENDING", balance: 100.1 },
      { id: "b", status: "PARTIAL", balance: 500 },     // aún no se debe más que su saldo → 0, no −400
      { id: "c", status: "DRAFT", balance: 1200 },      // borrador: no
      { id: "d", status: "CANCELLED", balance: 3000 },  // cancelada: no
      { id: "e", status: "OVERDUE", balance: 0.2 },
    ], noSeDebe),
    100.3,
  );
  assert.equal(exigibleDeFactura({ id: "b", balance: 500 }, noSeDebe), 0);
});

test("los DOS portales usan esta regla (cableado)", () => {
  const summary = leer("src/app/api/paciente/summary/route.ts");
  assert.match(summary, /from "@\/lib\/dinero\/debe-en-el-portal"/);
  assert.match(summary, /status: \{ in: \[\.\.\.ESTADOS_QUE_SE_DEBEN_EN_EL_PORTAL\] \}/);
  assert.match(summary, /exigibleDeFactura\(inv, noSeDebe\)/);

  const pagina = leer("src/app/portal/[token]/page.tsx");
  assert.match(pagina, /const porCobrar = patient\.invoices\.filter\(seDebeEnElPortal\);/);
  assert.match(pagina, /loQueAunNoSeDebeDeFacturas\(porCobrar\.map\(\(i\) => \(\{ id: i\.id, clinicId: patient\.clinic\.id \}\)\)\)/);
  assert.match(pagina, /const saldoQueSeDebe = debeEnElPortal\(porCobrar, noSeDebe\);/);
  assert.match(pagina, /\{ \.\.\.serialized, invoices, saldoQueSeDebe \}/);

  const cliente = leer("src/app/portal/[token]/portal-client.tsx");
  assert.match(cliente, /const totalOwed = Number\(patient\.saldoQueSeDebe\) \|\| 0;/, "el navegador ya no suma saldos");
  assert.doesNotMatch(cliente, /reduce\(\(s: number, i: any\) => s \+ i\.balance/);
});

test("rev2 m1: cada factura de «Pagos» dice su «Pendiente» con la MISMA regla que el resumen", async () => {
  const { pendienteDeFacturaEnElPortal } = await import("../debe-en-el-portal");
  const noSeDebe = new Map([["diego", 20000]]);
  const facturas = [
    { id: "diego", status: "PARTIAL", balance: 25000 },
    { id: "limpieza", status: "PENDING", balance: 1200 },
    { id: "borrador", status: "DRAFT", balance: 900 },
    { id: "anulada", status: "CANCELLED", balance: 3000 },
    { id: "pagada", status: "PAID", balance: 0 },
  ];
  assert.deepEqual(pendienteDeFacturaEnElPortal(facturas[0], noSeDebe), { pendiente: 5000, porHacer: 20000 }, "Diego: «Pendiente $5,000» y «+$20,000 por hacer»");
  assert.deepEqual(pendienteDeFacturaEnElPortal(facturas[1], noSeDebe), { pendiente: 1200, porHacer: 0 });
  assert.deepEqual(pendienteDeFacturaEnElPortal(facturas[2], noSeDebe), { pendiente: null, porHacer: 0 }, "borrador: sin cifra");
  assert.deepEqual(pendienteDeFacturaEnElPortal(facturas[3], noSeDebe), { pendiente: null, porHacer: 0 });
  assert.deepEqual(pendienteDeFacturaEnElPortal(facturas[4], noSeDebe), { pendiente: 0, porHacer: 0 });
  const sumaDeFilas = facturas.reduce((s, f) => s + (pendienteDeFacturaEnElPortal(f, noSeDebe).pendiente ?? 0), 0);
  assert.equal(sumaDeFilas, debeEnElPortal(facturas, noSeDebe), "las filas suman exactamente el «Pendiente» de arriba");

  const pagina = leer("src/app/portal/[token]/page.tsx");
  assert.match(pagina, /serialized\.invoices\.map\(\(i\) => \(\{ \.\.\.i, \.\.\.pendienteDeFacturaEnElPortal\(i, noSeDebe\) \}\)\)/);
  const cliente = leer("src/app/portal/[token]/portal-client.tsx");
  assert.match(cliente, /data-pendiente-factura>\s*\{inv\.status === "CANCELLED" \? "—" : inv\.status === "DRAFT" \? "Borrador" : formatCurrency\(Number\(inv\.pendiente\) \|\| 0\)\}/);
  assert.doesNotMatch(cliente, /formatCurrency\(inv\.balance\)/, "ninguna fila dice el saldo entero como «Pendiente»");
  assert.match(cliente, /\+\{formatCurrency\(inv\.porHacer\)\} por hacer/);
});
