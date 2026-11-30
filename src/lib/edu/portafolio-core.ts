/**
 * DaleControl INSTITUCIONAL — EL PORTAFOLIO DEL ESTUDIANTE · reglas.
 *
 * Módulo PURO (sin prisma, sin supabase, sin next): lo importan el servidor
 * que arma los datos, la pantalla que deja elegir y la plantilla que se
 * imprime. Las tres tienen que decidir lo mismo sobre las tres cosas que
 * aquí viven:
 *
 *   1. LA PRIVACIDAD. El portafolio SALE de la escuela: lo lee un sinodal,
 *      otra universidad, quien contrata. Por eso el paciente nunca lleva
 *      nombre (folio, sexo y edad) y las fotos de rostro —y las que nadie
 *      clasificó, que pueden serlo— no entran salvo que la dirección las
 *      incluya en esa exportación.
 *   2. QUÉ FOTOS VAN CON QUÉ CASO y cómo se emparejan antes/después.
 *   3. EL REPARTO EN HOJAS CARTA. La plantilla no deja que el navegador
 *      parta nada: cada hoja se decide aquí, con sus pesos, y por eso un
 *      caso o una foto nunca quedan a media hoja.
 *
 * 🔴 Las constantes de arriba son DECISIONES DE PRODUCTO (qué fotos salen,
 * cuántos casos, si hay renglones de firma). Están en un solo sitio para
 * que cambiarlas sea cambiar una línea.
 */
import {
  EDU_PHOTO_STAGE_LABELS,
  EDU_PHOTO_TYPE_LABELS,
  EDU_SEX_LABELS,
  type EduCaseStatus,
  type EduPhotoStage,
  type EduPhotoType,
  type EduSex,
} from "@/lib/edu/types";

// ═══════════════════════════════════════════════════════════════════════
// 1 · DECISIONES
// ═══════════════════════════════════════════════════════════════════════

/**
 * Los tipos de foto que entran SIEMPRE: la boca, no la persona.
 *
 * 🔴 «Otra» NO está: es el tipo con el que nace una foto si quien la sube no
 * elige ninguno, así que detrás puede haber una cara. Se trata como rostro
 * hasta que alguien la clasifique en la ficha del paciente.
 */
export const EDU_PORTAFOLIO_TIPOS_CLINICOS: readonly EduPhotoType[] = [
  "INTRAORAL_FRONTAL",
  "OCLUSAL_SUP",
  "OCLUSAL_INF",
  "INTRAORAL_DER",
  "INTRAORAL_IZQ",
];

/** Los tipos que enseñan la cara. «Sonrisa» cuenta: suele ser el rostro entero. */
export const EDU_PORTAFOLIO_TIPOS_ROSTRO: readonly EduPhotoType[] = [
  "FRONTAL",
  "SONRISA",
  "PERFIL_DER",
  "PERFIL_IZQ",
];

/** Los casos que se pueden presentar. Un traspasado lo terminó otro. */
export const EDU_PORTAFOLIO_ESTADOS_ELEGIBLES: readonly EduCaseStatus[] = [
  "COMPLETED",
  "IN_TREATMENT",
  "ON_HOLD",
  "ASSIGNED",
];

/** Tope de casos en UN documento (cada caso es al menos una hoja). */
export const EDU_PORTAFOLIO_MAX_CASOS = 40;
/** Cuántos casos terminados entran marcados la primera vez. */
export const EDU_PORTAFOLIO_DEFECTO_MAX = 12;
/** Pares antes/después por caso, y fotos de «durante»/«control». */
export const EDU_PORTAFOLIO_MAX_PARES = 3;
export const EDU_PORTAFOLIO_MAX_PROCESO = 4;
/** Tope de la consulta de fotos del portafolio entero. */
export const EDU_PORTAFOLIO_MAX_FOTOS = 600;
/** El comentario de un criterio se corta aquí; el general va entero. */
export const EDU_PORTAFOLIO_CRITERIO_COMENTARIO_MAX = 240;
/** Renglones para firma autógrafa al final del resumen. */
export const EDU_PORTAFOLIO_CON_FIRMAS = true;
/**
 * Lo que queda donde estaba el nombre o un apellido del paciente cuando el
 * servidor lo encuentra en un comentario del docente.
 */
export const EDU_PORTAFOLIO_TACHADO = "[paciente]";

export const EDU_PORTAFOLIO_TITULO = "Portafolio clínico";

/** La leyenda completa (portada y resumen) y la corta (pie de cada hoja). */
export const EDU_PORTAFOLIO_LEYENDA =
  "Documento de uso académico. Los pacientes aparecen sin nombre, identificados solo por su folio en la clínica de la escuela, y las imágenes clínicas se incluyen únicamente para evaluar el trabajo del estudiante. No debe reproducirse ni difundirse fuera de ese fin.";
export const EDU_PORTAFOLIO_LEYENDA_CORTA = "Uso académico · pacientes sin nombre";

// ═══════════════════════════════════════════════════════════════════════
// 2 · PRIVACIDAD
// ═══════════════════════════════════════════════════════════════════════

export type EduPortafolioFotoClase = "clinica" | "rostro" | "sin-clasificar";

export function eduPortafolioFotoClase(tipo: EduPhotoType | string): EduPortafolioFotoClase {
  if ((EDU_PORTAFOLIO_TIPOS_CLINICOS as readonly string[]).includes(tipo)) return "clinica";
  if ((EDU_PORTAFOLIO_TIPOS_ROSTRO as readonly string[]).includes(tipo)) return "rostro";
  // Todo lo demás —«Otra» y cualquier tipo que se añada mañana sin pasar
  // por aquí— se queda fuera por omisión. Fallar cerrado.
  return "sin-clasificar";
}

/**
 * ¿Esta foto entra al documento?
 *
 * `incluirRestringidas` solo puede venir encendido de una sesión de
 * dirección (lo decide el servidor: a los demás ni siquiera les viaja el
 * enlace de una foto restringida).
 */
export function eduPortafolioFotoEntra(
  tipo: EduPhotoType | string,
  incluirRestringidas: boolean,
): boolean {
  return eduPortafolioFotoClase(tipo) === "clinica" || incluirRestringidas === true;
}

/**
 * QUÉ FOTOS PUEDE VER ESTA SESIÓN EN UN PORTAFOLIO.
 *
 *   · `ver`: hace falta el permiso de fotos (`estudios.view`) Y un alcance
 *     clínico que no sea nulo. Caja no pasa por ninguno de los dos.
 *   · `restringidas`: rostro y sin clasificar. Solo con alcance «all» sobre
 *     los casos, que es dirección. Ni el estudiante con las suyas ni el
 *     docente con las de sus estudiantes.
 */
