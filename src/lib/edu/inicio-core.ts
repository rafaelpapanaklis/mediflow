/**
 * DaleControl INSTITUCIONAL — EL INICIO DE CADA ROL (lo que decide, sin base).
 *
 * Módulo PURO y client-safe. Aquí no se calcula nada académico ni de dinero
 * por segunda vez: el semáforo y el avance salen de evaluacion-core.ts, la
 * bandeja de autorizaciones-core.ts, «en el sillón» del criterio de Clínica
 * en vivo y el recorte de filas de visibility.ts. Este archivo solo ORDENA y
 * RESUME esas filas para la portada, y decide qué bloques le tocan a cada
 * quien.
 *
 * Quien pide los datos es inicio.ts; quien los pinta, la pantalla.
 */
import {
  hasEduPermission,
  type EduPermissionKey,
  type EduPermissionUser,
} from "@/lib/edu/permissions";
import type { EduAppointmentRow } from "@/lib/edu/agenda-core";
import type { EduApprovalRow } from "@/lib/edu/autorizaciones-core";
import type {
  EduAtrasoEstado,
  EduEvaluacionRow,
  EduRequirementProgress,
} from "@/lib/edu/evaluacion-core";
import { eduVivaOcupa } from "@/lib/edu/clinica-viva-core";

/** Cuántos renglones enseña cada lista corta antes de «Ver todo». */
export const EDU_INICIO_MAX_FILAS = 3;
/** Las listas del día (citas, saldos) aguantan un par más. */
export const EDU_INICIO_MAX_FILAS_DIA = 5;
/** Cuántos requisitos pendientes caben arriba de Mi agenda. */
export const EDU_INICIO_MAX_REQUISITOS_AGENDA = 3;

/**
 * «Terminado y sin calificar»: la MISMA condición que la lista «Casos
 * terminados sin calificar» de Dirección (direccion.ts). Allí además se
 * recorta por el periodo; aquí no, porque al docente le sigue tocando un
 * caso aunque se haya cerrado hace dos meses.
 *
 * «Sin ninguna calificación» y «sin calificación vigente» son lo mismo: la
 * última de una cadena de correcciones nunca está corregida.
 */
export const EDU_INICIO_SIN_CALIFICAR = {
  status: "COMPLETED" as const,
  grades: { none: {} },
};

// ═══════════════════════════════════════════════════════════════════════
// 1 · QUÉ BLOQUES LE TOCAN A CADA QUIEN
// ═══════════════════════════════════════════════════════════════════════

export type EduInicioPlan =
  | {
      rol: "docente";
      firmas: boolean;
      puedeFirmar: boolean;
      calificar: boolean;
      atrasados: boolean;
      citas: boolean;
      clinica: boolean;
      fichaPaciente: boolean;
    }
  | {
      rol: "alumno";
      avance: boolean;
      proxima: boolean;
      fichaPaciente: boolean;
    }
  | {
      rol: "caja";
      citas: boolean;
      dinero: boolean;
      abrirTurno: boolean;
      fichaPaciente: boolean;
    };

/**
 * El plan de la portada por ROL, y dentro de cada rol, bloque por bloque con
 * el permiso de la pantalla de la que sale. La portada no abre nada que esa
 * persona no pueda abrir ya por el menú.
 *
 * `null` = el Inicio de siempre (dirección, o un rol que no exista todavía).
 *
 * ⚠️ Esto decide qué se PIDE. Qué FILAS llegan lo sigue decidiendo el
 * alcance dentro de cada consulta (visibility.ts): encender un permiso a mano
 * no le abre a nadie las filas de otro.
 */
