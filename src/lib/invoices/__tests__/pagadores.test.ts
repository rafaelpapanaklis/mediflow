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
  contactoConCanal, fraseRecibimosPagosDe, guardarFiscalesEnPersona, parentescoParaFrase,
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

test("ids: uuid, cuid y los escritos a mano valen; lo que no puede ser un id, no", () => {
  assert.ok(esIdDePersona("3f2c1d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f"));
  assert.ok(esIdDePersona("ckx1a2b3c4d5e6f7g8h9i0j1k"), "cuid (BEVADENT dio «Invalid uuid» por validar solo uuid)");
  assert.ok(esIdDePersona("tz4a98xxat96iws9zmbrgj3a"), "cuid2");
  for (const bueno of ["prueba-orto-pac-02", "prueba-orto-inv-02", "prueba-orto-pay-02-01", "prueba-orto-guardian-08", "demo-altabrisa-patient-01", "a_b", "x".repeat(64)]) {
    assert.ok(esIdDePersona(bueno), bueno + " (panel.108 dio «Paciente inválido»)");
  }
  for (const malo of ["", " ", "a b", " abc", "x'--", "' OR 1=1 --", "1; DROP TABLE x", "a/b", "a\\b", 'a"b', "x".repeat(65), "ñandú", 42, null, undefined, {}]) {
    assert.equal(esIdDePersona(malo), false, JSON.stringify(malo) ?? String(malo));
  }
  assert.equal(leerPagadorDelCuerpo("no es un id").ok, false);
  assert.deepEqual(leerPagadorDelCuerpo("prueba-orto-guardian-08"), { ok: true, guardianId: "prueba-orto-guardian-08" });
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
    "Recibimos pagos de María Pérez (madre) por $1,500.00, por el tratamiento de Luis Pérez.",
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

// ═══════════════════════════════ rev1 (ws1-t11) ═══════════════════════════════

test("rev1 #2: quien pagó sin el canal NO tapa al responsable de ortodoncia (y sin él, al paciente)", () => {
  const abuela = { nombre: "Rosa", parentesco: "abuela", telefono: null, correo: "rosa@x.mx" };
  const papa = { nombre: "Juan", parentesco: "padre", telefono: "5511111111", correo: null };
  assert.equal(contactoConCanal(abuela, papa, "telefono"), papa, "WhatsApp: la abuela no tiene teléfono → el papá (como hoy)");
  assert.equal(contactoConCanal(abuela, papa, "correo"), abuela, "correo: la abuela sí tiene");
  assert.equal(contactoConCanal(abuela, null, "telefono"), null, "sin responsable: quien llama cae al paciente");
  assert.equal(contactoConCanal({ ...abuela, telefono: "  " }, papa, "telefono"), papa, "un teléfono en blanco no cuenta");
  assert.equal(contactoConCanal(null, papa, "telefono"), papa);
});

test("rev1 #3: tras timbrar, el RFC del PACIENTE nunca se guarda en la persona que pagó", () => {
  const rfcPaciente = "PELU100101XY1";
  const maria = { nombre: "María Pérez", fiscales: { rfc: "PEMM800101AB1", nombre: "MARIA PEREZ MARTINEZ", regimen: "612", cp: "06600" } };
  const g = (rfc: string, nombre = "MARIA PEREZ MARTINEZ", persona: any = maria, rfcPac: string | null = rfcPaciente) =>
    guardarFiscalesEnPersona({ timbrado: { rfc, nombre }, persona, rfcPaciente: rfcPac });
  assert.equal(g("PEMM800101AB1"), true, "su RFC precargado (con régimen/CP corregidos)");
  assert.equal(g(" pemm800101ab1 "), true, "mismo RFC con otro formato");
  assert.equal(g(" pelu100101xy1 "), false, "cambiaron el receptor al paciente");
  assert.equal(g("XAXX010101000", "PUBLICO EN GENERAL"), false, "público en general");
  assert.equal(g("XEXX010101000"), false, "extranjero");
  assert.equal(g(""), false);
});

test("rev1 #4: la frase dice «pagos … por $X» (lo cobrado, no un neto)", () => {
  const PAPA = { guardianId: "ckpapa0000000000000000000", nombre: "Juan Pérez", parentesco: "padre" };
  assert.equal(
    fraseRecibimosPagosDe([{ pagador: MAMA, monto: "$1,500.00" }, { pagador: PAPA, monto: "$200.00" }], "Luis Pérez"),
    "Recibimos pagos de María Pérez (madre) por $1,500.00 y de Juan Pérez (padre) por $200.00, por el tratamiento de Luis Pérez.",
  );
  assert.equal(fraseRecibimosPagosDe([], "Luis Pérez"), null, "todo lo pagó el paciente: no hay línea");
});

test("rev1 #5: el detalle libre del parentesco se queda como se tecleó; el catálogo, en minúsculas", () => {
  const acme = { guardianId: null, nombre: "Juan López", parentesco: "Empresa ACME S.A. de C.V." };
  assert.equal(nombreYParentesco(acme.nombre, acme.parentesco), "Juan López (Empresa ACME S.A. de C.V.)");
  assert.equal(textoPagoDe(acme), "Pagó: Juan López (Empresa ACME S.A. de C.V.)");
  assert.equal(textoPagadorEnMovimiento(acme), " (pagó Juan López, Empresa ACME S.A. de C.V.)");
  assert.equal(textoRecibimosDe({ pagador: acme, paciente: "Luis" }), "Recibimos pagos de Juan López (Empresa ACME S.A. de C.V.), por el tratamiento de Luis.");
  assert.equal(parentescoParaFrase("Madre"), "madre");
  assert.equal(parentescoParaFrase("Tutor legal"), "tutor legal");
  assert.equal(parentescoParaFrase("Mother"), "mother");
  assert.equal(nombreYParentesco("Ana", "Pareja"), "Ana (Pareja)");
  // Lo que se teclea se guarda tal cual (sin pasar a minúsculas).
  const v = validarPersonaQuePaga({ nombre: "Juan López", parentesco: "otro", relacion: "  Empresa ACME S.A. de C.V. " });
  assert.ok(v.ok && v.datos.relacion === "Empresa ACME S.A. de C.V.");
});

test("rev1 #8: sin parentesco elegido el servidor guarda «otro» (nunca «madre»)", () => {
  const v = validarPersonaQuePaga({ nombre: "Acme SA", parentesco: "" });
  assert.ok(v.ok && v.datos.parentesco === "otro");
  const w = validarPersonaQuePaga({ nombre: "Acme SA" });
  assert.ok(w.ok && w.datos.parentesco === "otro");
});

test("rev2 A: solo se guarda en la persona si lo timbrado SIGUE SIENDO DE ELLA", () => {
  const maria = { nombre: "María Pérez", fiscales: { rfc: "PEMM800101AB1", nombre: "MARIA PEREZ MARTINEZ", regimen: "612", cp: "06600" } };
  const sinRfc = { nombre: "María Pérez", fiscales: { rfc: "", nombre: "", regimen: "", cp: "" } };
  const conRazon = { nombre: "María Pérez", fiscales: { rfc: "", nombre: "MARIA PEREZ MARTINEZ", regimen: "", cp: "" } };
  const g = (timbrado: { rfc: string; nombre: string }, persona: any, rfcPaciente: string | null = null) => guardarFiscalesEnPersona({ timbrado, persona, rfcPaciente });
  // El caso de t11: paciente SIN RFC capturado; precargado a la mamá; teclearon RFC y nombre del hijo.
  assert.equal(g({ rfc: "PELU100101XY1", nombre: "LUIS PEREZ" }, maria, null), false, "con RFC guardado, otro RFC no es de ella");
  assert.equal(g({ rfc: "PELU100101XY1", nombre: "LUIS PEREZ" }, sinRfc, null), false, "sin RFC guardado, otro nombre no es de ella");
  assert.equal(g({ rfc: "PEJU700101AB1", nombre: "JUAN PEREZ" }, sinRfc, ""), false, "un tercero (el papá) tampoco");
  // Lo de ella:
  assert.equal(g({ rfc: "PEMM800101AB1", nombre: "otro nombre" }, maria), true, "su RFC: aunque corrijan la razón social");
  assert.equal(g({ rfc: "PEMM800101AB1", nombre: "  maría   pérez " }, sinRfc), true, "sin RFC guardado: su nombre (espacios y mayúsculas no cuentan)");
  assert.equal(g({ rfc: "PEMM800101AB1", nombre: "Maria Perez Martinez" }, conRazon), true, "o su razón social guardada");
  assert.equal(g({ rfc: "PEMM800101AB1", nombre: "" }, sinRfc), false, "sin nombre no hay cómo saber");
});