export function eduPortafolioAlcanceFotos(
  alcanceClinico: { kind: string } | null | undefined,
  puedeVerFotos: boolean,
): { ver: boolean; restringidas: boolean } {
  const kind = alcanceClinico?.kind;
  const ver = puedeVerFotos === true && (kind === "all" || kind === "supervised" || kind === "own");
  return { ver, restringidas: ver && kind === "all" };
}

/**
 * Los estados del estudiante que CIERRAN sus pacientes en todo el panel. Es
 * la misma lista que `EDU_STUDENT_FUERA` de visibility.ts (una prueba lo
 * vigila): el que ya no está en la escuela deja de alcanzar a sus pacientes.
 */
export const EDU_PORTAFOLIO_ESTADOS_FUERA = ["GRADUATED", "WITHDRAWN"] as const;

/**
 * 🔴 ws2-t1-c · EL EGRESADO CONSERVA LAS FOTOS DE SUS CASOS, SOLO AQUÍ.
 *
 * Decisión de Rafael (29-nov-2026), literal: «Sí conserva fotos y él arma
 * el portafolio, claro, y que eso es lo que va a descargar y tal vez
 * imprima o entregue digital». El portafolio es lo que el estudiante se
 * lleva de la escuela y lo necesita justo al egresar.
 *
 * Es una apertura ESTRECHA: visibility.ts NO cambia (el egresado sigue sin
 * fichas, casos, pestaña Fotos ni agenda). Solo la lectura de fotos del
 * portafolio, para el DUEÑO egresado que mira el suyo, añade a sus pacientes
 * por SUS casos presentables (ver `eduPortafolioPacientesDelEgresadoWhere`).
 * La BAJA no lo decidió Rafael: sigue cerrada.
 */
export const EDU_PORTAFOLIO_ESTADO_CONSERVA_FOTOS = "GRADUATED" as const;

/** Lo que queda cerrado y se DICE en pantalla: solo la baja. */
export type EduPortafolioFotosCerradas = "baja" | null;

/**
 * ¿Las fotos del portafolio están CERRADAS para esta cuenta (y no es que el
 * caso no tenga)? Solo le pasa a la BAJA que mira el suyo: su alcance ya no
 * le deja ver pacientes. El egresado ya no (ws2-t1-c). Sin permiso de fotos
 * la razón es otra (`sinPermisoDeFotos`).
 */
export function eduPortafolioFotosCerradas(
  alcanceClinico: { kind: string } | null | undefined,
  estadoEstudiante: string | null | undefined,
  puedeVerFotos: boolean,
): EduPortafolioFotosCerradas {
  if (puedeVerFotos !== true || alcanceClinico?.kind !== "own") return null;
  if (estadoEstudiante === "WITHDRAWN") return "baja";
  return null;
}

/**
 * ¿Es el egresado que mira SU portafolio, con permiso de fotos? Es lo que
 * enciende la línea «Como egresado conservas tu portafolio…». La apertura
 * de verdad la hace el `where` de abajo, en la base, no esta bandera.
 */
export function eduPortafolioEgresadoConservaFotos(
  alcanceClinico: { kind: string } | null | undefined,
  estadoEstudiante: string | null | undefined,
  puedeVerFotos: boolean,
): boolean {
  return (
    puedeVerFotos === true &&
    alcanceClinico?.kind === "own" &&
    estadoEstudiante === EDU_PORTAFOLIO_ESTADO_CONSERVA_FOTOS
  );
}

/**
 * EL ÚNICO SITIO POR DONDE SE ABRE (ws2-t1-c; decisión de Rafael, 29-nov):
 * los pacientes del EGRESADO que mira su propio portafolio, por los casos
 * que fueron SUYOS y son presentables. Se suma con un OR al `where` clínico
 * de siempre (`eduPatientScopeWhere`), que para él ya no devuelve nada.
 *
 * Cada condición cierra un lado, y todas van en la base:
 *   · el instituto de la sesión, en el paciente, en el caso y en el alumno;
 *   · el caso es uno de los del portafolio (`caseIds`, que salen de SU
 *     bitácora) y está en un estado presentable (nunca TRANSFERRED);
 *   · el alumno del caso es la ficha que se está mirando Y la cuenta de la
 *     sesión, Y está egresado. Una baja, un activo o la ficha de otro no
 *     entran por aquí (el activo ya entra por el `where` de siempre).
 *
 * No abre fotos de un caso ajeno: la consulta de fotos sigue pidiendo
 * `caseId` en los casos del portafolio o sin caso, y las sin caso siguen la
 * regla de «un único caso del paciente». Devuelve null si falta algo:
 * mejor no abrir que abrir con una clave vacía.
 */
export function eduPortafolioPacientesDelEgresadoWhere(input: {
  institutionId: string | null | undefined;
  alcanceClinico: { kind: string; studentUserId?: string } | null | undefined;
  studentId: string | null | undefined;
  caseIds: string[];
}): Record<string, unknown> | null {
  const { institutionId, alcanceClinico, studentId, caseIds } = input;
  if (alcanceClinico?.kind !== "own") return null;
  const userId = alcanceClinico.studentUserId;
  if (!institutionId || !userId || !studentId || caseIds.length === 0) return null;
  return {
    institutionId,
    cases: {
      some: {
        institutionId,
        id: { in: caseIds },
        studentId,
        status: { in: [...EDU_PORTAFOLIO_ESTADOS_ELEGIBLES] },
        student: {
          institutionId,
          id: studentId,
          userId,
          status: EDU_PORTAFOLIO_ESTADO_CONSERVA_FOTOS,
        },
      },
    },
  };
}

/**
 * De las fotos de un caso, cuáles VIAJAN al navegador y cuántas se quedan.
 * A quien no puede incluir restringidas no le llega ni su enlace.
 */
export function eduPortafolioFiltrarViaje<F extends { photoType: EduPhotoType | string }>(
  fotos: F[],
  restringidas: boolean,
): { viajan: F[]; retenidas: number } {
  const viajan = fotos.filter((f) => eduPortafolioFotoEntra(f.photoType, restringidas));
  return { viajan, retenidas: fotos.length - viajan.length };
}