export function eduInicioPlan(user: EduPermissionUser): EduInicioPlan | null {
  const puede = (k: EduPermissionKey) => hasEduPermission(user, k);
  switch (user.role) {
    case "DOCENTE":
      return {
        rol: "docente",
        firmas: puede("autorizaciones.view"),
        puedeFirmar: puede("autorizaciones.view") && puede("autorizaciones.decide"),
        // Se califica desde la bitácora del estudiante, que pide
        // `evaluacion.view`: sin las dos, el enlace no llevaría a nada.
        calificar: puede("evaluacion.view") && puede("evaluacion.grade"),
        atrasados: puede("evaluacion.view"),
        citas: puede("agenda.view"),
        clinica: puede("clinica.view"),
        fichaPaciente: puede("pacientes.view"),
      };
    case "ALUMNO":
      return {
        rol: "alumno",
        avance: puede("evaluacion.view"),
        proxima: puede("agenda.view"),
        fichaPaciente: puede("pacientes.view"),
      };
    case "CAJA":
      return {
        rol: "caja",
        citas: puede("agenda.view"),
        dinero: puede("caja.view"),
        abrirTurno: puede("caja.view") && puede("caja.corte"),
        fichaPaciente: puede("pacientes.view"),
      };
    default:
      return null;
  }
}

// ═══════════════════════════════════════════════════════════════════════
// 2 · DOCENTE · POR FIRMAR
// ═══════════════════════════════════════════════════════════════════════

export interface EduInicioFirmas {
  total: number;
  /** La bandeja topa en un máximo de filas: entonces `total` es «o más». */
  truncada: boolean;
  urgentes: number;
  filas: EduApprovalRow[];
}

/**
 * Las que más tiempo llevan, con las urgencias por delante: el MISMO orden
 * que la bandeja, para que la primera de aquí sea la primera de allá.
 */
export function eduInicioFirmas(
  rows: EduApprovalRow[],
  truncada: boolean,
  max = EDU_INICIO_MAX_FILAS,
): EduInicioFirmas {
  const lista = (rows ?? []).slice().sort((a, b) => {
    if (a.isEmergency !== b.isEmergency) return a.isEmergency ? -1 : 1;
    return a.requestedAt.localeCompare(b.requestedAt);
  });
  return {
    total: lista.length,
    truncada,
    urgentes: lista.filter((r) => r.isEmergency).length,
    filas: lista.slice(0, max),
  };
}

// ═══════════════════════════════════════════════════════════════════════
// 3 · DOCENTE · QUIÉN VA ATRASADO
// ═══════════════════════════════════════════════════════════════════════

export interface EduInicioAtrasados {
  /** Cuántos de sus estudiantes están activos: sobre ellos se cuenta. */
  estudiantes: number;
  atrasados: number;
  vigilar: number;
  sinCalcular: number;
  filas: EduEvaluacionRow[];
}

/**
 * El semáforo YA VIENE puesto por Evaluación (eduAtrasoVerdict) y en su
 * orden. Aquí solo se cuentan los colores y se recorta la lista a los rojos.
 *
 * Y se cuenta sobre quienes cuentan las cifras de Evaluación (H-88): los
 * ACTIVOS. Una baja o un egresado salen en rojo en la lista porque esa es su
 * historia, pero no son alguien a quien haya que llamar.
 */
export function eduInicioAtrasados(
  rows: EduEvaluacionRow[],
  max = EDU_INICIO_MAX_FILAS,
): EduInicioAtrasados {
  const lista = (rows ?? []).filter((r) => r.status === "ACTIVE");
  const de = (e: EduAtrasoEstado | null) => lista.filter((r) => r.estado === e);
  const atrasados = de("ATRASADO");
  return {
    estudiantes: lista.length,
    atrasados: atrasados.length,
    vigilar: de("VIGILAR").length,
    sinCalcular: de(null).length,
    filas: atrasados.slice(0, max),
  };
}

// ═══════════════════════════════════════════════════════════════════════
// 4 · LAS CITAS DE HOY
// ═══════════════════════════════════════════════════════════════════════

const porHora = (a: EduAppointmentRow, b: EduAppointmentRow) =>
  a.startsAt.localeCompare(b.startsAt);

/** Las citas que sí van (ni canceladas ni «no llegó»). */
function vivas(rows: EduAppointmentRow[]): EduAppointmentRow[] {
  return (rows ?? []).filter((r) => r.status !== "CANCELLED" && r.status !== "NO_SHOW");
}

