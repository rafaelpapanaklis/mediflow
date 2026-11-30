// ═══════════════════════════════════════════════════════════════════════
// DaleControl INSTITUCIONAL — contrato compartido del vertical.
// Espejo de src/lib/barber/types.ts. ÚNICA fuente de verdad de tipos,
// terminología y rutas del producto para escuelas de especialidades
// odontológicas.
//
// Es un producto SEPARADO del dental (que está VIVO en producción) y no
// comparte con él ni una tabla ni una pantalla. Multi-tenant:
// institutionId sale SIEMPRE de la sesión (getEduContext en
// src/lib/edu-auth.ts), NUNCA del body/query. Ojo Prisma: un
// institutionId undefined BORRA el filtro de tenant — jamás dejar pasar
// un undefined a un where.
//
// ── CONTRATO DE RUTAS ───────────────────────────────────────────────────
// Panel (sesión de instituto, guard en src/app/instituto/(panel)/layout.tsx):
//   /instituto              → router de entrada (login / inicio)   Ola 0 ✓
//   /instituto/login        → login DEDICADO del vertical          Ola 0 ✓
//   /instituto/inicio       → pantalla de inicio                   Ola 0 ✓
//   /instituto/padron       → padrón de alumnos                    Ola 1A ✓
//   /instituto/padron/estructura → especialidades y generaciones   Ola 1A ✓
//   /instituto/docentes     → docentes y su carga                  Ola 1A ✓
//   /instituto/pacientes    → pacientes de la clínica              Ola 2  ✓
//   /instituto/agenda       → día y semana, por sillón             Ola 2  ✓
//   /instituto/agenda/tamizaje → valoración inicial: asigna y abre caso  Ola 2 ✓
//   /instituto/sillones     → unidades dentales y su horario       Ola 2  ✓
//   /instituto/mi-dia       → lo que ve un alumno al llegar        Ola 2  ✓
//   /instituto/pacientes/[id]              → ficha, con pestañas   Ola 3  ✓
//   /instituto/pacientes/[id]/casos        → sus casos             Ola 3  ✓
//   /instituto/pacientes/[id]/expediente   → notas clínicas        Ola 3  ✓
//   /instituto/pacientes/[id]/odontograma  → el odontograma        Ola 3  ✓
//   /instituto/pacientes/[id]/estudios     → radiografías y tomografías Ola 3 ✓
//   /instituto/procedimientos → catálogo de procedimientos         Ola 5  ✓
//   /instituto/tarifarios   → listas de precios, tabla comparativa Ola 5  ✓
//   /instituto/caja         → cobrar: paciente → tarifa → recibo   Ola 5  ✓
//   /instituto/caja/corte   → corte del turno                      Ola 5  ✓
//   /instituto/equipo       → altas y bajas de cuentas             Ola 1B ✓
//   /instituto/autorizaciones → LA BANDEJA DEL DOCENTE             Ola 4  ✓
//   /instituto/pacientes/[id]/consentimientos → cartas NOM-004     Ola 3B ✓
//   /instituto/evaluacion   → avance de cada alumno y su semáforo  Ola 6  ✓
//   /instituto/evaluacion/[id] → LA BITÁCORA ACADÉMICA del alumno  Ola 6  ✓
//   /instituto/rubricas     → rúbricas y sus criterios             Ola 6  ✓
//   /instituto/requisitos   → el plan de estudios, en números      Ola 6  ✓
//   /instituto/sedes        → las sedes y quién entra a cada una  Ola 11 ✓
//   /instituto/ia           → el consumo de IA del mes y el CUPO  Ola 8  ✓
//   /instituto/pacientes/[id]/recetas → recetas del paciente      Ola 14 ✓
//   /instituto/casos        → TODOS los casos: filtros, buscador y
//                             export; recortado por alcance     Ola Casos ✓
//   /instituto/caja/planes  → pagos a meses: planes y vencimientos Pagos ✓
//   /instituto/caja/planes/[id]/recibo → recibo imprimible del plan Pagos ✓
//   /instituto/pacientes/[id]/pagos → sus mensualidades y su saldo Pagos ✓
// PÚBLICA (SIN sesión — vive FUERA del grupo (panel), igual que /login):
//   /instituto/consentimiento/[token] → el paciente lee y firma    Ola 3B ✓
// Las olas que siguen cuelgan sus pantallas de /instituto/<área> y su
// entrada de menú de EDU_NAV_ITEMS (abajo). Ninguna inventa su propio
// guard: todas pasan por el layout del grupo (panel).
// APIs (prefijo /api/instituto/*; multi-tenant desde sesión):
//   POST  /api/instituto/auth/logout        → signOut              Ola 0 ✓
//   GET   /api/instituto/padron             → lista de alumnos     Ola 1A ✓
//   POST  /api/instituto/padron             → alta de alumno       Ola 1A ✓
//   PATCH /api/instituto/padron/[id]        → estado, semestre…    Ola 1A ✓
//   GET·POST  /api/instituto/programas      → especialidades       Ola 1A ✓
//   PATCH     /api/instituto/programas/[id] → editar / desactivar  Ola 1A ✓
//   GET·POST  /api/instituto/generaciones   → generaciones         Ola 1A ✓
//   PATCH     /api/instituto/generaciones/[id]                     Ola 1A ✓
//   GET   /api/instituto/docentes           → docentes + carga     Ola 1A ✓
//   POST  /api/instituto/supervision        → asignar docente      Ola 1A ✓
//   PATCH /api/instituto/supervision/[id]   → cerrar vigencia      Ola 1A ✓
//   GET·POST  /api/instituto/pacientes      → pacientes            Ola 2  ✓
//   PATCH     /api/instituto/pacientes/[id] → ficha                Ola 2  ✓
//   PATCH     /api/instituto/pacientes/[id]/origen → CUÁL alumno lo trajo Ola 2 ✓
//   GET·POST  /api/instituto/sillones       → unidades dentales    Ola 2  ✓
//   PATCH     /api/instituto/sillones/[id]  → nombre, número, alta/baja Ola 2 ✓
//   PUT       /api/instituto/sillones/[id]/horario → franjas       Ola 2  ✓
//   GET·POST  /api/instituto/agenda         → citas del rango      Ola 2  ✓
//   PATCH     /api/instituto/agenda/[id]    → reagendar y estado   Ola 2  ✓
//   GET·POST  /api/instituto/casos          → casos clínicos       Ola 2  ✓
//   PATCH     /api/instituto/casos/[id]     → estado y supervisor  Ola 2  ✓
//   POST      /api/instituto/tamizaje       → asigna alumno + abre caso  Ola 2 ✓
//   GET·POST  /api/instituto/pacientes/[id]/expediente   → notas    Ola 3 ✓
//   PATCH     /api/instituto/expediente/[id]  → editar, enviar, firmar Ola 3 ✓
//   GET·PUT·PATCH /api/instituto/pacientes/[id]/odontograma      Ola 3 ✓
//   GET       /api/instituto/pacientes/[id]/estudios     → archivos Ola 3 ✓
//   POST      /api/instituto/pacientes/[id]/estudios/sign    → firma Ola 3 ✓
//   POST      /api/instituto/pacientes/[id]/estudios/confirm        Ola 3 ✓
//   POST      /api/instituto/pacientes/[id]/estudios/abort          Ola 3 ✓
//   GET·POST  /api/instituto/procedimientos → catálogo             Ola 5  ✓
//   PATCH     /api/instituto/procedimientos/[id]                   Ola 5  ✓
//   GET·POST  /api/instituto/tarifarios     → listas de precios    Ola 5  ✓
//   PATCH     /api/instituto/tarifarios/[id]                       Ola 5  ✓
//   PUT       /api/instituto/tarifarios/precios → precios de un procedimiento Ola 5 ✓
//   GET       /api/instituto/caja/tarifa    → qué lista y qué precios
//                                              le tocan a un paciente Ola 5 ✓
//   GET·POST  /api/instituto/caja/cobros    → cobros / cobrar      Ola 5  ✓
//   GET·PATCH /api/instituto/caja/cobros/[id] → recibo / cancelar  Ola 5  ✓
//   POST      /api/instituto/caja/cobros/[id]/pagos → pago o devolución Ola 5 ✓
//   GET·POST·PATCH /api/instituto/caja/corte → turno: ver, abrir, cerrar Ola 5 ✓
//   POST      /api/instituto/equipo         → alta de cuenta(s)    Ola 1B ✓
//   PATCH     /api/instituto/equipo/[id]    → baja / reactivación   Ola 1B ✓
//   GET   /api/instituto/autorizaciones     → la bandeja           Ola 4  ✓
//   POST  /api/instituto/autorizaciones     → pedir autorización   Ola 4  ✓
//   PATCH /api/instituto/autorizaciones/[id] → autorizar · pedir cambios ·
//                                              rechazar            Ola 4  ✓
//   POST  /api/instituto/autorizaciones/lote → autorizar EN LOTE   Ola 4  ✓
//   POST  /api/instituto/ai/dictado         → audio → texto        Ola 3B ✓
//   GET·POST /api/instituto/estudios/[id]/analisis → apoyo de IA   Ola 3B ✓
//   GET·POST /api/instituto/pacientes/[id]/consentimientos         Ola 3B ✓
//   POST  /api/instituto/consentimientos/[id]/revocar              Ola 3B ✓
//   POST  /api/instituto/consentimientos/[id]/contrafirma          Ola 3B ✓
//   GET·POST /api/instituto/consentimientos/publico/[token]  ← SIN SESIÓN
//                                            el token ES la credencial Ola 3B ✓
//   GET·POST  /api/instituto/rubricas       → rúbricas + criterios  Ola 6 ✓
//   PATCH     /api/instituto/rubricas/[id]  → editar / desactivar   Ola 6 ✓
//   GET·POST  /api/instituto/requisitos     → el plan de estudios   Ola 6 ✓
//   PATCH     /api/instituto/requisitos/[id]                        Ola 6 ✓
//   GET·POST  /api/instituto/calificaciones → calificar y corregir  Ola 6 ✓
//   GET  /api/instituto/evaluacion          → avance de los alumnos Ola 6 ✓
//   GET  /api/instituto/evaluacion/[id]/export → la bitácora en CSV Ola 6 ✓
//   POST /api/instituto/traspasos           → traspasar UN caso     Ola 6 ✓
//   POST /api/instituto/traspasos/lote      → traspasar EN LOTE     Ola 6 ✓
//   GET·POST  /api/instituto/sedes          → sedes del instituto   Ola 11 ✓
//   PATCH     /api/instituto/sedes/[id]     → editar / cerrar sede  Ola 11 ✓
//   GET·POST  /api/instituto/sedes/[id]/acceso → quién entra ahí    Ola 11 ✓
//   POST      /api/instituto/sedes/elegir   → el SELECTOR: escribe la
//                                             cookie ya validada     Ola 11 ✓
//   GET   /api/instituto/ia   → el consumo del mes, el cupo y las tarifas Ola 8 ✓
//   PATCH /api/instituto/ia   → lo que la ESCUELA decide del cupo:
//                               encender/apagar, permitir excedente y su
//                               tope. NUNCA lo que incluye el contrato     Ola 8 ✓
//   GET·POST /api/instituto/pacientes/[id]/recetas → recetas / proponer   Ola 14 ✓
//   PATCH /api/instituto/recetas/[id]         → editar el borrador        Ola 14 ✓
//   POST  /api/instituto/recetas/[id]/enviar  → mandarla a autorización   Ola 14 ✓
//   POST  /api/instituto/recetas/[id]/anular  → anular una EXPEDIDA       Ola 14 ✓
//   GET   /api/instituto/recetas/[id]/pdf     → el PDF (solo EXPEDIDA
//                                               o ANULADA: el gate)       Ola 14 ✓
//   GET   /api/instituto/casos/export → la pantalla de casos en CSV
//                                       (mismo permiso, alcance y filtros) Ola Casos ✓
//   PATCH /api/instituto/pacientes/[id]/antecedentes → antecedentes médicos
//                                       (pacientes.manage O expediente.write) Ola Casos ✓
//   POST  /api/instituto/caja/cobros/[id]/plan → pagar a meses un cobro   Pagos ✓
//   GET   /api/instituto/caja/planes           → los planes de pago       Pagos ✓
//   POST  /api/instituto/caja/planes/[id]/cancelar → cancelar un plan     Pagos ✓
//   POST  /api/instituto/caja/mensualidades/[id]/pagar → cobrar UNA       Pagos ✓
// ═══════════════════════════════════════════════════════════════════════