/**
 * Cómo se nombra al paciente en el documento: NUNCA por su nombre.
 *
 * Folio + sexo + edad al abrir el caso. El folio le sirve a la escuela para
 * encontrar el expediente si un sinodal pregunta, y fuera de ella no dice
 * nada. Sexo «sin especificar» y edad desconocida se omiten, no se rellenan.
 */
export function eduPortafolioPaciente(p: {
  folio: string;
  sex?: EduSex | string | null;
  ageYears?: number | null;
}): string {
  const partes: string[] = [`Paciente ${String(p.folio ?? "").trim() || "sin folio"}`];
  if (p.sex === "FEMALE" || p.sex === "MALE" || p.sex === "OTHER") {
    partes.push(EDU_SEX_LABELS[p.sex as EduSex]);
  }
  if (typeof p.ageYears === "number" && Number.isFinite(p.ageYears) && p.ageYears >= 0) {
    partes.push(p.ageYears === 1 ? "1 año" : `${Math.floor(p.ageYears)} años`);
  }
  return partes.join(" · ");
}

/** Palabras de un nombre que no son nombre: «María de la Luz» no tacha «de» ni «la». */
const PARTICULAS_DE_NOMBRE = new Set([
  "de", "del", "la", "las", "los", "lo", "y", "e", "da", "das", "do", "dos",
  "van", "von", "der", "di", "san", "santa", "mc", "mac",
]);

function sinAcentos(t: string): string {
  return t.normalize("NFD").replace(/\p{M}+/gu, "").toLocaleLowerCase("es");
}

/**
 * EL REFUERZO DE LOS COMENTARIOS DEL DOCENTE: tacha el nombre y los
 * apellidos del paciente.
 *
 * Los comentarios son texto libre y salen de la escuela solo si quien arma
 * el documento los incluye. Aun así, el servidor busca cada palabra del
 * nombre del paciente de ESE caso —sin distinguir mayúsculas ni acentos y
 * solo como palabra entera— y la cambia por «[paciente]». No basta solo:
 * un apodo o un error de dedo pasan, y por eso la casilla avisa.
 */
export function eduPortafolioTacharPaciente(
  texto: string | null,
  nombres: (string | null | undefined)[],
): string | null {
  if (!texto) return texto ?? null;
  const tokens = new Set<string>();
  for (const n of nombres) {
    for (const p of sinAcentos(n ?? "").split(/[^\p{L}]+/u)) {
      if (p.length >= 2 && !PARTICULAS_DE_NOMBRE.has(p)) tokens.add(p);
    }
  }
  if (tokens.size === 0) return texto;
  const tachado = texto.replace(/[\p{L}\p{M}]+/gu, (w) =>
    tokens.has(sinAcentos(w)) ? EDU_PORTAFOLIO_TACHADO : w,
  );
  // «Juana Pérez» → «[paciente]», no «[paciente] [paciente]».
  return tachado.replace(/\[paciente\](?:\s+\[paciente\])+/g, EDU_PORTAFOLIO_TACHADO);
}

/**
 * La evaluación de un caso tal como viaja al navegador.
 *
 * 🔴 COMENTARIOS FUERA POR OMISIÓN. Sin `incluirComentarios` el general y
 * los de cada criterio van en `null`: no viajan ocultos, no viajan. La
 * calificación y los puntajes salen siempre. Con la casilla encendida
 * viajan con el nombre del paciente tachado.
 *
 * 🔴 PRIMERO SE TACHA Y DESPUÉS SE RECORTA el comentario de cada criterio:
 * al revés, un apellido a caballo del corte dejaba de ser palabra entera y
 * salía casi completo. Por eso los criterios llegan aquí sin recortar.
 */
export function eduPortafolioArmarEvaluacion(
  g: {
    puntaje: string;
    escalaMax: number;
    rubrica: string;
    docente: string;
    fecha: string;
    comentario: string | null;
    criterios: { nombre: string; peso: number; puntaje: string; comentario: string | null }[];
  },
  opciones: { incluirComentarios: boolean; nombresPaciente: (string | null | undefined)[] },
): EduPortafolioEvaluacion {
  const con = opciones.incluirComentarios === true;
  const limpio = (t: string | null) =>
    con ? eduPortafolioTacharPaciente(t, opciones.nombresPaciente) : null;
  return {
    puntaje: g.puntaje,
    escalaMax: g.escalaMax,
    rubrica: g.rubrica,
    docente: g.docente,
    fecha: g.fecha,
    comentario: limpio(g.comentario),
    criterios: g.criterios.map((c) => ({
      nombre: c.nombre,
      peso: c.peso,
      puntaje: c.puntaje,
      comentario: eduPortafolioRecortar(
        limpio(c.comentario),
        EDU_PORTAFOLIO_CRITERIO_COMENTARIO_MAX,
      ),
    })),
  };
}

// ═══════════════════════════════════════════════════════════════════════
// 3 · LO QUE VIAJA A LA PANTALLA
// ═══════════════════════════════════════════════════════════════════════

export interface EduPortafolioFoto {
  id: string;
  stage: EduPhotoStage;
  photoType: EduPhotoType;
  /** Clasificada en el servidor con `eduPortafolioFotoClase`. */
  clase: EduPortafolioFotoClase;
  capturedAt: string;
  capturedLabel: string;
  width: number | null;
  height: number | null;
  /** Enlace firmado. Caduca: ver `EduPortafolioData.urlsCaducanEn`. */
  url: string;
}

export interface EduPortafolioCriterio {
  nombre: string;
  peso: number;
  puntaje: string;
  comentario: string | null;
}

export interface EduPortafolioEvaluacion {
  puntaje: string;
  escalaMax: number;
  rubrica: string;
  docente: string;
  fecha: string;
  comentario: string | null;
  criterios: EduPortafolioCriterio[];
}

export interface EduPortafolioCaso {
  id: string;
  status: EduCaseStatus;
  statusLabel: string;
  terminado: boolean;
  /** «Paciente P-0100 · Mujer · 34 años». Sin nombre, siempre. */
  paciente: string;
  /** El folio solo, para el índice. */
  folio: string;
  procedimiento: string | null;
  categoria: string | null;
  especialidad: string;
  abierto: string;
  abiertoLabel: string;
  cerradoLabel: string | null;
  supervisor: string | null;
  evaluacion: EduPortafolioEvaluacion | null;
  /** Las fotos que ESTA sesión puede ver, ya sin las que no le viajan. */
  fotos: EduPortafolioFoto[];
  /** Fotos del caso que no viajaron por ser de rostro o sin clasificar. */
  fotosRetenidas: number;
}

