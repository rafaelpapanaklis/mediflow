/**
 * rev1 (m1, 28-nov-2026): el PDF de la CONSULTA dice «Elaboró / Capturó» y «Pendiente de firma de…» cuando la
 * escribió otra persona, igual que la nota de evolución. Sin «capturó», sale exactamente como antes.
 *
 * Run: npm run test:nota-doctor-que-atendio
 *
 * Se lee el PDF DE VERDAD (`renderToBuffer`) y su texto visible.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToBuffer } from "@react-pdf/renderer";
import { ClinicalNoteDocument, type ClinicalNoteDocumentProps } from "../clinical-note-document";
import { capturoDeLaConsulta } from "@/lib/clinical/doctor-de-la-nota";
import { textoVisiblePorPagina } from "./_texto-del-pdf";

const RAIZ = join(__dirname, "..", "..", "..", "..");
const leer = (rel: string) => readFileSync(join(RAIZ, rel), "utf8");

function props(over: Partial<ClinicalNoteDocumentProps> = {}): ClinicalNoteDocumentProps {
  return {
    clinicName: "White Smile QA",
    patientName: "Ana Martínez Luna",
    patientDob: null,
    patientGender: null,
    doctorName: "Dr/a. Rocío Hernández",
    visitDate: "2026-11-28T18:00:00.000Z",
    generatedAt: "2026-11-28T19:00:00.000Z",
    status: "DRAFT",
    signedAt: null,
    subjective: "Sensibilidad en 36",
    objective: "Caries oclusal",
    assessment: "Caries",
    plan: "Resina",
    diagnoses: [],
    procedures: [],
    ...over,
  };
}

const texto = async (p: ClinicalNoteDocumentProps) =>
  textoVisiblePorPagina(await renderToBuffer(<ClinicalNoteDocument {...p} />)).join(" ").replace(/\s+/g, " ");

test("consulta capturada por otra persona y sin firmar: PENDIENTE DE FIRMA, Elaboró / Capturó", async () => {
  const t = await texto(props({ capturedBy: "Katherine Cabrera" }));
  assert.match(t, /PENDIENTE DE FIRMA/);
  // El estado dice PENDIENTE DE FIRMA junto al «Médico tratante» (su nombre); sin una línea suelta que la
  // columna angosta partiría con guion.
  assert.match(t, /MÉDICO TRATANTEDr\/a\. Rocío Hernández/);
  assert.match(t, /Elaboró: Dr\/a\. Rocío Hernández · Capturó: Katherine Cabrera/);
  assert.doesNotMatch(t, /BORRADOR/);
});

test("firmada por su doctor tras capturarla otra persona: FIRMADA y sigue diciendo quién capturó", async () => {
  const t = await texto(props({ capturedBy: "Katherine Cabrera", status: "SIGNED", signedAt: "2026-11-28T20:00:00.000Z" }));
  assert.match(t, /FIRMADA/);
  assert.match(t, /Capturó: Katherine Cabrera/);
  assert.doesNotMatch(t, /Pendiente de firma/);
});

test("sin «capturó» (la escribió su doctor o es de antes): como antes", async () => {
  const t = await texto(props());
  assert.match(t, /BORRADOR/);
  assert.doesNotMatch(t, /Capturó|PENDIENTE/);
});

test("capturoDeLaConsulta: solo si lo capturó OTRA persona; el expediente y la ruta lo usan", () => {
  assert.equal(capturoDeLaConsulta({ capturadoPorId: "katy", capturadoPorNombre: " Katherine " }, "rocio"), "Katherine");
  assert.equal(capturoDeLaConsulta({ capturadoPorId: "rocio", capturadoPorNombre: "Rocío" }, "rocio"), null);
  assert.equal(capturoDeLaConsulta({ status: "DRAFT" }, "rocio"), null);
  assert.equal(capturoDeLaConsulta(null, "rocio"), null);
  assert.equal(capturoDeLaConsulta({ capturadoPorId: "katy" }, "rocio"), "—", "sin nombre guardado, una raya");
  assert.match(leer("src/app/api/clinical-notes/[id]/pdf/route.ts"), /capturedBy: capturoDeLaConsulta\(record\.specialtyData, record\.doctorId\)/);
  assert.match(leer("src/app/api/patients/[id]/expediente-pdf/route.tsx"), /capturo: capturoDeLaConsulta\(n\.specialtyData, n\.doctorId\)/);
  const exp = leer("src/lib/pdf/expediente-document.tsx");
  assert.match(exp, /nota\.capturo \? ` · Capturó: \$\{nota\.capturo\}` : ""/);
  assert.match(exp, /nota\.estado === "SIGNED" \? "FIRMADA" : nota\.capturo \? "PENDIENTE DE FIRMA" : "BORRADOR"/);
});