// ── Enums ───────────────────────────────────────────────────────────────
// Espejo 1:1 del enum EduRole de Prisma, escrito como unión de strings para
// poder importarlo desde componentes "use client" sin arrastrar el runtime
// de Prisma al bundle del navegador. El candado de que ambos no se
// desincronicen es un chequeo de TIPOS en
// src/lib/edu/__tests__/edu-permissions.test.ts (lo verifica `tsc --noEmit`).
export type EduRole = "DIRECCION" | "DOCENTE" | "ALUMNO" | "CAJA";

export const EDU_ROLES: EduRole[] = ["DIRECCION", "DOCENTE", "ALUMNO", "CAJA"];

/**
 * Cómo se llama cada rol EN PANTALLA. La UI jamás pinta el valor del enum:
 * "ALUMNO" en mayúsculas no es lo que un alumno espera leer sobre su
 * nombre. Punto único — ninguna ola vuelve a traducir esto con un switch.
 */
export const EDU_ROLE_LABELS: Record<EduRole, string> = {
  DIRECCION: "Dirección",
  DOCENTE: "Docente",
  ALUMNO: "Estudiante",
  CAJA: "Caja",
};

/**
 * Una línea que explica qué hace ese rol; se usa en el panel y en las altas
 * de /instituto/equipo.
 *
 * ⚠️ Aquí NO se dice "residente" (Ola 1B). El producto le dice ESTUDIANTE
 * en todas sus pantallas (antes decía "alumno"; el enum sigue siendo
 * ALUMNO), y llamarle de dos maneras distintas obliga a quien da de alta a
 * preguntarse si son dos cosas.
 */
export const EDU_ROLE_DESCRIPTIONS: Record<EduRole, string> = {
  DIRECCION: "Dirige el instituto: estudiantes, docentes, contrato y reportes.",
  DOCENTE: "Supervisa a los estudiantes y autoriza los procedimientos.",
  ALUMNO: "Estudiante en formación: atiende pacientes y pide autorización.",
  CAJA: "Cobra a los pacientes y hace los cortes del día.",
};

/**
 * Estado académico del alumno. Espejo 1:1 del enum EduStudentStatus de
 * Prisma, escrito como unión para poder importarlo desde componentes
 * "use client" sin arrastrar el runtime de Prisma al navegador — igual que
 * EduRole. El candado de que no se desincronicen es un chequeo de TIPOS en
 * src/lib/edu/__tests__/edu-padron.test.ts (lo verifica `tsc --noEmit`).
 *
 * Un alumno NUNCA se borra del padrón: cambia de estado. Los actos
 * clínicos que hizo siguieron ocurriendo y su expediente los referencia.
 */
export type EduStudentStatus = "ACTIVE" | "ON_LEAVE" | "GRADUATED" | "WITHDRAWN";

export const EDU_STUDENT_STATUSES: EduStudentStatus[] = [
  "ACTIVE",
  "ON_LEAVE",
  "GRADUATED",
  "WITHDRAWN",
];

/** Cómo se llama cada estado EN PANTALLA. La UI jamás pinta el enum. */
export const EDU_STUDENT_STATUS_LABELS: Record<EduStudentStatus, string> = {
  ACTIVE: "Activo",
  ON_LEAVE: "Baja temporal",
  GRADUATED: "Egresado",
  WITHDRAWN: "Baja definitiva",
};

/** Una línea que explica qué significa el estado (se lee en el alta). */
export const EDU_STUDENT_STATUS_DESCRIPTIONS: Record<EduStudentStatus, string> = {
  ACTIVE: "Está inscrito y atendiendo pacientes.",
  ON_LEAVE: "Pausó la residencia; vuelve a activarse cuando regrese.",
  GRADUATED: "Terminó la especialidad. Su expediente sigue completo.",
  WITHDRAWN: "Ya no pertenece a la generación. No se borra nada de lo que hizo.",
};

// ═══════════════════════════════════════════════════════════════════════
// Ola 2 · EL PISO CLÍNICO — pacientes, sillones, agenda y el caso.
//
// Los cinco enums que siguen son espejo 1:1 de los de Prisma, escritos como
// uniones de strings para poder importarlos desde componentes "use client"
// sin arrastrar el runtime de Prisma al navegador — igual que EduRole y
// EduStudentStatus. El candado de que no se desincronicen es un chequeo de
// TIPOS en src/lib/edu/__tests__/edu-visibility.test.ts (lo verifica
// `tsc --noEmit`).
//
// Y la regla de siempre: la UI JAMÁS pinta el valor del enum. "IN_CHAIR"
// en mayúsculas no es lo que un alumno espera leer sobre su paciente.
// ═══════════════════════════════════════════════════════════════════════

/** En qué punto del embudo está el paciente de la escuela. */
export type EduPatientStatus = "NEW" | "ACTIVE" | "DISCHARGED" | "INACTIVE";

export const EDU_PATIENT_STATUSES: EduPatientStatus[] = [
  "NEW",
  "ACTIVE",
  "DISCHARGED",
  "INACTIVE",
];

export const EDU_PATIENT_STATUS_LABELS: Record<EduPatientStatus, string> = {
  NEW: "Nuevo",
  ACTIVE: "En tratamiento",
  DISCHARGED: "Dado de alta",
  INACTIVE: "Inactivo",
};

export const EDU_PATIENT_STATUS_DESCRIPTIONS: Record<EduPatientStatus, string> = {
  NEW: "Registrado en recepción. Todavía no pasa por valoración.",
  ACTIVE: "Tiene al menos un caso abierto: alguien lo está atendiendo.",
  DISCHARGED: "Terminó sus tratamientos. Su historia no se borra.",
  INACTIVE: "Dejó de venir. Vuelve a estar en tratamiento si regresa.",
};

/** Sexo tal como se captura en recepción. */
export type EduSex = "FEMALE" | "MALE" | "OTHER" | "UNSPECIFIED";

export const EDU_SEXES: EduSex[] = ["FEMALE", "MALE", "OTHER", "UNSPECIFIED"];

export const EDU_SEX_LABELS: Record<EduSex, string> = {
  FEMALE: "Mujer",
  MALE: "Hombre",
  OTHER: "Otro",
  UNSPECIFIED: "Sin especificar",
};

/**
 * El ciclo de vida del CASO. Un paciente puede tener varios a la vez, uno
 * por especialidad: la señora que necesita endodoncia y ortodoncia es una
 * persona con dos casos, dos alumnos y dos docentes.
 */
export type EduCaseStatus =
  | "SCREENING"
  | "ASSIGNED"
  | "IN_TREATMENT"
  | "ON_HOLD"
  | "COMPLETED"
  | "TRANSFERRED"
  | "ABANDONED";

export const EDU_CASE_STATUSES: EduCaseStatus[] = [
  "SCREENING",
  "ASSIGNED",
  "IN_TREATMENT",
  "ON_HOLD",
  "COMPLETED",
  "TRANSFERRED",
  "ABANDONED",
];

export const EDU_CASE_STATUS_LABELS: Record<EduCaseStatus, string> = {
  SCREENING: "En valoración",
  ASSIGNED: "Asignado",
  IN_TREATMENT: "En tratamiento",
  ON_HOLD: "En pausa",
  COMPLETED: "Terminado",
  TRANSFERRED: "Transferido",
  ABANDONED: "Abandonado",
};

