/**
 * DaleControl INSTITUCIONAL — EL PORTAFOLIO DEL ESTUDIANTE · datos.
 *
 * SERVIDOR. No inventa una segunda versión de la historia del estudiante:
 * parte de `getEduBitacora` (src/lib/edu/evaluacion.ts), que ya resuelve el
 * ALCANCE —un estudiante solo se alcanza a sí mismo, un docente a los suyos
 * vigentes, dirección a todos, caja a nadie—, los requisitos con su versión
 * por generación, las horas y las calificaciones vigentes. Así el número
 * que dice el portafolio es el mismo que dice Evaluación.
 *
 * Lo que añade, en TRES consultas agrupadas (ninguna por fila):
 *   1. de los casos presentables: el docente que supervisó, la fecha de
 *      cierre y —del paciente— solo sexo y fecha de nacimiento;
 *   2. qué pacientes puede abrir CLÍNICAMENTE quien mira (el mismo `where`
 *      que la pestaña Fotos de la ficha): sin eso no viaja ninguna foto;
 *   3. las fotos de esos pacientes.
 *
 * 🔴 EL NOMBRE DEL PACIENTE NO SALE DE AQUÍ. `EduPortafolioCaso` no tiene
 * campo donde ponerlo: lo que viaja es «Paciente P-0100 · Mujer · 34 años».
 *
 * 🔴 UNA FOTO DE ROSTRO O SIN CLASIFICAR SOLO VIAJA A DIRECCIÓN. A los
 * demás no les llega ni el enlace: se les dice cuántas se quedaron fuera.
 */
import { prisma } from "@/lib/prisma";
import { EduPadronError } from "@/lib/edu/padron";
import { eduCleanId, eduSafeTimeZone } from "@/lib/edu/agenda-core";
import { EDU_SIGNED_URL_TTL_SECONDS } from "@/lib/edu/estudios-core";
import { eduClinicalScope } from "@/lib/edu/expediente-core";
import { getEduBitacora } from "@/lib/edu/evaluacion";
import { eduAgeYears } from "@/lib/edu/pacientes-core";
import { eduSignReadMany, eduStorageConfigured } from "@/lib/edu/storage";
import { eduAudit, type EduAuditActor } from "@/lib/edu/auditoria";
import {
  EDU_CASE_STATUS_LABELS,
  type EduPhotoStage,
  type EduPhotoType,
} from "@/lib/edu/types";
import {
  eduPatientScopeWhere,
  eduScopeIsEmpty,
  eduStudentScopeWhere,
  eduVisibility,
  type EduClinicaContext,
} from "@/lib/edu/visibility";
import {
  EDU_PORTAFOLIO_ESTADOS_ELEGIBLES,
  EDU_PORTAFOLIO_MAX_CASOS,
  EDU_PORTAFOLIO_MAX_FOTOS,
  eduPortafolioAlcanceFotos,
  eduPortafolioArmarEvaluacion,
  eduPortafolioFiltrarViaje,
  eduPortafolioEgresadoConservaFotos,
  eduPortafolioFotosCerradas,
  eduPortafolioFotoClase,
  eduPortafolioPaciente,
  eduPortafolioPacientesDelEgresadoWhere,
  eduPortafolioRepartirFotos,
  type EduPortafolioCaso,
  type EduPortafolioData,
  type EduPortafolioEvaluacion,
  type EduPortafolioFoto,
} from "@/lib/edu/portafolio-core";

export interface EduPortafolioEscuela {
  name: string;
  city: string | null;
  state: string | null;
  logoUrl: string | null;
}

export interface EduPortafolioOpciones {
  escuela: EduPortafolioEscuela;
  timeZone: string;
  /** `estudios.view`: el permiso que hoy abre las fotos del paciente. */
  puedeVerFotos: boolean;
  /**
   * La casilla «Incluir comentarios del docente». Sin ella los comentarios
   * NO salen de aquí (ver eduPortafolioArmarEvaluacion).
   */
  incluirComentarios?: boolean;
  now?: Date;
}

