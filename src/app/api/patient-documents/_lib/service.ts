// Nota de evolución como DOCUMENTO (texto del doctor → firma).
//
// La plantilla es OPCIONAL: una nota se escribe en blanco y se firma sin tocar
// ninguna (`templateId = null`, el mismo caso que una plantilla borrada). La
// plantilla solo ahorra teclear; nunca es un peaje. El consentimiento es otra
// cosa: allí la plantilla sigue siendo obligatoria y no pasa por este archivo.
//
// Es un camino NUEVO al lado de la nota de evolución de siempre (el formulario
// dental sobre `medical_records`). Aquello no se toca desde aquí.
//
// Toda la lógica vive en este archivo y no en los route handlers para poder
// probarla sin base: `db` es cualquier cosa con la forma de los cinco modelos
// de Prisma que se usan. Mismo patrón que `@/lib/document-templates/service`.
//
// Cuatro leyes:
//  · SOLO `kind = NOTA_EVOLUCION`. El consentimiento comparte tabla pero es de
//    otra pantalla: aquí ni se lista, ni se abre, ni se firma.
//  · TODA consulta lleva `clinicId` (y `patientId` cuando hay paciente), y si
//    falta se corta ANTES de consultar: `clinicId: undefined` en Prisma no
//    filtra nada, devuelve las filas de todas las clínicas.
//  · El documento CONGELA sus datos al firmarse. `body` es el HTML final y
//    `encabezado` la foto de paciente/clínica/doctor en ese momento. Leer una
//    nota es devolver esas dos columnas tal cual: jamás se vuelve a consultar la
//    plantilla, el doctor ni la clínica para pintarla.
//  · Lo firmado no se reescribe: editar y firmar solo encuentran filas `DRAFT`.
//
// La visibilidad por paciente (`assertPatientVisible`) NO vive aquí: necesita el
// Prisma real y la hacen los route handlers ANTES de llamar a este servicio.
//
// EL DOCTOR NO ES LA SESIÓN (28-nov-2026, caso White Smile). La nota es del
// doctor que ATENDIÓ (lo resuelve src/lib/clinical/doctor-de-la-nota.ts); quien
// la escribe se guarda aparte en la foto como «capturó». Si quien escribe no es
// el doctor, la nota queda PENDIENTE de su firma (un borrador con doctor ≠
// capturó): solo el doctor la firma; él, quien la capturó y el administrador la
// pueden editar mientras siga pendiente. Sin columnas nuevas: «capturó» y «aclara
// a» viven en `encabezado` (JSON), así que no hace falta SQL.

import type { PrismaClient } from "@prisma/client";
import { formatConsentDate, consentTimeZone } from "@/lib/consent/dates";
import { interpolateDocumentHtml } from "@/lib/document-templates/interpolate";
import {
  informeVacio, isBlankHtml, problemaDeImagenes, MAX_BODY_LENGTH, MAX_INPUT_LENGTH, type InformeDeImagenes,
} from "@/lib/document-templates/sanitize";
import { IMAGEN_MAX_POR_DOCUMENTO } from "@/lib/documentos/limites-imagen";
import { getTemplate, listTemplates } from "@/lib/document-templates/service";
// Mismo helper de edad que las cartas de consentimiento: [EDAD_PACIENTE] no
// puede decir una cosa en la carta y otra en la nota.
import { calculateAge } from "@/lib/pediatrics/age";
// El aviso de lo que falta es el MISMO que el de la carta de consentimiento.
import { datosFaltantes, type DatoFaltante } from "@/lib/patient-documents/faltantes";
import { permisosSobreLaNota } from "@/lib/clinical/doctor-de-la-nota";

export const NOTA_KIND = "NOTA_EVOLUCION" as const;

export type NotaDb = Pick<
  PrismaClient,
  "patientDocument" | "documentTemplate" | "patient" | "clinic" | "user"
>;

/** Lo que puede faltar en la cabecera sin impedir la firma (común con el consentimiento). */
export type Faltante = DatoFaltante;

/**
 * La foto de la cabecera. Los datos que la clínica puede no tener (logo,
 * cédula) van como `null`, NUNCA como un texto de relleno: quien pinta la nota
 * omite la línea en vez de imprimir un dato inventado.
 */
export interface EncabezadoNota {
  pacienteNombre: string;
  /** Fecha larga ya formateada en la zona de la clínica ("19 de septiembre de 2026"). */
  fecha: string;
  clinicaNombre: string;
  logoUrl: string | null;
  doctorNombre: string;
  cedula: string | null;
  // Lo que sigue se añadió el 19-sep-2026. Una nota firmada ANTES no lo tiene en
  // su foto: se lee como `null` y no se pinta — jamás se rellena con el dato de hoy.
  clinicaDireccion: string | null;
  clinicaTelefono: string | null;
  doctorEspecialidad: string | null;
  doctorCedulaEspecialidad: string | null;
  /** `Patient.patientNumber`, el folio del expediente. Nunca el id interno. */
  pacienteNumero: string | null;
  pacienteCurp: string | null;
  /** `curpStatus = FOREIGN`: no tiene CURP que capturar, así que no «falta». */
  pacienteSinCurp: boolean;
  // 28-nov-2026: quien la ESCRIBIÓ, si no es el doctor de la nota. `null` (o
  // ausente: notas de antes, o las que arma el importador) = la escribió su doctor.
  capturoId?: string | null;
  capturoNombre?: string | null;
  /** Nota aclaratoria (adenda): el id de la nota firmada que aclara. */
  aclaraA?: string | null;
}