export const EDU_CASE_STATUS_DESCRIPTIONS: Record<EduCaseStatus, string> = {
  SCREENING: "Se abrió en la valoración y todavía no se decide el tratamiento.",
  ASSIGNED: "Ya tiene estudiante responsable; falta empezar.",
  IN_TREATMENT: "Ya se le está trabajando al paciente.",
  ON_HOLD: "Pausado: falta un estudio, un pago o que el paciente vuelva.",
  COMPLETED: "Terminó. No se borra: la historia queda.",
  TRANSFERRED: "Pasó a otro estudiante o a otra especialidad.",
  ABANDONED: "El paciente dejó de venir y el caso se cerró así.",
};

/**
 * Los tres estados FINALES. Llegar a uno de ellos escribe `closedAt`; el
 * producto deriva esa fecha del estado y no la captura, para que no exista
 * un caso "terminado" sin fecha de cierre ni una fecha de cierre en un caso
 * que sigue vivo.
 */
export const EDU_CASE_CLOSED_STATUSES: EduCaseStatus[] = [
  "COMPLETED",
  "TRANSFERRED",
  "ABANDONED",
];

/** Para qué es la cita. */
export type EduAppointmentType = "TAMIZAJE" | "TRATAMIENTO" | "CONTROL";

export const EDU_APPOINTMENT_TYPES: EduAppointmentType[] = [
  "TAMIZAJE",
  "TRATAMIENTO",
  "CONTROL",
];

export const EDU_APPOINTMENT_TYPE_LABELS: Record<EduAppointmentType, string> = {
  TAMIZAJE: "Valoración",
  TRATAMIENTO: "Tratamiento",
  CONTROL: "Control",
};

export const EDU_APPOINTMENT_TYPE_DESCRIPTIONS: Record<EduAppointmentType, string> = {
  TAMIZAJE: "Valoración inicial. Es la que asigna el paciente a un estudiante y abre el caso.",
  TRATAMIENTO: "Sesión de trabajo en el sillón.",
  CONTROL: "Revisión posterior, sin tratamiento nuevo.",
};

/**
 * Dónde va la cita HOY. "Llegó", "se sentó" y "se le está trabajando" son
 * tres momentos distintos y la escuela los mide: el tiempo entre el primero
 * y el segundo es la sala de espera, y el que va del segundo al tercero es
 * lo que tardó el docente en autorizar.
 */
export type EduAppointmentStatus =
  | "SCHEDULED"
  | "CHECKED_IN"
  | "IN_CHAIR"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "CANCELLED"
  | "NO_SHOW";

export const EDU_APPOINTMENT_STATUSES: EduAppointmentStatus[] = [
  "SCHEDULED",
  "CHECKED_IN",
  "IN_CHAIR",
  "IN_PROGRESS",
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW",
];

export const EDU_APPOINTMENT_STATUS_LABELS: Record<EduAppointmentStatus, string> = {
  SCHEDULED: "Agendada",
  CHECKED_IN: "Llegó",
  IN_CHAIR: "En el sillón",
  IN_PROGRESS: "En tratamiento",
  COMPLETED: "Terminada",
  CANCELLED: "Cancelada",
  NO_SHOW: "No llegó",
};

export const EDU_APPOINTMENT_STATUS_DESCRIPTIONS: Record<EduAppointmentStatus, string> = {
  SCHEDULED: "Tiene hora y sillón; el paciente todavía no llega.",
  CHECKED_IN: "El paciente ya está en recepción.",
  IN_CHAIR: "Ya está sentado en el sillón.",
  IN_PROGRESS: "Se le está trabajando.",
  COMPLETED: "Se terminó la sesión.",
  CANCELLED: "Se canceló antes de la hora.",
  NO_SHOW: "Llegó la hora y el paciente no se presentó.",
};

/**
 * Los estados que LIBERAN el sillón: una cita cancelada o a la que el
 * paciente no llegó deja de ocupar su hueco, así que no cuenta para el
 * choque de horarios. Una terminada SÍ sigue ocupándolo — ocurrió.
 */
export const EDU_APPOINTMENT_FREE_STATUSES: EduAppointmentStatus[] = ["CANCELLED", "NO_SHOW"];

// ═══════════════════════════════════════════════════════════════════════
// Ola 3 · EL EXPEDIENTE CLÍNICO — notas, odontograma y estudios.
//
// Los dos enums que siguen son espejo 1:1 de los de Prisma, escritos como
// uniones de strings para poder importarlos desde componentes "use client"
// sin arrastrar el runtime de Prisma al navegador — igual que los cinco de
// la Ola 2. El candado de que no se desincronicen es un chequeo de TIPOS en
// src/lib/edu/__tests__/edu-expediente.test.ts (lo verifica `tsc --noEmit`).
// ═══════════════════════════════════════════════════════════════════════

/**
 * Dónde va una nota clínica.
 *
 * 🔴 NOM-004: FIRMADA es un estado FINAL. Una nota firmada no se edita ni
 * se borra; se corrige con una nota NUEVA que referencia a la anterior. Si
 * se pudiera reescribir, el expediente dejaría de ser el registro de lo que
 * pasó y pasaría a ser el registro de lo que alguien quiere que parezca que
 * pasó.
 */
export type EduRecordStatus = "BORRADOR" | "ENVIADA" | "FIRMADA";

export const EDU_RECORD_STATUSES: EduRecordStatus[] = ["BORRADOR", "ENVIADA", "FIRMADA"];

export const EDU_RECORD_STATUS_LABELS: Record<EduRecordStatus, string> = {
  BORRADOR: "Borrador",
  ENVIADA: "Enviada",
  FIRMADA: "Firmada",
};

export const EDU_RECORD_STATUS_DESCRIPTIONS: Record<EduRecordStatus, string> = {
  BORRADOR: "La estás escribiendo. Todavía se puede cambiar todo.",
  ENVIADA: "Entregada al docente. Puede firmarla o devolverla para corregir.",
  FIRMADA: "Cerrada. Ya no se edita: si algo está mal, se corrige con una nota nueva.",
};

/**
 * A qué estados puede pasar una nota desde donde está.
 *
 * FIRMADA no lleva a ningún lado, y esa lista vacía es la regla de la NOM
 * escrita como dato en vez de como un `if` que alguien puede olvidar en el
 * segundo endpoint.
 */
export const EDU_RECORD_TRANSITIONS: Record<EduRecordStatus, EduRecordStatus[]> = {
  BORRADOR: ["ENVIADA", "FIRMADA"],
  // Devolver (ENVIADA → BORRADOR) existe a propósito: sin esa vuelta, la
  // única forma de arreglar una nota entregada con un dedazo sería firmarla
  // mal y corregirla después.
  ENVIADA: ["FIRMADA", "BORRADOR"],
  FIRMADA: [],
};

/** Qué es el archivo que se subió al expediente.
 *  Ola 12: gana MODELO_3D (mallas STL/PLY/OBJ), que hasta entonces caían
 *  en OTRO y la galería no podía ofrecerles el visor 3D sin adivinar. */
export type EduStudyKind =
  | "RADIOGRAFIA"
  | "TOMOGRAFIA"
  | "FOTO"
  | "PDF"
  | "OTRO"
  | "MODELO_3D";

export const EDU_STUDY_KINDS: EduStudyKind[] = [
  "RADIOGRAFIA",
  "TOMOGRAFIA",
  "FOTO",
  "PDF",
  "OTRO",
  "MODELO_3D",
];

export const EDU_STUDY_KIND_LABELS: Record<EduStudyKind, string> = {
  RADIOGRAFIA: "Radiografía",
  TOMOGRAFIA: "Tomografía",
  FOTO: "Fotografía",
  PDF: "Documento",
  OTRO: "Otro archivo",
  MODELO_3D: "Modelo 3D",
};

export const EDU_STUDY_KIND_DESCRIPTIONS: Record<EduStudyKind, string> = {
  RADIOGRAFIA: "Periapical, panorámica o cualquier placa en imagen.",
  TOMOGRAFIA: "CBCT: la carpeta de cortes DICOM comprimida, o un corte suelto.",
  FOTO: "Fotografía intraoral o extraoral.",
  PDF: "Reporte, interconsulta o cualquier papel escaneado.",
  OTRO: "Un archivo que no encaja en los anteriores.",
  MODELO_3D: "Malla de escáner intraoral: STL, PLY u OBJ. Se abre en el visor 3D.",
};

// ═══════════════════════════════════════════════════════════════════════
// Ola 5 · TARIFARIOS Y CAJA.
//
// Los tres enums que siguen son espejo 1:1 de los de Prisma, escritos como
// uniones de strings para poder importarlos desde componentes "use client"
// sin arrastrar el runtime de Prisma al navegador — igual que todos los
// anteriores. El candado de que no se desincronicen es un chequeo de TIPOS
// en src/lib/edu/__tests__/edu-tarifas.test.ts (lo verifica `tsc --noEmit`).
//
// Y la regla de siempre: la UI JAMÁS pinta el valor del enum.
// ═══════════════════════════════════════════════════════════════════════

/**
 * CUÁNDO se aplica sola una lista de precios.
 *
 * 🔴 Las LISTAS son N y abiertas; las REGLAS son un conjunto cerrado, y eso
 * es a propósito: una regla es código —alguien tiene que escribir de dónde
 * sale el dato que la dispara—. Una lista nueva (un convenio, una campaña,
 * el personal del instituto) nace MANUAL y se elige a mano al cobrar, sin
 * tocar una línea de código ni una migración.
 */
export type EduFeeRule = "MANUAL" | "REFERRED_BY_STUDENT";

export const EDU_FEE_RULES: EduFeeRule[] = ["MANUAL", "REFERRED_BY_STUDENT"];

export const EDU_FEE_RULE_LABELS: Record<EduFeeRule, string> = {
  MANUAL: "Se elige a mano",
  REFERRED_BY_STUDENT: "Paciente que trajo un estudiante",
};

export const EDU_FEE_RULE_DESCRIPTIONS: Record<EduFeeRule, string> = {
  MANUAL:
    "No se aplica sola. Sirve para convenios, campañas y personal: al cobrar se elige a mano.",
  REFERRED_BY_STUDENT:
    "Se aplica sola cuando al paciente lo trajo un estudiante (el origen que marca recepción con el permiso pacientes.origen).",
};

