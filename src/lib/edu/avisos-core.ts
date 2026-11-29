/**
 * ═══════════════════════════════════════════════════════════════════════
 * AVISOS DEL PANEL · la parte PURA (sin base, sin Next)
 *
 * La campana y los contadores del menú. Nadie en el instituto se enteraba de
 * nada sin entrar a mirar: el estudiante con el paciente en el sillón iba a
 * buscar al docente por el pasillo para que abriera su bandeja.
 *
 * 🔴 SIN TABLA NUEVA. Los avisos se CALCULAN de lo que ya está guardado
 * (autorizaciones, calificaciones, citas) en una ventana de días. Nada se
 * escribe al leerlos. «Leído» vive en el navegador de cada persona (la hora
 * de la última vez que abrió la campana) y solo decide qué se marca como
 * nuevo; los CONTADORES del menú no dependen de eso: cuentan lo que de verdad
 * está pendiente y bajan solos cuando se resuelve.
 *
 * ⛔ Solo DENTRO del panel. Ni WhatsApp ni correo al personal: mandar
 * mensajes le cuesta a la escuela y esa decisión no está tomada.
 *
 * Quién recibe qué se decide por ALCANCE (visibility.ts), no por rol suelto,
 * igual que el menú decide Agenda / Mi agenda:
 *   · casos «supervised» (docente) → firmas por dar y casos sin calificar;
 *   · casos «own» (estudiante)     → lo que le firmaron, le devolvieron o le
 *                                    calificaron, y su primera cita de mañana;
 *   · casos «all» (dirección)      → solo el contador de Autorizaciones, que
 *                                    ya se cuenta hoy en su bandeja; sin campana;
 *   · casos «none» (caja)          → nada: ni campana ni contadores.
 * ═══════════════════════════════════════════════════════════════════════
 */

import type { EduApprovalStage, EduApprovalStatus } from "@/lib/edu/types";
import { EDU_HREF_POR_CALIFICAR } from "@/lib/edu/por-calificar-core";
import type { EduVisibilityScope } from "@/lib/edu/visibility";

// ── Las constantes que se pueden cambiar ─────────────────────────────────

/** Cuántos días hacia atrás mira la campana. */
export const EDU_AVISOS_VENTANA_DIAS = 14;
/** Cuántos renglones trae la lista, como mucho. */
export const EDU_AVISOS_MAX = 30;
/**
 * Tope de filas por consulta. Pasado el tope el contador no inventa: la ruta
 * hace un `count` aparte (solo entonces).
 */
export const EDU_AVISOS_TOPE_FILAS = 200;
/** Cada cuánto se vuelve a preguntar, con la pestaña a la vista. */
export const EDU_AVISOS_SONDEO_MS = 60_000;
/** Al navegar dentro del panel no se pregunta otra vez antes de esto. */
export const EDU_AVISOS_REFRESCO_MIN_MS = 20_000;

// ── Qué le toca a quién ──────────────────────────────────────────────────

export interface EduAvisosAlcance {
  /** Si se pinta la campana. */
  campana: boolean;
  /** Docente / dirección: cuántas autorizaciones esperan su firma. */
  firmasPendientes: boolean;
  /** Docente: la LISTA de firmas pedidas (dirección solo lleva el número). */
  firmasEnLista: boolean;
  /** Docente: casos terminados sin calificar. */
  sinCalificar: boolean;
  /** Estudiante: lo que su docente firmó, devolvió o rechazó. */
  decisiones: boolean;
  /** Estudiante: lo que le calificaron. */
  calificaciones: boolean;
  /** Estudiante: su primera cita de mañana. */
  citasManana: boolean;
  /** Estudiante: en qué opción del menú va el contador de devueltos. */
  devueltosEn: "casos" | "pacientes" | null;
}

const NADA: EduAvisosAlcance = {
  campana: false,
  firmasPendientes: false,
  firmasEnLista: false,
  sinCalificar: false,
  decisiones: false,
  calificaciones: false,
  citasManana: false,
  devueltosEn: null,
};

/**
 * Qué avisos le tocan a esta persona. `casos` y `citas` son los alcances que
 * ya da visibility.ts; `puede` es hasEduPermission ya atado a la persona.
 *
 * 🔴 Cada pieza exige ADEMÁS el permiso de la pantalla donde se resuelve: un
 * contador que lleva a una pantalla cerrada es un contador que miente.
 */