export interface NotaResumen {
  id: string;
  title: string;
  status: string;
  signedAt: Date | null;
  createdAt: Date;
  doctorId: string;
  /** Quién la firmó (o la está redactando), leído de la foto, no del usuario de hoy. */
  doctorNombre: string;
  /** La fecha de la foto, ya formateada en la zona de la clínica. */
  fecha: string;
  /** Quién la escribió, si no fue su doctor. */
  capturoId: string | null;
  capturoNombre: string | null;
  /** Borrador escrito por alguien que no es su doctor: espera la firma del doctor. */
  pendiente: boolean;
  /** Nota aclaratoria de otra (su id). */
  aclaraA: string | null;
}

export interface NotaCompleta extends NotaResumen {
  body: string;
  encabezado: EncabezadoNota;
  faltantes: Faltante[];
}

export type NotaErrorCode =
  | "PATIENT_NOT_FOUND"
  | "DOCTOR_NOT_FOUND"
  | "TEMPLATE_NOT_FOUND"
  | "BODY_REQUIRED"
  | "BODY_TOO_LONG"
  | "NOT_FOUND"
  | "NOT_AUTHOR"
  | "ALREADY_SIGNED"
  | "IMAGEN_AJENA"
  | "DEMASIADAS_IMAGENES"
  | "DOCTOR_REQUIRED"
  | "DOCTOR_INVALIDO"
  | "NOT_SIGNED"
  | "SOLO_DUENO";

const MENSAJES: Record<NotaErrorCode, { status: number; error: string }> = {
  PATIENT_NOT_FOUND: { status: 404, error: "Paciente no encontrado" },
  DOCTOR_NOT_FOUND: { status: 403, error: "Tu usuario no está activo en esta clínica" },
  TEMPLATE_NOT_FOUND: { status: 404, error: "La plantilla no existe o no es de nota de evolución" },
  BODY_REQUIRED: { status: 400, error: "La nota está vacía" },
  BODY_TOO_LONG: { status: 400, error: "La nota es demasiado larga" },
  NOT_FOUND: { status: 404, error: "Nota no encontrada" },
  NOT_AUTHOR: { status: 403, error: "Solo el doctor de la nota puede firmarla; editarla, él o quien la capturó" },
  ALREADY_SIGNED: { status: 409, error: "La nota ya está firmada y no se puede modificar" },
  IMAGEN_AJENA: { status: 400, error: "La nota trae una imagen de otra clínica. Quítala y vuelve a guardar" },
  DEMASIADAS_IMAGENES: { status: 400, error: `Una nota admite hasta ${IMAGEN_MAX_POR_DOCUMENTO} imágenes` },
  DOCTOR_REQUIRED: { status: 400, error: "Elige el doctor que atendió al paciente" },
  DOCTOR_INVALIDO: { status: 400, error: "Ese doctor no es válido en esta clínica" },
  NOT_SIGNED: { status: 409, error: "Solo se puede aclarar una nota firmada" },
  SOLO_DUENO: { status: 403, error: "Solo el dueño de la clínica puede cambiar el doctor de una nota" },
};

export type NotaFallo = { ok: false; code: NotaErrorCode; status: number; error: string };
export type NotaResult<T> = { ok: true; value: T } | NotaFallo;

const falla = (code: NotaErrorCode): NotaFallo => ({ ok: false, code, ...MENSAJES[code] });
const bien = <T,>(value: T): NotaResult<T> => ({ ok: true, value });

function exigir(nombre: string, valor: string): void {
  if (typeof valor !== "string" || valor.length === 0) {
    throw new Error(`patient-documents: ${nombre} ausente — se corta antes de consultar`);
  }
}

/* ─── cabecera ─────────────────────────────────────────────────────────── */

export function faltantesDe(e: EncabezadoNota): Faltante[] {
  return datosFaltantes({
    clinicAddress: e.clinicaDireccion,
    clinicLogoUrl: e.logoUrl,
    doctorLicense: e.cedula,
    doctorSpecialty: e.doctorEspecialidad,
    patientCurp: e.pacienteCurp,
    patientCurpStatus: e.pacienteSinCurp ? "FOREIGN" : null,
  });
}

