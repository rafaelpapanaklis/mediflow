// «Guardar en el expediente» desde el Inbox (ws1-t11): a dónde puede ir cada
// adjunto y qué hay que elegir. PURO: lo usan el diálogo (navegador) y la ruta
// (servidor), para que lo que se ofrece y lo que se acepta sean lo mismo.
//
// No se inventa ningún sitio nuevo en la ficha. Cada destino es una subida que
// YA existe, y la ruta de guardado llama a esa misma subida (mismas tablas,
// mismo bucket, misma validación, mismo permiso, mismo renglón en Movimientos):
//   · "archivo"      → POST /api/xrays (la pestaña Radiografías de la ficha,
//                      que también lleva fotos y PDF, con «¿Qué tipo de archivo es?»)
//   · "foto-clinica" → uploadClinicalPhotoAction (pestaña Fotos clínicas)
//   · "modelo-3d"    → POST /api/patients/[id]/models-3d (pestaña Modelos 3D)
//
// Lo que esas subidas no aceptan (Word, Excel, audio, video) no se ofrece: la
// ficha tampoco deja subirlos a mano.

import { CATEGORIAS_SUBIDA_FICHA, type CategoriaSubidaFicha } from "@/lib/uploads/categorias-archivo";
import { GENERAL_PHOTO_TYPES, type GeneralPhotoType } from "@/lib/clinical-shared/photos/types";

export const DESTINOS_EXPEDIENTE = ["archivo", "foto-clinica", "modelo-3d"] as const;
export type DestinoExpediente = (typeof DESTINOS_EXPEDIENTE)[number];

export const ETAPAS_FOTO = ["pre", "during", "post", "control"] as const;
export type EtapaFoto = (typeof ETAPAS_FOTO)[number];

/** De qué clase es el adjunto, para decidir sus destinos. */
export type ClaseAdjunto = "imagen" | "pdf" | "modelo" | "otro";

const EXT_IMAGEN = new Set(["jpg", "jpeg", "png", "webp", "gif", "bmp", "tif", "tiff"]);
const EXT_MODELO = new Set(["stl", "ply", "obj"]);

function ext(nombre: string | null | undefined): string {
  const m = /\.([a-z0-9]{1,8})$/i.exec((nombre ?? "").trim());
  return m ? m[1].toLowerCase() : "";
}

/**
 * Primero el nombre; si no dice nada, el tipo con el que llegó. Una calcomanía
 * no es una foto del paciente: no se guarda. SVG nunca cuenta como imagen.
 */
export function claseDeAdjunto(a: { kind: string | null; filename: string | null; mime: string | null }): ClaseAdjunto {
  if (a.kind === "sticker" || a.kind === "audio" || a.kind === "video") return "otro";
  const e = ext(a.filename);
  if (e === "svg") return "otro";
  if (e === "pdf") return "pdf";
  if (EXT_MODELO.has(e)) return "modelo";
  if (EXT_IMAGEN.has(e)) return "imagen";
  const m = (a.mime ?? "").split(";")[0].trim().toLowerCase();
  if (m === "application/pdf") return "pdf";
  if (m === "model/stl" || m === "application/vnd.ms-pki.stl" || m === "application/sla") return "modelo";
  if (m.startsWith("image/") && !m.includes("svg")) return "imagen";
  // Sin extensión y sin tipo: una foto de WhatsApp llega así (kind "image").
  if (a.kind === "image" && !e) return "imagen";
  return "otro";
}

/** A dónde se puede guardar. Vacío = no se puede guardar en el expediente. */
export function destinosPara(clase: ClaseAdjunto): DestinoExpediente[] {
  switch (clase) {
    case "imagen":
      return ["archivo", "foto-clinica"];
    case "pdf":
      return ["archivo"];
    case "modelo":
      return ["modelo-3d"];
    default:
      return [];
  }
}

/** Lo que el servidor guarda en el adjunto (`attachments[i].savedTo`) para pintar «Guardado en el expediente · …». */
export type MarcaGuardado = {
  destino: DestinoExpediente;
  patientId: string;
  /** Categoría del archivo (destino "archivo") o tipo de foto (destino "foto-clinica"). */
  detalle: string | null;
  /** Id de la fila creada en la ficha (PatientFile o ClinicalPhoto). */
  recordId: string | null;
  at: string;
};

export function leerMarcaGuardado(raw: unknown): MarcaGuardado | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!(DESTINOS_EXPEDIENTE as readonly unknown[]).includes(r.destino)) return null;
  if (typeof r.patientId !== "string" || !r.patientId) return null;
  return {
    destino: r.destino as DestinoExpediente,
    patientId: r.patientId,
    detalle: typeof r.detalle === "string" && r.detalle ? r.detalle : null,
    recordId: typeof r.recordId === "string" && r.recordId ? r.recordId : null,
    at: typeof r.at === "string" ? r.at : "",
  };
}

export type PeticionGuardar = {
  destino: DestinoExpediente;
  category?: string | null;
  photoType?: string | null;
  stage?: string | null;
};

export type RechazoGuardar =
  /** Ese adjunto no se puede guardar en la ficha (Word, audio, video…). */
  | "not_saveable"
  /** El destino no es de los que admite ese adjunto. */
  | "bad_destination"
  /** Falta (o no vale) el tipo de archivo. */
  | "bad_category"
  /** Falta (o no vale) el tipo de foto o la etapa. */
  | "bad_photo";

/**
 * Valida la elección contra lo que ese adjunto admite. Devuelve lo que hay que
 * pasarle a la subida de la ficha, o por qué no.
 */
export function validarPeticionGuardar(
  clase: ClaseAdjunto,
  p: PeticionGuardar,
):
  | { ok: true; destino: "archivo"; category: CategoriaSubidaFicha }
  | { ok: true; destino: "foto-clinica"; photoType: GeneralPhotoType; stage: EtapaFoto }
  | { ok: true; destino: "modelo-3d" }
  | { ok: false; error: RechazoGuardar } {
  const destinos = destinosPara(clase);
  if (destinos.length === 0) return { ok: false, error: "not_saveable" };
  if (!destinos.includes(p.destino)) return { ok: false, error: "bad_destination" };
  if (p.destino === "archivo") {
    const category = (CATEGORIAS_SUBIDA_FICHA as readonly string[]).includes(p.category ?? "")
      ? (p.category as CategoriaSubidaFicha)
      : null;
    return category ? { ok: true, destino: "archivo", category } : { ok: false, error: "bad_category" };
  }
  if (p.destino === "foto-clinica") {
    const photoType = (GENERAL_PHOTO_TYPES as readonly string[]).includes(p.photoType ?? "")
      ? (p.photoType as GeneralPhotoType)
      : null;
    const stage = (ETAPAS_FOTO as readonly string[]).includes(p.stage ?? "") ? (p.stage as EtapaFoto) : null;
    return photoType && stage
      ? { ok: true, destino: "foto-clinica", photoType, stage }
      : { ok: false, error: "bad_photo" };
  }
  return { ok: true, destino: "modelo-3d" };
}

/** Nombre con el que se guarda cuando WhatsApp no mandó ninguno (las fotos llegan sin nombre). */
export function nombreParaGuardar(filename: string | null, mime: string | null, clase: ClaseAdjunto): string {
  if (filename && filename.trim()) return filename.trim().slice(0, 120);
  const m = (mime ?? "").split(";")[0].trim().toLowerCase();
  if (clase === "pdf") return "documento-whatsapp.pdf";
  if (m === "image/png") return "foto-whatsapp.png";
  if (m === "image/webp") return "foto-whatsapp.webp";
  return "foto-whatsapp.jpg";
}