export function eduAvisosAlcance(
  casos: EduVisibilityScope,
  citas: EduVisibilityScope,
  puede: (permiso: string) => boolean,
): EduAvisosAlcance {
  if (!casos || casos.kind === "none") return { ...NADA };

  if (casos.kind === "all") {
    // Dirección: el número que ya ve en su bandeja, nada más.
    return {
      ...NADA,
      firmasPendientes: puede("autorizaciones.view") && puede("autorizaciones.decide"),
    };
  }

  if (casos.kind === "supervised") {
    const firmas = puede("autorizaciones.view") && puede("autorizaciones.decide");
    const calificar = puede("evaluacion.view") && puede("evaluacion.grade");
    return {
      ...NADA,
      campana: firmas || calificar,
      firmasPendientes: firmas,
      firmasEnLista: firmas,
      sinCalificar: calificar,
    };
  }

  // own: el estudiante.
  const decisiones = puede("autorizaciones.view") || puede("autorizaciones.request");
  const calificaciones = puede("evaluacion.view");
  const citasManana = puede("agenda.view") && citas.kind === "own";
  const devueltosEn = !decisiones
    ? null
    : puede("casos.view")
      ? "casos"
      : puede("pacientes.view")
        ? "pacientes"
        : null;
  return {
    ...NADA,
    campana: decisiones || calificaciones || citasManana,
    decisiones,
    calificaciones,
    citasManana,
    devueltosEn,
  };
}

/** ¿Hace falta preguntarle algo al servidor? (caja: no, nunca). */
export function eduAvisosHayAlgo(a: EduAvisosAlcance): boolean {
  return (
    a.campana ||
    a.firmasPendientes ||
    a.sinCalificar ||
    a.decisiones ||
    a.calificaciones ||
    a.citasManana
  );
}

/** El texto del estado vacío: le dice a cada quien qué le va a llegar ahí. */
export function eduAvisosVacio(a: EduAvisosAlcance): string {
  if (a.firmasEnLista || a.sinCalificar) {
    return "Aquí te llegan las firmas que te piden tus estudiantes y los casos terminados que faltan por calificar.";
  }
  if (a.decisiones || a.calificaciones || a.citasManana) {
    return "Aquí te llega lo que tu docente firma, te devuelve o te califica, y tu primera cita de mañana.";
  }
  return "Cuando algo te toque, aparecerá aquí.";
}

// ── Lo que viaja al navegador ────────────────────────────────────────────

export type EduAvisoTipo =
  | "firma-pedida"
  | "sin-calificar"
  | "firmado"
  | "cambios"
  | "rechazado"
  | "calificado"
  | "cita-manana";

export interface EduAviso {
  /** Estable entre consultas (para la clave de React y para «nuevo»). */
  id: string;
  tipo: EduAvisoTipo;
  /** Cuándo pasó, en ISO. Es lo que ordena y lo que decide «nuevo». */
  at: string;
  titulo: string;
  detalle: string | null;
  /** A dónde se va a resolverlo. Siempre una ruta del panel. */
  href: string;
  urgente: boolean;
}

export interface EduAvisosRespuesta {
  /** Por `key` de EDU_NAV_ITEMS: cuántas cosas esperan en esa opción. */
  contadores: Record<string, number>;
  avisos: EduAviso[];
  /** La hora del servidor al contestar (ISO): es la que se guarda como «visto». */
  ahora: string;
  /**
   * La zona horaria del instituto: con ella la campana dice «ayer». Sin ella
   * (quien no recibe nada) vale la de México.
   */
  zona?: string;
}

// ── Textos ───────────────────────────────────────────────────────────────

/** «… para el plan de tratamiento», «… en la sesión». */
const OBJETO: Record<EduApprovalStage, string> = {
  PLAN: "el plan de tratamiento",
  PROCEDURE: "un procedimiento",
  SESSION: "la sesión",
  DISCHARGE: "el alta del caso",
  PRESCRIPTION: "una receta",
};

export function eduAvisoObjeto(stage: EduApprovalStage): string {
  return OBJETO[stage] ?? "una autorización";
}