/** En qué va el cobro. Se DERIVA de (total, pagado, cancelado). */
export type EduChargeStatus = "PENDING" | "PARTIAL" | "PAID" | "REFUNDED" | "CANCELLED";

export const EDU_CHARGE_STATUSES: EduChargeStatus[] = [
  "PENDING",
  "PARTIAL",
  "PAID",
  "REFUNDED",
  "CANCELLED",
];

export const EDU_CHARGE_STATUS_LABELS: Record<EduChargeStatus, string> = {
  PENDING: "Por cobrar",
  PARTIAL: "Abonado",
  PAID: "Pagado",
  REFUNDED: "Devuelto",
  CANCELLED: "Cancelado",
};

export const EDU_CHARGE_STATUS_DESCRIPTIONS: Record<EduChargeStatus, string> = {
  PENDING: "Emitido y sin un peso pagado.",
  PARTIAL: "Pagado en parte. Falta el saldo.",
  PAID: "Liquidado.",
  REFUNDED: "Se pagó y se devolvió: el neto volvió a cero.",
  CANCELLED: "Anulado. No se le debe nada a nadie y no cuenta en ninguna suma.",
};

/**
 * Cómo pagó el paciente. Espejo 1:1 del enum `EduPaymentMethod` de
 * prisma/schema.prisma, y lo vigila una prueba de texto
 * (edu-caja.test.ts): si una ola agrega un valor al schema y no aquí, la
 * prueba se pone roja antes de que nadie lo note en el mostrador.
 *
 * 🔴 `CARD` es LEGADO. Es lo que se guardó mientras el vertical no
 * distinguía débito de crédito. No se borra ni se migra —una fila vieja no
 * sabe cuál de las dos fue, y adivinarlo falsearía la forma de pago con la
 * que el SAT cruza depósitos— pero deja de OFRECERSE: para eso está
 * `EDU_PAYMENT_METHODS_COBRABLES`.
 */
export type EduPaymentMethod =
  | "CASH"
  | "CARD"
  | "CARD_DEBIT"
  | "CARD_CREDIT"
  | "TRANSFER"
  | "CHECK"
  | "OTHER";

/** Los SIETE. Para leer, para el corte y para la facturación. */
export const EDU_PAYMENT_METHODS: EduPaymentMethod[] = [
  "CASH",
  "CARD",
  "CARD_DEBIT",
  "CARD_CREDIT",
  "TRANSFER",
  "CHECK",
  "OTHER",
];

/**
 * 🔴 LOS QUE SE OFRECEN AL COBRAR. `CARD` NO está: quien cobra hoy tiene
 * el voucher delante y sabe si fue débito o crédito, así que elegir
 * "Tarjeta a secas" solo serviría para volver a perder el dato.
 */
export const EDU_PAYMENT_METHODS_COBRABLES: EduPaymentMethod[] = [
  "CASH",
  "CARD_DEBIT",
  "CARD_CREDIT",
  "TRANSFER",
  "CHECK",
  "OTHER",
];

export const EDU_PAYMENT_METHOD_LABELS: Record<EduPaymentMethod, string> = {
  CASH: "Efectivo",
  CARD: "Tarjeta (sin especificar)",
  CARD_DEBIT: "Tarjeta de débito",
  CARD_CREDIT: "Tarjeta de crédito",
  TRANSFER: "Transferencia (SPEI o depósito)",
  CHECK: "Cheque",
  OTHER: "Otro (beca, vale, cortesía)",
};

/**
 * La etiqueta CORTA, para los chips de una fila de tabla y los botones del
 * bloque de formas de pago. "Transferencia (SPEI o depósito)" no cabe en
 * una celda de 112 px, y recortarla con puntos suspensivos es peor que
 * tener el nombre corto escrito a propósito.
 */
export const EDU_PAYMENT_METHOD_SHORT: Record<EduPaymentMethod, string> = {
  CASH: "Efectivo",
  CARD: "Tarjeta",
  CARD_DEBIT: "Débito",
  CARD_CREDIT: "Crédito",
  TRANSFER: "SPEI",
  CHECK: "Cheque",
  OTHER: "Otro",
};

export const EDU_PAYMENT_METHOD_DESCRIPTIONS: Record<EduPaymentMethod, string> = {
  CASH: "Entra al cajón y cuenta para el arqueo del turno.",
  CARD: "Legado: se cobró con tarjeta y no se anotó si fue débito o crédito. Ya no se ofrece.",
  CARD_DEBIT: "Terminal, débito. Se guarda la autorización en la referencia. Forma 28 del SAT.",
  CARD_CREDIT:
    "Terminal, crédito. Admite meses sin intereses del banco: la escuela recibe el total hoy. Forma 04 del SAT.",
  TRANSFER: "SPEI o depósito. Se guarda la clave de rastreo en la referencia. Forma 03 del SAT.",
  CHECK: "Cheque. Se guarda el número y el banco en la referencia, que es obligatoria. Forma 02 del SAT.",
  OTHER: "Beca, intercambio, vale o cortesía. Exige escribir el motivo: existe para no obligar a mentir en el método.",
};

/**
 * 🔴 MESES SIN INTERESES DEL BANCO, no del instituto. Es un atributo
 * INFORMATIVO de un pago con tarjeta de CRÉDITO: la escuela cobra el total
 * el mismo día y quien financia al paciente es el banco. El plan de pagos
 * de la ESCUELA es otra cosa (EduPaymentPlan) y sí parte el cobro en
 * mensualidades que hay que ir cobrando.
 *
 * Los plazos son los que ofrecen las terminales bancarias en México.
 */
export const EDU_MSI_OPTIONS: number[] = [3, 6, 9, 12, 18];

/**
 * Cuántas formas de pago admite UNA operación. Tres cubre el caso real del
 * mostrador (efectivo + dos tarjetas) sin convertir el formulario en una
 * hoja de cálculo — y cada forma es su propia fila de EduPayment, así que
 * el corte y el CFDI las ven todas.
 */
export const EDU_MAX_PAGOS_POR_OPERACION = 3;

/**
 * El único método que se CUENTA en el arqueo del cajón. Los demás entran al
 * corte como información, pero no hay billetes que contar.
 *
 * ⚠️ Sigue siendo SOLO efectivo con los métodos nuevos: un cobro con
 * tarjeta no mete un peso en el cajón, lo abone el banco cuando lo abone.
 */
export const EDU_CASH_METHOD: EduPaymentMethod = "CASH";

// ═══════════════════════════════════════════════════════════════════════
// Ola 4 · EL GATE DE AUTORIZACIÓN.
//
// Los dos enums que siguen son espejo 1:1 de los de Prisma, escritos como
// uniones de strings para poder importarlos desde componentes "use client"
// sin arrastrar el runtime de Prisma al navegador — igual que todos los
// anteriores. El candado de que no se desincronicen es un chequeo de TIPOS
// en src/lib/edu/__tests__/edu-autorizaciones.test.ts (lo verifica
// `tsc --noEmit`).
//
// Y la regla de siempre: la UI JAMÁS pinta el valor del enum. "CHANGES_
// REQUESTED" sobre la tarjeta de un alumno no es lo que nadie espera
// leer.
// ═══════════════════════════════════════════════════════════════════════

/**
 * QUÉ se está autorizando.
 *
 * Cuatro momentos y no uno: una escuela no firma "el caso", firma cada
 * punto en que el tratamiento AVANZA. Dos de ellos son puertas de verdad
 * (PLAN abre IN_TREATMENT, DISCHARGE abre COMPLETED) y los otros dos dejan
 * constancia de que el docente lo vio antes de que ocurriera.
 */
export type EduApprovalStage =
  | "PLAN"
  | "PROCEDURE"
  | "SESSION"
  | "DISCHARGE"
  // Ola 14. La receta que el alumno PROPONE y el docente con cédula
  // EXPIDE. No abre ninguna puerta del caso: lo que abre es la receta.
  | "PRESCRIPTION";

export const EDU_APPROVAL_STAGES: EduApprovalStage[] = [
  "PLAN",
  "PROCEDURE",
  "SESSION",
  "DISCHARGE",
  "PRESCRIPTION",
];

export const EDU_APPROVAL_STAGE_LABELS: Record<EduApprovalStage, string> = {
  PLAN: "Plan de tratamiento",
  PROCEDURE: "Procedimiento",
  SESSION: "Sesión",
  DISCHARGE: "Alta del caso",
  PRESCRIPTION: "Receta",
};

export const EDU_APPROVAL_STAGE_DESCRIPTIONS: Record<EduApprovalStage, string> = {
  PLAN: "Lo que el estudiante propone hacerle al paciente. Sin esto autorizado, el caso no pasa a tratamiento.",
  PROCEDURE: "Un acto concreto que se va a hacer hoy. No mueve el caso: deja escrito que el docente lo vio antes.",
  SESSION: "Esta sesión, en esta hora y en este sillón. Si se reagenda, la firma deja de valer.",
  DISCHARGE: "Dar por terminado el caso. Sin esto autorizado, no se cierra.",
  PRESCRIPTION:
    "La receta que el estudiante propone. La firma del docente ES la expedición: sale con su cédula, y sin ella no se imprime.",
};

/**
 * En qué va una autorización.
 *
 * 🔴 EXPIRED no lo pone una persona: lo pone el sistema cuando el contenido
 * firmado CAMBIA. Sin ese estado, el alumno manda A, el docente firma A, el
 * alumno edita a B, y B queda "autorizado por el docente".
 */
export type EduApprovalStatus =
  | "PENDING"
  | "APPROVED"
  | "CHANGES_REQUESTED"
  | "REJECTED"
  | "EXPIRED";

export const EDU_APPROVAL_STATUSES: EduApprovalStatus[] = [
  "PENDING",
  "APPROVED",
  "CHANGES_REQUESTED",
  "REJECTED",
  "EXPIRED",
];

export const EDU_APPROVAL_STATUS_LABELS: Record<EduApprovalStatus, string> = {
  PENDING: "Esperando firma",
  APPROVED: "Autorizado",
  CHANGES_REQUESTED: "Con cambios pedidos",
  REJECTED: "Rechazado",
  EXPIRED: "Vencido por edición",
};

