/**
 * «Paga otra persona» (ws1-t10) — la parte PURA.
 *
 * Run: npm run test:paga-otra-persona
 *
 * Las pruebas con base de datos de verdad (Postgres local, con y sin el SQL)
 * están en pagadores-db.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  avisoReceptorYaTimbrado, esIdDePersona, leerPagadorDelCuerpo, nombreYParentesco, pagadorDeLaFactura,
  parentescoLegible, responsableDesdePagador, textoPagadorEnMovimiento, textoPagoDe, textoRecibimosDe,
  validarPersonaQuePaga,
} from "../pagadores";
import { receptorInicial } from "@/lib/orthodontics/receptor-responsable";

/** El campo con error (sin «strict» TypeScript no estrecha la unión por `ok`). */
const campo = (r: ReturnType<typeof validarPersonaQuePaga>) => ("campo" in r ? r.campo : null);

const MAMA = { guardianId: "ckx1a2b3c4d5e6f7g8h9i0j1k", nombre: "María Pérez", parentesco: "madre" };

test("pagador por defecto = el paciente: vacío, null o «paciente» no eligen a nadie", () => {
  for (const v of [undefined, null, "", "paciente"]) {
    assert.deepEqual(leerPagadorDelCuerpo(v), { ok: true, guardianId: null });
  }
});

test("ids: uuid y cuid valen (los importados son cuid); lo demás no se cobra", () => {
  assert.ok(esIdDePersona("3f2c1d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f"));
  assert.ok(esIdDePersona("ckx1a2b3c4d5e6f7g8h9i0j1k"), "cuid (BEVADENT dio «Invalid uuid» por validar solo uuid)");
  assert.ok(esIdDePersona("tz4a98xxat96iws9zmbrgj3a"), "cuid2");
  for (const malo of ["", "abc", "1; DROP TABLE x", "' OR 1=1 --", 42, {}]) {
    assert.equal(esIdDePersona(malo), false, String(malo));
  }
  const r = leerPagadorDelCuerpo("no-es-un-id");
  assert.equal(r.ok, false);
});

test("alta: el nombre es obligatorio; teléfono y correo opcionales pero válidos", () => {
  assert.equal(validarPersonaQuePaga({ nombre: " " }).ok, false);
  const ok = validarPersonaQuePaga({ nombre: "  María   Pérez ", parentesco: "madre" });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.datos.nombre, "María Pérez");
    assert.equal(ok.datos.telefono, "");
    assert.equal(ok.datos.correo, null);
  }
  const malCorreo = validarPersonaQuePaga({ nombre: "Ana", correo: "ana@" });
  assert.equal(campo(malCorreo), "correo");
  const malTel = validarPersonaQuePaga({ nombre: "Ana", telefono: "12" });
  assert.equal(campo(malTel), "telefono");
});

test("parentesco fuera del catálogo cae en «otro» con su detalle (pareja, empresa)", () => {
  const r = validarPersonaQuePaga({ nombre: "Acme SA", parentesco: "empresa", relacion: "Empresa del papá" });
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.datos.parentesco, "otro");
    assert.equal(parentescoLegible(r.datos.parentesco, r.datos.relacion), "Empresa del papá");
  }
  assert.equal(parentescoLegible("madre", null), "Madre");
  assert.equal(parentescoLegible("madre", null, "en"), "Mother");
});

test("fiscales: se validan como el receptor del CFDI (forma de RFC, CP de 5, régimen del tipo de persona)", () => {
  assert.ok(validarPersonaQuePaga({ nombre: "María", rfc: "PEMM800101AB1", regimen: "605", cp: "06600", razonSocial: "MARIA PEREZ" }).ok);
  const malRfc = validarPersonaQuePaga({ nombre: "María", rfc: "XYZ" });
  assert.equal(campo(malRfc), "rfc");
  const malCp = validarPersonaQuePaga({ nombre: "María", rfc: "PEMM800101AB1", cp: "123" });
  assert.equal(campo(malCp), "cp");
  // 601 es de personas morales y un RFC de 13 es de persona física: lo rechaza el SAT.
  const malRegimen = validarPersonaQuePaga({ nombre: "María", rfc: "PEMM800101AB1", regimen: "601" });
  assert.equal(campo(malRegimen), "regimen");
  assert.ok(!/del paciente/.test(("error" in malRegimen) ? malRegimen.error : ""), "el mensaje habla de esta persona, no del paciente");
  // Empresa (RFC de 12) con 601: bien.
  assert.ok(validarPersonaQuePaga({ nombre: "Acme", rfc: "ACM010101AB1", regimen: "601", cp: "06600" }).ok);
});