/** Lee la foto guardada. Tolera un JSON viejo o incompleto sin inventar datos. */
export function leerEncabezado(json: unknown): EncabezadoNota {
  const o = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
  const texto = (v: unknown): string => (typeof v === "string" ? v : "");
  const opcional = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
  return {
    pacienteNombre: texto(o.pacienteNombre),
    fecha: texto(o.fecha),
    clinicaNombre: texto(o.clinicaNombre),
    logoUrl: opcional(o.logoUrl),
    doctorNombre: texto(o.doctorNombre),
    cedula: opcional(o.cedula),
    clinicaDireccion: opcional(o.clinicaDireccion),
    clinicaTelefono: opcional(o.clinicaTelefono),
    doctorEspecialidad: opcional(o.doctorEspecialidad),
    doctorCedulaEspecialidad: opcional(o.doctorCedulaEspecialidad),
    pacienteNumero: opcional(o.pacienteNumero),
    pacienteCurp: opcional(o.pacienteCurp),
    pacienteSinCurp: o.pacienteSinCurp === true,
    // Claves del 28-nov-2026: solo si la nota las trae (la nota de su propio doctor no las lleva).
    ...(opcional(o.capturoId) ? { capturoId: opcional(o.capturoId), capturoNombre: opcional(o.capturoNombre) } : {}),
    ...(opcional(o.aclaraA) ? { aclaraA: opcional(o.aclaraA) } : {}),
  };
}

/** La cabecera de una hoja que aún no tiene doctor: todo vacío (se elige en la nota). */
const SIN_DOCTOR = {
  firstName: "", lastName: "", cedulaProfesional: null, especialidad: null, cedulaEspecialidad: null,
} as const;

interface Contexto {
  encabezado: EncabezadoNota;
  timezone: string;
  patientNumber: string | null;
  /** Años cumplidos; `null` sin fecha de nacimiento. Alimenta [EDAD_PACIENTE]. */
  patientAge: number | null;
  /** Ciudad de la clínica. Alimenta [LUGAR]. */
  clinicCity: string | null;
}

/**
 * Los datos de HOY de paciente, clínica y doctor. Se llama al previsualizar,
 * al crear y al firmar — nunca al leer.
 *
 * `ahora` lo pasa quien llama y se formatea SIEMPRE con la zona de la clínica:
 * el servidor corre en UTC y una nota firmada de noche en México no puede
 * fechar el día siguiente.
 */
/** Quien escribe la nota (la sesión), para «Capturó: …». */
export interface Capturo {
  id: string;
  nombre: string;
}

async function cargarContexto(
  db: NotaDb,
  clinicId: string,
  patientId: string,
  /** `null` SOLO para la vista previa de una nota sin doctor todavía (hay que elegirlo). */
  doctorId: string | null,
  ahora: Date,
  capturo: Capturo | null = null,
  aclaraA: string | null = null,
): Promise<NotaResult<Contexto>> {
  exigir("clinicId", clinicId);
  exigir("patientId", patientId);
  if (doctorId !== null) exigir("doctorId", doctorId);

  const [patient, clinic, doctor] = await Promise.all([
    // La visibilidad por paciente ya la comprobó el route handler
    // (assertPatientVisible) antes de llegar aquí.
    db.patient.findFirst({
      where: { id: patientId, clinicId },
      select: { firstName: true, lastName: true, patientNumber: true, dob: true, curp: true, curpStatus: true },
    }),
    db.clinic.findUnique({
      where: { id: clinicId },
      select: { name: true, logoUrl: true, timezone: true, city: true, address: true, state: true, phone: true },
    }),
    doctorId === null
      ? Promise.resolve(SIN_DOCTOR)
      : db.user.findFirst({
          where: { id: doctorId, clinicId, isActive: true },
          select: {
            firstName: true, lastName: true, cedulaProfesional: true,
            // `especialidad` es la de Equipo; `specialty` es el módulo del panel y no va aquí.
            especialidad: true, cedulaEspecialidad: true,
          },
        }),
  ]);
  if (!patient || !clinic) return falla("PATIENT_NOT_FOUND");
  if (!doctor) return falla("DOCTOR_NOT_FOUND");

  const timezone = consentTimeZone(clinic.timezone);
  const limpio = (v: string | null | undefined): string | null => (v ?? "").trim() || null;
  // Calle + ciudad + estado, solo con lo que haya. Sin calle NO hay dirección:
  // «Mérida, Yucatán» a secas no le dice a nadie dónde queda la clínica.
  const direccion = limpio(clinic.address)
    ? [clinic.address, clinic.city, clinic.state].map(limpio).filter(Boolean).join(", ")
    : null;
  return bien({
    timezone,
    patientNumber: patient.patientNumber ?? null,
    patientAge: patient.dob ? calculateAge(patient.dob, ahora).years : null,
    clinicCity: (clinic.city ?? "").trim() || null,
    encabezado: {
      pacienteNombre: `${patient.firstName ?? ""} ${patient.lastName ?? ""}`.trim(),
      fecha: formatConsentDate(ahora, timezone),
      clinicaNombre: clinic.name ?? "",
      logoUrl: (clinic.logoUrl ?? "").trim() || null,
      doctorNombre: `${doctor.firstName ?? ""} ${doctor.lastName ?? ""}`.trim(),
      cedula: (doctor.cedulaProfesional ?? "").trim() || null,
      clinicaDireccion: direccion,
      clinicaTelefono: limpio(clinic.phone),
      doctorEspecialidad: limpio(doctor.especialidad),
      doctorCedulaEspecialidad: limpio(doctor.cedulaEspecialidad),
      pacienteNumero: limpio(patient.patientNumber),
      pacienteCurp: limpio(patient.curp)?.toUpperCase() ?? null,
      pacienteSinCurp: patient.curpStatus === "FOREIGN",
      // Solo si NO es el doctor: la nota que escribe su doctor no lleva «Capturó», y su
      // encabezado queda IDÉNTICO al de antes de este cambio (sin claves nuevas).
      ...(doctorId && capturo && capturo.id !== doctorId
        ? { capturoId: capturo.id, capturoNombre: capturo.nombre.trim() || null }
        : {}),
      ...(aclaraA ? { aclaraA } : {}),
    },
  });
}