export const EDU_APPROVAL_STATUS_DESCRIPTIONS: Record<EduApprovalStatus, string> = {
  PENDING: "El docente todavía no la ve o no la ha decidido.",
  APPROVED: "Firmada. Vale mientras el contenido siga siendo el que se firmó.",
  CHANGES_REQUESTED: "El docente pidió correcciones. Corrige y vuelve a mandarla.",
  REJECTED: "El docente dijo que no. No se hace.",
  EXPIRED: "Se editó lo que estaba autorizado, así que la firma dejó de cubrirlo. Hay que pedirla otra vez.",
};

// ── Navegación del panel ────────────────────────────────────────────────
export type EduNavSection = "operacion" | "academico" | "administracion";

/**
 * Definición estática de un item de menú. El layout (server) la filtra por
 * permiso y le pone la etiqueta; el sidebar (cliente) solo pinta.
 *
 * `permission` es un string y no `EduPermissionKey` A PROPÓSITO: si este
 * archivo importara el catálogo y el catálogo importara EduRole de aquí,
 * quedaría un ciclo. El layout hace el cast en un solo punto.
 * `null` = item que ve todo el mundo con sesión.
 */
export interface EduNavItemDef {
  key: string;
  href: string;
  icon: string;
  section: EduNavSection;
  permission: string | null;
  /**
   * RUTAS QUE ENCIENDEN ESTE ITEM SIN COLGAR DE SU `href`.
   *
   * El sidebar enciende el item cuyo href coincide más con la ruta actual.
   * Eso deja apagado el menú entero en una pantalla que pertenece a una
   * sección pero vive en otra rama del árbol: /instituto/estudiantes/{id}
   * es la ficha de alguien del PADRÓN, y no empieza por /instituto/padron.
   *
   * ⛔ No es un atajo para inventar items de menú: la ficha NO tiene entrada
   * propia. Es la forma de decir "esta rama es de esta sección" sin crear
   * una segunda pantalla en el menú que dijera lo mismo peor.
   */
  matchPrefixes?: string[];
}

/** Item YA resuelto que viaja del server al sidebar (serializable). */
export interface EduNavItem {
  key: string;
  href: string;
  icon: string;
  section: EduNavSection;
  label: string;
  /** Ver EduNavItemDef.matchPrefixes. */
  matchPrefixes?: string[];
  /**
   * Cuántas cosas esperan a esta persona en esa opción («Autorizaciones 3»).
   * Opcional: el layout NO lo calcula (correría en cada pantalla); lo llena
   * el armazón con lo que contesta GET /api/instituto/avisos. Cero o ausente
   * = no se pinta.
   */
  count?: number;
}

/**
 * Menú del panel. Cada item corresponde a una pantalla que EXISTE: un
 * sidebar con entradas que redirigen se lee como una app rota, no como un
 * producto joven.
 *
 * Para agregar una pantalla en las olas siguientes: una línea aquí + su key
 * en EDU_ALL_PERMISSIONS + su etiqueta en EDU_NAV_LABELS + el icono en el
 * mapa ICONS de src/components/edu/edu-shell.tsx. Nada más.
 * ⚠️ Un icono que no esté en ese mapa cae al genérico EN SILENCIO.
 *
 * El orden importa: dentro de una sección se pintan en este orden, y el
 * sidebar marca activo el item cuyo href COINCIDE MÁS (el más largo), así
 * que /instituto/padron/estructura no enciende también "Padrón".
 */
