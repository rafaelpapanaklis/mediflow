// ws1-t11 — «Guardar en el expediente»: a dónde puede ir cada adjunto del
// Inbox y qué se acepta. Solo se ofrece lo que la ficha ya deja subir a mano.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  claseDeAdjunto,
  destinosPara,
  leerMarcaGuardado,
  nombreParaGuardar,
  validarPeticionGuardar,
} from "../guardar-en-expediente";

const a = (kind: string | null, filename: string | null, mime: string | null = null) => ({ kind, filename, mime });

test("qué es cada adjunto: foto, PDF, modelo 3D u otra cosa", () => {
  assert.equal(claseDeAdjunto(a("image", null, "image/jpeg")), "imagen");
  assert.equal(claseDeAdjunto(a("image", null, null)), "imagen");
  // la radiografía mandada «como documento»
  assert.equal(claseDeAdjunto(a("document", "panoramica.JPG", "image/jpeg")), "imagen");
  assert.equal(claseDeAdjunto(a("document", "Reporte.pdf", "application/octet-stream")), "pdf");
  assert.equal(claseDeAdjunto(a("document", null, "application/pdf")), "pdf");
  assert.equal(claseDeAdjunto(a("document", "escaneo.stl", "application/vnd.ms-pki.stl")), "modelo");
  assert.equal(claseDeAdjunto(a("document", null, "application/vnd.ms-pki.stl")), "modelo");
  for (const otro of [a("sticker", null, "image/webp"), a("audio", null, "audio/ogg"), a("video", null, "video/mp4"), a("document", "carta.docx"), a("document", "lista.xlsx"), a("document", "dibujo.svg", "image/svg+xml"), a("document", "todo.zip"), a("document", null, null)]) {
    assert.equal(claseDeAdjunto(otro), "otro", JSON.stringify(otro));
  }
});

test("destinos: foto → archivos de la ficha o Fotos clínicas; PDF → archivos; STL → Modelos 3D; lo demás no se guarda", () => {
  assert.deepEqual(destinosPara("imagen"), ["archivo", "foto-clinica"]);
  assert.deepEqual(destinosPara("pdf"), ["archivo"]);
  assert.deepEqual(destinosPara("modelo"), ["modelo-3d"]);
  assert.deepEqual(destinosPara("otro"), []);
});

test("la elección se valida contra lo que ese adjunto admite", () => {
  assert.deepEqual(validarPeticionGuardar("otro", { destino: "archivo", category: "OTHER" }), { ok: false, error: "not_saveable" });
  assert.deepEqual(validarPeticionGuardar("pdf", { destino: "foto-clinica", photoType: "intraoral_front", stage: "pre" }), { ok: false, error: "bad_destination" });
  assert.deepEqual(validarPeticionGuardar("modelo", { destino: "archivo", category: "OTHER" }), { ok: false, error: "bad_destination" });
  // «¿Qué tipo de archivo es?»: obligatorio y de la lista de la ficha
  assert.deepEqual(validarPeticionGuardar("imagen", { destino: "archivo" }), { ok: false, error: "bad_category" });
  assert.deepEqual(validarPeticionGuardar("imagen", { destino: "archivo", category: "SCAN_STL" }), { ok: false, error: "bad_category" });
  assert.deepEqual(validarPeticionGuardar("imagen", { destino: "archivo", category: "XRAY_PANORAMIC" }), { ok: true, destino: "archivo", category: "XRAY_PANORAMIC" });
  assert.deepEqual(validarPeticionGuardar("pdf", { destino: "archivo", category: "CONSENT_FORM" }), { ok: true, destino: "archivo", category: "CONSENT_FORM" });
  // Fotos clínicas: tipo de foto y etapa
  assert.deepEqual(validarPeticionGuardar("imagen", { destino: "foto-clinica", photoType: "intraoral_front" }), { ok: false, error: "bad_photo" });
  assert.deepEqual(validarPeticionGuardar("imagen", { destino: "foto-clinica", photoType: "raro", stage: "pre" }), { ok: false, error: "bad_photo" });
  assert.deepEqual(validarPeticionGuardar("imagen", { destino: "foto-clinica", photoType: "intraoral_front", stage: "post" }), { ok: true, destino: "foto-clinica", photoType: "intraoral_front", stage: "post" });
  assert.deepEqual(validarPeticionGuardar("modelo", { destino: "modelo-3d" }), { ok: true, destino: "modelo-3d" });
});

test("marca de guardado: se lee completa; rota o ajena, null", () => {
  const marca = { destino: "foto-clinica", patientId: "p1", detalle: "intraoral_front", recordId: "c1", at: "2026-11-17T22:00:00.000Z" };
  assert.deepEqual(leerMarcaGuardado(marca), marca);
  assert.deepEqual(leerMarcaGuardado({ destino: "modelo-3d", patientId: "p1" }), { destino: "modelo-3d", patientId: "p1", detalle: null, recordId: null, at: "" });
  for (const rota of [null, undefined, "x", 3, [], {}, { destino: "archivo" }, { destino: "papelera", patientId: "p1" }, { destino: "archivo", patientId: "" }]) {
    assert.equal(leerMarcaGuardado(rota), null, JSON.stringify(rota));
  }
});

test("nombre con el que se guarda lo que WhatsApp manda sin nombre", () => {
  assert.equal(nombreParaGuardar(" Reporte.pdf ", "application/pdf", "pdf"), "Reporte.pdf");
  assert.equal(nombreParaGuardar(null, "image/jpeg", "imagen"), "foto-whatsapp.jpg");
  assert.equal(nombreParaGuardar(null, "image/png", "imagen"), "foto-whatsapp.png");
  assert.equal(nombreParaGuardar("", "application/pdf", "pdf"), "documento-whatsapp.pdf");
  assert.equal(nombreParaGuardar("x".repeat(300) + ".jpg", null, "imagen").length, 120);
});