/**
 * Rellena los marcadores con los mismos datos de la cabecera. Sanea siempre, con
 * la clínica de la SESIÓN: una imagen de otra clínica no llega a guardarse, y con
 * `informe` quien guarda sabe que tiene que rechazar.
 */
function rellenar(html: string, c: Contexto, clinicId: string, informe?: InformeDeImagenes): string {
  return interpolateDocumentHtml(html, {
    clinicName: c.encabezado.clinicaNombre,
    patientName: c.encabezado.pacienteNombre,
    patientNumber: c.patientNumber,
    patientAge: c.patientAge,
    clinicCity: c.clinicCity,
    doctorName: c.encabezado.doctorNombre,
    doctorLicense: c.encabezado.cedula,
    date: c.encabezado.fecha,
    timezone: c.timezone,
  }, { clinicId, informe });
}

/**
 * El saneado CORTA en silencio lo que pase de MAX_INPUT_LENGTH. Una nota pegada
 * desde Word (con sus `<span style>`) podía pasar de ahí, salir corta tras
 * sanear y firmarse TRUNCADA. Se rechaza antes, mirando la entrada cruda.
 */
function entradaDemasiadoLarga(crudo: unknown): NotaFallo | null {
  return typeof crudo === "string" && crudo.length > MAX_INPUT_LENGTH ? falla("BODY_TOO_LONG") : null;
}

/* ─── título ───────────────────────────────────────────────────────────── */

export const MAX_TITLE_LENGTH = 120;

/**
 * El título de una nota que el doctor no tituló. Lleva su fecha porque la lista
 * se lee por el título: veinte «Nota de evolución» iguales no dicen nada.
 */
export function tituloPorDefecto(fecha: string): string {
  return fecha ? `Nota de evolución · ${fecha}` : "Nota de evolución";
}

/** Texto plano de una línea. Lo que no sea texto, o quede vacío, es «sin título». */
export function limpiarTitulo(crudo: unknown): string {
  if (typeof crudo !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return crudo.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_LENGTH).trim();
}

function validarCuerpo(body: string): NotaFallo | null {
  if (isBlankHtml(body)) return falla("BODY_REQUIRED");
  if (body.length > MAX_BODY_LENGTH) return falla("BODY_TOO_LONG");
  return null;
}

/* ─── plantillas de «Nueva nota» ───────────────────────────────────────── */

/** SOLO las de nota de evolución, activas y de ESTA clínica. Sin el cuerpo. */
export async function listNotaTemplates(
  db: NotaDb,
  clinicId: string,
): Promise<{ id: string; name: string }[]> {
  const todas = await listTemplates(db, clinicId, { kind: NOTA_KIND });
  // `listTemplates` ya filtra; se vuelve a mirar el tipo por si algún día deja
  // de hacerlo: aquí un consentimiento colado es una nota firmada con su texto.
  return todas.filter((t) => t.kind === NOTA_KIND).map((t) => ({ id: t.id, name: t.name }));
}

async function plantillaDeNota(db: NotaDb, clinicId: string, templateId: string) {
  const t = await getTemplate(db, clinicId, templateId);
  if (!t || t.kind !== NOTA_KIND || !t.isActive) return null;
  return t;
}

/* ─── leer ─────────────────────────────────────────────────────────────── */

const SELECT_RESUMEN = {
  id: true,
  title: true,
  status: true,
  signedAt: true,
  createdAt: true,
  doctorId: true,
  encabezado: true,
} as const;

function aResumen(f: {
  id: string; title: string; status: string; signedAt: Date | null;
  createdAt: Date; doctorId: string; encabezado: unknown;
}): NotaResumen {
  const foto = leerEncabezado(f.encabezado);
  return {
    id: f.id,
    title: f.title,
    status: f.status,
    signedAt: f.signedAt,
    createdAt: f.createdAt,
    doctorId: f.doctorId,
    doctorNombre: foto.doctorNombre,
    fecha: foto.fecha,
    capturoId: foto.capturoId ?? null,
    capturoNombre: foto.capturoNombre ?? null,
    pendiente: f.status === "DRAFT" && Boolean(foto.capturoId) && foto.capturoId !== f.doctorId,
    aclaraA: foto.aclaraA ?? null,
  };
}

function aCompleta(f: Parameters<typeof aResumen>[0] & { body: string }): NotaCompleta {
  const encabezado = leerEncabezado(f.encabezado);
  return { ...aResumen(f), body: f.body, encabezado, faltantes: faltantesDe(encabezado) };
}

/** Tope de la lista: las más nuevas. Sin él un paciente crónico se trae cientos de filas. */
export const MAX_NOTAS_LISTA = 200;