export function eduAvisoNombre(
  p: { firstName?: string | null; lastName?: string | null } | null | undefined,
  siFalta: string,
): string {
  const n = [p?.firstName, p?.lastName]
    .map((s) => (s ?? "").trim())
    .filter(Boolean)
    .join(" ");
  return n || siFalta;
}

/** El motivo del docente, en un renglón y sin pasarse. */
export function eduAvisoRecorta(texto: string | null | undefined, max = 140): string | null {
  const t = (texto ?? "").replace(/\s+/g, " ").trim();
  if (!t) return null;
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** «8.75 / 10». Misma regla que evaluacion-core: siempre con su escala. */
export function eduAvisoNota(x100: number, scaleMax: number): string {
  if (!Number.isFinite(x100)) return "";
  const entero = Math.trunc(x100 / 100);
  const resto = Math.abs(x100 % 100);
  const num =
    resto === 0
      ? String(entero)
      : `${entero}.${resto % 10 === 0 ? String(resto / 10) : String(resto).padStart(2, "0")}`;
  return `${num} / ${scaleMax}`;
}

function iso(d: Date | string): string {
  return typeof d === "string" ? new Date(d).toISOString() : d.toISOString();
}

// ── Las filas que llegan de la base (lo mínimo) ──────────────────────────

type Nombre = { firstName: string | null; lastName: string | null } | null;

export interface EduAvisoFilaFirmaPedida {
  id: string;
  stage: EduApprovalStage;
  isEmergency: boolean;
  requestedAt: Date;
  requestedBy: Nombre;
  case: { patient: Nombre } | null;
}

export interface EduAvisoFilaSinCalificar {
  id: string;
  closedAt: Date | null;
  studentId: string;
  patient: Nombre;
  student: { user: Nombre } | null;
}

export interface EduAvisoFilaDecision {
  id: string;
  stage: EduApprovalStage;
  status: EduApprovalStatus;
  targetType: string;
  targetId: string;
  requestedAt: Date;
  decidedAt: Date | null;
  decidedById: string | null;
  decisionNote: string | null;
  decidedBy: Nombre;
  case: { id: string; status: string; patientId: string; patient: Nombre } | null;
}

export interface EduAvisoFilaCalificacion {
  id: string;
  gradedAt: Date;
  finalScoreX100: number;
  scaleMax: number;
  correctsId: string | null;
  studentId: string;
  gradedById: string;
  gradedBy: Nombre;
  case: { patient: Nombre } | null;
}

export interface EduAvisoFilaCita {
  id: string;
  startsAt: Date;
  createdAt: Date;
  patient: Nombre;
  chair: { name: string | null } | null;
}

const CASO_CERRADO = new Set(["COMPLETED", "TRANSFERRED", "ABANDONED"]);

// ── Docente ──────────────────────────────────────────────────────────────

export function eduAvisosFirmasPedidas(
  filas: EduAvisoFilaFirmaPedida[],
  desde: Date,
): EduAviso[] {
  return filas
    .filter((f) => f.requestedAt >= desde)
    .map((f) => {
      const quien = eduAvisoNombre(f.requestedBy, "Un estudiante");
      const paciente = eduAvisoNombre(f.case?.patient, "");
      return {
        id: `firma:${f.id}`,
        tipo: "firma-pedida" as const,
        at: iso(f.requestedAt),
        titulo: `${quien} pide tu firma para ${eduAvisoObjeto(f.stage)}`,
        detalle: paciente ? `Paciente: ${paciente}` : null,
        href: "/instituto/autorizaciones",
        urgente: f.isEmergency === true,
      };
    });
}

export function eduAvisosSinCalificar(
  filas: EduAvisoFilaSinCalificar[],
  desde: Date,
): EduAviso[] {
  return filas
    .filter((f) => f.closedAt !== null && f.closedAt >= desde)
    .map((f) => {
      const paciente = eduAvisoNombre(f.patient, "Paciente sin nombre");
      const estudiante = eduAvisoNombre(f.student?.user, "");
      return {
        id: `calificar:${f.id}`,
        tipo: "sin-calificar" as const,
        at: iso(f.closedAt as Date),
        titulo: "Caso terminado sin calificar",
        detalle: estudiante ? `${paciente} · ${estudiante}` : paciente,
        // A la misma lista que abre el contador del menú: ahí está este caso
        // junto a los demás que faltan, cada uno con su «Calificar».
        href: EDU_HREF_POR_CALIFICAR,
        urgente: false,
      };
    });
}

// ── Estudiante ───────────────────────────────────────────────────────────

/**
 * ¿Se lo DECIDIÓ un docente? Al reenviar, la anterior queda en
 * CHANGES_REQUESTED con `decidedById` nulo («Sustituida por un reenvío. No la
 * decidió nadie.», autorizaciones.ts): eso no es un aviso para nadie.
 */
function decididaPorOtro(f: EduAvisoFilaDecision, yo: string): boolean {
  return Boolean(f.decidedById) && f.decidedById !== yo && f.decidedAt !== null;
}

/**
 * Las etapas que se resuelven POR CASO y no por la nota: una nota firmada
 * no se edita (se corrige con una nota nueva, expediente-core.ts), así que
 * un plan o un alta devueltos se reenvían casi siempre en OTRA nota. Para
 * ellas, cualquier petición posterior de la misma etapa en el mismo caso
 * sustituye a la devuelta. Procedimiento y sesión siguen por destino: un
 * caso tiene muchos y cada uno es suyo.
 */
const ETAPAS_POR_CASO: ReadonlySet<string> = new Set(["PLAN", "DISCHARGE"]);

/** Qué cosa se está pidiendo: la llave con la que un reenvío sustituye a lo devuelto. */
function claveDePeticion(f: EduAvisoFilaDecision): string {
  if (ETAPAS_POR_CASO.has(f.stage) && f.case?.id) return `caso:${f.case.id}:${f.stage}`;
  return `${f.targetType}:${f.targetId}`;
}

/**
 * Lo que el docente le devolvió con cambios y el estudiante TODAVÍA no
 * reenvía: CHANGES_REQUESTED decidida por alguien, en un caso abierto, sin
 * una petición posterior sobre la misma cosa (ver claveDePeticion).
 */
export function eduAvisosDevueltosPendientes(
  filas: EduAvisoFilaDecision[],
  yo: string,
): EduAvisoFilaDecision[] {
  const ultimaPeticion = new Map<string, number>();
  for (const f of filas) {
    const k = claveDePeticion(f);
    const t = f.requestedAt.getTime();
    if ((ultimaPeticion.get(k) ?? -Infinity) < t) ultimaPeticion.set(k, t);
  }
  return filas.filter((f) => {
    if (f.status !== "CHANGES_REQUESTED") return false;
    if (!decididaPorOtro(f, yo)) return false;
    if (!f.case || CASO_CERRADO.has(f.case.status)) return false;
    const ultima = ultimaPeticion.get(claveDePeticion(f)) ?? -Infinity;
    return ultima <= f.requestedAt.getTime();
  });
}

/**
 * Lo devuelto sin reenviar, AGRUPADO POR CASO (misma regla: la función de
 * arriba). Es lo que cuenta el menú («Casos N» = N casos) y lo que Casos
 * marca con «Te pidieron cambios»: una sola cuenta para los dos. Dentro de
 * cada caso, lo decidido más recientemente va primero.
 */
export function eduAvisosCasosDevueltos(
  filas: EduAvisoFilaDecision[],
  yo: string,
): Map<string, EduAvisoFilaDecision[]> {
  const out = new Map<string, EduAvisoFilaDecision[]>();
  for (const f of eduAvisosDevueltosPendientes(filas, yo)) {
    const id = (f.case as NonNullable<EduAvisoFilaDecision["case"]>).id;
    const lista = out.get(id);
    if (lista) lista.push(f);
    else out.set(id, [f]);
  }
  for (const lista of Array.from(out.values())) {
    lista.sort((a, b) => (b.decidedAt as Date).getTime() - (a.decidedAt as Date).getTime());
  }
  return out;
}

function hrefDeDecision(f: EduAvisoFilaDecision): string {
  const pid = f.case?.patientId;
  if (!pid) return "/instituto/casos";
  const base = `/instituto/pacientes/${encodeURIComponent(pid)}`;
  return f.stage === "PRESCRIPTION" ? `${base}/recetas` : `${base}/casos`;
}

export function eduAvisosDecisiones(
  filas: EduAvisoFilaDecision[],
  yo: string,
  desde: Date,
  /**
   * Ids de las devoluciones SIN resolver cuyo aviso lleva a Casos (donde
   * salen marcadas). Una ya reenviada, un rechazo o una firma llevan a la
   * ficha, como siempre: en Casos no habría nada que las señale.
   */
  aCasos: ReadonlySet<string> = new Set(),
): EduAviso[] {
  const out: EduAviso[] = [];
  for (const f of filas) {
    if (!decididaPorOtro(f, yo)) continue;
    if ((f.decidedAt as Date) < desde) continue;
    // EXPIRED: se firmó y luego se editó. No es una decisión del docente.
    if (f.status !== "APPROVED" && f.status !== "CHANGES_REQUESTED" && f.status !== "REJECTED") {
      continue;
    }
    const quien = eduAvisoNombre(f.decidedBy, "Tu docente");
    const objeto = eduAvisoObjeto(f.stage);
    const paciente = eduAvisoNombre(f.case?.patient, "");
    const nota = eduAvisoRecorta(f.decisionNote);
    const titulo =
      f.status === "APPROVED"
        ? `${quien} firmó ${objeto}`
        : f.status === "CHANGES_REQUESTED"
          ? `${quien} te pidió cambios en ${objeto}`
          : `${quien} rechazó ${objeto}`;
    const partes = [paciente ? `Paciente: ${paciente}` : null, f.status !== "APPROVED" ? nota : null]
      .filter(Boolean)
      .join(" · ");
    out.push({
      id: `decision:${f.id}`,
      tipo: f.status === "APPROVED" ? "firmado" : f.status === "CHANGES_REQUESTED" ? "cambios" : "rechazado",
      at: iso(f.decidedAt as Date),
      titulo,
      detalle: partes || null,
      href: aCasos.has(f.id) ? "/instituto/casos" : hrefDeDecision(f),
      urgente: false,
    });
  }
  return out;
}

export function eduAvisosCalificaciones(
  filas: EduAvisoFilaCalificacion[],
  yo: string,
  desde: Date,
): EduAviso[] {
  return filas
    .filter((f) => f.gradedAt >= desde && f.gradedById !== yo)
    .map((f) => {
      const quien = eduAvisoNombre(f.gradedBy, "Tu docente");
      const paciente = eduAvisoNombre(f.case?.patient, "");
      const deQue = paciente ? `tu caso de ${paciente}` : "un caso tuyo";
      return {
        id: `calificacion:${f.id}`,
        tipo: "calificado" as const,
        at: iso(f.gradedAt),
        titulo: f.correctsId
          ? `${quien} corrigió la calificación de ${deQue}`
          : `${quien} te calificó ${deQue}`,
        detalle: `Calificación: ${eduAvisoNota(f.finalScoreX100, f.scaleMax)}`,
        href: `/instituto/evaluacion/${encodeURIComponent(f.studentId)}`,
        urgente: false,
      };
    });
}

/**
 * UN aviso por las citas de mañana, no uno por cita: «Mañana tienes
 * paciente a las 09:00» o «Mañana tienes 3 citas; la primera a las 09:00».
 * Se cuentan CITAS, no pacientes: dos citas del mismo paciente son dos
 * (ws2-t3 · 12), y contarlas no pide ni una consulta más.
 *
 * `hoyInicio` es la medianoche de HOY en el instituto: el aviso «pasa» hoy
 * (o cuando se agendó la cita, si fue después), así que se marca nuevo una
 * vez al día y no en cada consulta.
 */
export function eduAvisoCitasManana(
  filas: EduAvisoFilaCita[],
  mananaISO: string,
  hoyInicio: Date,
  hora: (d: Date) => string,
): EduAviso | null {
  if (filas.length === 0) return null;
  const orden = [...filas].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const primera = orden[0];
  let at = hoyInicio.getTime();
  for (const f of orden) at = Math.max(at, f.createdAt.getTime());
  const paciente = eduAvisoNombre(primera.patient, "");
  const sillon = (primera.chair?.name ?? "").trim();
  const titulo =
    orden.length === 1
      ? `Mañana tienes paciente a las ${hora(primera.startsAt)}`
      : `Mañana tienes ${orden.length} citas; la primera a las ${hora(primera.startsAt)}`;
  return {
    id: `manana:${mananaISO}`,
    tipo: "cita-manana",
    at: new Date(at).toISOString(),
    titulo,
    detalle: [paciente, sillon].filter(Boolean).join(" · ") || null,
    href: `/instituto/mi-dia?vista=semana&dia=${mananaISO}`,
    urgente: false,
  };
}

/** Del más nuevo al más viejo, con tope. Empate: el id, para que no baile. */
export function eduAvisosOrdena(avisos: EduAviso[], max = EDU_AVISOS_MAX): EduAviso[] {
  return [...avisos]
    .sort((a, b) => (a.at === b.at ? a.id.localeCompare(b.id) : a.at < b.at ? 1 : -1))
    .slice(0, max);
}

// ── En el navegador ──────────────────────────────────────────────────────

/** Los que pasaron DESPUÉS de la última vez que se abrió la campana. */
export function eduAvisosNuevos(avisos: EduAviso[], vistoISO: string | null): Set<string> {
  const visto = vistoISO ? Date.parse(vistoISO) : NaN;
  const out = new Set<string>();
  for (const a of avisos) {
    if (!Number.isFinite(visto) || Date.parse(a.at) > visto) out.add(a.id);
  }
  return out;
}

/** «7», «99+». */
export function eduAvisosCifra(n: number): string {
  return n > 99 ? "99+" : String(Math.max(0, Math.trunc(n)));
}

/** La fecha (AAAA-MM-DD) de un instante en una zona; si la zona no sirve, México. */
function diaEnZona(t: number, timeZone: string): string {
  const fmt = (tz: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(
      new Date(t),
    );
  try {
    return fmt(timeZone);
  } catch {
    return fmt("America/Mexico_City");
  }
}

/**
 * «ahora», «hace 5 min», «hace 3 h», «ayer», «hace 4 días».
 *
 * Pasadas 24 h se cuentan DÍAS NATURALES en la hora del instituto (México
 * por omisión): «ayer» es solo el día de calendario anterior, no «de 24 a
 * 47 h» (ws2-t3 · 14), que llamaba ayer a lo de anteayer.
 */
export function eduAvisoHace(
  atISO: string,
  ahora: Date,
  timeZone: string = "America/Mexico_City",
): string {
  const at = Date.parse(atISO);
  const ms = ahora.getTime() - at;
  if (!Number.isFinite(ms) || ms < 60_000) return "ahora";
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `hace ${h} h`;
  const dias = Math.round(
    (Date.parse(diaEnZona(ahora.getTime(), timeZone)) - Date.parse(diaEnZona(at, timeZone))) /
      86_400_000,
  );
  return dias <= 1 ? "ayer" : `hace ${dias} días`;
}

/** El aria-label de la campana: el número va dicho, no solo pintado. */
export function eduAvisosEtiqueta(nuevos: number): string {
  if (nuevos <= 0) return "Avisos, no hay nuevos";
  return nuevos === 1 ? "Avisos, 1 nuevo" : `Avisos, ${eduAvisosCifra(nuevos)} nuevos`;
}

/** Validación ligera de lo que contesta la ruta (el navegador no se fía). */
export function eduAvisosLeeRespuesta(dato: unknown): EduAvisosRespuesta | null {
  if (!dato || typeof dato !== "object") return null;
  const d = dato as Record<string, unknown>;
  if (typeof d.ahora !== "string" || !Array.isArray(d.avisos)) return null;
  const contadores: Record<string, number> = {};
  if (d.contadores && typeof d.contadores === "object") {
    for (const [k, v] of Object.entries(d.contadores as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v) && v > 0) contadores[k] = Math.trunc(v);
    }
  }
  const avisos: EduAviso[] = [];
  for (const raw of d.avisos) {
    if (!raw || typeof raw !== "object") continue;
    const a = raw as Record<string, unknown>;
    if (
      typeof a.id !== "string" ||
      typeof a.at !== "string" ||
      typeof a.titulo !== "string" ||
      typeof a.href !== "string" ||
      !a.href.startsWith("/instituto/")
    ) {
      continue;
    }
    avisos.push({
      id: a.id,
      tipo: a.tipo as EduAvisoTipo,
      at: a.at,
      titulo: a.titulo,
      detalle: typeof a.detalle === "string" ? a.detalle : null,
      href: a.href,
      urgente: a.urgente === true,
    });
  }
  return {
    contadores,
    avisos,
    ahora: d.ahora,
    ...(typeof d.zona === "string" && d.zona ? { zona: d.zona } : {}),
  };
}