function personName(u: { firstName: string; lastName: string; email?: string | null }): string {
  return [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.email || "Sin nombre";
}

function fechaCorta(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("es-MX", {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
  })
    .format(d)
    .replace(/\./g, "");
}

function fechaLarga(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("es-MX", {
    timeZone,
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(d);
}

/** Saltos de línea de sobra fuera: un comentario no puede comerse una hoja a renglones vacíos. */
function textoLimpio(texto: string | null): string | null {
  if (!texto) return null;
  const t = texto
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
  return t || null;
}

function mismoTexto(a: string | null | undefined, b: string | null | undefined): boolean {
  const limpio = (t: string | null | undefined) => (t ?? "").trim().toLocaleLowerCase("es");
  return limpio(a) !== "" && limpio(a) === limpio(b);
}

/** Un logo solo se pinta si es una dirección https normal. */
function logoSeguro(url: string | null): string | null {
  if (!url) return null;
  const t = url.trim();
  return /^https:\/\/[^\s"'<>]+$/i.test(t) ? t : null;
}

export async function getEduPortafolio(
  ctx: EduClinicaContext,
  studentId: string,
  opciones: EduPortafolioOpciones,
): Promise<EduPortafolioData | null> {
  const institutionId = ctx?.institutionId;
  if (!institutionId || typeof institutionId !== "string") {
    throw new EduPadronError("Sesión de instituto no válida.", 401);
  }
  const now = opciones.now ?? new Date();
  const zona = eduSafeTimeZone(opciones.timeZone);

  // 🔴 LA PUERTA. Fuera del alcance devuelve null, igual que un estudiante
  // que no existe: un 403 confirmaría que esa matrícula es de alguien.
  const bitacora = await getEduBitacora(ctx, studentId, zona, now);
  if (!bitacora) return null;

  const elegibles = bitacora.cases.filter((c) =>
    (EDU_PORTAFOLIO_ESTADOS_ELEGIBLES as readonly string[]).includes(c.status),
  );
  const caseIds = elegibles.map((c) => c.id);
  const patientIds = Array.from(new Set(elegibles.map((c) => c.patientId)));

  const alcanceClinico = eduClinicalScope(ctx);
  // Dirección (alcance «all» sobre los casos) es la única que puede incluir
  // rostro y sin clasificar. Se decide por alcance, como el resto del panel.
  const alcanceFotos = eduPortafolioAlcanceFotos(alcanceClinico, opciones.puedeVerFotos);
  const verFotos = alcanceFotos.ver && patientIds.length > 0;
  const puedeIncluirRestringidas = verFotos && alcanceFotos.restringidas;

  // 🔴 ws2-t1-c · EL EGRESADO CONSERVA LAS FOTOS DE SUS CASOS, SOLO AQUÍ.
  // Decisión de Rafael (29-nov-2026): «Sí conserva fotos y él arma el
  // portafolio, claro, y que eso es lo que va a descargar y tal vez imprima
  // o entregue digital». `eduPatientScopeWhere` le cierra los pacientes al
  // egresado en todo el panel y así se queda; esta lectura (y solo esta) le
  // suma los de SUS casos presentables, comprobando en la base que la ficha
  // es suya, de este instituto y que está egresado. `estudios.view` se sigue
  // pidiendo igual que a un activo, y rostro/«Otra» siguen fuera porque su
  // alcance es «own» (no «all»). Para cualquier otro alcance es null.
  const delEgresado = verFotos
    ? eduPortafolioPacientesDelEgresadoWhere({
        institutionId,
        alcanceClinico,
        studentId: bitacora.studentId,
        caseIds,
      })
    : null;

  const [extras, pacientesVisibles, casosDelPaciente, ficha] = await Promise.all([
    caseIds.length === 0
      ? Promise.resolve([])
      : prisma.eduCase.findMany({
          where: { institutionId, studentId: bitacora.studentId, id: { in: caseIds } },
          select: {
            id: true,
            closedAt: true,
            supervisor: { select: { firstName: true, lastName: true, email: true } },
            patient: { select: { birthDate: true, sex: true } },
          },
        }),
    verFotos
      ? prisma.eduPatient.findMany({
          where: delEgresado
            ? {
                institutionId,
                id: { in: patientIds },
                // 🔴 ws2-t1-c: el `where` de siempre O, solo para el dueño
                // egresado, sus pacientes por sus casos (portafolio-core).
                OR: [
                  eduPatientScopeWhere({ institutionId, scope: alcanceClinico, now }),
                  delEgresado,
                ],
              }
            : {
                ...eduPatientScopeWhere({ institutionId, scope: alcanceClinico, now }),
                id: { in: patientIds },
              },
          select: { id: true },
        })
      : Promise.resolve([]),
    // Cuántos casos tiene cada paciente EN TOTAL, de cualquier estudiante y
    // en cualquier estado: una foto suelta solo se asigna si es uno. Una
    // sola consulta agrupada; sin fotos que ver no se pregunta.
    verFotos
      ? prisma.eduCase.groupBy({
          by: ["patientId"],
          where: { institutionId, patientId: { in: patientIds } },
          _count: { _all: true },
        })
      : Promise.resolve([]),
    // El estado del estudiante, solo cuando mira el suyo: una baja ya no
    // alcanza a sus pacientes y la pantalla tiene que DECIRLO; al egresado
    // se le dice que conserva sus fotos (ws2-t1-c).
    alcanceClinico.kind === "own"
      ? prisma.eduStudent.findFirst({
          where: { institutionId, id: bitacora.studentId },
          select: { status: true },
        })
      : Promise.resolve(null),
  ]);
  const fotosCerradas = eduPortafolioFotosCerradas(
    alcanceClinico,
    ficha?.status ?? null,
    opciones.puedeVerFotos,
  );
  const egresadoConservaFotos = eduPortafolioEgresadoConservaFotos(
    alcanceClinico,
    ficha?.status ?? null,
    opciones.puedeVerFotos,
  );
  const extraPorCaso = new Map(extras.map((e) => [e.id, e]));
  const visibles = pacientesVisibles.map((p) => p.id);

  const leidas =
    visibles.length === 0
      ? []
      : await prisma.eduClinicalPhoto.findMany({
          where: {
            institutionId,
            patientId: { in: visibles },
            deletedAt: null,
            OR: [{ caseId: { in: caseIds } }, { caseId: null }],
          },
          orderBy: [{ capturedAt: "asc" }, { createdAt: "asc" }],
          // Una de más, para poder DECIR que el tope cortó.
          take: EDU_PORTAFOLIO_MAX_FOTOS + 1,
          select: {
            id: true,
            caseId: true,
            patientId: true,
            photoType: true,
            stage: true,
            capturedAt: true,
            storagePath: true,
            width: true,
            height: true,
          },
        });

  const fotosTruncadas = leidas.length > EDU_PORTAFOLIO_MAX_FOTOS;
  const fotos = leidas.slice(0, EDU_PORTAFOLIO_MAX_FOTOS);

  const casosPorPaciente = new Map(
    casosDelPaciente.map((g) => [g.patientId, g._count._all] as [string, number]),
  );
  const { porCaso: reparto, sinCasoFuera } = eduPortafolioRepartirFotos(
    elegibles.map((c) => ({
      id: c.id,
      patientId: c.patientId,
      abierto: c.openedAt,
      cerrado: extraPorCaso.get(c.id)?.closedAt ?? null,
    })),
    fotos,
    { casosPorPaciente, now },
  );

  // Solo se firman los enlaces de lo que VIAJA.
  const viajan = new Map<string, typeof leidas>();
  const retenidas = new Map<string, number>();
  const rutas: string[] = [];
  for (const [caseId, lista] of reparto) {
    const filtro = eduPortafolioFiltrarViaje(lista, puedeIncluirRestringidas);
    viajan.set(caseId, filtro.viajan);
    retenidas.set(caseId, filtro.retenidas);
    for (const f of filtro.viajan) rutas.push(f.storagePath);
  }
  const urls =
    rutas.length > 0 && eduStorageConfigured()
      ? await eduSignReadMany(rutas)
      : new Map<string, string>();

  // 🔴 Los comentarios del docente son texto libre: fuera por omisión y,
  // si se incluyen, con el nombre del paciente de ESE caso tachado.
  const incluirComentarios = opciones.incluirComentarios === true;
  const nombrePorCaso = new Map(elegibles.map((c) => [c.id, c.patientName]));
  const vigentes = new Map<string, EduPortafolioEvaluacion>();
  let hayComentarios = false;
  for (const g of bitacora.grades) {
    if (!g.current || !nombrePorCaso.has(g.caseId)) continue;
    const general = textoLimpio(g.comment);
    const criterios = g.items.map((i) => ({
      nombre: i.criterionName,
      peso: i.weightPercent,
      puntaje: i.scoreLabel,
      // Sin recortar: se recorta DESPUÉS de tachar (eduPortafolioArmarEvaluacion).
      comentario: textoLimpio(i.comment),
    }));
    if (general || criterios.some((c) => c.comentario)) hayComentarios = true;
    vigentes.set(
      g.caseId,
      eduPortafolioArmarEvaluacion(
        {
          puntaje: g.finalScoreLabel,
          escalaMax: g.scaleMax,
          rubrica: g.rubricName,
          docente: g.gradedByName,
          fecha: fechaCorta(new Date(g.gradedAt), zona),
          comentario: general,
          criterios,
        },
        { incluirComentarios, nombresPaciente: [nombrePorCaso.get(g.caseId)] },
      ),
    );
  }

  const casos: EduPortafolioCaso[] = elegibles.map((c) => {
    const extra = extraPorCaso.get(c.id);
    const abierto = new Date(c.openedAt);
    const fotosCaso: EduPortafolioFoto[] = (viajan.get(c.id) ?? []).map((f) => ({
      id: f.id,
      stage: f.stage as EduPhotoStage,
      photoType: f.photoType as EduPhotoType,
      clase: eduPortafolioFotoClase(f.photoType),
      capturedAt: f.capturedAt.toISOString(),
      capturedLabel: fechaCorta(f.capturedAt, zona),
      width: f.width,
      height: f.height,
      url: urls.get(f.storagePath) ?? "",
    }));
    return {
      id: c.id,
      status: c.status,
      statusLabel: EDU_CASE_STATUS_LABELS[c.status] ?? c.status,
      terminado: c.status === "COMPLETED",
      paciente: eduPortafolioPaciente({
        folio: c.patientFolio,
        sex: extra?.patient.sex ?? null,
        // La edad es la del paciente AL ABRIR el caso, no la de hoy: un
        // portafolio se lee años después.
        ageYears: eduAgeYears(extra?.patient.birthDate ?? null, abierto),
      }),
      folio: c.patientFolio,
      procedimiento: c.procedureName,
      // «Periodoncia · Periodoncia» no dice nada: la categoría solo sale si añade algo.
      categoria: mismoTexto(c.procedureCategory, c.programName) ? null : c.procedureCategory,
      especialidad: c.programName,
      abierto: c.openedAt,
      abiertoLabel: fechaCorta(abierto, zona),
      cerradoLabel: extra?.closedAt ? fechaCorta(extra.closedAt, zona) : null,
      supervisor: extra?.supervisor ? personName(extra.supervisor) : null,
      evaluacion: vigentes.get(c.id) ?? null,
      fotos: fotosCaso,
      fotosRetenidas: retenidas.get(c.id) ?? 0,
    };
  });

  // Los terminados primero y, dentro, del más reciente al más antiguo: es
  // el orden en que se ofrecen para elegir.
  const cierre = (id: string) => extraPorCaso.get(id)?.closedAt?.getTime() ?? 0;
  casos.sort(
    (a, b) =>
      Number(b.terminado) - Number(a.terminado) ||
      cierre(b.id) - cierre(a.id) ||
      b.abierto.localeCompare(a.abierto),
  );

  const escuela = opciones.escuela;
  return {
    studentId: bitacora.studentId,
    estudiante: bitacora.studentName,
    matricula: bitacora.matricula,
    especialidad: bitacora.programName,
    generacion: bitacora.cohortName,
    semestre: bitacora.semester,
    escuela: escuela.name,
    escuelaLugar:
      (mismoTexto(escuela.city, escuela.state)
        ? escuela.city
        : [escuela.city, escuela.state].filter(Boolean).join(", ")) || null,
    logoUrl: logoSeguro(escuela.logoUrl),
    fechaLabel: fechaLarga(now, zona),
    urlsCaducanEn: new Date(now.getTime() + EDU_SIGNED_URL_TTL_SECONDS * 1000).toISOString(),

    casosTerminados: casos.filter((c) => c.terminado).length,
    // Lo solo asignado todavía no empezó: no está «en curso».
    casosEnCurso: casos.filter((c) => !c.terminado && c.status !== "ASSIGNED").length,
    horasLabel: bitacora.hoursLabel,
    promedioLabel: bitacora.averageLabel,
    promedioEscalaMax: bitacora.averageScaleMax,

    requisitos: bitacora.requirements.map((r) => ({
      nombre: r.name,
      hechos: r.doneCount,
      pedidos: r.requiredCount,
      cumplido: r.met,
      desdeSemestre:
        !r.met && r.semesterFrom !== null && bitacora.semester < r.semesterFrom
          ? r.semesterFrom
          : null,
    })),
    casos,
    casosFuera: Math.max(0, bitacora.casesTotal - casos.length),

    puedeIncluirRestringidas,
    sinPermisoDeFotos: opciones.puedeVerFotos !== true,
    fotosTruncadas,
    fotosSinCasoFuera: sinCasoFuera,
    fotosCerradas,
    egresadoConservaFotos,
    esPropio: alcanceClinico.kind === "own",
    comentariosIncluidos: incluirComentarios && hayComentarios,
    hayComentarios,
  };
}

/**
 * El id de la ficha de estudiante de quien tiene la sesión, o null.
 * Es lo que convierte «Mi portafolio» en una dirección concreta.
 */
export async function getEduPortafolioPropio(ctx: EduClinicaContext): Promise<string | null> {
  const institutionId = ctx?.institutionId;
  const scope = eduVisibility(ctx, "cases");
  if (!institutionId || scope.kind !== "own") return null;
  const yo = await prisma.eduStudent.findFirst({
    where: eduStudentScopeWhere({ institutionId, scope }),
    select: { id: true },
  });
  return yo?.id ?? null;
}

export interface EduPortafolioExportInput {
  caseIds?: unknown;
  conRestringidas?: unknown;
  conComentarios?: unknown;
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * DEJA EL RENGLÓN EN LA BITÁCORA DE ACCESOS.
 *
 * El documento se arma en el navegador (se imprime o se guarda como PDF),
 * así que el servidor no ve salir ningún archivo: la pantalla avisa aquí
 * justo antes de abrir el diálogo de impresión. Se escribe con el ayudante
 * de siempre (`eduAudit`): un renglón por el portafolio y uno por cada caso
 * que entró, con su paciente, para que la bitácora del paciente también
 * pueda contestar «¿sus imágenes salieron en algún documento?».
 *
 * 🔴 No se le cree al cliente nada que importe: el estudiante se busca
 * DENTRO del alcance y los casos se vuelven a leer de la base.
 */
export async function registrarEduPortafolioExport(
  ctx: EduClinicaContext & EduAuditActor,
  studentId: string,
  input: EduPortafolioExportInput,
  now: Date = new Date(),
): Promise<{ casos: number }> {
  const institutionId = ctx?.institutionId;
  if (!institutionId || typeof institutionId !== "string") {
    throw new EduPadronError("Sesión de instituto no válida.", 401);
  }
  const scope = eduVisibility(ctx, "cases");
  const id = eduCleanId(studentId);
  if (!id || eduScopeIsEmpty(scope)) {
    throw new EduPadronError("Ese estudiante no existe o no te toca.", 404);
  }
  const alumno = await prisma.eduStudent.findFirst({
    where: { ...eduStudentScopeWhere({ institutionId, scope, now }), id },
    select: { id: true, matricula: true },
  });
  if (!alumno) throw new EduPadronError("Ese estudiante no existe o no te toca.", 404);

  const pedidos = Array.isArray(input?.caseIds)
    ? Array.from(
        new Set(
          input.caseIds
            .map((c) => (typeof c === "string" ? eduCleanId(c) : null))
            .filter((c): c is string => Boolean(c)),
        ),
      ).slice(0, EDU_PORTAFOLIO_MAX_CASOS)
    : [];

  const casos =
    pedidos.length === 0
      ? []
      : await prisma.eduCase.findMany({
          where: { institutionId, studentId: alumno.id, id: { in: pedidos } },
          select: { id: true, patientId: true },
        });

  const meta = { ip: input?.ip ?? null, userAgent: input?.userAgent ?? null };
  const conRostro = input?.conRestringidas === true && scope.kind === "all";

  await eduAudit(ctx, {
    action: "export",
    entity: "student",
    entityId: alumno.id,
    after: {
      formato: "portafolio",
      matricula: alumno.matricula,
      casos: casos.length,
      fotosDeRostro: conRostro ? "incluidas por dirección" : "no",
      comentariosDelDocente: input?.conComentarios === true ? "incluidos" : "no",
    },
    ...meta,
  });

  // De cinco en cinco: el pooler no aguanta una ráfaga.
  for (let i = 0; i < casos.length; i += 5) {
    await Promise.all(
      casos.slice(i, i + 5).map((c) =>
        eduAudit(ctx, {
          action: "export",
          entity: "case",
          entityId: c.id,
          patientId: c.patientId,
          after: { formato: "portafolio", estudiante: alumno.matricula },
          ...meta,
        }),
      ),
    );
  }

  return { casos: casos.length };
}