export const EDU_NAV_ITEMS: EduNavItemDef[] = [
  {
    key: "inicio",
    href: "/instituto/inicio",
    icon: "home",
    section: "operacion",
    permission: "inicio.view",
  },
  // ── Ola 7 · el panel de dirección ────────────────────────────────────
  {
    // Va SEGUNDO, pegado a Inicio, y solo lo ve la dirección (nadie más
    // lleva "direccion.panel"). La posición no es un capricho: es la
    // pantalla que el director abre PRIMERO cada mañana y la que proyecta
    // en la junta. Enterrada en "Administración" —donde están las cosas
    // que se tocan una vez al año— se abriría el día que alguien la
    // buscara.
    //
    // ⚠️ Para los otros tres roles este item NO EXISTE: el layout filtra
    // por permiso, así que el sidebar de un docente sigue empezando en
    // "Mi día".
    key: "direccion",
    href: "/instituto/direccion",
    icon: "activity",
    section: "operacion",
    permission: "direccion.panel",
  },
  // ── Ola de la CLÍNICA EN VIVO · el tablero de sillones ──────────────
  {
    // Va TERCERO, pegado a Dirección y ANTES de "Mi agenda", y la posición
    // vale para los dos roles que lo ven: para el director es la pantalla
    // que se proyecta en la pared del piso clínico, y para el docente es lo
    // primero que mira al llegar —"¿qué sillón hay libre?"— antes incluso
    // que su propia agenda. Enterrado en Administración, al lado de los
    // sillones que se dan de alta una vez al año, no lo abriría nadie.
    //
    // ⚠️ Para CAJA y para el ALUMNO este item NO EXISTE: el layout filtra
    // por permiso y ninguno de los dos lleva "clinica.view". El sidebar de
    // un estudiante sigue empezando en "Mi agenda".
    key: "clinica",
    href: "/instituto/clinica",
    icon: "layout-grid",
    section: "operacion",
    permission: "clinica.view",
  },
  {
    // Va justo después de Inicio y antes de la agenda completa a
    // propósito: es la pantalla del ALUMNO, que llega al piso clínico con
    // el teléfono en la mano y necesita UNA cosa — qué le toca hoy.
    key: "mi-dia",
    href: "/instituto/mi-dia",
    icon: "sun",
    section: "operacion",
    permission: "agenda.view",
  },
  {
    // ── Ola 4 · el gate de autorización ──────────────────────────────
    // Va TERCERO, pegado a "Mi día" y ANTES de la agenda completa, y la
    // posición no es decorativa: es la pantalla que un docente abre de
    // pie, con guantes, en el piso clínico. Enterrada bajo Pacientes se
    // consulta al final del día — y una autorización que se firma al
    // final del día es un paciente que se fue sin tratamiento.
    key: "autorizaciones",
    href: "/instituto/autorizaciones",
    icon: "stamp",
    section: "operacion",
    permission: "autorizaciones.view",
  },
  {
    key: "agenda",
    href: "/instituto/agenda",
    icon: "calendar",
    section: "operacion",
    permission: "agenda.view",
  },
  {
    key: "pacientes",
    href: "/instituto/pacientes",
    icon: "contact",
    section: "operacion",
    permission: "pacientes.view",
  },
  {
    // ── Ola de Casos · la clínica entera en una tabla ─────────────────
    // Va pegado a Pacientes: son las dos caras de la misma operación (la
    // persona / su tratamiento). Hasta esta ola un caso solo se veía
    // entrando al paciente, y la dirección no podía contestar "¿cuántos
    // están atorados en firma?" sin abrir fichas una por una.
    //
    // ⚠️ CAJA no lo ve — y no solo por esta línea: no trae "casos.view"
    // por default, el layout además lo esconde con alcance "none", y la
    // pantalla y la API vuelven a cerrar. El item escondido nunca es el
    // candado.
    key: "casos",
    href: "/instituto/casos",
    icon: "folder-open",
    section: "operacion",
    permission: "casos.view",
  },
  {
    key: "padron",
    href: "/instituto/padron",
    icon: "users",
    section: "academico",
    permission: "padron.view",
    // La ficha de un estudiante es padrón aunque su ruta no lo parezca.
    // /instituto/docentes/{id} no necesita nada de esto: ya cuelga del href
    // de su propio item.
    matchPrefixes: ["/instituto/estudiantes", "/instituto/portafolio"],
  },
  {
    key: "estructura",
    href: "/instituto/padron/estructura",
    icon: "layers",
    section: "academico",
    permission: "padron.manage",
  },
  {
    key: "docentes",
    href: "/instituto/docentes",
    icon: "user-check",
    section: "academico",
    permission: "docentes.view",
  },
  {
    // Los sillones son infraestructura de la escuela, no operación del
    // día: se dan de alta una vez y casi no se vuelven a tocar.
    key: "sillones",
    href: "/instituto/sillones",
    icon: "chair",
    section: "administracion",
    permission: "sillones.view",
  },
  // ── Ola 5 · tarifarios y caja ────────────────────────────────────────
  {
    // Caja es OPERACIÓN del día y va con la agenda: quien cobra está en el
    // mostrador, no en una oficina. El corte cuelga de aquí (/caja/corte) y
    // no lleva item propio: se llega desde la pantalla de cobro, que es
    // donde uno está cuando decide cortar.
    key: "caja",
    href: "/instituto/caja",
    icon: "banknote",
    section: "operacion",
    permission: "caja.view",
  },
  {
    // Los tarifarios y el catálogo son configuración: se tocan al arrancar
    // y cuando suben los precios, no todos los días.
    key: "tarifarios",
    href: "/instituto/tarifarios",
    icon: "tags",
    section: "administracion",
    permission: "tarifarios.view",
  },
  {
    key: "procedimientos",
    href: "/instituto/procedimientos",
    icon: "clipboard-list",
    section: "administracion",
    permission: "tarifarios.view",
  },
  // ── Ola 6 · evaluación académica ─────────────────────────────────────
  {
    // Va en ACADÉMICO y justo después del padrón: la pregunta que abre
    // esta pantalla ("¿quién va atrasado?") es la misma que se hace quien
    // acaba de mirar la lista de alumnos.
    //
    // ⚠️ Lo abre el ALUMNO también, y ahí ve UNA fila: la suya. No hace
    // falta una pantalla aparte para él — la recorta el alcance, igual que
    // en la bandeja de autorizaciones de la Ola 4.
    key: "evaluacion",
    href: "/instituto/evaluacion",
    icon: "gauge",
    section: "academico",
    permission: "evaluacion.view",
  },
  {
    // «Mi portafolio» (función Portafolio del estudiante). El permiso es el
    // de la bitácora académica, pero el armazón solo lo pinta a quien tiene
    // alcance «own» sobre los casos (el estudiante): dirección y docente
    // abren el de cada estudiante desde su ficha, no desde el menú.
    key: "portafolio",
    href: "/instituto/portafolio",
    icon: "book-image",
    section: "academico",
    permission: "evaluacion.view",
  },
  {
    // Rúbricas y requisitos van en ADMINISTRACIÓN y no en Académico a
    // propósito: son configuración —se capturan al arrancar el ciclo y
    // casi no se vuelven a tocar—, igual que los tarifarios. Lo académico
    // del día a día es la pantalla de arriba.
    key: "rubricas",
    href: "/instituto/rubricas",
    icon: "ruler",
    section: "administracion",
    permission: "rubricas.manage",
  },
  {
    key: "requisitos",
    href: "/instituto/requisitos",
    icon: "list-checks",
    section: "administracion",
    permission: "requisitos.manage",
  },
  // ── Ola 1B · las cuentas ─────────────────────────────────────────────
  {
    // Va en ADMINISTRACIÓN y no en ACADÉMICO a propósito: aquí se dan de
    // alta las cuentas de TODO el instituto —dirección, docentes, alumnos
    // y caja—, no solo las del padrón. Un cajero no es asunto académico, y
    // meterlo bajo "Académico" haría que quien busca "cómo doy de alta al
    // de recepción" no lo encontrara.
    key: "equipo",
    href: "/instituto/equipo",
    icon: "user-plus",
    section: "administracion",
    permission: "equipo.manage",
  },
  // ── Ola C·2 · la bitácora del instituto (NOM-024) ────────────────────
  {
    // La pantalla la entregó la Ola C·2 y se quedó SIN item de menú porque
    // este archivo es compartido y no era de aquella casilla: se llegaba
    // solo desde la lista de pacientes y desde la ficha. Esto es esa
    // entrada, puesta al integrar la ola.
    //
    // Va en ADMINISTRACIÓN y no en Operación: no se abre cada mañana, se
    // abre cuando hay que CONTESTAR algo —una queja, una auditoría, un
    // "¿quién vio este expediente?"—, que es el mismo ritmo que Equipo o
    // Sedes.
    //
    // ⚠️ `direccion.panel` y NO una key nueva, que es exactamente lo que
    // ya protege la pantalla: una key nueva NO le llega a quien tenga
    // `permissionsOverride` guardado —el override REEMPLAZA al default— y
    // habría dejado el item invisible justo para el director que ya se
    // personalizó los permisos. Item y pantalla comparten candado, así que
    // no hay forma de que el menú ofrezca algo que la página niegue.
    //
    // El href es MÁS LARGO que el de "Dirección" y el sidebar marca activo
    // el que coincide más, así que abrir la bitácora no enciende también
    // el item del panel.
    //
    // 🔴 LA KEY ES "bitacora-instituto" Y NO "bitacora" A PROPÓSITO. En
    // este vertical hay DOS bitácoras y son cosas distintas:
    //   · la de EVALUACIÓN — el historial de un alumno, que se exporta en
    //     CSV desde /api/instituto/evaluacion/[id]/export y NO tiene item
    //     de menú porque se llega desde Evaluación, que es donde uno está
    //     cuando pregunta por un alumno concreto (Ola 6);
    //   · ÉSTA — el libro NOM-024 del instituto entero.
    // La Ola 6 dejó clavado `enMenu.has("bitacora") === false` para que la
    // suya no se colara al menú por descuido, y esa cerradura sigue siendo
    // correcta: es la de evaluación la que no va en el menú. Usar aquí esa
    // misma key la habría roto midiendo un texto en vez de una intención.
    key: "bitacora-instituto",
    href: "/instituto/direccion/bitacora",
    icon: "scroll-text",
    section: "administracion",
    permission: "direccion.panel",
  },
  // ── Ola 11 · las sedes ───────────────────────────────────
  {
    // Va en ADMINISTRACIÓN y no en Operación: una sede se da de alta al
    // abrir el campus y casi no se vuelve a tocar, igual que los sillones
    // o los tarifarios. Lo que se usa TODOS los días no es esta pantalla
    // sino el selector de la barra superior, que no necesita permiso —
    // cambiar de sede es moverse entre lo que el acceso ya autoriza.
    //
    // Y va DESPUÉS de "Sillones" a propósito: se lee de fuera hacia
    // dentro (la sede contiene los sillones), pero quien llega buscando
    // "dónde doy de alta el campus sur" ya está mirando esta sección.
    key: "sedes",
    href: "/instituto/sedes",
    icon: "building",
    section: "administracion",
    permission: "sedes.view",
  },
  // ── Ola 8 · la cartera de IA ─────────────────────────────────────────
  {
    // Va en ADMINISTRACIÓN, al final: es dinero del contrato, no operación
    // del día. Se abre cuando alguien pregunta "¿por qué se apagó el
    // micrófono?" o "¿en qué se nos fue el cupo?", no cada mañana.
    //
    // ⚠️ Solo lo ve DIRECCIÓN, y no por dónde está en el menú sino por el
    // permiso: "ia.view" no lo trae ningún otro rol por defecto. Y aunque
    // se lo encendieran a un alumno por override, el ALCANCE del gasto
    // (visibility.ts, recurso "charges") le devuelve "none" — el mismo
    // doble candado del dinero de la Ola 5.
    key: "ia",
    href: "/instituto/ia",
    icon: "sparkles",
    section: "administracion",
    permission: "ia.view",
  },
  // ── Ola 9 · WhatsApp y recordatorios ─────────────────────────────────
  {
    // Va en ADMINISTRACIÓN y la ÚLTIMA: es configuración que se toca una
    // vez —conectar el número, registrar las plantillas, decidir cuántas
    // horas antes sale el recordatorio— y casi no se vuelve a abrir. Lo que
    // sí se usa a diario (mandarle la carta o el recibo a un paciente) no
    // está aquí: está en la ficha del paciente, que es donde uno está
    // cuando lo necesita.
    key: "whatsapp",
    href: "/instituto/whatsapp",
    icon: "message-circle",
    section: "administracion",
    permission: "whatsapp.view",
  },
  // ── Ola 10 · facturación CFDI ────────────────────────────────────────
  {
    // Va en OPERACIÓN y pegada a Caja, no en Administración: el paciente
    // pide su factura EN EL MOSTRADOR, mientras paga. Enterrarla entre los
    // tarifarios y las rúbricas sería mandar a quien cobra a buscar en la
    // sección que no abre nunca, con el paciente esperando.
    //
    // Los DATOS FISCALES del instituto cuelgan de aquí
    // (/instituto/facturacion/datos-fiscales) y no llevan item propio, por
    // lo mismo que el corte de caja: se llega desde la pantalla donde uno
    // está cuando descubre que faltan.
    key: "facturacion",
    href: "/instituto/facturacion",
    icon: "receipt",
    section: "operacion",
    permission: "facturacion.view",
  },
];

/** Etiqueta de cada sección del menú (las vacías no se pintan). */
export const EDU_NAV_SECTION_LABELS: Record<EduNavSection, string> = {
  operacion: "Operación",
  academico: "Académico",
  administracion: "Administración",
};

/** Orden en que se pintan las secciones del sidebar. */
export const EDU_NAV_SECTION_ORDER: EduNavSection[] = [
  "operacion",
  "academico",
  "administracion",
];

/** Etiqueta de menú de cada item (español; el vertical no está en i18n). */
export const EDU_NAV_LABELS: Record<string, string> = {
  inicio: "Inicio",
  // Ola 7. "Dirección" y no "Tablero" ni "Panel": la escuela le dice así a
  // quien la dirige, y el item solo lo ve esa persona.
  direccion: "Dirección",
  // Ola 12: era "Mi día". Se renombra porque la pantalla ganó la vista de
  // SEMANA — un alumno necesita saber qué trae el jueves, no solo lo de
  // esta tarde. La ruta sigue siendo /instituto/mi-dia: renombrarla
  // rompería los enlaces guardados, igual que con /padron/estructura.
  // Ola de la Clínica en vivo. "Clínica en vivo" y no "Sillones": ese
  // nombre ya es de la pantalla donde se dan de alta, y dos items que se
  // leen igual en el mismo menú son dos sitios donde equivocarse.
  clinica: "Clínica en vivo",
  "mi-dia": "Mi agenda",
  autorizaciones: "Autorizaciones",
  agenda: "Agenda",
  pacientes: "Pacientes",
  casos: "Casos",
  // Cierre: era "Padrón" y el dueño del producto tuvo que preguntar qué
  // significaba — si él dudó, una escuela también. Después pidió
  // "Estudiantes" en vez de "Alumnos". Se renombra SOLO lo que se lee: la
  // ruta sigue siendo /instituto/padron (renombrarla rompería los enlaces
  // guardados), el modelo sigue siendo EduStudent y las keys siguen siendo
  // padron.view / padron.manage. Misma regla que "Especialidades" un
  // renglón más abajo.
  padron: "Estudiantes",
  // Ola 1B: la escuela les dice ESPECIALIDADES, no "programas". El modelo
  // sigue llamándose EduProgram y la ruta sigue siendo /padron/estructura —
  // solo cambia lo que se LEE. Renombrar el modelo obligaría a migrar
  // tablas y a tocar el dental; renombrar la ruta rompería los enlaces que
  // la escuela ya tenga guardados.
  estructura: "Especialidades y generaciones",
  docentes: "Docentes",
  sillones: "Sillones",
  caja: "Caja",
  tarifarios: "Tarifarios",
  procedimientos: "Procedimientos",
  equipo: "Equipo",
  evaluacion: "Evaluación",
  portafolio: "Mi portafolio",
  rubricas: "Rúbricas",
  requisitos: "Requisitos",
  sedes: "Sedes",
  // Ola 8. "Consumo de IA" y no "IA" a secas: la pantalla no configura la
  // inteligencia artificial, contesta en qué se está yendo el cupo. Un
  // item que dijera "IA" haría que quien busca "por qué se apagó el
  // micrófono" no supiera que es aquí.
  ia: "Consumo de IA",
  whatsapp: "WhatsApp",
  // Ola C·2. "Bitácora" y no "Auditoría": es como la NOM-024 y como la
  // propia escuela le dicen al libro de quién hizo qué. "Auditoría" se lee
  // como algo que le hacen a uno desde fuera. La key lleva el sufijo
  // porque hay otra bitácora en el vertical (la de evaluación); lo que se
  // LEE en el menú es solo "Bitácora", que es como la llama la escuela.
  "bitacora-instituto": "Bitácora",
  facturacion: "Facturación",
};

