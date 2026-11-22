import { NextRequest, NextResponse } from "next/server";
import { deudaInvoiceWhere } from "@/lib/dinero/ingresos.server";
import { candidatasNoExigibles, loQueAunNoSeDebe, loQueAunNoSeDebePorPaciente, pacientesQueYaNoDeben } from "@/lib/dinero/lo-que-se-debe.server";
import { Prisma, PatientStatus, Gender } from "@prisma/client";
import { getAuthContext, buildPatientWhere } from "@/lib/auth-context";
import { prisma } from "@/lib/prisma";
import { getPatientVisibility } from "@/lib/branches";
import { getPatientQuota } from "@/lib/patient-quota";
import {
  nextPatientNumber,
  withPatientNumberRetry,
  PatientNumberExhaustedError,
} from "@/lib/patients/next-patient-number";
import { validateCurpRecord, type CurpStatusValue } from "@/lib/validators/curp";
import { canSeePatient, normalizeVisibleUserIds } from "@/lib/patient-visibility";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { logMutation } from "@/lib/audit";
import { revalidateAfter } from "@/lib/cache/revalidate";
import { stripPatientSecrets } from "@/lib/patient-secrets";
import { linkOrphanThreadsToPatient } from "@/lib/whatsapp/inbox-log";
import {
  parseGenderFilter,
  patientSearchTokens,
  matchesDebtFilter,
  isDebtFilterActive,
} from "@/lib/patients/patient-search-core";
import { findPatientIdsBySearch } from "@/lib/patients/patient-search";
import { splitPatientDuplicates, validatePatientCreateBody } from "@/lib/patients/patient-create-core";
import { ESTADOS_DE_VISITA, ultimaVisita } from "@/lib/patients/ultima-visita";
import { firmarFotosDePacientes } from "@/lib/patients/foto-perfil";

export const dynamic = "force-dynamic";

/**
 * GET /api/patients
 *
 * Compat: si la request NO incluye `?v=2` ni filtros nuevos, devuelve el
 * array legacy de patients (lo que esperan combobox, modales, etc.).
 *
 * Si llega `?v=2`, devuelve el nuevo shape para la lista de
 * /dashboard/patients:
 *   { patients: PatientRow[], total, stats, hasMore, nextCursor }
 *
 * Query params (v=2):
 *   search       fuzzy match firstName/lastName/email/phone/patientNumber
 *   status       active | inactive | archived
 *   quickFilter  debt | vip | nextAppt | birthdayWeek | noContact6m
 *   ageMin/Max   rango edad en años
 *   gender       M,F,OTHER (multi-comma; acepta los alias MALE/FEMALE)
 *   doctorId     primaryDoctor.id
 *   tags         comma-separated, hasSome
 *   hasDebt      true | false
 *   visitFrom/To rango ISO date para última visita
 *   sort         "col:asc" | "col:desc" — col ∈ name|lastVisit|balance|createdAt|nextAppointment|patientNumber
 *   limit        default 30, máx 100
 *   cursor       cuid del último patient de la página previa
 */
export async function GET(req: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  // Permiso granular (P1-3): "Ver lista de pacientes". El POST de aquí abajo y
  // todo /api/patients/[id] ya lo exigían; este GET era la única puerta del
  // padrón sin gate. La pantalla redirige, pero un `fetch('/api/patients?v=2')`
  // devolvía nombre, teléfono, email y saldo de la clínica entera. Va ANTES del
  // reparto legacy/v2 para cubrir las dos formas de la respuesta.
  const deniedPerm = denyIfMissingPermission(ctx, "patients.view");
  if (deniedPerm) return deniedPerm;

  const sp = req.nextUrl.searchParams;
  const isV2 = sp.get("v") === "2";

  if (!isV2) {
    return legacyHandler(ctx, sp);
  }

  // ─── v2: nuevo shape ───
  return v2Handler(ctx, sp);
}

/* ──────────────────────────────────────────────────────────────────────
 * Handler v2 — nuevo shape para /dashboard/patients lista
 * ────────────────────────────────────────────────────────────────────── */
