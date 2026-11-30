/**
 * Movimientos del paciente — la parte pura: cómo se cuenta cada fila de la
 * bitácora, en qué categoría cae y qué se enseña a quien no tiene permiso.
 *
 * Corre con: npm run test:movimientos-paciente
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  textoDeNota,
  aplicarPermisos,
  camposDeCambio,
  clasificarFila,
  deducirPatientId,
  nombrarCampos,
  patientIdEnCambios,
  redactarMovimiento,
  TEXTO_DINERO_OCULTO,
  TEXTO_EXPEDIENTE_OCULTO,
} from "../catalogo";
import { celdaCsv, movimientosACsv } from "../csv";
import { fechaEnPantalla } from "../fecha-en-pantalla";
import { fechaHoraParaTexto, sustantivoDeArchivo, textoArchivo, textoCita } from "../textos";

describe("redactarMovimiento", () => {
  it("usa la frase que la fila trae de sí misma", () => {
    const t = redactarMovimiento({
      entityType: "appointment",
      action: "create",
      changes: { _mov: { before: null, after: { texto: "Agendó una cita para el 3 oct 2026 10:00" } } },
    });
    assert.equal(t, "Agendó una cita para el 3 oct 2026 10:00");
  });

  it("una fila vieja se redacta de entidad + acción, nombrando campos y NUNCA valores", () => {
    const t = redactarMovimiento({
      entityType: "patient",
      action: "update",
      changes: { phone: { before: "5511111111", after: "5522222222" }, email: { before: "a@b.mx", after: "c@d.mx" } },
    });
    assert.equal(t, "Actualizó los datos del paciente: teléfono y correo");
    assert.ok(!t.includes("5522222222"));
    assert.ok(!t.includes("c@d.mx"));
  });

  it("cubre crear, actualizar y borrar de las entidades principales", () => {
    const casos: Array<[string, string, string]> = [
      ["appointment", "create", "Agendó una cita"],
      ["appointment", "delete", "Eliminó una cita"],
      ["patient", "create", "Creó el perfil del paciente"],
      ["record", "create", "Creó una nota de consulta"],
      ["prescription", "create", "Emitió una receta"],
      ["prescription", "void", "Anuló una receta"],
      ["consent", "create", "Generó un consentimiento"],
      ["invoice", "create", "Creó una factura"],
      ["payment-plan", "create", "Creó un plan de pagos"],
      ["quote", "create", "Creó un presupuesto"],
      ["patient-file", "create", "Subió un archivo"],
      ["patient-file", "soft_delete", "Quitó un archivo"],
    ];
    for (const [entityType, action, esperado] of casos) {
      assert.equal(redactarMovimiento({ entityType, action, changes: null }), esperado, `${entityType}/${action}`);
    }
  });

  it("los campos desconocidos se cuentan, no se nombran", () => {
    const t = redactarMovimiento({
      entityType: "patient",
      action: "update",
      changes: { phone: {}, campoRaroUno: {}, campoRaroDos: {} },
    });
    assert.equal(t, "Actualizó los datos del paciente: teléfono y 2 datos más");
  });

  it("los campos internos del sistema no cuentan como dato que cambió", () => {
    assert.equal(nombrarCampos(["portalToken", "portalTokenExpiry", "deletedAt"]), "");
    assert.equal(
      redactarMovimiento({ entityType: "patient", action: "update", changes: { portalToken: {} } }),
      "Actualizó los datos del paciente",
    );
  });

  it("odontograma, cuestionario, referencia e invitación al portal, colgados del paciente, dicen lo que son", () => {
    assert.equal(redactarMovimiento({ entityType: "patient", action: "odontogram_sync", changes: { _odontogram: {} } }), "Guardó el odontograma completo");
    assert.equal(redactarMovimiento({ entityType: "patient", action: "odontogram_reset", changes: {} }), "Reinició el odontograma");
    assert.equal(redactarMovimiento({ entityType: "patient", action: "create", changes: { healthQuestionnaireId: "q1" } }), "Llenó el cuestionario de salud");
    assert.equal(redactarMovimiento({ entityType: "patient", action: "update", changes: { referralCreated: {} } }), "Creó una referencia");
    assert.equal(redactarMovimiento({ entityType: "patient", action: "update", changes: { portalInvite: {} } }), "Invitó al paciente a su portal");
  });

  // ws1-t9 (24-nov-2026): cada acción del odontograma dice en qué diente y cara.
  const marca = (action: string, after: Record<string, unknown>) =>
    redactarMovimiento({ entityType: "patient", action, changes: { _odontogram: { after } } });

  it("ws1-t9: un hallazgo dice qué, en qué diente y en qué cara", () => {
    assert.equal(marca("odontogram_write", { toothNumber: 46, surface: "M", conditionId: "caries", notes: null }), "Registró caries en el 46 (mesial)");
    assert.equal(marca("odontogram_write", { toothNumber: 21, surface: null, conditionId: "fracture" }), "Registró fractura en el 21");
    assert.equal(marca("odontogram_write", { toothNumber: 15, surface: "D", conditionId: "caries_inc" }), "Registró caries incipiente en el 15 (distal)");
    // la cara es la del diente: L abajo es lingual y arriba palatino; O de un anterior, incisal
    assert.equal(marca("odontogram_write", { toothNumber: 36, surface: "L", conditionId: "caries" }), "Registró caries en el 36 (lingual)");
    assert.equal(marca("odontogram_write", { toothNumber: 75, surface: "L", conditionId: "caries" }), "Registró caries en el 75 (lingual)");
    assert.equal(marca("odontogram_write", { toothNumber: 26, surface: "L", conditionId: "caries" }), "Registró caries en el 26 (palatino)");
    assert.equal(marca("odontogram_write", { toothNumber: 11, surface: "O", conditionId: "caries" }), "Registró caries en el 11 (incisal)");
    // los que son un estado del diente se dicen al revés, para que se lean
    assert.equal(marca("odontogram_write", { toothNumber: 18, surface: null, conditionId: "missing" }), "Registró el 18 como ausente");
    assert.equal(marca("odontogram_write", { toothNumber: 12, surface: null, conditionId: "rotated" }), "Registró el 12 como rotado");
    assert.equal(marca("odontogram_write", { toothNumber: 38, surface: null, conditionId: "unerupted" }), "Registró el 38 como no erupcionado");
    // un hallazgo que no está en el catálogo: se dice el diente, no se inventa el nombre
    assert.equal(marca("odontogram_write", { toothNumber: 46, surface: "O", conditionId: "algo_raro" }), "Registró un hallazgo en el 46 (oclusal)");
  });

  it("ws1-t9: el rojo/azul también lleva diente y cara («Marcó realizado …»)", () => {
    assert.equal(
      marca("odontogram_write", { toothNumber: 16, surface: "O", conditionId: "restoration", estado: "hecho", existia: true }),
      "Marcó realizado: restauración (resina/amalgama) en el 16 (oclusal)",
    );
    assert.equal(
      marca("odontogram_write", { toothNumber: 36, surface: null, conditionId: "crown", estado: "por_hacer", existia: false }),
      "Registró por hacer: corona en el 36",
    );
    assert.equal(
      marca("odontogram_write", { toothNumber: 27, surface: null, conditionId: "crown", estado: "previo", existia: false }),
      "Registró previo (de otra clínica): corona en el 27",
    );
  });

  it("ws1-t9: quitar dice qué y de dónde", () => {
    assert.equal(marca("odontogram_delete", { toothNumber: 46, surface: "M", conditionId: "caries", borradas: 1 }), "Quitó caries del 46 (mesial)");
    assert.equal(marca("odontogram_delete", { toothNumber: 46, surface: "L", conditionId: null, borradas: 2 }), "Quitó los hallazgos del 46 (lingual)");
    assert.equal(marca("odontogram_delete", { toothNumber: 18, surface: null, conditionId: "missing", borradas: 1 }), "Quitó la marca de ausente del 18");
  });

  it("ws1-t9: las filas viejas sin diente se leen como hoy (no se inventa)", () => {
    assert.equal(marca("odontogram_write", { conditionId: "caries" }), "Registró un hallazgo en el odontograma");
    assert.equal(marca("odontogram_write", { toothNumber: "46", surface: "M", conditionId: "caries" }), "Registró un hallazgo en el odontograma", "un diente que no es número no vale");
    assert.equal(marca("odontogram_delete", {}), "Quitó un hallazgo del odontograma");
    assert.equal(marca("odontogram_write", { estado: "hecho", existia: true }), "Marcó realizado un procedimiento en el odontograma");
    assert.equal(redactarMovimiento({ entityType: "patient", action: "odontogram_write", changes: null }), "Registró un hallazgo en el odontograma");
  });

  it("ws1-t9: guardar desde la consulta dice qué dientes; la nota por diente, cuál", () => {
    const sync = (o: Record<string, unknown>) => redactarMovimiento({ entityType: "patient", action: "odontogram_sync", changes: { _odontogram: o } });
    assert.equal(sync({ before: { dientes: [26, 16, 46], rows: [] }, after: { borradas: 0, creadas: 3 }, modo: "cambios" }), "Guardó el odontograma completo (cambios en 16, 26 y 46)");
    assert.equal(sync({ before: { dientes: [16], rows: [] }, after: {}, modo: "cambios" }), "Guardó el odontograma completo (cambios en el 16)");
    assert.equal(
      sync({ before: { dientes: [11, 12, 13, 14, 15, 16, 17, 18, 21, 22], rows: [] }, after: {}, modo: "cambios" }),
      "Guardó el odontograma completo (cambios en 11, 12, 13, 14, 15, 16, 17, 18 y 2 más)",
    );
    assert.equal(sync({ modo: "records-compat", after: { creadas: 2, agregadas: ["16:O:caries", "16:M:caries", "26:-:crown"] } }), "Guardó el odontograma completo (marcas nuevas en 16 y 26)");
    assert.equal(sync({ before: { dientes: [], rows: [] }, after: {} }), "Guardó el odontograma completo");
    assert.equal(textoDeNota(46, false), "Escribió una nota en el 46");
    assert.equal(textoDeNota(46, true), "Quitó la nota del 46");
  });

  it("las acciones de los módulos clínicos tienen su frase; las que no, una genérica con el módulo", () => {
    assert.equal(
      redactarMovimiento({ entityType: "OrthodonticTreatmentPlan", action: "ortho.treatmentPlan.created", changes: null }),
      "Creó el plan de tratamiento de ortodoncia",
    );
    assert.equal(
      redactarMovimiento({ entityType: "OrthoInstallment", action: "ortho.installment.paid", changes: null }),
      "Registró el pago de una mensualidad de ortodoncia",
    );
    assert.equal(
      redactarMovimiento({ entityType: "OrthodonticAligner", action: "ortho.aligner.algoNuevo", changes: null }),
      "Registró un cambio en ortodoncia",
    );
    assert.equal(
      redactarMovimiento({ entityType: "x", action: "perio.record.finalized", changes: null }),
      "Finalizó un dato en periodoncia",
    );
    assert.equal(
      redactarMovimiento({ entityType: "clinical-photo", action: "clinical-shared.photo.uploaded", changes: null }),
      "Subió una foto clínica",
    );
  });
});

describe("clasificarFila", () => {
  it("clasifica por entidad", () => {
    assert.equal(clasificarFila({ entityType: "appointment", action: "create", changes: null }), "citas");
    assert.equal(clasificarFila({ entityType: "patient", action: "update", changes: { phone: {} } }), "perfil");
    assert.equal(clasificarFila({ entityType: "record", action: "create", changes: null }), "expediente");
    assert.equal(clasificarFila({ entityType: "patient-file", action: "create", changes: null }), "archivos");
    assert.equal(clasificarFila({ entityType: "invoice", action: "update", changes: null }), "dinero");
    assert.equal(clasificarFila({ entityType: "algo-desconocido", action: "update", changes: null }), "otros");
  });

  it("las filas del paciente que son clínicas NO caen en «perfil» (de eso depende el permiso)", () => {
    assert.equal(clasificarFila({ entityType: "patient", action: "odontogram_write", changes: null }), "expediente");
    assert.equal(clasificarFila({ entityType: "patient", action: "create", changes: { healthQuestionnaireId: "q" } }), "expediente");
    assert.equal(clasificarFila({ entityType: "patient", action: "update", changes: { referralCreated: {} } }), "expediente");
  });

  it("la categoría que la fila dice de sí misma manda", () => {
    assert.equal(
      clasificarFila({ entityType: "patient", action: "update", changes: { _mov: { before: null, after: { categoria: "archivos" } } } }),
      "archivos",
    );
  });

  it("las acciones de módulo mandan sobre la entidad: dinero, fotos y expediente", () => {
    assert.equal(clasificarFila({ entityType: "OrthoInstallment", action: "ortho.installment.paid", changes: null }), "dinero");
    assert.equal(clasificarFila({ entityType: "OrthoPhotoSet", action: "ortho.photoSet.photoUploaded", changes: null }), "archivos");
    assert.equal(clasificarFila({ entityType: "OrthodonticDiagnosis", action: "ortho.diagnosis.created", changes: null }), "expediente");
    assert.equal(clasificarFila({ entityType: "clinical-photo", action: "clinical-shared.photo.uploaded", changes: null }), "archivos");
    assert.equal(clasificarFila({ entityType: "orthodontic_cobro", action: "registrar-promesa-de-pago", changes: null }), "dinero");
  });
});

describe("aplicarPermisos", () => {
  const todo = { verClinico: true, verDinero: true };
  it("con permiso, el texto real", () => {
    assert.deepEqual(aplicarPermisos("expediente", "Creó una nota de consulta", todo), {
      categoria: "expediente",
      texto: "Creó una nota de consulta",
      oculto: false,
    });
  });
  it("sin permiso clínico, lo clínico y los archivos dicen solo «Se actualizó el expediente»", () => {
    const sin = { verClinico: false, verDinero: true };
    for (const cat of ["expediente", "archivos"] as const) {
      const r = aplicarPermisos(cat, "Subió una radiografía", sin);
      assert.equal(r.texto, TEXTO_EXPEDIENTE_OCULTO);
      assert.equal(r.oculto, true);
      assert.ok(!r.texto.includes("radiografía"));
    }
    // citas y perfil no son clínicos
    assert.equal(aplicarPermisos("citas", "Agendó una cita", sin).texto, "Agendó una cita");
    assert.equal(aplicarPermisos("perfil", "Creó el perfil del paciente", sin).texto, "Creó el perfil del paciente");
  });
  it("sin permiso de facturación, el dinero dice «Se actualizó la facturación»", () => {
    const r = aplicarPermisos("dinero", "Registró un pago", { verClinico: true, verDinero: false });
    assert.equal(r.texto, TEXTO_DINERO_OCULTO);
    assert.equal(r.oculto, true);
  });
});

describe("deducir el paciente de una fila", () => {
  it("el propio paciente", () => {
    assert.equal(deducirPatientId({ entityType: "patient", entityId: "pat_1" }), "pat_1");
  });
  it("de lo que trae el cambio", () => {
    assert.equal(
      deducirPatientId({ entityType: "appointment", entityId: "a1", changes: { _created: { before: null, after: { patientId: "pat_2" } } } }),
      "pat_2",
    );
    assert.equal(
      deducirPatientId({ entityType: "appointment", entityId: "a1", changes: { _deleted: { before: { patientId: "pat_3" }, after: null } } }),
      "pat_3",
    );
    assert.equal(patientIdEnCambios({ _meta: { patientId: "pat_4" } }), "pat_4");
  });
  it("una entidad que no es del paciente NO se atribuye a nadie aunque el cambio traiga un patientId", () => {
    assert.equal(deducirPatientId({ entityType: "user", entityId: "u1", changes: { _created: { after: { patientId: "pat_9" } } } }), null);
  });
  it("sin nada que decir, null", () => {
    assert.equal(deducirPatientId({ entityType: "appointment", entityId: "a1", changes: { status: {} } }), null);
    assert.deepEqual(camposDeCambio({ status: {}, _mov: {} }), ["status"]);
  });
});

describe("textos compartidos", () => {
  it("la fecha se dice en la zona de la clínica", () => {
    const d = new Date("2026-10-03T16:00:00.000Z");
    assert.equal(fechaHoraParaTexto(d, "America/Mexico_City"), "3 oct 2026 10:00");
    assert.equal(fechaHoraParaTexto(d, "America/Tijuana"), "3 oct 2026 09:00");
    // zona inválida → la de México, no una excepción
    assert.equal(fechaHoraParaTexto(d, "Marte/Olimpo"), "3 oct 2026 10:00");
    assert.equal(fechaHoraParaTexto(null), "fecha sin definir");
  });
  it("las frases de cita", () => {
    const a = new Date("2026-10-03T16:00:00.000Z");
    const b = new Date("2026-10-04T17:30:00.000Z");
    assert.equal(textoCita.agendada(a), "Agendó una cita para el 3 oct 2026 10:00");
    assert.equal(textoCita.movida(a, b), "Movió una cita del 3 oct 2026 10:00 al 4 oct 2026 11:30");
    assert.equal(textoCita.cancelada(a), "Canceló la cita del 3 oct 2026 10:00");
    assert.equal(textoCita.estado(a, "SCHEDULED", "CONFIRMED"), "Cambió la cita del 3 oct 2026 10:00 de «Agendada» a «Confirmada»");
  });
  it("un archivo se nombra por su categoría, nunca por su nombre", () => {
    assert.equal(sustantivoDeArchivo("XRAY_PANORAMIC"), "una radiografía");
    assert.equal(sustantivoDeArchivo("XRAY_CBCT"), "una tomografía (CBCT)");
    assert.equal(sustantivoDeArchivo("SCAN_STL"), "un modelo 3D");
    assert.equal(sustantivoDeArchivo("PHOTO_FRONTAL"), "una foto");
    assert.equal(sustantivoDeArchivo("ORTHO_PHOTO_T0"), "una foto de ortodoncia");
    assert.equal(sustantivoDeArchivo("OTHER"), "un documento");
    assert.equal(sustantivoDeArchivo(undefined), "un documento");
    assert.equal(textoArchivo.subido("SCAN_STL"), "Subió un modelo 3D");
    assert.equal(textoArchivo.quitado("XRAY_PANORAMIC"), "Quitó una radiografía");
  });
});

describe("CSV", () => {
  it("una celda que empieza como fórmula no se ejecuta en Excel", () => {
    assert.equal(celdaCsv("=HYPERLINK(\"http://x\")"), '"\'=HYPERLINK(""http://x"")"');
    assert.equal(celdaCsv("+52 55"), "\"'+52 55\"");
    assert.equal(celdaCsv("@cmd"), "\"'@cmd\"");
    assert.equal(celdaCsv("normal"), '"normal"');
  });
  it("lleva BOM, encabezado y una fila por movimiento", () => {
    const csv = movimientosACsv(
      [{ id: "1", fecha: "2026-10-03T16:00:00.000Z", actor: "Ana \"la doctora\"", categoria: "citas", texto: "Agendó una cita", oculto: false }],
      "America/Mexico_City",
    );
    assert.ok(csv.startsWith("﻿"));
    const lineas = csv.trim().split("\r\n");
    assert.equal(lineas.length, 2);
    assert.equal(lineas[0].replace("﻿", ""), '"Fecha y hora","Quién","Tipo","Qué cambió"');
    assert.ok(lineas[1].includes('"03/10/2026, 10:00"') || lineas[1].includes("03/10/2026"));
    assert.ok(lineas[1].includes('"Ana ""la doctora"""'));
    assert.ok(lineas[1].includes('"Citas"'));
  });
});

describe("la hora en pantalla", () => {
  const iso = "2026-09-29T18:16:00.000Z";
  it("usa la zona de la clínica, sea cual sea la del navegador", () => {
    // 18:16 UTC = 12:16 en Ciudad de México y 11:16 en Tijuana
    assert.match(fechaEnPantalla(iso, "America/Mexico_City"), /12:16/);
    assert.match(fechaEnPantalla(iso, "America/Tijuana"), /11:16/);
    assert.match(fechaEnPantalla(iso, "America/New_York"), /02:16/);
  });
  it("coincide con la hora del CSV/PDF (misma zona)", () => {
    const csv = movimientosACsv([{ id: "1", fecha: iso, actor: "A", categoria: "citas", texto: "t", oculto: false }], "America/Mexico_City");
    assert.ok(csv.includes("12:16"));
    assert.match(fechaEnPantalla(iso, "America/Mexico_City"), /12:16/);
  });
  it("una zona inválida no rompe; sin zona usa la del navegador", () => {
    assert.ok(fechaEnPantalla(iso, "Marte/Olimpo").length > 5);
    assert.ok(fechaEnPantalla(iso).length > 5);
    assert.equal(fechaEnPantalla("no-es-fecha", "America/Mexico_City").length > 0, true);
  });
});