// ── Marca del vertical ──────────────────────────────────────────────────
export const EDU_BRAND = {
  product: "DaleControl",
  vertical: "Institucional",
  /** Lo que se lee en el login y en el <title>. */
  full: "DaleControl Institucional",
  tagline: "El panel de las escuelas de especialidades odontológicas",
} as const;

/**
 * Las áreas que vienen. Se pintan en Inicio como "Próximamente" para que
 * nadie las busque en el menú, y son las mismas que cada ola irá cableando.
 * Vive aquí y no en la página porque la lista es del PRODUCTO, no de una
 * pantalla: cuando una área se entregue, se saca de aquí y se agrega a
 * EDU_NAV_ITEMS, en el mismo commit.
 */
export const EDU_UPCOMING_AREAS: { key: string; title: string; detail: string }[] = [
  // "padron" salió de esta lista en la Ola 1A, "agenda" en la Ola 2,
  // "expediente" en la Ola 3, "caja" en la Ola 5, "autorizaciones" en la
  // Ola 4 y "evaluacion" en la Ola 6, cada una en el mismo commit en que
  // se entregó. Es la regla: un área está en el menú o está aquí, nunca en
  // las dos ni en ninguna. (El candado es la prueba "un área entregada
  // sale de 'Próximamente'" de edu-permissions.test.ts.)
  //
  // 🔴 LA LISTA SE QUEDÓ VACÍA CON LA OLA 6, y eso es exactamente lo que
  // tenía que pasar: ya no hay ninguna área anunciada que no exista. La
  // pantalla de Inicio deja de pintar el bloque "Próximamente" entero
  // cuando esto está vacío — un encabezado con nada debajo se lee como una
  // app rota, que es justo lo que esta lista existía para evitar. Si una
  // ola futura anuncia algo, se agrega aquí y el bloque vuelve solo.
  //
  // ⚠️ EL EXPEDIENTE ES LA EXCEPCIÓN A "ni en ninguna de las dos", y es a
  // propósito: no tiene item de menú porque no es una pantalla suelta —
  // vive DENTRO de la ficha del paciente (/instituto/pacientes/[id]), que
  // es donde está la persona cuando lo necesita. Un item "Expediente" en
  // el sidebar tendría que abrir una pantalla que solo pregunta "¿de qué
  // paciente?", y eso es un paso de más en un teléfono, de pie, con el
  // paciente en el sillón. Se llega desde Pacientes, que sí está en el
  // menú.
];

// ═══════════════════════════════════════════════════════════════════════
// Ola 8 · LA CARTERA DE IA — los dos enums del cupo.
//
// Espejo 1:1 de los enums EduAiFeature y EduAiUnit de Prisma, escritos
// como uniones de strings para poder importarlos desde componentes
// "use client" sin arrastrar el runtime de Prisma al navegador — igual que
// EduRole y los cinco de la Ola 2. El candado de que no se desincronicen
// es un chequeo de TIPOS en src/lib/edu/__tests__/edu-ia.test.ts (lo
// verifica `tsc --noEmit`).
//
// Y la regla de siempre: la UI JAMÁS pinta el valor del enum. "ANALISIS"
// en mayúsculas y sin tilde no es lo que un alumno espera leer.
// ═══════════════════════════════════════════════════════════════════════

/** Las dos funciones de IA que consumen cupo. */
export type EduAiFeature = "DICTADO" | "ANALISIS";

export const EDU_AI_FEATURES: EduAiFeature[] = ["DICTADO", "ANALISIS"];

export const EDU_AI_FEATURE_LABELS: Record<EduAiFeature, string> = {
  DICTADO: "Dictado por voz",
  ANALISIS: "Análisis radiográfico con IA",
};

/** Qué es cada una, en una línea. Se lee en el desglose del consumo. */
export const EDU_AI_FEATURE_DESCRIPTIONS: Record<EduAiFeature, string> = {
  DICTADO:
    "El micrófono de la nota clínica: se dicta y se transcribe. Se cobra por segundo de audio.",
  ANALISIS:
    "La lectura de apoyo sobre una radiografía. Es apoyo, no diagnóstico. Se cobra por token.",
};

/**
 * En qué se mide lo que consumió una llamada.
 *
 * Existe porque las dos funciones NO se cobran igual: el análisis por
 * tokens y el dictado por segundos de audio. Una tarifa que solo supiera
 * de tokens no podría ponerle precio al dictado, y el cupo de la escuela
 * se lo estaría comiendo gratis.
 */
export type EduAiUnit = "TOKEN" | "SECOND";

export const EDU_AI_UNITS: EduAiUnit[] = ["TOKEN", "SECOND"];

export const EDU_AI_UNIT_LABELS: Record<EduAiUnit, string> = {
  TOKEN: "Token",
  SECOND: "Segundo de audio",
};

// ═══════════════════════════════════════════════════════════════════════
// Ola 14 · RECETAS — el estado de la receta.
//
// Espejo 1:1 del enum EduPrescriptionStatus de Prisma, escrito como unión
// de strings para poder importarlo desde componentes "use client" sin
// arrastrar el runtime de Prisma al navegador — igual que todos los
// anteriores. El candado de que no se desincronicen es un chequeo de
// TIPOS en src/lib/edu/__tests__/edu-recetas.test.ts (lo verifica
// `tsc --noEmit`).
//
// Y la regla de siempre: la UI JAMÁS pinta el valor del enum.
// ═══════════════════════════════════════════════════════════════════════

/**
 * En qué va la receta.
 *
 * 🔴 EXPEDIDA congela el contenido para siempre: una receta expedida no
 * se edita ni se borra — se ANULA con motivo y se hace otra. Y una
 * PENDIENTE o RECHAZADA no se imprime, no se manda y no se descarga: sin
 * la firma del docente no hay cédula que la respalde, y ése es el gate.
 */
export type EduPrescriptionStatus =
  | "BORRADOR"
  | "PENDIENTE"
  | "EXPEDIDA"
  | "RECHAZADA"
  | "ANULADA"
  | "ARCHIVADA";

export const EDU_PRESCRIPTION_STATUSES: EduPrescriptionStatus[] = [
  "BORRADOR",
  "PENDIENTE",
  "EXPEDIDA",
  "RECHAZADA",
  "ANULADA",
  "ARCHIVADA",
];

export const EDU_PRESCRIPTION_STATUS_LABELS: Record<EduPrescriptionStatus, string> = {
  BORRADOR: "Borrador",
  PENDIENTE: "Esperando firma",
  EXPEDIDA: "Expedida",
  RECHAZADA: "Rechazada",
  ANULADA: "Anulada",
  ARCHIVADA: "Archivada",
};

export const EDU_PRESCRIPTION_STATUS_DESCRIPTIONS: Record<EduPrescriptionStatus, string> = {
  BORRADOR: "La estás armando. Todavía se puede cambiar todo.",
  PENDIENTE:
    "Mandada a autorización. No se puede imprimir ni entregar: falta la firma del docente con cédula.",
  EXPEDIDA: "Firmada por el docente. Queda congelada con su cédula; se imprime y se entrega.",
  RECHAZADA: "El docente dijo que no, y dejó escrito por qué. No se imprime.",
  ANULADA:
    "Se anuló después de expedida, con motivo. No se borra: el documento existió y sale marcado.",
  ARCHIVADA:
    "Rechazada y guardada: sale de la lista de trabajo sin borrarse. La propuesta y el motivo del docente se siguen leyendo.",
};

/**
 * A qué estados puede pasar una receta desde donde está.
 *
 * EXPEDIDA solo lleva a ANULADA: la regla "una expedida se anula y se hace
 * otra", escrita como dato en vez de como un `if` que alguien puede olvidar
 * en el segundo endpoint. PENDIENTE → BORRADOR es la vuelta que da el
 * docente al pedir cambios; PENDIENTE → EXPEDIDA / RECHAZADA son su firma y
 * su no, y las tres las escribe la MISMA transacción que decide la
 * autorización de la Ola 4.
 *
 * ═══════════════════════════════════════════════════════════════════════
 * 🔴 OLA C · RECHAZADA → ARCHIVADA, Y POR QUÉ ESTO **NO** CONTRADICE LA
 * DECISIÓN QUE LA CASILLA ANTERIOR DEJÓ ESCRITA.
 *
 * H-24 quedó a medias: mover de caso en BORRADOR y retirar lo propuesto se
 * arreglaron, pero RECHAZADA seguía sin salida (`[]`) y la receta se
 * quedaba en la lista del alumno PARA SIEMPRE. La casilla de entonces se
 * negó —con razón— a abrir RECHAZADA → ANULADA, y lo dejó por escrito: una
 * ANULADA **se imprime** (marcada, con su motivo), así que darle ese camino
 * a algo que nunca llevó la cédula de un docente sacaría papel sin firma de
 * la escuela. Ésa era la regla, y sigue teniendo razón.
 *
 * ARCHIVADA no la toca. NO es imprimible —`eduRecetaPrintable` sigue
 * diciendo que sí solo a EXPEDIDA y a ANULADA— y no es una anulación: es
 * "guardada, fuera de la vista de trabajo". La propuesta existió, el
 * docente dijo que no y por qué, y las dos cosas se siguen leyendo. Con
 * motivo, con autor y con fecha, en cuatro columnas propias
 * (`archivedAt`, `archivedByUserId`, `archivedByName`, `archiveReason`)
 * que NO reutilizan las de la anulación: dos actos distintos compartiendo
 * columna es cómo se pierde cuál de los dos ocurrió.
 *
 * ARCHIVADA es terminal. Una receta archivada no vuelve: se propone otra.
 * ═══════════════════════════════════════════════════════════════════════
 */