export interface EduInicioSillon {
  /** Citas de hoy, sin contar canceladas ni «no llegó». */
  total: number;
  terminadas: number;
  enSillon: EduAppointmentRow[];
  /** Las que todavía no pasan al sillón (agendadas o ya en recepción). */
  pendientes: EduAppointmentRow[];
}

/**
 * «En el sillón» es el criterio de Clínica en vivo (eduVivaOcupa), que es
 * también el de la sección «En el sillón ahora» de Mi agenda.
 */
export function eduInicioSillon(rows: EduAppointmentRow[]): EduInicioSillon {
  const lista = vivas(rows).slice().sort(porHora);
  return {
    total: lista.length,
    terminadas: lista.filter((r) => r.status === "COMPLETED").length,
    enSillon: lista.filter((r) => eduVivaOcupa(r.status)),
    pendientes: lista.filter((r) => r.status === "SCHEDULED" || r.status === "CHECKED_IN"),
  };
}

/**
 * La próxima cita de quien pregunta: la que está pasando o la siguiente.
 *
 * Una cita AGENDADA cuya hora de fin ya pasó no es «la próxima» aunque nadie
 * le haya cambiado el estado. Una en la que el paciente ya llegó o está
 * sentado sí, aunque se haya pasado de hora: sigue ocurriendo.
 */
export function eduInicioProximaCita(
  rows: EduAppointmentRow[],
  now: Date,
): EduAppointmentRow | null {
  const t = now.getTime();
  const candidatas = (rows ?? [])
    .filter((r) => {
      if (r.status === "CHECKED_IN" || eduVivaOcupa(r.status)) return true;
      return r.status === "SCHEDULED" && new Date(r.endsAt).getTime() > t;
    })
    .sort(porHora);
  return candidatas.find((r) => eduVivaOcupa(r.status)) ?? candidatas[0] ?? null;
}

// ═══════════════════════════════════════════════════════════════════════
// 5 · ESTUDIANTE · LO QUE TE FALTA
// ═══════════════════════════════════════════════════════════════════════

export interface EduInicioRequisito extends EduRequirementProgress {
  /** Su semestre todavía no llega al que pide el requisito. */
  aunNoSeExige: boolean;
}

export interface EduInicioAvance {
  studentId: string;
  semester: number;
  estado: EduAtrasoEstado | null;
  hechos: number;
  esperados: number;
  totales: number;
  fraccion: number | null;
  /** Primero lo que ya se exige y falta, luego lo de después, al final lo cumplido. */
  requisitos: EduInicioRequisito[];
  /** Requisitos sin cumplir, de cualquier semestre. */
  pendientes: number;
  /**
   * La cifra grande: requisitos sin cumplir que su semestre YA exige.
   *
   * 🔴 No se suman casos entre requisitos: un mismo caso cuenta para varios
   * (eduCaseCountsFor), así que «3 endodoncias» + «10 casos de la
   * especialidad» desde cero NO son 13 casos que faltan: con 10 (3 de ellos
   * endodoncia) se cumplen los dos. El detalle por requisito va debajo.
   */
  requisitosPorCumplir: number;
  sinProcedimiento: number;
}

/**
 * La fila de Evaluación de UNA persona, ordenada para leerse de arriba abajo.
 * Ningún número se vuelve a contar: todos vienen de eduRequirementProgress y
 * de eduAtrasoVerdict.
 */
export function eduInicioAvance(row: EduEvaluacionRow): EduInicioAvance {
  const requisitos: EduInicioRequisito[] = (row.requisitos ?? []).map((r) => ({
    ...r,
    aunNoSeExige: !r.met && r.semesterFrom !== null && row.semester < r.semesterFrom,
  }));
  const grupo = (r: EduInicioRequisito) => (r.met ? 2 : r.aunNoSeExige ? 1 : 0);
  // `sort` es estable: dentro de cada grupo, los empates conservan el orden
  // que la dirección le dio al plan de estudios.
  requisitos.sort((a, b) => grupo(a) - grupo(b) || b.missingCount - a.missingCount);
  const faltan = requisitos.filter((r) => !r.met);
  return {
    studentId: row.studentId,
    semester: row.semester,
    estado: row.estado,
    hechos: row.hechos,
    esperados: row.esperados,
    totales: row.totales,
    fraccion: row.fraccion,
    requisitos,
    pendientes: faltan.length,
    requisitosPorCumplir: faltan.filter((r) => !r.aunNoSeExige).length,
    sinProcedimiento: row.sinProcedimiento ?? 0,
  };
}