/** De la más nueva a la más vieja. */
export async function listNotas(db: NotaDb, clinicId: string, patientId: string): Promise<NotaResumen[]> {
  exigir("clinicId", clinicId);
  exigir("patientId", patientId);
  const filas = await db.patientDocument.findMany({
    where: { clinicId, patientId, kind: NOTA_KIND },
    orderBy: { createdAt: "desc" },
    take: MAX_NOTAS_LISTA,
    select: SELECT_RESUMEN,
  });
  return filas.map(aResumen);
}

/** La nota tal y como se guardó. No consulta nada más que su propia fila. */
export async function getNota(db: NotaDb, clinicId: string, id: string): Promise<NotaCompleta | null> {
  exigir("clinicId", clinicId);
  if (typeof id !== "string" || id.length === 0) return null;
  const f = await db.patientDocument.findFirst({
    where: { id, clinicId, kind: NOTA_KIND },
    select: { ...SELECT_RESUMEN, body: true },
  });
  return f ? aCompleta(f) : null;
}

/**
 * Un borrador PROPIO abierto para seguir escribiéndolo: el mismo texto, pero con
 * la cabecera y el aviso de HOY, que son los que se van a congelar al firmar.
 * Sin esto el editor enseñaba la foto del día en que se creó el borrador («no
 * tienes cédula», fecha de ayer) y el doctor firmaba otra cosa. No guarda nada.
 * Si no es un borrador de quien pregunta, devuelve la nota tal cual se guardó.
 */
export async function getNotaParaEditar(
  db: NotaDb, clinicId: string, id: string, sesion: Sesion, ahora: Date,
): Promise<NotaCompleta | null> {
  const nota = await getNota(db, clinicId, id);
  if (!nota || nota.status !== "DRAFT") return nota;
  const quien = laSesion(sesion);
  if (!permisosSobreLaNota({ ...quien, doctorId: nota.doctorId, capturoId: nota.capturoId }).editar) return nota;
  const fila = await db.patientDocument.findFirst({
    where: { id, clinicId, kind: NOTA_KIND },
    select: { patientId: true },
  });
  if (!fila) return nota;
  // La cabecera es la del DOCTOR de la nota (no la de quien la abre) y conserva quién la capturó.
  const c = await cargarContexto(db, clinicId, fila.patientId, nota.doctorId, ahora, capturoDe(nota.encabezado, nota.doctorId));
  if (c.ok === false) return nota;
  // El título por defecto lleva la fecha: se enseña ya con la de hoy, que es con
  // la que se va a firmar (misma regla que `guardarBorrador`).
  const title = nota.title === tituloPorDefecto(nota.encabezado.fecha)
    ? tituloPorDefecto(c.value.encabezado.fecha) : nota.title;
  return { ...nota, title, fecha: c.value.encabezado.fecha, doctorNombre: c.value.encabezado.doctorNombre,
    encabezado: c.value.encabezado, faltantes: faltantesDe(c.value.encabezado) };
}

/** Quien abre o toca una nota: su id y su rol (el rol decide editar/reasignar, nunca firmar). */
export type Sesion = string | { userId: string; rol: string };

function laSesion(sesion: Sesion): { sesionUserId: string; sesionRol: string } {
  return typeof sesion === "string" ? { sesionUserId: sesion, sesionRol: "" } : { sesionUserId: sesion.userId, sesionRol: sesion.rol };
}

/** El «capturó» guardado en la foto, para conservarlo al renovarla. */
function capturoDe(encabezado: unknown, doctorId: string): Capturo | null {
  const e = leerEncabezado(encabezado);
  return e.capturoId && e.capturoId !== doctorId ? { id: e.capturoId, nombre: e.capturoNombre ?? "" } : null;
}

/* ─── previsualizar, crear, editar, firmar ─────────────────────────────── */

export interface PreviewNota {
  /** `null` = hoja en blanco: no salió de ninguna plantilla. */
  templateId: string | null;
  /** El nombre de la plantilla; vacío en la hoja en blanco (lo pone el doctor o el servidor). */
  title: string;
  /** El título que llevará la nota si el doctor no escribe uno. */
  tituloPorDefecto: string;
  body: string;
  encabezado: EncabezadoNota;
  faltantes: Faltante[];
}

/**
 * La hoja con la que arranca el editor. Sin `templateId` es la hoja EN BLANCO
 * (solo la cabecera de hoy): no consulta ninguna plantilla, así que una clínica
 * sin plantillas escribe igual. Con él, la plantilla ya rellenada. No guarda nada.
 */
export async function previewNota(
  db: NotaDb,
  clinicId: string,
  input: { patientId: string; doctorId: string | null; templateId?: string | null; capturo?: Capturo | null },
  ahora: Date,
): Promise<NotaResult<PreviewNota>> {
  const c = await cargarContexto(db, clinicId, input.patientId, input.doctorId, ahora, input.capturo ?? null);
  if (c.ok === false) return c;
  const porDefecto = tituloPorDefecto(c.value.encabezado.fecha);
  if (!input.templateId) {
    return bien({
      templateId: null,
      title: "",
      tituloPorDefecto: porDefecto,
      body: "",
      encabezado: c.value.encabezado,
      faltantes: faltantesDe(c.value.encabezado),
    });
  }
  const plantilla = await plantillaDeNota(db, clinicId, input.templateId);
  if (!plantilla) return falla("TEMPLATE_NOT_FOUND");
  return bien({
    templateId: plantilla.id,
    title: plantilla.name,
    tituloPorDefecto: porDefecto,
    body: rellenar(plantilla.body, c.value, clinicId),
    encabezado: c.value.encabezado,
    faltantes: faltantesDe(c.value.encabezado),
  });
}