export const EDU_PRESCRIPTION_TRANSITIONS: Record<
  EduPrescriptionStatus,
  EduPrescriptionStatus[]
> = {
  BORRADOR: ["PENDIENTE"],
  PENDIENTE: ["EXPEDIDA", "RECHAZADA", "BORRADOR"],
  EXPEDIDA: ["ANULADA"],
  RECHAZADA: ["ARCHIVADA"],
  ANULADA: [],
  ARCHIVADA: [],
};

// ═══════════════════════════════════════════════════════════════════════
// PAGOS A MESES — el plan de pagos de un cobro.
//
// EduPaymentPlanStatus es espejo 1:1 del enum de Prisma, escrito como
// unión de strings para poder importarlo desde componentes "use client"
// sin arrastrar el runtime de Prisma al navegador — igual que todos los
// anteriores. El candado de que no se desincronicen es un chequeo de
// TIPOS en src/lib/edu/__tests__/edu-pagos.test.ts (lo verifica
// `tsc --noEmit`).
//
// Y la regla de siempre: la UI JAMÁS pinta el valor del enum.
// ═══════════════════════════════════════════════════════════════════════

/**
 * En qué va el plan. LIQUIDADO lo escribe la MISMA transacción que
 * registra el pago de la última mensualidad; CANCELADO es un acto con
 * autor y motivo. No hay más estados: "vencido" no es del plan sino de
 * cada mensualidad — y ése ni siquiera se guarda (ver abajo).
 */
export type EduPaymentPlanStatus = "ACTIVO" | "LIQUIDADO" | "CANCELADO";

export const EDU_PAYMENT_PLAN_STATUSES: EduPaymentPlanStatus[] = [
  "ACTIVO",
  "LIQUIDADO",
  "CANCELADO",
];

export const EDU_PAYMENT_PLAN_STATUS_LABELS: Record<EduPaymentPlanStatus, string> = {
  ACTIVO: "Activo",
  LIQUIDADO: "Liquidado",
  CANCELADO: "Cancelado",
};

export const EDU_PAYMENT_PLAN_STATUS_DESCRIPTIONS: Record<EduPaymentPlanStatus, string> = {
  ACTIVO: "Tiene mensualidades por cobrar.",
  LIQUIDADO: "Todas sus mensualidades están pagadas.",
  CANCELADO: "Se canceló con motivo. El saldo del cobro vuelve a cobrarse normal.",
};

/**
 * 🔴 El estado de UNA mensualidad. NO es un enum de Prisma y no es un
 * olvido: en la base solo se guardan los HECHOS (el pago que la liquidó y
 * su fecha de vencimiento) y esto se DERIVA en cada lectura con
 * eduInstallmentStatus (pagos-core.ts). Una columna "VENCIDA" necesitaría
 * un cron que la escriba — y un cron que falla deja toda la cartera
 * diciendo "al corriente".
 */
export type EduInstallmentStatus = "PENDIENTE" | "PAGADA" | "VENCIDA";

export const EDU_INSTALLMENT_STATUS_LABELS: Record<EduInstallmentStatus, string> = {
  PENDIENTE: "Pendiente",
  PAGADA: "Pagada",
  VENCIDA: "Vencida",
};

export const EDU_INSTALLMENT_STATUS_DESCRIPTIONS: Record<EduInstallmentStatus, string> = {
  PENDIENTE: "Todavía no llega su fecha. El día del vencimiento sigue pendiente: vence hoy, no ayer.",
  PAGADA: "Tiene su pago registrado. El recibo dice cuándo y quién lo recibió.",
  VENCIDA: "Pasó su fecha sin pago. Lo dice el calendario en cada lectura, no un proceso nocturno.",
};

// ═══════════════════════════════════════════════════════════════════════
// OLA B · LA FOTO CLÍNICA Y LOS TRES ENUMS NUEVOS DE LA FICHA.
//
// Los cinco son espejo 1:1 de los enums de Prisma, escritos como uniones
// de strings para poder importarlos desde componentes "use client" sin
// arrastrar el runtime de Prisma al navegador — igual que todos los
// anteriores. El candado de que no se desincronicen es un chequeo de
// TIPOS en src/lib/edu/__tests__/edu-fotos.test.ts (lo verifica
// `tsc --noEmit`, y por lo tanto `next build`).
//
// Y la regla de siempre: la UI JAMÁS pinta el valor del enum.
// ═══════════════════════════════════════════════════════════════════════

/**
 * LA ETAPA de una foto clínica.
 *
 * 🔴 ES TODO EL ANTES/DESPUÉS. El comparador no empareja fotos por ningún
 * algoritmo: ordena por `capturedAt` y propone A = la primera PRE y B = la
 * última POST o CONTROL. Toda la inteligencia del "antes y después" está
 * en este campo — nada más.
 *
 * El orden del array ES el orden en que se pinta la galería, y por eso
 * vive aquí y no dentro de un componente.
 */
export type EduPhotoStage = "PRE" | "DURANTE" | "POST" | "CONTROL";

export const EDU_PHOTO_STAGES: EduPhotoStage[] = ["PRE", "DURANTE", "POST", "CONTROL"];

export const EDU_PHOTO_STAGE_LABELS: Record<EduPhotoStage, string> = {
  PRE: "Antes",
  DURANTE: "Durante",
  POST: "Después",
  CONTROL: "Control",
};

export const EDU_PHOTO_STAGE_DESCRIPTIONS: Record<EduPhotoStage, string> = {
  PRE: "Cómo llegó el paciente, antes de tocar nada. Es la mitad izquierda del comparador.",
  DURANTE: "El tratamiento en marcha: una fase, una prueba, un provisional.",
  POST: "Al terminar el tratamiento. Es la mitad derecha del comparador.",
  CONTROL: "Una revisión posterior: a los seis meses, al año. También sirve de “después”.",
};

/**
 * LA VISTA: desde dónde se tomó la foto.
 *
 * Diez valores y no los cuarenta del dental: aquél mezcla las vistas de
 * endodoncia, periodoncia e implantes de sus módulos de especialidad, que
 * aquí no existen. `OTRA` es el default a propósito — obligar a clasificar
 * antes de subir produce datos inventados, y la vista se corrige después.
 */
export type EduPhotoType =
  | "FRONTAL"
  | "SONRISA"
  | "PERFIL_DER"
  | "PERFIL_IZQ"
  | "OCLUSAL_SUP"
  | "OCLUSAL_INF"
  | "INTRAORAL_FRONTAL"
  | "INTRAORAL_DER"
  | "INTRAORAL_IZQ"
  | "OTRA";

export const EDU_PHOTO_TYPES: EduPhotoType[] = [
  "FRONTAL",
  "SONRISA",
  "PERFIL_DER",
  "PERFIL_IZQ",
  "OCLUSAL_SUP",
  "OCLUSAL_INF",
  "INTRAORAL_FRONTAL",
  "INTRAORAL_DER",
  "INTRAORAL_IZQ",
  "OTRA",
];

export const EDU_PHOTO_TYPE_LABELS: Record<EduPhotoType, string> = {
  FRONTAL: "Frontal",
  SONRISA: "Sonrisa",
  PERFIL_DER: "Perfil derecho",
  PERFIL_IZQ: "Perfil izquierdo",
  OCLUSAL_SUP: "Oclusal superior",
  OCLUSAL_INF: "Oclusal inferior",
  INTRAORAL_FRONTAL: "Intraoral frontal",
  INTRAORAL_DER: "Intraoral derecha",
  INTRAORAL_IZQ: "Intraoral izquierda",
  OTRA: "Otra",
};

/**
 * EMBARAZO / LACTANCIA del paciente.
 *
 * 🔴 La columna es NULLABLE y `DESCONOCIDO` está en el enum, y no es
 * redundante: `null` = nadie preguntó · `DESCONOCIDO` = se preguntó y no
 * se sabe. Es la misma distinción que ya hace `historyRecordedAt` con los
 * antecedentes.
 */
export type EduPregnancy = "NO" | "EMBARAZO" | "LACTANCIA" | "DESCONOCIDO";

export const EDU_PREGNANCY_VALUES: EduPregnancy[] = ["NO", "EMBARAZO", "LACTANCIA", "DESCONOCIDO"];

export const EDU_PREGNANCY_LABELS: Record<EduPregnancy, string> = {
  NO: "No",
  EMBARAZO: "Embarazo",
  LACTANCIA: "Lactancia",
  DESCONOCIDO: "No lo sabe",
};

/** Lo que la ficha enseña cuando la columna está vacía. */
export const EDU_PREGNANCY_SIN_DATO = "No se ha preguntado";

/** Por dónde quiere que le hablen. `NINGUNO` es una respuesta, no un vacío. */
export type EduContactPreference = "WHATSAPP" | "LLAMADA" | "CORREO" | "NINGUNO";

export const EDU_CONTACT_PREFERENCES: EduContactPreference[] = [
  "WHATSAPP",
  "LLAMADA",
  "CORREO",
  "NINGUNO",
];

export const EDU_CONTACT_PREFERENCE_LABELS: Record<EduContactPreference, string> = {
  WHATSAPP: "WhatsApp",
  LLAMADA: "Llamada",
  CORREO: "Correo",
  NINGUNO: "No quiere que le contacten",
};

/**
 * CUÁNTO, para los tres hábitos que le importan a una escuela dental.
 * Enum y no texto libre: lo que se escribe a mano no se puede filtrar ni
 * alertar. El detalle en palabras va en `habitsNotes`.
 */
export type EduHabitLevel = "NO" | "OCASIONAL" | "FRECUENTE" | "DESCONOCIDO";

export const EDU_HABIT_LEVELS: EduHabitLevel[] = ["NO", "OCASIONAL", "FRECUENTE", "DESCONOCIDO"];

export const EDU_HABIT_LEVEL_LABELS: Record<EduHabitLevel, string> = {
  NO: "No",
  OCASIONAL: "Ocasional",
  FRECUENTE: "Frecuente",
  DESCONOCIDO: "No lo sabe",
};