/**
 * Lo que acompaña a la cifra grande del estudiante: requisitos por cumplir
 * de los que su semestre ya exige, y cuántos más vienen después. Nunca una
 * suma de casos entre requisitos (un caso cuenta para varios).
 *
 * `corta` es la de Mi agenda. Con la cifra en 0 y pendientes de más adelante
 * las dos DICEN de qué es ese 0: «0 requisitos por cumplir» encima de una
 * lista de requisitos sin cumplir se contradecía.
 */
export function eduInicioFrasePendientes(
  a: Pick<EduInicioAvance, "requisitosPorCumplir" | "pendientes">,
  corta: boolean,
): string {
  const n = a.requisitosPorCumplir;
  const despues = a.pendientes - n;
  const nombre = n === 1 ? "requisito por cumplir" : "requisitos por cumplir";
  if (corta) return n === 0 && despues > 0 ? `${nombre} de los exigibles por ahora` : nombre;
  const base = `${nombre} de los que tu semestre ya exige`;
  if (despues <= 0) return base;
  // Con 0 no hay «más» que sumar: son los primeros que se mencionan.
  const mas = n === 0 ? "" : "más ";
  return `${base} · ${despues} ${mas}se ${despues === 1 ? "exige" : "exigen"} en semestres siguientes`;
}

/**
 * «se esperaban 9» / «se espera 1»: los esperados van en entero en el Inicio
 * (ws2-t3 · 14). Nadie hace 8.66 casos; Evaluación y la bitácora siguen
 * enseñando el decimal, que es su oficio.
 *
 * 🔴 SIEMPRE HACIA ARRIBA, para no contradecir al semáforo: «al día» es
 * llevar al menos lo esperado (hechos >= 9.4), o sea al menos el entero que
 * se enseña (10). Redondeando al más cercano salía «Por vigilar · lleva 9 ·
 * se esperaban 9». El épsilon evita que un 9 con ruido de coma flotante
 * suba a 10.
 */
export function eduInicioEsperados(esperados: number, tiempo: "presente" | "pasado"): string {
  const n = Number.isFinite(esperados) ? Math.max(0, Math.ceil(esperados - 1e-9)) : 0;
  if (tiempo === "pasado") return n === 1 ? "se esperaba 1" : `se esperaban ${n}`;
  return n === 1 ? "se espera 1" : `se esperan ${n}`;
}

/** «de tu 1 estudiante activo» / «de tus 4 estudiantes activos». */
export function eduInicioDeTusActivos(n: number): string {
  return n === 1 ? "de tu 1 estudiante activo" : `de tus ${n} estudiantes activos`;
}

/** «Hoy», «Mañana» o la fecha corta ya escrita por quien llama. */
export function eduInicioDiaLabel(
  dayISO: string,
  hoyISO: string,
  mananaISO: string,
  corta: string,
): string {
  if (dayISO === hoyISO) return "Hoy";
  if (dayISO === mananaISO) return "Mañana";
  return corta;
}

// ═══════════════════════════════════════════════════════════════════════
// 6 · CAJA · POR LLEGAR Y POR COBRAR
// ═══════════════════════════════════════════════════════════════════════

export interface EduInicioLlegada {
  cita: EduAppointmentRow;
  /** Su hora ya pasó y nadie ha marcado que llegó. */
  pasada: boolean;
}