export interface EduPortafolioRequisito {
  nombre: string;
  hechos: number;
  pedidos: number;
  cumplido: boolean;
  /**
   * Su semestre todavía no llega al que pide el requisito: el documento dice
   * «Desde N.º semestre» y no «Faltan N», igual que el Inicio y la bitácora.
   */
  desdeSemestre?: number | null;
}

export interface EduPortafolioData {
  studentId: string;
  estudiante: string;
  matricula: string;
  especialidad: string;
  generacion: string;
  semestre: number;
  escuela: string;
  escuelaLugar: string | null;
  logoUrl: string | null;
  fechaLabel: string;
  /** ISO. Pasada esta hora los enlaces de las fotos dejan de abrir. */
  urlsCaducanEn: string;

  casosTerminados: number;
  casosEnCurso: number;
  horasLabel: string;
  promedioLabel: string | null;
  promedioEscalaMax: number | null;

  requisitos: EduPortafolioRequisito[];
  casos: EduPortafolioCaso[];
  /** Casos del estudiante que no se pueden presentar (traspasados…). */
  casosFuera: number;

  /** Solo dirección: puede incluir rostro y sin clasificar al exportar. */
  puedeIncluirRestringidas: boolean;
  /** La sesión no trae permiso de fotos: el documento sale sin ellas. */
  sinPermisoDeFotos: boolean;
  /** Había más fotos que el tope de la consulta: las más recientes pueden faltar. */
  fotosTruncadas: boolean;
  /**
   * Fotos subidas sin caso que NO entran: el paciente tiene más de un caso
   * (de cualquier estudiante) o la foto es de otra fecha que el caso.
   */
  fotosSinCasoFuera: number;
  /**
   * El estudiante es baja y mira el suyo: las fotos existen pero esta
   * cuenta ya no las puede ver. El documento no dice «sin registro».
   */
  fotosCerradas: EduPortafolioFotosCerradas;
  /**
   * El egresado que mira el suyo (ws2-t1-c): conserva las fotos de sus
   * casos y la pantalla se lo dice en una línea neutra.
   */
  egresadoConservaFotos: boolean;
  esPropio: boolean;
  /** Los comentarios del docente vienen en este documento (casilla encendida). */
  comentariosIncluidos: boolean;
  /** Algún caso tiene comentarios del docente que se podrían incluir. */
  hayComentarios: boolean;
}

// ═══════════════════════════════════════════════════════════════════════
// 4 · FOTOS → CASOS → PARES
// ═══════════════════════════════════════════════════════════════════════

/**
 * Cuántos días ANTES de abrir el caso puede estar tomada una foto suelta
 * para contarse como suya: el «antes» se toma en la valoración, que suele
 * ser previa a la apertura del caso. Decisión de producto (ws2-t3).
 */
export const EDU_PORTAFOLIO_FOTO_MARGEN_ANTES_DIAS = 30;
/**
 * Holgura tras el cierre (o tras hoy, si el caso sigue abierto). La fecha de
 * una foto se captura a menudo SIN hora y queda a medianoche UTC, que en
 * México es la tarde anterior; y la foto del alta a veces se sube un rato
 * después de cerrar el caso. Un día cubre ambas cosas y nada más.
 */
export const EDU_PORTAFOLIO_FOTO_HOLGURA_CIERRE_MS = 24 * 60 * 60 * 1000;

const DIA_MS = 24 * 60 * 60 * 1000;