export interface CreateNotaInput {
  patientId: string;
  /** El doctor que ATENDIÓ (ya resuelto y validado). `null` = no hay: hay que elegirlo. */
  doctorId: string | null;
  /** Quien la escribe (la sesión). Ausente = su doctor (como antes de este cambio). */
  capturo?: Capturo | null;
  /** Opcional. Sin plantilla es una nota libre y `body` es obligatorio. */
  templateId?: string | null;
  /** El texto del doctor. Sin él se usa el de la plantilla (si hay). */
  body?: unknown;
  /** El título que escribió el doctor. Vacío = el de la plantilla o el de por defecto. */
  title?: unknown;
  /** `true` = crear y firmar en un solo paso (solo si quien escribe ES el doctor). */
  sign?: boolean;
}

/** ¿Lo que pidió «firmar» se firmó, o quedó pendiente del doctor? */
export function quedaPendiente(doctorId: string, capturo: Capturo | null | undefined): boolean {
  return Boolean(capturo) && capturo!.id !== doctorId;
}

export async function createNota(
  db: NotaDb,
  clinicId: string,
  input: CreateNotaInput,
  ahora: Date,
): Promise<NotaResult<NotaCompleta>> {
  if (!input.doctorId) return falla("DOCTOR_REQUIRED");
  const doctorId = input.doctorId;
  const c = await cargarContexto(db, clinicId, input.patientId, doctorId, ahora, input.capturo ?? null);
  if (c.ok === false) return c;
  // Una plantilla NOMBRADA tiene que existir y ser de nota; lo que no hace falta
  // es nombrarla. `undefined` jamás llega a un `where`: sin id no se consulta.
  const plantilla = input.templateId ? await plantillaDeNota(db, clinicId, input.templateId) : null;
  if (input.templateId && !plantilla) return falla("TEMPLATE_NOT_FOUND");

  const largo = entradaDemasiadoLarga(input.body);
  if (largo) return largo;
  const origen = typeof input.body === "string" ? input.body : plantilla?.body ?? "";
  // Libre o de plantilla, el texto pasa por el MISMO saneado de lista blanca.
  const informe = informeVacio();
  const body = rellenar(origen, c.value, clinicId, informe);
  const imagenes = problemaDeImagenes(informe);
  if (imagenes) return falla(imagenes);
  const malo = validarCuerpo(body);
  if (malo) return malo;

  // Firma SOLO su doctor: si la escribe otra persona, «firmar» la deja pendiente de él.
  const firmar = input.sign === true && !quedaPendiente(doctorId, input.capturo);
  const fila = await db.patientDocument.create({
    data: {
      clinicId,
      patientId: input.patientId,
      doctorId,
      templateId: plantilla?.id ?? null,
      kind: NOTA_KIND,
      // Nunca vacío: la lista se lee por el título. El de la plantilla es una
      // COPIA: renombrarla no renombra la nota.
      title: limpiarTitulo(input.title) || plantilla?.name || tituloPorDefecto(c.value.encabezado.fecha),
      body,
      encabezado: { ...c.value.encabezado },
      status: firmar ? "SIGNED" : "DRAFT",
      signedAt: firmar ? ahora : null,
      modoFirma: firmar ? "DIGITAL" : null,
    },
    select: { ...SELECT_RESUMEN, body: true },
  });
  return bien(aCompleta(fila));
}

/**
 * Lo común de editar y firmar: la fila existe, es de esta clínica, es una nota
 * de evolución, sigue en borrador y quien la toca PUEDE (firmar: solo su doctor;
 * editar: su doctor o quien la capturó; reasignar: solo el dueño).
 */
async function borradorAccesible(
  db: NotaDb, clinicId: string, id: string, sesion: Sesion, para: "editar" | "firmar" | "reasignar",
) {
  exigir("clinicId", clinicId);
  const quien = laSesion(sesion);
  exigir("sesion", quien.sesionUserId);
  if (typeof id !== "string" || id.length === 0) return falla("NOT_FOUND");
  const f = await db.patientDocument.findFirst({
    where: { id, clinicId, kind: NOTA_KIND },
    select: { id: true, patientId: true, doctorId: true, status: true, body: true, title: true, encabezado: true },
  });
  if (!f) return falla("NOT_FOUND");
  if (f.status !== "DRAFT") return falla("ALREADY_SIGNED");
  const puede = permisosSobreLaNota({ ...quien, doctorId: f.doctorId, capturoId: leerEncabezado(f.encabezado).capturoId });
  if (!puede[para]) return falla("NOT_AUTHOR");
  return bien(f);
}