export interface EduInicioLlegadas {
  total: number;
  porLlegar: number;
  pasadas: number;
  /** Ya llegaron y todavía no pasan al sillón. */
  enEspera: number;
  filas: EduInicioLlegada[];
}

/**
 * Primero las que vienen (en orden de hora) y después las que ya se pasaron,
 * de la más reciente a la más vieja: a media tarde, la cita de las 8:00 que
 * nadie marcó no debe tapar a quien está por entrar por la puerta.
 *
 * El instituto no tiene un estado «confirmada», así que aquí no se habla de
 * confirmar: solo de quién falta por llegar.
 */
export function eduInicioLlegadas(
  rows: EduAppointmentRow[],
  now: Date,
  max = EDU_INICIO_MAX_FILAS_DIA,
): EduInicioLlegadas {
  const t = now.getTime();
  const lista = vivas(rows).slice().sort(porHora);
  const sinLlegar = lista.filter((r) => r.status === "SCHEDULED");
  const pasada = (r: EduAppointmentRow) => new Date(r.startsAt).getTime() < t;
  const vienen = sinLlegar.filter((r) => !pasada(r));
  const pasadas = sinLlegar.filter(pasada).reverse();
  return {
    total: lista.length,
    porLlegar: sinLlegar.length,
    pasadas: pasadas.length,
    enEspera: lista.filter((r) => r.status === "CHECKED_IN").length,
    filas: [...vienen, ...pasadas]
      .slice(0, max)
      .map((cita) => ({ cita, pasada: pasada(cita) })),
  };
}

/** Un cobro con saldo, tal como lo entrega la consulta del Inicio. */
export interface EduInicioCobroConSaldo {
  patientId: string;
  patientName: string;
  patientFolio: string;
  balanceCents: number;
  aMeses: boolean;
}

export interface EduInicioDeudor {
  patientId: string;
  patientName: string;
  patientFolio: string;
  balanceCents: number;
  /** Alguno de sus saldos está en un plan de pagos vigente. */
  aMeses: boolean;
  /** La hora de su cita de hoy, o null si solo es un cobro de hoy. */
  citaLabel: string | null;
}

export interface EduInicioSaldos {
  personas: number;
  totalCents: number;
  truncados: boolean;
  filas: EduInicioDeudor[];
}

/**
 * Un renglón por PACIENTE, no por cobro: en el mostrador se le cobra a una
 * persona. Primero quien tiene cita hoy (en orden de hora), porque es a quien
 * se puede cobrar de frente; luego, del saldo más grande al más chico.
 */
export function eduInicioSaldos(
  cobros: EduInicioCobroConSaldo[],
  citas: EduAppointmentRow[],
  truncados: boolean,
  max = EDU_INICIO_MAX_FILAS_DIA,
): EduInicioSaldos {
  const hora = new Map<string, EduAppointmentRow>();
  for (const c of vivas(citas).slice().sort(porHora)) {
    if (!hora.has(c.patientId)) hora.set(c.patientId, c);
  }
  const por = new Map<string, EduInicioDeudor>();
  for (const c of cobros ?? []) {
    if (!(c.balanceCents > 0)) continue;
    const ya = por.get(c.patientId);
    if (ya) {
      ya.balanceCents += c.balanceCents;
      ya.aMeses = ya.aMeses || c.aMeses;
      continue;
    }
    por.set(c.patientId, {
      patientId: c.patientId,
      patientName: c.patientName,
      patientFolio: c.patientFolio,
      balanceCents: c.balanceCents,
      aMeses: c.aMeses,
      citaLabel: hora.get(c.patientId)?.startLabel ?? null,
    });
  }
  const lista = Array.from(por.values()).sort((a, b) => {
    const ca = hora.get(a.patientId);
    const cb = hora.get(b.patientId);
    if (ca && cb) return porHora(ca, cb);
    if (ca) return -1;
    if (cb) return 1;
    return b.balanceCents - a.balanceCents;
  });
  return {
    personas: lista.length,
    totalCents: lista.reduce((s, d) => s + d.balanceCents, 0),
    truncados,
    filas: lista.slice(0, max),
  };
}