test("recibo: con el paciente pagando NO hay línea nueva; con otra persona, «Recibimos de … por el tratamiento de …»", () => {
  assert.equal(textoRecibimosDe({ pagador: null, paciente: "Luis Pérez" }), null);
  assert.equal(textoPagoDe(null), null);
  assert.equal(textoPagadorEnMovimiento(null), "");
  assert.equal(
    textoRecibimosDe({ pagador: MAMA, paciente: "Luis Pérez", monto: "$1,500.00" }),
    "Recibimos de María Pérez (madre) $1,500.00 por el tratamiento de Luis Pérez.",
  );
  assert.equal(textoPagoDe(MAMA), "Pagó: María Pérez (madre)");
  assert.equal(textoPagadorEnMovimiento(MAMA), " (pagó María Pérez, madre)");
  assert.equal(nombreYParentesco("Acme SA", ""), "Acme SA");
});

test("¿quién pagó la factura?: paciente / una persona / varias (los reembolsos no cuentan)", () => {
  const pagos = [{ id: "p1", method: "cash" }, { id: "p2", method: "transfer" }, { id: "r1", method: "refund" }];
  assert.deepEqual(pagadorDeLaFactura(pagos, {}), { tipo: "paciente" });
  const una = pagadorDeLaFactura(pagos, { p1: MAMA, p2: MAMA });
  assert.equal(una.tipo, "persona");
  const PAPA = { guardianId: "ckpapa0000000000000000000", nombre: "Juan Pérez", parentesco: "padre" };
  const varias = pagadorDeLaFactura(pagos, new Map([["p1", MAMA], ["p2", PAPA]]));
  assert.equal(varias.tipo, "varios");
  const mezcla = pagadorDeLaFactura(pagos, { p1: MAMA });
  assert.equal(mezcla.tipo, "varios", "mamá y el paciente: no es de una sola persona");
  if (mezcla.tipo === "varios") assert.deepEqual(mezcla.nombres, ["María Pérez (madre)", "el paciente"]);
  // Solo reembolsos: nadie pagó nada.
  assert.deepEqual(pagadorDeLaFactura([{ id: "r1", method: "refund" }], { r1: MAMA }), { tipo: "paciente" });
});

test("CFDI precargado con los fiscales de quien pagó; los del paciente no se mezclan ni se tocan", () => {
  const paciente = { rfc: "PELU100101XY1", nombre: "LUIS PEREZ", regimen: "605", cp: "01000" };
  const personas = [{ id: MAMA.guardianId, correo: "maria@x.mx", fiscales: { rfc: "pemm800101ab1", nombre: "MARIA PEREZ", regimen: "612", cp: "06600" } }];
  const r = receptorInicial(paciente, responsableDesdePagador(MAMA, personas));
  assert.equal(r.origen, "responsable");
  assert.deepEqual(r.datos, { rfc: "PEMM800101AB1", nombre: "MARIA PEREZ", regimen: "612", cp: "06600" });
  // Sin fiscales capturados: su nombre, nunca el RFC del niño con el nombre de la mamá.
  const sinFiscales = receptorInicial(paciente, responsableDesdePagador(MAMA, []));
  assert.deepEqual(sinFiscales.datos, { rfc: "", nombre: "María Pérez", regimen: "", cp: "" });
  // La persona ya se dio de baja (guardianId null en el pago): solo con el nombre copiado.
  const deBaja = responsableDesdePagador({ guardianId: null, nombre: "María Pérez", parentesco: "madre" }, personas);
  assert.equal(deBaja.guardianId, "");
  assert.equal(deBaja.fiscales.rfc, "");
  // El objeto del paciente sigue igual (nada lo sobrescribe).
  assert.deepEqual(paciente, { rfc: "PELU100101XY1", nombre: "LUIS PEREZ", regimen: "605", cp: "01000" });
});

test("factura ya timbrada a X + abono de Y: se avisa en una línea y no se cambia el receptor", () => {
  const timbrada = { nombre: "LUIS PEREZ", rfc: "PELU100101XY1" };
  const aviso = avisoReceptorYaTimbrado({ receptorTimbrado: timbrada, pagador: { nombre: "María Pérez" } });
  assert.ok(aviso && /ya está timbrada a nombre de LUIS PEREZ/.test(aviso) && /María Pérez/.test(aviso));
  assert.equal(avisoReceptorYaTimbrado({ receptorTimbrado: null, pagador: { nombre: "María" } }), null, "sin CFDI: nada");
  assert.equal(avisoReceptorYaTimbrado({ receptorTimbrado: timbrada, pagador: null }), null, "paga el paciente: nada");
  assert.equal(avisoReceptorYaTimbrado({ receptorTimbrado: { nombre: "María Pérez", rfc: "" }, pagador: { nombre: "maría pérez" } }), null, "misma persona");
});