async function guardarBorrador(
  db: NotaDb,
  clinicId: string,
  id: string,
  sesion: Sesion,
  bodyNuevo: unknown,
  firmar: boolean,
  ahora: Date,
): Promise<NotaResult<NotaCompleta>> {
  const largo = entradaDemasiadoLarga(bodyNuevo);
  if (largo) return largo;
  const actual = await borradorAccesible(db, clinicId, id, sesion, firmar ? "firmar" : "editar");
  if (actual.ok === false) return actual;
  const doctorId = actual.value.doctorId;

  // La foto se RENUEVA mientras sea borrador y se congela al firmar: un
  // borrador de ayer firmado hoy lleva la fecha y la cédula de hoy. Es la del
  // DOCTOR de la nota y conserva quién la capturó.
  const c = await cargarContexto(
    db, clinicId, actual.value.patientId, doctorId, ahora, capturoDe(actual.value.encabezado, doctorId),
    leerEncabezado(actual.value.encabezado).aclaraA ?? null,
  );
  if (c.ok === false) return c;

  const informe = informeVacio();
  const body = rellenar(typeof bodyNuevo === "string" ? bodyNuevo : actual.value.body, c.value, clinicId, informe);
  const imagenes = problemaDeImagenes(informe);
  if (imagenes) return falla(imagenes);
  const malo = validarCuerpo(body);
  if (malo) return malo;

  // `status: "DRAFT"` en el WHERE, no solo en la lectura de arriba: si otra
  // pestaña la firmó entre medias, esta escritura no encuentra fila y lo
  // firmado se queda como estaba.
  // El título por defecto lleva la fecha de la foto: si la foto se renueva, él
  // también. Un título que escribió el doctor (o el de una plantilla) no se toca.
  const fechaVieja = leerEncabezado(actual.value.encabezado).fecha;
  const tituloNuevo =
    actual.value.title === tituloPorDefecto(fechaVieja) ? tituloPorDefecto(c.value.encabezado.fecha) : null;

  const r = await db.patientDocument.updateMany({
    where: { id, clinicId, kind: NOTA_KIND, doctorId, status: "DRAFT" },
    data: {
      body,
      encabezado: { ...c.value.encabezado },
      ...(tituloNuevo ? { title: tituloNuevo } : {}),
      ...(firmar ? { status: "SIGNED", signedAt: ahora, modoFirma: "DIGITAL" } : {}),
    },
  });
  if (r.count === 0) return falla("ALREADY_SIGNED");

  const nota = await getNota(db, clinicId, id);
  return nota ? bien(nota) : falla("NOT_FOUND");
}

export function updateNotaDraft(
  db: NotaDb, clinicId: string, id: string, sesion: Sesion, body: unknown, ahora: Date,
): Promise<NotaResult<NotaCompleta>> {
  return guardarBorrador(db, clinicId, id, sesion, body, false, ahora);
}

/** Firma un borrador (SOLO su doctor). `body` es opcional: lo último que había en el editor. */
export function signNota(
  db: NotaDb, clinicId: string, id: string, sesion: Sesion, body: unknown, ahora: Date,
): Promise<NotaResult<NotaCompleta>> {
  return guardarBorrador(db, clinicId, id, sesion, body, true, ahora);
}

/**
 * El dueño (SUPER_ADMIN) cambia el doctor de una nota PENDIENTE. Nunca de una
 * firmada. `nuevoDoctorId` ya viene validado (activo, de la clínica, atiende).
 */
export async function reasignarDoctorNota(
  db: NotaDb, clinicId: string, id: string, sesion: { userId: string; rol: string }, nuevoDoctorId: string, ahora: Date,
): Promise<NotaResult<NotaCompleta>> {
  if (sesion.rol !== "SUPER_ADMIN") return falla("SOLO_DUENO");
  exigir("nuevoDoctorId", nuevoDoctorId);
  const actual = await borradorAccesible(db, clinicId, id, sesion, "reasignar");
  if (actual.ok === false) return actual;
  const foto = leerEncabezado(actual.value.encabezado);
  // Quien la capturó sigue siendo quien la capturó (si no hay, la escribió el doctor anterior).
  const capturo: Capturo = foto.capturoId
    ? { id: foto.capturoId, nombre: foto.capturoNombre ?? "" }
    : { id: actual.value.doctorId, nombre: foto.doctorNombre };
  const c = await cargarContexto(db, clinicId, actual.value.patientId, nuevoDoctorId, ahora, capturo, foto.aclaraA ?? null);
  if (c.ok === false) return c;
  const r = await db.patientDocument.updateMany({
    where: { id, clinicId, kind: NOTA_KIND, doctorId: actual.value.doctorId, status: "DRAFT" },
    data: { doctorId: nuevoDoctorId, encabezado: { ...c.value.encabezado } },
  });
  if (r.count === 0) return falla("ALREADY_SIGNED");
  const nota = await getNota(db, clinicId, id);
  return nota ? bien(nota) : falla("NOT_FOUND");
}

export const MAX_TITULO_ACLARACION = MAX_TITLE_LENGTH;