async function v2Handler(
  ctx: NonNullable<Awaited<ReturnType<typeof getAuthContext>>>,
  sp: URLSearchParams,
) {
  const search = sp.get("search")?.trim() ?? "";
  const statusRaw = sp.get("status");
  const quickFilter = sp.get("quickFilter");
  const ageMin = parseIntOrNull(sp.get("ageMin"));
  const ageMax = parseIntOrNull(sp.get("ageMax"));
  // 31 — el enum de la base es M | F | OTHER. El cajón de filtros mandaba
  // MALE/FEMALE: Prisma lanzaba PrismaClientValidationError y la lista ENTERA
  // devolvía 500 ("elijo Masculino y la pantalla se rompe"). parseGenderFilter
  // traduce los alias históricos —siguen llegando de URLs guardadas y de
  // pestañas con el bundle viejo— y TIRA lo que no reconoce, que es lo que
  // impide que un `?gender=cualquierCosa` vuelva a tumbar el padrón.
  const genders = parseGenderFilter(sp.get("gender"));
  const doctorId = sp.get("doctorId");
  const source = sp.get("source") ?? "";
  const tagsParam = sp.get("tags") ?? "";
  const tags = tagsParam ? tagsParam.split(",").filter(Boolean) : [];
  const hasDebt = sp.get("hasDebt");
  const visitFrom = sp.get("visitFrom");
  const visitTo = sp.get("visitTo");
  const sortParam = sp.get("sort") ?? "createdAt:desc";
  const limit = Math.min(Math.max(parseInt(sp.get("limit") ?? "30", 10) || 30, 1), 100);
  // Página 1-indexed. El cliente envía ?page=N — antes el endpoint solo
  // soportaba cursor (`?cursor=<id>`), nunca leía page → cualquier click
  // en "Siguiente" devolvía la misma primera página.
  const page = Math.max(1, parseInt(sp.get("page") ?? "1", 10) || 1);

  const status = statusRaw
    ? (statusRaw.toUpperCase() as PatientStatus)
    : null;

  // MULTI-CLÍNICA · FASE 2 — sedes cuyos pacientes puede LEER esta sesión.
  // Con el flag apagado es [ctx.clinicId] y la query queda igual que siempre.
  const visibility = await getPatientVisibility(ctx.clinicId);

  const where: Prisma.PatientWhereInput = buildPatientWhere(ctx, {}, visibility.clinicIds);
  if (status && ["ACTIVE", "INACTIVE", "ARCHIVED"].includes(status)) {
    where.status = status;
  }
  // Búsqueda por TOKENS: "Juan Perez Lopez" debe encontrar a quien tiene
  // firstName="Juan" / lastName="Perez Lopez". Antes se hacía OR del término
  // COMPLETO en cada campo, así que ninguna columna sola contenía la frase entera
  // (pero "Perez Lopez" sí). Ahora cada token debe matchear en ALGÚN campo (AND de
  // ORs) → el orden da igual ("Lopez Juan" también encuentra). Se usa where.AND y
  // NO where.OR a propósito: así no se pisa el scope de visibilidad que
  // buildPatientWhere fija en where.AND (doctores + visibleUserIds); el spread de
  // `prev` de abajo lo conserva. Prisma combina clinicId + (AND scope) +
  // (AND tokens) todos con AND.
  //
  // 38 — Y ADEMÁS SIN ACENTOS Y CON EL TELÉFONO NORMALIZADO. `mode:
  // "insensitive"` es ILIKE: arregla las mayúsculas y NO los acentos, así que
  // "Perez" devolvía cero con "Pérez" en la ficha; y el teléfono se guarda como
  // lo teclea recepción ("+52 55 1234 5678"), así que pegar "5512345678" —el
  // número copiado de WhatsApp— tampoco encontraba nada. Las dos
  // normalizaciones van DENTRO de la consulta (ver patient-search.ts, mismo
  // movimiento que el emparejamiento por teléfono del Inbox).
  //
  // El resultado entra como un `id IN (...)` más dentro de where.AND, así que
  // el scope de tenant y visibilidad que fija buildPatientWhere NO se mueve de
  // sitio: esto solo ESTRECHA lo que ya se podía ver.
  const rawTokens = search.split(/\s+/).filter(Boolean);
  const searchTokens = patientSearchTokens(search);
  // La condición mira los términos CRUDOS: si alguien teclea solo comodines de
  // LIKE ("%"), la normalización los deja fuera y sin este detalle el buscador
  // se saltaría el filtro entero y devolvería el padrón completo — el mismo
  // fallo que el del hallazgo 41, por otra puerta. Con términos crudos pero sin
  // términos normalizados, matchIds sale null y manda el criterio de siempre.
  if (rawTokens.length) {
    const prev = Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : [];
    const matchIds = await findPatientIdsBySearch({
      clinicIds: visibility.clinicIds,
      tokens: searchTokens,
    });
    where.AND = [
      ...prev,
      // `null` = la consulta normalizada no se pudo hacer (motor distinto,
      // permisos). Se cae al criterio de SIEMPRE —el término crudo, sin
      // normalizar— en vez de devolver una lista vacía: peor que no encontrar
      // a "Pérez" sin acento es no encontrar a nadie.
      ...(matchIds !== null
        ? [{ id: { in: matchIds } } as Prisma.PatientWhereInput]
        : rawTokens.map((tok): Prisma.PatientWhereInput => ({
            OR: [
              { firstName: { contains: tok, mode: "insensitive" } },
              { lastName: { contains: tok, mode: "insensitive" } },
              { email: { contains: tok, mode: "insensitive" } },
              { phone: { contains: tok, mode: "insensitive" } },
              { patientNumber: { contains: tok, mode: "insensitive" } },
            ],
          }))),
    ];
  }
  if (genders.length > 0) {
    where.gender = { in: genders as Gender[] };
  }
  if (doctorId) {
    where.primaryDoctorId = doctorId;
  }
  if (source) {
    where.source = source;
  }
  if (quickFilter === "vip") {
    where.tags = { hasSome: ["VIP", ...tags] };
  } else if (tags.length > 0) {
    where.tags = { hasSome: tags };
  }

  // Edad → rango fechas dob
  const today = new Date();
  if (ageMin !== null) {
    const maxBirthDate = new Date(today);
    maxBirthDate.setFullYear(today.getFullYear() - ageMin);
    where.dob = { ...((where.dob as Prisma.DateTimeNullableFilter) ?? {}), lte: maxBirthDate };
  }
  if (ageMax !== null) {
    const minBirthDate = new Date(today);
    minBirthDate.setFullYear(today.getFullYear() - ageMax - 1);
    where.dob = { ...((where.dob as Prisma.DateTimeNullableFilter) ?? {}), gte: minBirthDate };
  }

  // Quick filters / sort post-fetch
  let quickPostFetch:
    | "debt"
    | "nextAppt"
    | "birthdayWeek"
    | "noContact6m"
    | null = null;
  if (quickFilter === "debt" || quickFilter === "nextAppt" || quickFilter === "birthdayWeek" || quickFilter === "noContact6m") {
    quickPostFetch = quickFilter;
  }
  const visitFromDate = visitFrom ? new Date(visitFrom) : null;
  const visitToDate = visitTo ? new Date(visitTo) : null;

  const [sortCol, sortDirRaw] = sortParam.split(":");
  const sortDir: "asc" | "desc" = sortDirRaw === "asc" ? "asc" : "desc";
  const sortableInDB = new Set(["name", "createdAt", "patientNumber"]);
  const orderBy: Prisma.PatientOrderByWithRelationInput[] = (() => {
    if (sortCol === "name") return [{ firstName: sortDir }, { lastName: sortDir }];
    if (sortableInDB.has(sortCol)) {
      return [{ [sortCol]: sortDir } as Prisma.PatientOrderByWithRelationInput];
    }
    return [{ createdAt: "desc" }];
  })();

  // Si el sort/filter requiere post-fetch (balance, debt, lastVisit, etc.)
  // necesitamos todos los rows que matchean el WHERE para ordenar/contar
  // bien antes de paginar. 5000 cubre 99% de las clínicas; las grandes
  // pueden subir el límite si es necesario.
  const needsPostFetch =
    !!quickPostFetch ||
    !!visitFromDate ||
    !!visitToDate ||
    ["balance", "lastVisit", "nextAppointment"].includes(sortCol) ||
    // 41 — antes esto solo contemplaba la rama "En cero": con "Con deuda: Sí"
    // no se pedía el post-fetch, no se filtraba nada y la chip se marcaba como
    // filtro activo mientras devolvía el padrón entero.
    isDebtFilterActive(hasDebt);
  const dbFetchTake = needsPostFetch ? 5000 : limit;
  const dbFetchSkip = needsPostFetch ? 0 : (page - 1) * limit;

  /* ─── 1ª query: lista + relaciones ─── */
  const queryArgs: Prisma.PatientFindManyArgs = {
    where,
    orderBy,
    include: {
      primaryDoctor: {
        select: { id: true, firstName: true, lastName: true, color: true },
      },
      // ⚠️ FASE 2: citas y facturas se filtran por la sede ACTIVA aunque el
      // paciente venga prestado de otra sede. Antes no hacía falta el
      // clinicId (un paciente sólo podía tener citas/facturas de su única
      // clínica); al compartir pacientes esa suposición se rompe y sin este
      // filtro la lista mostraría la próxima cita y el saldo de la OTRA sede.
      // Cada sucursal cobra y agenda por separado. Para un paciente propio el
      // filtro es no-op.
      appointments: {
        where: {
          clinicId: ctx.clinicId,
          startsAt: { gte: today },
          status: { notIn: ["CANCELLED", "NO_SHOW"] },
        },
        orderBy: { startsAt: "asc" },
        take: 1,
        select: { id: true, startsAt: true, status: true, type: true },
      },
      // Los expedientes SÍ son contenido clínico compartido: la última visita
      // puede haber sido en la otra sede y eso es justo lo que se quiere ver.
      records: {
        orderBy: { visitDate: "desc" },
        take: 1,
        select: { visitDate: true },
      },
      // Saldo del paciente para la columna "Saldo", el filtro "Con deuda",
      // hasDebt y el sort por balance: la deuda ÚNICA (ws1-t2, lib/dinero) —
      // facturas emitidas con saldo, ni CANCELADAS (cancelar solo cambia el
      // status y DEJA el balance) ni BORRADORES (aún no se le cobran a nadie),
      // igual que Finanzas, Reportes, CRM e Inicio.
      invoices: {
        where: deudaInvoiceWhere(ctx.clinicId),
        select: { id: true, balance: true },
      },
    },
    take: dbFetchTake,
    skip: dbFetchSkip,
  };

  let rawPatients: Array<Prisma.PatientGetPayload<{
    include: {
      primaryDoctor: { select: { id: true; firstName: true; lastName: true; color: true } };
      appointments: { select: { id: true; startsAt: true; status: true; type: true } };
      records: { select: { visitDate: true } };
      invoices: { select: { id: true; balance: true } };
    };
  }>>;
  try {
    rawPatients = (await prisma.patient.findMany(queryArgs)) as typeof rawPatients;
  } catch (err) {
    console.error("[GET /api/patients?v=2]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }

  /* ─── 2ª query: stats agregadas ─── */
  // Los conteos de PACIENTES siguen al mismo set que la lista (si no, el
  // "total" del encabezado no cuadraría con las filas). Los agregados de
  // facturas/citas de más abajo se quedan en ctx.clinicId a propósito.
  const baseStatsWhere = buildPatientWhere(ctx, {}, visibility.clinicIds);
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);
  const prevMonthStart = new Date(monthStart);
  prevMonthStart.setMonth(prevMonthStart.getMonth() - 1);
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayEnd = new Date(todayStart);
  todayEnd.setDate(todayEnd.getDate() + 1);
  const weekEnd = new Date(todayStart);
  weekEnd.setDate(weekEnd.getDate() + 7);

  // El cupo del plan va en su PROPIO batch (el de stats ya trae 10 queries) y
  // arranca en paralelo con ellas. Es clinic-wide a propósito: NO puede salir de
  // `stats.total`, que pasa por buildPatientWhere y se recorta por la
  // visibilidad del usuario — a un DOCTOR le mostraría un número menor y el
  // contador mentiría sobre el consumo real de la clínica.
  const [statCounts, quota] = await Promise.all([
    Promise.all([
      prisma.patient.count({ where: baseStatsWhere }),
      prisma.patient.count({ where: { ...baseStatsWhere, status: "ACTIVE" } }),
      prisma.patient.count({ where: { ...baseStatsWhere, status: "INACTIVE" } }),
      prisma.patient.count({ where: { ...baseStatsWhere, status: "ARCHIVED" } }),
      prisma.patient.count({
        where: { ...baseStatsWhere, createdAt: { gte: monthStart } },
      }),
      prisma.patient.count({
        where: {
          ...baseStatsWhere,
          createdAt: { gte: prevMonthStart, lt: monthStart },
        },
      }),
      // KPIs "pacientes con deuda" / "monto adeudado": mismo criterio que el
      // include de arriba — ni canceladas ni borradores.
      // ws1-t1 (C-92): de los pacientes que ESTE usuario ve (el mismo set que la lista), no de toda la
      // clínica: un doctor con 8 pacientes veía «Con deuda 40».
      prisma.invoice.aggregate({
        where: { AND: [deudaInvoiceWhere(ctx.clinicId), { patient: baseStatsWhere }] },
        _sum: { balance: true },
      }),
      prisma.invoice.findMany({
        where: { AND: [deudaInvoiceWhere(ctx.clinicId), { patient: baseStatsWhere }] },
        select: { patientId: true },
        distinct: ["patientId"],
      }),
      prisma.appointment.count({
        where: {
          clinicId: ctx.clinicId,
          startsAt: { gte: todayStart, lt: todayEnd },
          status: { notIn: ["CANCELLED", "NO_SHOW"] },
        },
      }),
      prisma.appointment.count({
        where: {
          clinicId: ctx.clinicId,
          startsAt: { gte: todayStart, lt: weekEnd },
          status: { notIn: ["CANCELLED", "NO_SHOW"] },
        },
      }),
    ]),
    getPatientQuota(ctx.clinicId),
  ]);

  const [
    totalCount,
    activeCount,
    inactiveCount,
    archivedCount,
    newThisMonth,
    newPrevMonth,
    debtAggregate,
    distinctDebtPatients,
    nextApptToday,
    nextApptWeek,
  ] = statCounts;

  // Lo que aún no se debe (decisiones de Rafael, 26-oct-2026): de una nota de plan, lo aceptado sin
  // hacer; de ortodoncia «Precio total a plazos», lo que no vence. Lo mismo que Caja, Finanzas y la
  // cabecera de la ficha. Solo se miran las facturas candidatas (notas de plan y principales de
  // ortodoncia), leídas una vez; sin ellas, nada cambia.
  const candidatas = await candidatasNoExigibles(ctx.clinicId);
  const [deLaLista, deLosKpis] = candidatas.length
    ? await Promise.all([
        loQueAunNoSeDebe(ctx.clinicId, { candidatas, ids: rawPatients.flatMap((p) => p.invoices.map((i) => i.id)) }),
        loQueAunNoSeDebe(ctx.clinicId, { candidatas, filtro: { patient: baseStatsWhere } }),
      ])
    : [null, null];
  const noSeDebe = (id: string) => deLaLista?.porFactura[id] ?? 0;
  // «Con deuda»: quien solo debía lo que aún no se debe deja de contar.
  let sinDeudaDeVerdad = 0;
  if (deLosKpis && deLosKpis.total > 0) {
    sinDeudaDeVerdad = (await pacientesQueYaNoDeben(ctx.clinicId, await loQueAunNoSeDebePorPaciente(ctx.clinicId, deLosKpis))).size;
  }

  const stats = {
    total: totalCount,
    active: activeCount,
    inactive: inactiveCount,
    archived: archivedCount,
    newThisMonth,
    newPrevMonth,
    newPctDelta:
      newPrevMonth > 0
        ? Math.round(((newThisMonth - newPrevMonth) / newPrevMonth) * 100)
        : newThisMonth > 0
        ? 100
        : 0,
    withDebt: Math.max(0, distinctDebtPatients.length - sinDeudaDeVerdad),
    withDebtAmount: Math.max(0, Math.round(((debtAggregate._sum.balance ?? 0) - (deLosKpis?.total ?? 0)) * 100) / 100),
    nextAppointmentsToday: nextApptToday,
    nextAppointmentsWeek: nextApptWeek,
  };

  // ws1-t1 (C-93): la última cita ATENDIDA de cada paciente de la página, en UNA consulta. «Última visita»
  // salía solo de la última nota clínica y decía «Nunca» a quien vino y no tiene nota.
  const citasAtendidas = rawPatients.length
    ? await prisma.appointment
        .groupBy({
          by: ["patientId"],
          where: {
            clinicId: ctx.clinicId,
            patientId: { in: rawPatients.map((p) => p.id) },
            status: { in: [...ESTADOS_DE_VISITA] },
            // Una «visita» ya pasó: una cita futura marcada Completada por error no es la última visita.
            startsAt: { lte: new Date() },
          },
          _max: { startsAt: true },
        })
        .catch((e) => {
          console.error("[GET /api/patients?v=2] última cita atendida:", e);
          return [] as Array<{ patientId: string; _max: { startsAt: Date | null } }>;
        })
    : [];
  const ultimaCitaAtendida = new Map(citasAtendidas.map((c) => [c.patientId, c._max.startsAt]));

  /* ─── enriquecer + filtrar/sort post-fetch ─── */
  const SIX_MONTHS_MS = 1000 * 60 * 60 * 24 * 180;
  const enriched = rawPatients.map((p) => {
    // Lo que se debe de verdad (26-oct): saldo − lo que aún no se debe; las demás facturas, enteras.
    const balance = Math.round(p.invoices.reduce((sum, inv) => sum + (inv.balance ?? 0) - noSeDebe(inv.id), 0) * 100) / 100;
    const nextAppointment = p.appointments[0]
      ? {
          id: p.appointments[0].id,
          startsAt: p.appointments[0].startsAt.toISOString(),
          status: p.appointments[0].status,
          type: p.appointments[0].type,
        }
      : null;
    const lastVisit = ultimaVisita(p.records[0]?.visitDate, ultimaCitaAtendida.get(p.id));
    const age = p.dob ? calcAge(p.dob) : null;
    const fullName = `${p.firstName} ${p.lastName}`.trim();
    return {
      id: p.id,
      patientNumber: p.patientNumber,
      firstName: p.firstName,
      lastName: p.lastName,
      fullName,
      email: p.email,
      phone: p.phone,
      dob: p.dob ? p.dob.toISOString() : null,
      age,
      gender: p.gender,
      tags: p.tags,
      isVip: p.tags.includes("VIP"),
      status: p.status,
      source: p.source,
      lifecycleStage: p.lifecycleStage,
      lastVisit,
      nextAppointment,
      balance,
      assignedDoctor: p.primaryDoctor
        ? {
            id: p.primaryDoctor.id,
            firstName: p.primaryDoctor.firstName,
            lastName: p.primaryDoctor.lastName,
            color: p.primaryDoctor.color,
          }
        : null,
      // FASE 2 — sede de ORIGEN cuando el paciente viene prestado de otra
      // sucursal vinculada. null para los propios (el badge no se pinta).
      // El nombre sale del server: el cliente nunca resuelve ids de clínica.
      originClinicName:
        p.clinicId === ctx.clinicId ? null : visibility.otherClinicNames[p.clinicId] ?? null,
      createdAt: p.createdAt.toISOString(),
    };
  });

  let filtered = enriched;
  if (quickPostFetch === "debt") filtered = filtered.filter((p) => p.balance > 0);
  if (quickPostFetch === "nextAppt") filtered = filtered.filter((p) => p.nextAppointment !== null);
  if (quickPostFetch === "noContact6m") {
    filtered = filtered.filter((p) => {
      if (!p.lastVisit) return true;
      return Date.now() - new Date(p.lastVisit).getTime() > SIX_MONTHS_MS;
    });
  }
  if (quickPostFetch === "birthdayWeek") {
    filtered = filtered.filter((p) => isBirthdayThisWeek(p.dob));
  }
  // 41 — las DOS ramas: "Sí" (saldo > 0) y "En cero". Solo existía la segunda.
  if (isDebtFilterActive(hasDebt)) {
    filtered = filtered.filter((p) => matchesDebtFilter(hasDebt, p.balance));
  }
  if (visitFromDate || visitToDate) {
    filtered = filtered.filter((p) => {
      if (!p.lastVisit) return false;
      const v = new Date(p.lastVisit);
      if (visitFromDate && v < visitFromDate) return false;
      if (visitToDate && v > visitToDate) return false;
      return true;
    });
  }

  if (sortCol === "balance") {
    filtered.sort((a, b) =>
      sortDir === "asc" ? a.balance - b.balance : b.balance - a.balance,
    );
  } else if (sortCol === "lastVisit") {
    filtered.sort((a, b) => {
      const av = a.lastVisit ? new Date(a.lastVisit).getTime() : 0;
      const bv = b.lastVisit ? new Date(b.lastVisit).getTime() : 0;
      return sortDir === "asc" ? av - bv : bv - av;
    });
  } else if (sortCol === "nextAppointment") {
    filtered.sort((a, b) => {
      const av = a.nextAppointment ? new Date(a.nextAppointment.startsAt).getTime() : Infinity;
      const bv = b.nextAppointment ? new Date(b.nextAppointment.startsAt).getTime() : Infinity;
      return sortDir === "asc" ? av - bv : bv - av;
    });
  }

  // Cuando hay post-fetch (sort/filter no DB), `filtered` es el set
  // completo: el total es filtered.length y la página se rebana acá.
  // Cuando NO hay post-fetch, ya pedimos a la DB con skip+take correctos:
  // `filtered` ya es la página, y el total viene del count() abajo.
  let total: number;
  let pageSlice: typeof filtered;
  if (needsPostFetch) {
    total = filtered.length;
    const skip = (page - 1) * limit;
    pageSlice = filtered.slice(skip, skip + limit);
  } else {
    pageSlice = filtered;
    total = await prisma.patient.count({ where });
  }
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const hasMore = page < totalPages;

  // ws1-t5: foto de perfil firmada SOLO para la página que se manda (≤ limit filas), en UNA llamada
  // a Storage. La clínica que se comprueba es la de la fila (un prestado guarda su foto en su sede).
  const filaCruda = new Map(rawPatients.map((p) => [p.id, p]));
  const fotos = await firmarFotosDePacientes(
    pageSlice.map((p) => ({
      id: p.id,
      clinicId: filaCruda.get(p.id)?.clinicId ?? "",
      photoUrl: filaCruda.get(p.id)?.photoUrl ?? null,
    })),
  );
  const paginaConFoto = pageSlice.map((p, i) => ({ ...p, fotoUrl: fotos[i] }));

  return NextResponse.json({
    // P1-N1, defensa en profundidad. HOY es no-op: `enriched` se arma campo por
    // campo, sin `...p`, así que nunca llevó `portalToken`. Se deja porque esa
    // proyección es exactamente el tipo de código que alguien "simplifica" a un
    // `...p` un martes, y ahí el token se iría al navegador multiplicado por las
    // 50 filas de la página. El que SÍ filtraba es el handler legacy de abajo.
    patients: stripPatientSecrets(paginaConFoto),
    total,
    page,
    pageSize: limit,
    totalPages,
    stats,
    // Cupo de pacientes del PLAN (clinic-wide, ver comentario del batch). El
    // cliente pinta el chip "X/N pacientes" sólo si `unlimited` es false.
    quota,
    hasMore,
    nextCursor: null,
  });
}

/* ──────────────────────────────────────────────────────────────────────
 * Handler legacy — devuelve array de patients tal cual estaba antes.
 * Lo usan combobox, modales de creación, etc.
 *
 * ⛔ FASE 2 — este handler NO se amplía a las sedes vinculadas, a propósito.
 * Alimenta flujos de CREACIÓN (combobox de nueva cita, chequeo de duplicados
 * al dar de alta), y crear sigue siendo estrictamente local a la sede: una
 * cita/factura nace en la clínica activa y su POST valida que el paciente sea
 * de ella. Si aquí devolviéramos pacientes prestados, el usuario los vería en
 * el selector y el alta reventaría con "paciente no encontrado".
 * La regla de la Fase 2: se comparte NAVEGAR el expediente, no crear sobre él.
 * ────────────────────────────────────────────────────────────────────── */
async function legacyHandler(
  ctx: NonNullable<Awaited<ReturnType<typeof getAuthContext>>>,
  sp: URLSearchParams,
) {
  const search = sp.get("search");
  const status = sp.get("status");
  const limit = Math.min(Math.max(parseInt(sp.get("limit") ?? "100", 10), 1), 500);
  const skip = Math.max(parseInt(sp.get("skip") ?? "0", 10), 0);

  const patients = await prisma.patient.findMany({
    where: buildPatientWhere(ctx, {
      ...(status && { status: status as PatientStatus }),
      // ws1-t1 (N-49, tercera ronda): palabra por palabra. Con la frase entera contra cada columna, «Rosa Quiroz»
      // no encontraba a nadie (firstName «Rosa» no contiene «Rosa Quiroz»). Cada palabra tiene que aparecer en
      // alguna columna: es la misma lectura que la búsqueda de la lista (v=2) y de Ctrl K.
      ...(search?.trim() && {
        AND: palabrasDeBusqueda(search).map((tok) => ({
          OR: [
            { firstName: { contains: tok, mode: "insensitive" as const } },
            { lastName: { contains: tok, mode: "insensitive" as const } },
            { email: { contains: tok, mode: "insensitive" as const } },
            { phone: { contains: tok, mode: "insensitive" as const } },
            { patientNumber: { contains: tok, mode: "insensitive" as const } },
          ],
        })),
      }),
    }),
    include: {
      primaryDoctor: { select: { id: true, firstName: true, lastName: true, color: true } },
      appointments: { orderBy: { startsAt: "desc" }, take: 1, select: { startsAt: true, status: true } },
      _count: { select: { appointments: true } },
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    skip,
  });

  return NextResponse.json(stripPatientSecrets(patients));
}

/* ─── helpers ─── */

function parseIntOrNull(v: string | null): number | null {
  if (!v) return null;
  const n = parseInt(v, 10);
  return isNaN(n) ? null : n;
}
function calcAge(dob: Date): number {
  const now = new Date();
  let age = now.getFullYear() - dob.getFullYear();
  const m = now.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < dob.getDate())) age--;
  return age;
}
function isBirthdayThisWeek(dobIso: string | null): boolean {
  if (!dobIso) return false;
  const dob = new Date(dobIso);
  const now = new Date();
  const thisYearBday = new Date(now.getFullYear(), dob.getMonth(), dob.getDate());
  const diffDays = (thisYearBday.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
  return diffDays >= 0 && diffDays <= 7;
}

/* ─── POST sin cambios estructurales (acepta tags) ─── */
export async function POST(req: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Permiso granular (P1-3): "Crear pacientes" en /dashboard/team. El default
  // de ADMIN/DOCTOR/RECEPTIONIST lo incluye — solo corta a quien se lo quitaron.
  const deniedPerm = denyIfMissingPermission(ctx, "patients.create");
  if (deniedPerm) return deniedPerm;

  // Tope de pacientes del plan (enforcement real: la UI es sólo un espejo).
  // Cuenta y tope salen de getPatientQuota — el MISMO helper que alimenta el
  // contador "X/N" de la lista y el gate de la importación masiva, así que el
  // chip y este 402 nunca pueden discrepar. `unlimited` = plan sin tope.
  const quota = await getPatientQuota(ctx.clinicId);
  if (!quota.canCreate) {
    return NextResponse.json(
      {
        error: `Tu plan incluye hasta ${quota.max} pacientes. Sube de plan para seguir creciendo.`,
        code: "PLAN_LIMIT_PATIENTS",
        limit: quota.max,
        used: quota.used,
        // El banner del modal ofrece "Ver planes y mejorar" SOLO al admin:
        // /dashboard/settings?tab=subscription es admin-only y un rol operativo
        // caería en otra pestaña. El rol sale de la SESIÓN, nunca del cliente.
        isAdmin: ctx.isAdmin,
      },
      { status: 402 },
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Cuerpo inválido", code: "INVALID_PATIENT", field: "body" }, { status: 400 });
  }

  // N7 — el cuerpo se valida AQUÍ, no solo en el modal: sin esto un alta sin
  // nombre, con fecha o género inválidos llegaba a Prisma y salía un 500 con su
  // mensaje interno, y un nombre "" se guardaba. Obligatorios de verdad: nombre
  // y apellido; lo demás, si llega, tiene que ser válido. Ver patient-create-core.ts.
  const valid = validatePatientCreateBody(body);
  if (valid.ok === false) {
    return NextResponse.json({ error: valid.error, code: "INVALID_PATIENT", field: valid.field }, { status: 400 });
  }

  // NOM-024 identificación: validar coherencia curp/curpStatus/passportNo.
  const curpStatusRaw = body.curpStatus ?? "PENDING";
  const curpStatus: CurpStatusValue =
    curpStatusRaw === "COMPLETE" || curpStatusRaw === "FOREIGN" ? curpStatusRaw : "PENDING";
  const curpCheck = validateCurpRecord({ curp: body.curp, curpStatus, passportNo: body.passportNo });
  if (curpCheck.ok === false) {
    return NextResponse.json({ error: curpCheck.error }, { status: 400 });
  }

  // ── 37 · GUARDA DE DUPLICADOS, EN EL SERVIDOR ──────────────────────────
  // El aviso "ya existe este paciente" no había saltado NUNCA: el modal
  // preguntaba a `/api/patients?search=Ana García` sin `v=2` y caía en el
  // handler legacy, que hace `contains` de la frase ENTERA contra cada columna
  // por separado — firstName "Ana" no contiene "Ana García" → cero resultados →
  // cero avisos → gemelo creado en silencio.
  //
  // Se arregla AQUÍ y no solo en el modal a propósito: una comprobación que
  // vive en el cliente se la salta cualquier otro llamador, y entre el GET y el
  // POST cabe otra alta. El servidor es el único sitio donde la guarda no se
  // puede esquivar. `allowDuplicate: true` es el "sí, créalo igual" que manda
  // el modal después de que el usuario confirme — el aviso avisa, no prohíbe:
  // dos personas pueden llamarse igual y recepción tiene que poder seguir.
  //
  // N8 — los candidatos salen de TODA la clínica. Antes pasaban por
  // buildPatientWhere, que para un DOCTOR es «solo mis pacientes»: el paciente
  // de otro doctor nunca era candidato y el expediente se partía en dos. La
  // visibilidad decide ahora QUÉ SE DICE, no SI SE AVISA: datos solo de los
  // pacientes que este usuario ya puede listar; de los demás, solo que existen
  // (`hasHiddenDuplicates`, sí/no: ni siquiera cuántos). Y un paciente restringido a otros no se delata con
  // solo el nombre: la guarda no puede servir para averiguar que existe. Las
  // reglas están en splitPatientDuplicates (patient-create-core.ts), que coteja
  // con el mismo criterio compartido de siempre, isProbablePatientDuplicate.
  const alta = {
    firstName: valid.firstName,
    lastName: valid.lastName,
    phone: typeof body.phone === "string" ? body.phone : null,
  };
  if (body.allowDuplicate !== true) {
    const dupIds = await findPatientIdsBySearch({
      clinicIds: [ctx.clinicId],
      tokens: patientSearchTokens(`${alta.firstName} ${alta.lastName}`),
      limit: 50,
    });
    if (dupIds && dupIds.length > 0) {
      const candidatos = await prisma.patient.findMany({
        where: { clinicId: ctx.clinicId, deletedAt: null, id: { in: dupIds } },
        select: { id: true, patientNumber: true, firstName: true, lastName: true, phone: true, visibleUserIds: true },
      });
      // Para un admin buildPatientWhere no recorta nada: todos están a su alcance.
      let enAlcance = new Set(candidatos.map((c) => c.id));
      if (!ctx.isAdmin && candidatos.length > 0) {
        const listables = await prisma.patient.findMany({
          where: buildPatientWhere(ctx, { id: { in: candidatos.map((c) => c.id) } }),
          select: { id: true },
        });
        enAlcance = new Set(listables.map((c) => c.id));
      }
      const { visibles, ocultos } = splitPatientDuplicates({
        candidatos,
        alta,
        enMiAlcance: (id) => enAlcance.has(id),
        puedeVer: (lista) => canSeePatient({ userId: ctx.userId, role: ctx.role, clinicId: ctx.clinicId }, lista),
      });
      if (visibles.length > 0 || ocultos > 0) {
        return NextResponse.json(
          {
            error: visibles.length > 0
              ? `Ya existe un paciente con nombre "${alta.firstName} ${alta.lastName}".`
              : `Ya existe en la clínica un paciente con estos datos fuera de tu alcance. Pide a un administrador que lo revise antes de crear otro expediente.`,
            code: "DUPLICATE_PATIENT",
            duplicates: visibles.map((d) => ({
              id: d.id,
              patientNumber: d.patientNumber,
              fullName: `${d.firstName} ${d.lastName}`.trim(),
              phone: d.phone,
            })),
            hasHiddenDuplicates: ocultos > 0,
          },
          { status: 409 },
        );
      }
    }
  }

  // Visibilidad por paciente: el creador elige quién del equipo lo ve.
  // Omitido / [] = todos (default histórico). normalizeVisibleUserIds valida
  // que cada id sea usuario ACTIVO de ESTA clínica, quita a los admins (la
  // regla ya los cubre) y auto-incluye al creador si no es admin.
  let visibleUserIds: string[];
  try {
    visibleUserIds = await normalizeVisibleUserIds(body.visibleUserIds, {
      userId: ctx.userId,
      role: ctx.role,
      clinicId: ctx.clinicId,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message ?? "visibleUserIds inválido" }, { status: 400 });
  }

  // Doctor de cabecera: si el cuerpo trae uno, tiene que ser un usuario ACTIVO de
  // ESTA clínica. Sin esto un `primaryDoctorId` de otra clínica se guardaba tal
  // cual (llave foránea cruzada): el paciente nacía apuntando a un usuario ajeno
  // y cada lectura con `primaryDoctor` devolvía su nombre. Mismo criterio que el
  // PATCH de la ficha (id + clinicId de la sesión + isActive).
  let primaryDoctorId: string | null = ctx.isDoctor ? ctx.userId : null;
  if (body.primaryDoctorId !== undefined && body.primaryDoctorId !== null && body.primaryDoctorId !== "") {
    const doctor = typeof body.primaryDoctorId === "string"
      ? await prisma.user.findFirst({
          where: { id: body.primaryDoctorId, clinicId: ctx.clinicId, isActive: true },
          select: { id: true },
        })
      : null;
    if (!doctor) {
      return NextResponse.json(
        { error: "El doctor elegido no pertenece a esta clínica.", code: "INVALID_PRIMARY_DOCTOR" },
        { status: 400 },
      );
    }
    primaryDoctorId = doctor.id;
  }

  // El folio sale del MÁXIMO emitido, no de un COUNT: con huecos por bajas
  // definitivas el count+1 apuntaba a un número ya usado → P2002 → 500 mudo.
  // El retry cubre además dos altas simultáneas de la misma clínica.
  let patient;
  try {
    patient = await withPatientNumberRetry(async () => {
      const patientNumber = await nextPatientNumber(ctx.clinicId);
      return prisma.patient.create({
        data: {
          clinicId: ctx.clinicId,
          patientNumber,
          firstName: valid.firstName,
          lastName: valid.lastName,
          email: body.email ?? null,
          phone: body.phone ?? null,
          dob: valid.dob,
          gender: valid.gender,
          bloodType: body.bloodType ?? null,
          address: body.address ?? null,
          notes: body.notes ?? null,
          allergies: body.allergies ?? [],
          chronicConditions: body.chronicConditions ?? [],
          tags: body.tags ?? [],
          isChild: body.isChild ?? false,
          primaryDoctorId,
          curp:        body.curp ? String(body.curp).toUpperCase().trim() : null,
          curpStatus,
          passportNo:  body.passportNo ? String(body.passportNo).trim() : null,
          familyHistory:                  body.familyHistory ?? null,
          personalNonPathologicalHistory: body.personalNonPathologicalHistory ?? null,
          // Contacto de emergencia (anamnesis WS1-T2)
          emergencyContactName:     body.emergencyContactName ? String(body.emergencyContactName).trim() : null,
          emergencyContactPhone:    body.emergencyContactPhone ? String(body.emergencyContactPhone).trim() : null,
          emergencyContactRelation: body.emergencyContactRelation ? String(body.emergencyContactRelation).trim() : null,
          // CRM — fuente de adquisición + etapa de ciclo de vida.
          source:         body.source ? String(body.source).trim() : null,
          lifecycleStage: body.lifecycleStage === "prospect" ? "prospect" : "patient",
          visibleUserIds,
        },
      });
    });
  } catch (err: any) {
    // NUNCA un 500 con cuerpo vacío: el modal mostraba "Error al crear paciente"
    // sin decir nada y el folio duplicado era invisible desde el navegador.
    console.error("[api/patients][POST] create failed", {
      clinicId: ctx.clinicId,
      code: err?.code,
      meta: err?.meta,
      stack: err?.stack,
    });
    if (err instanceof PatientNumberExhaustedError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 409 });
    }
    return NextResponse.json(
      { error: err?.message ?? "No se pudo crear el paciente", code: err?.code ?? null },
      { status: 500 },
    );
  }

  await logMutation({
    req,
    clinicId: ctx.clinicId,
    userId: ctx.userId,
    entityType: "patient",
    entityId: patient.id,
    action: "create",
    after: {
      firstName: patient.firstName,
      lastName: patient.lastName,
      patientNumber: patient.patientNumber,
      // Solo cuando queda restringido: auditamos el CONTEO, no la lista de userIds.
      // No grabar la lista de "quién puede verlo" en el AuditLog — defensa en
      // profundidad (el GET de /api/audit-log ya va gateado por visibilidad, pero
      // la irónica fuga era que la auditoría de la feature filtraba la feature).
      ...(visibleUserIds.length > 0 && { visibleUserIdsCount: visibleUserIds.length }),
    },
  });

  // ORIGEN del hilo huérfano: casi siempre el paciente ESCRIBE por WhatsApp antes
  // de existir en el sistema (pide cita, pregunta precios) y recepción lo da de
  // alta después. Ese hilo nació con patientId = null y nada volvía a mirarlo:
  // la ficha recién creada abría el Inbox vacío aunque la conversación existiera.
  // Aquí se cierra ese origen. La función solo enlaza si el número identifica a UN
  // paciente de la clínica, y es idempotente.
  //
  // Best-effort en su PROPIO try/catch, fuera del que decide el 500 del alta: el
  // paciente YA se guardó y devolver un error por no haber podido reordenar unos
  // hilos de WhatsApp sería mentirle al usuario sobre lo que pasó.
  //
  // El alta MASIVA (/api/patients/import) queda fuera a propósito: N pacientes ×
  // 2 consultas encarece la importación, y para ese caso ya está la auto-reparación
  // que hace el propio Inbox al abrir la ficha (+ el script SQL de respaldo).
  if (patient.phone) {
    try {
      await linkOrphanThreadsToPatient({
        clinicId: ctx.clinicId,
        patientId: patient.id,
        phone: patient.phone,
      });
    } catch (err) {
      console.error("[api/patients][POST] enlace de hilos de WhatsApp falló (ignorado):", err);
    }
  }

  revalidateAfter("patients");
  return NextResponse.json(stripPatientSecrets(patient), { status: 201 });
}

/** ws1-t1 (N-49): las palabras de una búsqueda (sin vacías, máximo 6). */
function palabrasDeBusqueda(q: string): string[] {
  return q.trim().split(/\s+/).filter(Boolean).slice(0, 6);
}