function instante(v: Date | string | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const t = (v instanceof Date ? v : new Date(v)).getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * Reparte las fotos entre los casos del estudiante.
 *
 * Una foto es de un caso si lo dice ella (`caseId`). Si no dice nada —se
 * subió «del paciente»— se le da al caso SOLO cuando no hay duda:
 *
 *   · el paciente tiene UN ÚNICO CASO EN TOTAL, de cualquier estudiante
 *     (`casosPorPaciente`, contado en la base, no solo entre los de este
 *     estudiante: si a ese paciente lo atienden dos, la foto suelta puede
 *     ser del otro), y
 *   · la foto cae entre la apertura del caso (menos el margen de la
 *     valoración) y su cierre (si sigue abierto, hoy).
 *
 * Las sueltas que no pasan no entran y se CUENTAN (`sinCasoFuera`), para
 * que la pantalla lo diga.
 *
 * 🔴 Una foto ligada a un caso que NO es de esta lista (el de otro
 * estudiante con el mismo paciente) no entra nunca.
 */
export function eduPortafolioRepartirFotos<
  F extends { caseId: string | null; patientId: string; capturedAt: Date | string },
>(
  casos: { id: string; patientId: string; abierto: Date | string; cerrado: Date | string | null }[],
  fotos: F[],
  opciones: { casosPorPaciente: Map<string, number>; now: Date },
): { porCaso: Map<string, F[]>; sinCasoFuera: number } {
  const porCaso = new Map<string, F[]>();
  const porPaciente = new Map<string, (typeof casos)[number][]>();
  for (const c of casos) {
    porCaso.set(c.id, []);
    const lista = porPaciente.get(c.patientId) ?? [];
    lista.push(c);
    porPaciente.set(c.patientId, lista);
  }
  const hoy = opciones.now.getTime();
  let sinCasoFuera = 0;
  for (const f of fotos) {
    if (f.caseId) {
      porCaso.get(f.caseId)?.push(f);
      continue;
    }
    const candidatos = porPaciente.get(f.patientId) ?? [];
    // Una suelta de un paciente sin caso en esta lista no es de este
    // portafolio: ni entra ni se cuenta.
    if (candidatos.length === 0) continue;
    const caso = candidatos.length === 1 ? candidatos[0] : null;
    const totales = opciones.casosPorPaciente.get(f.patientId) ?? 0;
    const foto = instante(f.capturedAt);
    const abre = caso ? instante(caso.abierto) : null;
    const cierra = caso ? (instante(caso.cerrado) ?? hoy) : null;
    const dentro =
      caso !== null &&
      totales === 1 &&
      foto !== null &&
      abre !== null &&
      cierra !== null &&
      foto >= abre - EDU_PORTAFOLIO_FOTO_MARGEN_ANTES_DIAS * DIA_MS &&
      foto <= cierra + EDU_PORTAFOLIO_FOTO_HOLGURA_CIERRE_MS;
    if (dentro) porCaso.get(caso.id)!.push(f);
    else sinCasoFuera += 1;
  }
  return { porCaso, sinCasoFuera };
}

export interface EduPortafolioPar<F> {
  antes: F | null;
  despues: F | null;
}

export interface EduPortafolioFotosDeCaso<F> {
  pares: EduPortafolioPar<F>[];
  proceso: F[];
  /** Fotos que entraban pero no cupieron en los topes de la hoja. */
  sobrantes: number;
}

function ordenTipo(tipo: string): number {
  const i = (EDU_PORTAFOLIO_TIPOS_CLINICOS as readonly string[]).indexOf(tipo);
  if (i >= 0) return i;
  const j = (EDU_PORTAFOLIO_TIPOS_ROSTRO as readonly string[]).indexOf(tipo);
  return j >= 0 ? 100 + j : 200;
}

/**
 * Arma los pares «antes | después» de un caso.
 *
 *   1. Mismo ÁNGULO primero: la intraoral frontal de antes con la intraoral
 *      frontal de después (la más antigua contra la más reciente). Es la
 *      única comparación que de verdad compara.
 *   2. Lo que quede sin pareja de su ángulo se junta en orden: un antes con
 *      un después de otro ángulo. Cada foto lleva su rótulo, así que no
 *      engaña; y es mejor que dos renglones a medias.
 *   3. Lo que aún sobre va solo, con su hueco dicho.
 *
 * «Durante» y «control» no son pares: van en la tira de proceso.
 */
export function eduPortafolioPares<
  F extends { stage: EduPhotoStage | string; photoType: EduPhotoType | string; capturedAt: string },
>(
  fotos: F[],
  topes: { pares: number; proceso: number } = {
    pares: EDU_PORTAFOLIO_MAX_PARES,
    proceso: EDU_PORTAFOLIO_MAX_PROCESO,
  },
): EduPortafolioFotosDeCaso<F> {
  const porFecha = (a: F, b: F) => a.capturedAt.localeCompare(b.capturedAt);
  const antes = fotos.filter((f) => f.stage === "PRE").sort(porFecha);
  // El «después» que se enseña es el ÚLTIMO: el resultado final.
  const despues = fotos.filter((f) => f.stage === "POST").sort((a, b) => porFecha(b, a));
  const proceso = fotos.filter((f) => f.stage === "DURANTE" || f.stage === "CONTROL").sort(porFecha);

  const tipos = Array.from(new Set([...antes, ...despues].map((f) => String(f.photoType)))).sort(
    (a, b) => ordenTipo(a) - ordenTipo(b) || a.localeCompare(b),
  );

  const pares: EduPortafolioPar<F>[] = [];
  const sueltasAntes: F[] = [];
  const sueltasDespues: F[] = [];
  let repetidas = 0;
  for (const tipo of tipos) {
    const a = antes.filter((f) => f.photoType === tipo);
    const d = despues.filter((f) => f.photoType === tipo);
    if (a.length > 0 && d.length > 0) {
      pares.push({ antes: a[0], despues: d[0] });
      repetidas += a.length - 1 + (d.length - 1);
    } else if (a.length > 0) {
      sueltasAntes.push(a[0]);
      repetidas += a.length - 1;
    } else if (d.length > 0) {
      sueltasDespues.push(d[0]);
      repetidas += d.length - 1;
    }
  }
  while (sueltasAntes.length > 0 && sueltasDespues.length > 0) {
    pares.push({ antes: sueltasAntes.shift()!, despues: sueltasDespues.shift()! });
  }
  for (const a of sueltasAntes) pares.push({ antes: a, despues: null });
  for (const d of sueltasDespues) pares.push({ antes: null, despues: d });

  const topePares = Math.max(0, topes.pares);
  const topeProceso = Math.max(0, topes.proceso);
  const fuera = pares
    .slice(topePares)
    .reduce((n, p) => n + (p.antes ? 1 : 0) + (p.despues ? 1 : 0), 0);

  return {
    pares: pares.slice(0, topePares),
    proceso: proceso.slice(0, topeProceso),
    sobrantes: fuera + repetidas + Math.max(0, proceso.length - topeProceso),
  };
}

/** «Antes · Intraoral frontal · 12 mar 2026». */
export function eduPortafolioFotoRotulo(f: {
  stage: EduPhotoStage | string;
  photoType: EduPhotoType | string;
  capturedLabel: string;
}): string {
  const etapa = EDU_PHOTO_STAGE_LABELS[f.stage as EduPhotoStage] ?? "Foto";
  const tipo = EDU_PHOTO_TYPE_LABELS[f.photoType as EduPhotoType] ?? "";
  return [etapa, tipo === "Otra" ? "" : tipo, f.capturedLabel].filter(Boolean).join(" · ");
}

// ═══════════════════════════════════════════════════════════════════════
// 5 · LA SELECCIÓN (qué casos y en qué orden)
// ═══════════════════════════════════════════════════════════════════════

/**
 * La selección con la que se abre la pantalla la primera vez: los casos
 * TERMINADOS, del más reciente al más antiguo, hasta el tope. Los que están
 * en curso se pueden añadir, pero no entran solos.
 */
export function eduPortafolioSeleccionInicial(
  casos: { id: string; terminado: boolean }[],
  max: number = EDU_PORTAFOLIO_DEFECTO_MAX,
): string[] {
  return casos
    .filter((c) => c.terminado)
    .slice(0, Math.max(0, max))
    .map((c) => c.id);
}

/**
 * Lee una selección guardada (viene del navegador: puede ser cualquier
 * cosa). Se queda con los ids que SIGUEN siendo presentables, sin repetir,
 * en su orden y hasta el tope. `null` = no había nada que sirviera.
 */
export function eduPortafolioLeerSeleccion(
  crudo: unknown,
  elegibles: string[],
  max: number = EDU_PORTAFOLIO_MAX_CASOS,
): string[] | null {
  let valor: unknown = crudo;
  if (typeof valor === "string") {
    try {
      valor = JSON.parse(valor);
    } catch {
      return null;
    }
  }
  const lista =
    valor && typeof valor === "object" && Array.isArray((valor as { orden?: unknown }).orden)
      ? ((valor as { orden: unknown[] }).orden as unknown[])
      : null;
  if (!lista) return null;
  const validos = new Set(elegibles);
  const out: string[] = [];
  for (const id of lista) {
    if (typeof id !== "string" || !validos.has(id) || out.includes(id)) continue;
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

/** Sube o baja un caso un lugar. Fuera de rango, la lista vuelve igual. */
export function eduPortafolioMover(orden: string[], id: string, delta: -1 | 1): string[] {
  const i = orden.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= orden.length) return orden;
  const out = orden.slice();
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** Marca o desmarca. Lo nuevo entra al final; el tope no se rebasa. */
export function eduPortafolioAlternar(
  orden: string[],
  id: string,
  max: number = EDU_PORTAFOLIO_MAX_CASOS,
): string[] {
  if (orden.includes(id)) return orden.filter((x) => x !== id);
  if (orden.length >= max) return orden;
  return [...orden, id];
}

// ═══════════════════════════════════════════════════════════════════════
// 6 · EL RESUMEN
// ═══════════════════════════════════════════════════════════════════════

export interface EduPortafolioProcedimiento {
  nombre: string;
  terminados: number;
  enCurso: number;
}

/**
 * Casos por procedimiento, los más hechos primero. Cuenta TODOS, no solo los
 * elegidos, salvo los solo ASIGNADOS: un caso que no ha empezado no es un
 * procedimiento «realizado» ni «en curso» ante un sinodal.
 */
export function eduPortafolioProcedimientos(
  casos: { procedimiento: string | null; terminado: boolean; status?: string }[],
): EduPortafolioProcedimiento[] {
  const mapa = new Map<string, EduPortafolioProcedimiento>();
  for (const c of casos) {
    if (c.status === "ASSIGNED") continue;
    const nombre = c.procedimiento?.trim() || "Sin procedimiento registrado";
    const fila = mapa.get(nombre) ?? { nombre, terminados: 0, enCurso: 0 };
    if (c.terminado) fila.terminados += 1;
    else fila.enCurso += 1;
    mapa.set(nombre, fila);
  }
  return Array.from(mapa.values()).sort(
    (a, b) =>
      b.terminados - a.terminados || b.enCurso - a.enCurso || a.nombre.localeCompare(b.nombre, "es"),
  );
}

// ═══════════════════════════════════════════════════════════════════════
// 7 · EL REPARTO EN HOJAS
//
// La hoja es carta (816 × 1056 px a 96 ppp). Quitando márgenes, encabezado
// y pie quedan 878 px de alto para el cuerpo; se reparten 866 y los otros
// 12 son holgura. Cada pieza tiene un PESO en esos mismos píxeles, MEDIDO
// sobre la plantilla (herramientas del trabajo: muestra/medir.mjs) y
// redondeado hacia arriba: con eso se decide qué cabe sin preguntarle al
// navegador, y por eso el mismo documento sale igual en pantalla, en papel
// y en el PDF.
//
// ⚠️ Los pesos van de la mano con `funcion-portafolio.css`. Si cambias el
// alto de un renglón allá, vuelve a medir y cámbialo aquí.
// ═══════════════════════════════════════════════════════════════════════

export const EDU_PORTAFOLIO_HOJA = {
  /** Alto que se reparte en una hoja interior (el cuerpo mide 878). */
  util: 866,
  /** Título de bloque con su raya y su margen. */
  titulo: 41,
  cifras: 70,
  filaTabla: 29,
  cabezaTabla: 30,
  filaRequisito: 37,
  /** Un requisito de nombre largo ocupa dos líneas: esto suma la segunda. */
  requisitoLinea: 18,
  requisitoPorLinea: 50,
  firmas: 104,
  leyenda: 58,
  /** Separación entre bloques. */
  hueco: 26,

  /** Cabecera de un caso con el procedimiento en una línea, y lo que suma la segunda. */
  casoCabeza: 170,
  casoTituloLinea: 29,
  /** Caracteres del procedimiento que caben en una línea del título. */
  casoTituloPorLinea: 44,
  /** Cabecera corta de una hoja que solo lleva la evaluación. */
  casoCabezaCorta: 70,
  /** Rótulos «Antes | Después» encima de los pares. */
  fotosRotulos: 26,
  /** Lo MÍNIMO a lo que la hoja encoge un par (el `min-height` del CSS). */
  parMin: 134,
  parHueco: 8,
  /** Tira de «durante» y «control», con su rótulo y su margen. */
  fotosProceso: 184,
  /** Renglón «sin calificación» / «la evaluación está en la hoja siguiente». */
  sinEvaluacion: 30,

  /** Calificación, rúbrica y quién calificó. */
  evalCabeza: 52,
  /** Margen del comentario y de la tabla de criterios. */
  evalMargen: 10,
  filaCriterio: 29,
  lineaTexto: 19,
  lineaCriterio: 17,
  /** Caracteres por línea del comentario (ancho útil de la hoja). */
  porLinea: 96,
} as const;

function lineas(texto: string | null | undefined, porLinea: number = EDU_PORTAFOLIO_HOJA.porLinea): number {
  if (!texto) return 0;
  return String(texto)
    .split(/\r?\n/)
    .reduce((n, parrafo) => n + Math.max(1, Math.ceil(parrafo.length / porLinea)), 0);
}

export function eduPortafolioRecortar(texto: string | null, max: number): string | null {
  if (!texto) return null;
  const t = texto.trim();
  if (t.length <= max) return t || null;
  return `${t.slice(0, max).trimEnd()}…`;
}

function pesoCriterio(c: EduPortafolioCriterio): number {
  const H = EDU_PORTAFOLIO_HOJA;
  // La columna «Criterio» mide ~510 px: unos 76 caracteres del nombre y 82
  // de su comentario (letra más chica) por línea.
  const nombre = Math.max(1, Math.ceil(c.nombre.length / 76));
  return (
    H.filaCriterio +
    (nombre - 1) * H.lineaCriterio +
    lineas(c.comentario, 82) * H.lineaCriterio
  );
}

function pesoComentario(texto: string | null): number {
  const H = EDU_PORTAFOLIO_HOJA;
  return texto ? lineas(texto) * H.lineaTexto + H.evalMargen : 0;
}

/**
 * El alto que se le RESPETA a las fotos de un caso cuando comparten hoja con
 * la evaluación: con un par, 240; con dos, 185 cada uno; con tres, 160. Si
 * la evaluación no cabe dejándoles eso, se va a la hoja siguiente.
 */
export function eduPortafolioPesoFotos(pares: number, proceso: number): number {
  const H = EDU_PORTAFOLIO_HOJA;
  const porPar = pares <= 1 ? 240 : pares === 2 ? 185 : 160;
  return (
    (pares > 0 ? H.fotosRotulos + pares * (porPar + H.parHueco) : 0) +
    (proceso > 0 ? H.fotosProceso : 0)
  );
}

/** El alto al que la hoja puede encoger las fotos como mucho (su suelo en el CSS). */
export function eduPortafolioPesoFotosMin(pares: number, proceso: number): number {
  const H = EDU_PORTAFOLIO_HOJA;
  return (
    (pares > 0 ? H.fotosRotulos + pares * (H.parMin + H.parHueco) : 0) +
    (proceso > 0 ? H.fotosProceso : 0)
  );
}

/** Un requisito pesa un renglón, o dos si su nombre no cabe en uno. */
export function eduPortafolioPesoRequisito(r: { nombre: string }): number {
  const H = EDU_PORTAFOLIO_HOJA;
  return H.filaRequisito + (r.nombre.trim().length > H.requisitoPorLinea ? H.requisitoLinea : 0);
}

/** La cabecera de un caso pesa más si el procedimiento ocupa dos líneas. */
export function eduPortafolioPesoCabeza(procedimiento: string | null): number {
  const H = EDU_PORTAFOLIO_HOJA;
  const largo = (procedimiento ?? "").trim().length;
  return H.casoCabeza + (largo > H.casoTituloPorLinea ? H.casoTituloLinea : 0);
}

/** Lo que pesa la evaluación entera de un caso (calificación + comentario + criterios). */
export function eduPortafolioPesoEvaluacion(e: EduPortafolioEvaluacion | null): number {
  if (!e) return 0;
  const H = EDU_PORTAFOLIO_HOJA;
  return (
    H.evalCabeza +
    pesoComentario(e.comentario) +
    (e.criterios.length > 0
      ? H.evalMargen + H.cabezaTabla + e.criterios.reduce((n, c) => n + pesoCriterio(c), 0)
      : 0)
  );
}

export type EduPortafolioBloque =
  | { tipo: "cifras" }
  | { tipo: "procedimientos"; filas: EduPortafolioProcedimiento[]; continua: boolean }
  | { tipo: "requisitos"; filas: EduPortafolioRequisito[]; continua: boolean }
  | { tipo: "indice"; filas: EduPortafolioIndiceFila[]; continua: boolean }
  | { tipo: "firmas" }
  | { tipo: "leyenda" };

export interface EduPortafolioIndiceFila {
  numero: number;
  casoId: string;
  procedimiento: string;
  /** Solo el folio: sexo y edad van en la hoja del caso. */
  folio: string;
  periodo: string;
  calificacion: string | null;
}

export type EduPortafolioHoja =
  | { tipo: "portada" }
  | { tipo: "resumen"; bloques: EduPortafolioBloque[] }
  | {
      tipo: "caso";
      numero: number;
      caso: EduPortafolioCaso;
      /** La evaluación va en esta misma hoja (cabe junto a las fotos). */
      conEvaluacion: boolean;
      /** La tira de «durante» y «control» va en esta hoja. */
      conProceso: boolean;
    }
  | {
      tipo: "evaluacion";
      numero: number;
      caso: EduPortafolioCaso;
      /** Primera hoja de la evaluación: lleva calificación y comentario. */
      inicio: boolean;
      /** Trae la tira de «durante» y «control», que no cupo con los pares. */
      conProceso: boolean;
      criterios: EduPortafolioCriterio[];
    };

/** «12 mar 2026 – 3 jun 2026» o «Desde 12 mar 2026». */
export function eduPortafolioPeriodo(c: { abiertoLabel: string; cerradoLabel: string | null }): string {
  return c.cerradoLabel ? `${c.abiertoLabel} – ${c.cerradoLabel}` : `Desde ${c.abiertoLabel}`;
}

interface Armado {
  hojas: EduPortafolioBloque[][];
  actual: EduPortafolioBloque[];
  usado: number;
}

function cerrar(a: Armado): void {
  if (a.actual.length > 0) a.hojas.push(a.actual);
  a.actual = [];
  a.usado = 0;
}

function hueco(a: Armado): number {
  return a.actual.length > 0 ? EDU_PORTAFOLIO_HOJA.hueco : 0;
}

function caber(a: Armado, peso: number): boolean {
  return a.usado + hueco(a) + peso <= EDU_PORTAFOLIO_HOJA.util;
}

function poner(a: Armado, bloque: EduPortafolioBloque, peso: number): void {
  if (!caber(a, peso)) cerrar(a);
  a.usado += hueco(a) + peso;
  a.actual.push(bloque);
}

/**
 * Coloca una tabla, partiéndola entre hojas si hace falta.
 *
 * `cola` es lo que tiene que caber DESPUÉS de su último renglón, en la misma
 * hoja (las firmas y la leyenda). Sirve para que el cierre del documento
 * nunca quede solo en una hoja:
 *   · si la tabla entera con su cola cabe en una hoja limpia, empieza ahí;
 *   · si no, se reparte y sus dos últimos renglones acompañan a la cola.
 */
function ponerTabla<T>(
  a: Armado,
  filas: T[],
  pesoDe: (fila: T) => number,
  conCabeza: boolean,
  hacer: (tramo: T[], continua: boolean) => EduPortafolioBloque,
  cola: number = 0,
): void {
  const H = EDU_PORTAFOLIO_HOJA;
  const fijo = H.titulo + (conCabeza ? H.cabezaTabla : 0);
  const pesos = filas.map(pesoDe);
  const suma = (desde: number, cuantos: number) =>
    pesos.slice(desde, desde + cuantos).reduce((n, p) => n + p, 0);
  const entera = fijo + suma(0, filas.length);
  if (cola > 0 && !caber(a, entera + cola) && entera + cola <= H.util) cerrar(a);

  let i = 0;
  let continua = false;
  while (i < filas.length) {
    // Un título con menos de dos renglones debajo es una viuda: a la otra hoja.
    if (!caber(a, fijo + suma(i, 2))) cerrar(a);
    const libre = H.util - a.usado - hueco(a) - fijo;
    let n = 0;
    let usado = 0;
    while (i + n < filas.length && (n === 0 || usado + pesos[i + n] <= libre)) {
      usado += pesos[i + n];
      n += 1;
    }
    const esElUltimo = i + n === filas.length;
    if (esElUltimo && cola > 0 && !caber(a, fijo + usado + cola)) {
      if (n > 2) {
        n -= 2;
        usado = suma(i, n);
      } else if (a.actual.length > 0) {
        cerrar(a);
        continue;
      }
    }
    poner(a, hacer(filas.slice(i, i + n), continua), fijo + usado);
    i += n;
    continua = true;
    if (i < filas.length) cerrar(a);
  }
}

/**
 * EL DOCUMENTO, HOJA POR HOJA.
 *
 * Portada → resumen (cifras, procedimientos, requisitos, índice de los
 * casos presentados, firmas y leyenda; en las hojas que haga falta) → cada
 * caso elegido, en el orden elegido. Un caso es UNA hoja con sus fotos; si
 * su evaluación no cabe junto a ellas se va a la hoja siguiente en vez de
 * aplastarlas —y se lleva la tira de «durante» y «control», para que los
 * pares de antes y después se queden con la hoja entera—, y si es
 * larguísima se reparte por criterios.
 */
export function eduPortafolioHojas(
  data: Pick<EduPortafolioData, "requisitos" | "casos">,
  orden: string[],
  opciones: { incluirRestringidas?: boolean; conFirmas?: boolean } = {},
): EduPortafolioHoja[] {
  const H = EDU_PORTAFOLIO_HOJA;
  const incluir = opciones.incluirRestringidas === true;
  const conFirmas = opciones.conFirmas ?? EDU_PORTAFOLIO_CON_FIRMAS;
  const porId = new Map(data.casos.map((c) => [c.id, c]));
  const elegidos = orden
    .map((id) => porId.get(id))
    .filter((c): c is EduPortafolioCaso => Boolean(c))
    .slice(0, EDU_PORTAFOLIO_MAX_CASOS);

  const hojas: EduPortafolioHoja[] = [{ tipo: "portada" }];

  // ── El resumen ────────────────────────────────────────────────────────
  const procedimientos = eduPortafolioProcedimientos(data.casos);
  const indice: EduPortafolioIndiceFila[] = elegidos.map((c, i) => ({
    numero: i + 1,
    casoId: c.id,
    procedimiento: c.procedimiento ?? "Sin procedimiento registrado",
    folio: c.folio,
    periodo: eduPortafolioPeriodo(c),
    calificacion: c.evaluacion ? `${c.evaluacion.puntaje} / ${c.evaluacion.escalaMax}` : null,
  }));
  // El cierre (firmas + leyenda) cuelga de la ÚLTIMA tabla que haya.
  const cola = (conFirmas ? H.hueco + H.firmas : 0) + H.hueco + H.leyenda;
  const ultima = indice.length > 0 ? "indice" : data.requisitos.length > 0 ? "requisitos" : "procedimientos";

  const a: Armado = { hojas: [], actual: [], usado: 0 };
  poner(a, { tipo: "cifras" }, H.titulo + H.cifras);
  if (procedimientos.length > 0) {
    ponerTabla(
      a,
      procedimientos,
      () => H.filaTabla,
      true,
      (filas, continua) => ({ tipo: "procedimientos", filas, continua }),
      ultima === "procedimientos" ? cola : 0,
    );
  }
  if (data.requisitos.length > 0) {
    ponerTabla<EduPortafolioRequisito>(
      a,
      data.requisitos,
      eduPortafolioPesoRequisito,
      false,
      (filas, continua) => ({ tipo: "requisitos", filas, continua }),
      ultima === "requisitos" ? cola : 0,
    );
  }
  if (indice.length > 0) {
    ponerTabla(
      a,
      indice,
      () => H.filaTabla,
      true,
      (filas, continua) => ({ tipo: "indice", filas, continua }),
      cola,
    );
  }
  if (conFirmas) poner(a, { tipo: "firmas" }, H.firmas);
  poner(a, { tipo: "leyenda" }, H.leyenda);
  cerrar(a);
  for (const bloques of a.hojas) hojas.push({ tipo: "resumen", bloques });

  // ── Los casos ─────────────────────────────────────────────────────────
  elegidos.forEach((caso, i) => {
    const numero = i + 1;
    const fotos = caso.fotos.filter((f) => eduPortafolioFotoEntra(f.photoType, incluir));
    const { pares, proceso } = eduPortafolioPares(fotos);
    const pesoEval = eduPortafolioPesoEvaluacion(caso.evaluacion);
    const libre =
      H.util -
      eduPortafolioPesoCabeza(caso.procedimiento) -
      eduPortafolioPesoFotos(pares.length, proceso.length);
    const cabeJunta = pesoEval <= libre;
    const junta = cabeJunta || !caso.evaluacion;
    hojas.push({
      tipo: "caso",
      numero,
      caso,
      conEvaluacion: cabeJunta && pesoEval > 0,
      conProceso: junta,
    });
    if (junta || !caso.evaluacion) return;

    // La evaluación en hojas propias: primero calificación y comentario,
    // luego los criterios que quepan, y lo que falte a la siguiente.
    const e = caso.evaluacion;
    const cabezaTabla = H.evalMargen + H.cabezaTabla;
    const conProceso = proceso.length > 0;
    let usado =
      H.casoCabezaCorta +
      (conProceso ? H.fotosProceso : 0) +
      H.evalCabeza +
      pesoComentario(e.comentario) +
      cabezaTabla;
    let tramo: EduPortafolioCriterio[] = [];
    let inicio = true;
    for (const criterio of e.criterios) {
      const peso = pesoCriterio(criterio);
      if (usado + peso > H.util && (tramo.length > 0 || inicio)) {
        hojas.push({ tipo: "evaluacion", numero, caso, inicio, conProceso: inicio && conProceso, criterios: tramo });
        inicio = false;
        tramo = [];
        usado = H.casoCabezaCorta + cabezaTabla;
      }
      tramo.push(criterio);
      usado += peso;
    }
    if (inicio || tramo.length > 0) {
      hojas.push({ tipo: "evaluacion", numero, caso, inicio, conProceso: inicio && conProceso, criterios: tramo });
    }
  });

  return hojas;
}

/** Cuántas fotos lleva el documento con esta selección (para el aviso y la bitácora). */
export function eduPortafolioContarFotos(hojas: EduPortafolioHoja[], incluirRestringidas: boolean): number {
  let n = 0;
  for (const h of hojas) {
    if (h.tipo !== "caso") continue;
    const visibles = h.caso.fotos.filter((f) => eduPortafolioFotoEntra(f.photoType, incluirRestringidas));
    const { pares, proceso } = eduPortafolioPares(visibles);
    n += proceso.length + pares.reduce((m, p) => m + (p.antes ? 1 : 0) + (p.despues ? 1 : 0), 0);
  }
  return n;
}