/**
 * NOTA ACLARATORIA (adenda) de una nota FIRMADA: una nota NUEVA que apunta a la
 * original (`encabezado.aclaraA`). La original no se toca. Es el camino para
 * corregir las notas viejas que quedaron a nombre equivocado (NOM-004 5.11: sin
 * enmendaduras).
 *
 * Quién la firma (rev1, m5): se firma AL INSTANTE, a nombre de quien la escribe,
 * solo si es el doctor de la nota original o `autor.puedeFirmarAlInstante` (en la agenda, o DOCTOR o SUPER_ADMIN
 * activo: lo calcula la ruta con `firmaAclaracionAlInstante`).
 * Si no (la administradora que no atiende), queda PENDIENTE de la firma del
 * doctor de la nota original, con quien la escribió como «capturó»: sale en su
 * bandeja y solo él la firma.
 */
export async function crearAclaracion(
  db: NotaDb,
  clinicId: string,
  originalId: string,
  autor: { userId: string; nombre?: string; puedeFirmarAlInstante?: boolean },
  bodyCrudo: unknown,
  ahora: Date,
): Promise<NotaResult<NotaCompleta>> {
  exigir("clinicId", clinicId);
  exigir("autor", autor.userId);
  const largo = entradaDemasiadoLarga(bodyCrudo);
  if (largo) return largo;
  if (typeof originalId !== "string" || !originalId) return falla("NOT_FOUND");
  const original = await db.patientDocument.findFirst({
    where: { id: originalId, clinicId, kind: NOTA_KIND },
    select: { id: true, patientId: true, status: true, title: true, doctorId: true },
  });
  if (!original) return falla("NOT_FOUND");
  if (original.status !== "SIGNED") return falla("NOT_SIGNED");
  const firmaAlInstante = autor.userId === original.doctorId || autor.puedeFirmarAlInstante === true;
  const doctorId = firmaAlInstante ? autor.userId : original.doctorId;
  const capturo: Capturo | null = firmaAlInstante ? null : { id: autor.userId, nombre: autor.nombre ?? "" };
  const c = await cargarContexto(db, clinicId, original.patientId, doctorId, ahora, capturo, original.id);
  if (c.ok === false) return c;
  const informe = informeVacio();
  const body = rellenar(typeof bodyCrudo === "string" ? bodyCrudo : "", c.value, clinicId, informe);
  const imagenes = problemaDeImagenes(informe);
  if (imagenes) return falla(imagenes);
  const malo = validarCuerpo(body);
  if (malo) return malo;
  const fila = await db.patientDocument.create({
    data: {
      clinicId,
      patientId: original.patientId,
      doctorId,
      templateId: null,
      kind: NOTA_KIND,
      title: limpiarTitulo(`Nota aclaratoria · ${original.title}`) || "Nota aclaratoria",
      body,
      encabezado: { ...c.value.encabezado },
      status: firmaAlInstante ? "SIGNED" : "DRAFT",
      signedAt: firmaAlInstante ? ahora : null,
      modoFirma: firmaAlInstante ? "DIGITAL" : null,
    },
    select: { ...SELECT_RESUMEN, body: true },
  });
  return bien(aCompleta(fila));
}

/* ─── bandeja «Pendientes de mi firma» ─────────────────────────────────── */

export interface PendienteNota {
  id: string;
  patientId: string;
  pacienteNombre: string;
  title: string;
  fecha: string;
  createdAt: Date;
  capturoNombre: string | null;
}

/** Tope de la bandeja: las más viejas primero (son las que más urgen). */
export const MAX_PENDIENTES = 200;

/**
 * Las notas de evolución que esperan la firma de ESTE doctor: borradores suyos
 * que escribió otra persona. Sus propios borradores no son «pendientes de su
 * firma» (los tiene a mano en la ficha). `visibilidad` = el AND de visibilidad
 * de pacientes del que pregunta (lo arma el route handler).
 */
export async function listPendientesNota(
  db: NotaDb, clinicId: string, doctorId: string, visibilidad: Record<string, unknown>[] = [],
): Promise<PendienteNota[]> {
  exigir("clinicId", clinicId);
  exigir("doctorId", doctorId);
  // El «capturó otra persona» va EN LA CONSULTA, no después del `take` (rev1, M5): con 200 borradores
  // propios más viejos, la ventana se llenaba y la bandeja quedaba ciega. `string_contains: ""` sobre la
  // ruta JSON = «la clave existe y es texto» (las notas que escribe su propio doctor no la llevan).
  const filas = await db.patientDocument.findMany({
    where: {
      clinicId, doctorId, kind: NOTA_KIND, status: "DRAFT",
      encabezado: { path: ["capturoId"], string_contains: "" },
      ...(visibilidad.length ? { AND: visibilidad } : {}),
    },
    orderBy: { createdAt: "asc" },
    take: MAX_PENDIENTES,
    select: { id: true, patientId: true, title: true, createdAt: true, encabezado: true },
  });
  return filas
    .map((f) => ({ f, foto: leerEncabezado(f.encabezado) }))
    .filter(({ foto }) => Boolean(foto.capturoId) && foto.capturoId !== doctorId)
    .map(({ f, foto }) => ({
      id: f.id,
      patientId: f.patientId,
      pacienteNombre: foto.pacienteNombre,
      title: f.title,
      fecha: foto.fecha,
      createdAt: f.createdAt,
      capturoNombre: foto.capturoNombre ?? null,
    }));
}
