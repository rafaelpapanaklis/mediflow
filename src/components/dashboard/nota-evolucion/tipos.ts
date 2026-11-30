// La forma de lo que devuelve /api/patient-documents, vista desde el cliente
// (las fechas llegan como cadena). El cliente no importa el servicio: ese
// archivo arrastra Prisma.

import type { DatoFaltante } from "@/lib/patient-documents/faltantes";
import type { EncabezadoDocumento } from "@/components/dashboard/documentos-paciente/tipos";

/** El aviso de lo que falta es el común de los documentos del paciente. */
export type Faltante = DatoFaltante;

/** La cabecera de la nota ES la de cualquier documento del paciente. */
export type EncabezadoNota = EncabezadoDocumento;

export interface NotaResumen {
  id: string;
  title: string;
  status: "DRAFT" | "SIGNED" | string;
  signedAt: string | null;
  createdAt: string;
  doctorId: string;
  doctorNombre: string;
  fecha: string;
  /** 28-nov-2026: quien la escribió, si no fue su doctor. */
  capturoId: string | null;
  capturoNombre: string | null;
  /** Borrador escrito por otra persona: espera la firma de su doctor. */
  pendiente: boolean;
  /** Nota aclaratoria de otra (su id). */
  aclaraA: string | null;
}

export interface NotaCompleta extends NotaResumen {
  body: string;
  encabezado: EncabezadoNota;
  faltantes: Faltante[];
}

export interface PreviewNota {
  /** `null` = hoja en blanco: no salió de ninguna plantilla. */
  templateId: string | null;
  /** El nombre de la plantilla; vacío en la hoja en blanco. */
  title: string;
  /** El título que llevará la nota si el doctor no escribe uno. */
  tituloPorDefecto: string;
  body: string;
  encabezado: EncabezadoNota;
  faltantes: Faltante[];
  /** El doctor que propone la hoja y de dónde salió (solo en la vista previa). */
  doctor?: DoctorSugerido;
}

export type FuenteDelDoctor = "elegido" | "cita" | "cita-de-hoy" | "quien-escribe" | "ninguno";

export interface DoctorSugerido {
  doctorId: string | null;
  fuente: FuenteDelDoctor;
  appointmentId: string | null;
}

/** GET /api/patient-documents/doctores */
export interface DoctoresDeLaNota {
  doctores: { id: string; nombre: string; tieneCedula: boolean }[];
  sugerido: DoctorSugerido;
  sesionUserId: string;
  sesionRol: string;
}

export interface PlantillaNota {
  id: string;
  name: string;
}
