// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — contrato compartido del vertical.
// Espejo de src/lib/laboratorios/types.ts. ÚNICA fuente de verdad de tipos,
// catálogos, flujos de estado, terminología y rutas del producto barber.
//
// Barber es un producto SEPARADO del dental. Multi-tenant: barbershopId sale
// SIEMPRE de la sesión (getBarberContext en src/lib/barber-auth.ts), NUNCA
// del body/query. Ojo Prisma: barbershopId undefined BORRA el filtro — jamás
// dejar pasar un undefined a un where.
//
// TERMINOLOGÍA (obligatoria en TODA la UI del vertical): cliente / barbero /
// barbería / servicio / visita. PROHIBIDO: "paciente", "doctor", "Dr.",
// "clínica", "consulta", "expediente". Ver BARBER_TERMS abajo.
//
// ── CONTRATO DE RUTAS ───────────────────────────────────────────────────
// Panel (sesión de barbería, guard en src/app/barber/(panel)/layout.tsx):
//   /barber                → router (login / suscripción / inicio)
//   /barber/registro       → alta pública de barbería (sin sesión)
//   /barber/inicio         → dashboard               (T1 · Ola 1)
//   /barber/agenda         → agenda de citas         (T2)
//   /barber/fila           → fila virtual walk-ins   (T3)
//   /barber/solicitudes    → solicitudes de reserva pública (T2)
//   /barber/clientes       → clientes + preferencias (T4)
//   /barber/servicios      → catálogo de servicios   (T5)
//   /barber/barberos       → equipo / barberos       (T5)
//   /barber/caja           → caja y cortes           (T6)
//   /barber/comisiones     → comisiones              (T6)
//   /barber/membresias     → membresías de clientes  (T7)
//   /barber/productos      → inventario simple       (T7)
//   /barber/mi-web         → editor de mini-web      (T8)
//   /barber/whatsapp       → inbox / plantillas      (ola WhatsApp)
//   /barber/suscripcion    → plan y pago DaleControl (ola Stripe)
//   /barber/configuracion  → datos de la barbería    (T5)
//   /barber/soporte        → tickets a DaleControl   (ola soporte)
//   /barber/sucursales     → sedes y accesos         (ola multisucursal)
// Público (SIN sesión):
//   /b/[slug]              → mini-web pública de la barbería   (T8)
//   /b/[slug]/reservar     → flujo de reserva pública          (T8)
//   /b/[slug]/portal       → portal del cliente final (teléfono + código
//                            de un solo uso; ola portal)
// APIs (prefijo /api/barber/*; multi-tenant desde sesión):
//   POST /api/barber/auth/register   → alta barbería + OWNER (Ola 0 ✓)
//   POST /api/barber/auth/logout     → signOut                (Ola 0 ✓)
//   El resto de APIs las define cada terminal BAJO /api/barber/<área>/…
//   (p.ej. /api/barber/agenda, /api/barber/clientes). Público de reserva:
//   /api/barber/public/… (valida slug, jamás recibe barbershopId).
// ═══════════════════════════════════════════════════════════════════════

// ── Enums (espejo 1:1 de los enums Prisma; como union types para poder
//    importarlos desde componentes "use client" sin el runtime de Prisma). ──
export type BarberPlanId = "BASICO" | "AVANZADO" | "PROFESIONAL";
export type BarberWhatsappSender = "PLATFORM" | "OWN_WABA";
export type BarberRole = "OWNER" | "MANAGER" | "BARBER" | "RECEPTION";
export type BarberCommissionType = "COMMISSION" | "CHAIR_RENT" | "SALARY";
export type BarberAppointmentStatus =
  | "PENDING"
  | "CONFIRMED"
  | "IN_PROGRESS"
  | "DONE"
  | "NO_SHOW"
  | "CANCELLED";
export type BarberAppointmentSource = "PANEL" | "PUBLIC" | "WALKIN" | "WHATSAPP";
export type BarberDepositStatus = "PENDING" | "PAID" | "REFUNDED" | "FORFEITED";
export type BarberWalkInStatus = "WAITING" | "CALLED" | "SERVED" | "LEFT";
export type BarberClientMembershipStatus = "ACTIVE" | "PAUSED" | "EXPIRED" | "CANCELLED";
export type BarberPaymentMethod = "CASH" | "CARD" | "SPEI" | "STRIPE";
export type BarberMessageDirection = "INBOUND" | "OUTBOUND";
export type BarberMessageStatus = "PENDING" | "SENT" | "DELIVERED" | "READ" | "FAILED";
// Complemento B (horarios, fotos, portal, soporte, inventario):
export type BarberTimeOffType = "BREAK" | "VACATION" | "HOLIDAY" | "OTHER";
export type BarberPhotoKind = "BEFORE" | "AFTER" | "REFERENCE";
export type BarberTicketStatus = "OPEN" | "IN_PROGRESS" | "WAITING_REPLY" | "CLOSED";
export type BarberTicketPriority = "LOW" | "NORMAL" | "HIGH";
/** SHOP = alguien de la barbería; ADMIN = soporte DaleControl. */
export type BarberTicketAuthor = "SHOP" | "ADMIN";
export type BarberStockMovementType = "IN" | "OUT" | "ADJUST" | "SALE" | "RETURN";

// ── Terminología del producto. La UI se escribe con estas palabras. ──
export const BARBER_TERMS = {
  client: "cliente",
  professional: "barbero",
  business: "barbería",
  service: "servicio",
  visit: "visita",
} as const;
export type BarberTermKey = keyof typeof BARBER_TERMS;

// ── Rutas base ──────────────────────────────────────────────────────────
/** Base del panel interno. */
export const BARBER_PANEL_BASE = "/barber" as const;
/**
 * Base pública de las mini-webs de barbería (/b/[slug]). Verificada libre en
 * la Ola 0: no existe src/app/b y una ruta estática SIEMPRE gana al catch-all
 * /[slug] de especialidades dentales.
 */
export const BARBER_PUBLIC_BASE = "/b" as const;

/** Bucket de Supabase Storage para archivos del vertical (logos, fotos). */
export const BARBER_FILES_BUCKET = "barber-files" as const;

// ── Máquina de estados de la cita (espejo de orders-shared de labs) ─────
// Flujo canónico lineal; CANCELLED permitido desde cualquier estado NO
// terminal; NO_SHOW solo desde PENDING/CONFIRMED (la cita nunca inició).
// DONE, NO_SHOW y CANCELLED son terminales.
export const BARBER_APPOINTMENT_FLOW: BarberAppointmentStatus[] = [
  "PENDING",
  "CONFIRMED",
  "IN_PROGRESS",
  "DONE",
];

export const BARBER_APPOINTMENT_STATUS_FLOW: Record<
  BarberAppointmentStatus,
  BarberAppointmentStatus[]
> = (() => {
  const map: Record<BarberAppointmentStatus, BarberAppointmentStatus[]> = {
    PENDING: [],
    CONFIRMED: [],
    IN_PROGRESS: [],
    DONE: [],
    NO_SHOW: [],
    CANCELLED: [],
  };
  for (let i = 0; i < BARBER_APPOINTMENT_FLOW.length - 1; i++) {
    const from = BARBER_APPOINTMENT_FLOW[i];
    const to = BARBER_APPOINTMENT_FLOW[i + 1];
    map[from] = [to, "CANCELLED"];
  }
  // La cita que nunca llegó: NO_SHOW solo tiene sentido antes de iniciar.
  map.PENDING = [...map.PENDING, "NO_SHOW"];
  map.CONFIRMED = [...map.CONFIRMED, "NO_SHOW"];
  // Terminales sin salidas.
  map.DONE = [];
  map.NO_SHOW = [];
  map.CANCELLED = [];
  return map;
})();

/** ¿Es válida la transición `from` → `to` según el flujo canónico? */
export function canTransition(
  from: BarberAppointmentStatus,
  to: BarberAppointmentStatus,
): boolean {
  return BARBER_APPOINTMENT_STATUS_FLOW[from]?.includes(to) ?? false;
}

// ── Texto del error de una transición no permitida ──────────────────────
// El servidor lo manda tal cual a la pantalla: NUNCA con los nombres internos
// (DONE, PENDING). Solo describe; qué transiciones existen lo decide
// BARBER_APPOINTMENT_STATUS_FLOW de arriba (decisión de producto, no de texto).
const STATE_AS_CURRENT: Record<BarberAppointmentStatus, string> = {
  PENDING: "pendiente",
  CONFIRMED: "confirmada",
  IN_PROGRESS: "en silla",
  DONE: "completada",
  NO_SHOW: "marcada como «no llegó»",
  CANCELLED: "cancelada",
};
/** El estado al que se quería llegar, siempre entre comillas: «en silla». */
const STATE_AS_TARGET: Record<BarberAppointmentStatus, string> = {
  PENDING: "«pendiente»",
  CONFIRMED: "«confirmada»",
  IN_PROGRESS: "«en silla»",
  DONE: "«completada»",
  NO_SHOW: "«no llegó»",
  CANCELLED: "«cancelada»",
};

/** «No se puede regresar una visita completada a pendiente». En español, sin códigos. */
export function transitionErrorMessage(
  from: BarberAppointmentStatus,
  to: BarberAppointmentStatus,
): string {
  const fromIdx = BARBER_APPOINTMENT_FLOW.indexOf(from);
  const toIdx = BARBER_APPOINTMENT_FLOW.indexOf(to);
  // Una visita que ya está en silla ya llegó: no puede ser «no llegó».
  if (to === "NO_SHOW" && from === "IN_PROGRESS") {
    return "Una visita que ya está en silla no puede marcarse como «no llegó».";
  }
  // Desde un estado final ya no hay a dónde ir (ni «hacia atrás» ni de lado):
  // «Esta visita ya está completada: no se puede cambiar.»
  if (isTerminalAppointmentStatus(from)) {
    return `Esta visita ya está ${STATE_AS_CURRENT[from]}: no se puede cambiar.`;
  }
  // Marcha atrás dentro del flujo (en silla → confirmada).
  if (fromIdx >= 0 && toIdx >= 0 && toIdx < fromIdx) {
    return `No se puede regresar una visita ${STATE_AS_CURRENT[from]} a ${STATE_AS_TARGET[to]}.`;
  }
  // Salto hacia delante: faltan pasos en medio.
  return `No se puede pasar una visita de ${STATE_AS_TARGET[from]} a ${STATE_AS_TARGET[to]} sin los pasos de en medio.`;}

/** Estados alcanzables desde `from` (incluye CANCELLED / NO_SHOW). */
export function nextStatuses(from: BarberAppointmentStatus): BarberAppointmentStatus[] {
  return [...(BARBER_APPOINTMENT_STATUS_FLOW[from] ?? [])];
}

export function isTerminalAppointmentStatus(status: BarberAppointmentStatus): boolean {
  return status === "DONE" || status === "NO_SHOW" || status === "CANCELLED";
}

// ── Labels es-MX + tono semántico (para badges/botones de la UI). ──
export const BARBER_APPOINTMENT_STATUS_UI: Record<
  BarberAppointmentStatus,
  { label: string; tone: "info" | "brand" | "warning" | "success" | "danger" | "neutral" }
> = {
  PENDING: { label: "Pendiente", tone: "warning" },
  CONFIRMED: { label: "Confirmada", tone: "info" },
  IN_PROGRESS: { label: "En silla", tone: "brand" },
  DONE: { label: "Completada", tone: "success" },
  NO_SHOW: { label: "No llegó", tone: "danger" },
  CANCELLED: { label: "Cancelada", tone: "neutral" },
};

/** Etiqueta de acción del botón que LLEVA a cada estado. */
export const BARBER_APPOINTMENT_ACTION_LABELS: Record<BarberAppointmentStatus, string> = {
  PENDING: "Marcar pendiente",
  CONFIRMED: "Confirmar cita",
  IN_PROGRESS: "Iniciar servicio",
  DONE: "Completar visita",
  NO_SHOW: "Marcar no llegó",
  CANCELLED: "Cancelar cita",
};

export const BARBER_WALKIN_STATUS_UI: Record<
  BarberWalkInStatus,
  { label: string; tone: "info" | "brand" | "success" | "neutral" }
> = {
  WAITING: { label: "En espera", tone: "info" },
  CALLED: { label: "Llamado", tone: "brand" },
  SERVED: { label: "Atendido", tone: "success" },
  LEFT: { label: "Se fue", tone: "neutral" },
};

export const BARBER_ROLE_LABELS: Record<BarberRole, string> = {
  OWNER: "Dueño",
  MANAGER: "Encargado",
  BARBER: "Barbero",
  RECEPTION: "Recepción",
};

export const BARBER_COMMISSION_TYPE_LABELS: Record<BarberCommissionType, string> = {
  COMMISSION: "Comisión (%)",
  CHAIR_RENT: "Renta de silla",
  SALARY: "Sueldo",
};

export const BARBER_PAYMENT_METHOD_LABELS: Record<BarberPaymentMethod, string> = {
  CASH: "Efectivo",
  CARD: "Tarjeta",
  SPEI: "Transferencia (SPEI)",
  STRIPE: "Pago en línea",
};

export const BARBER_DEPOSIT_STATUS_LABELS: Record<BarberDepositStatus, string> = {
  PENDING: "Anticipo pendiente",
  PAID: "Anticipo pagado",
  REFUNDED: "Anticipo devuelto",
  FORFEITED: "Anticipo retenido",
};

export const BARBER_CLIENT_MEMBERSHIP_STATUS_LABELS: Record<
  BarberClientMembershipStatus,
  string
> = {
  ACTIVE: "Activa",
  PAUSED: "Pausada",
  EXPIRED: "Vencida",
  CANCELLED: "Cancelada",
};

export const BARBER_MESSAGE_STATUS_LABELS: Record<BarberMessageStatus, string> = {
  PENDING: "Pendiente",
  SENT: "Enviado",
  DELIVERED: "Entregado",
  READ: "Leído",
  FAILED: "Falló",
};

export const BARBER_TIME_OFF_TYPE_LABELS: Record<BarberTimeOffType, string> = {
  BREAK: "Descanso",
  VACATION: "Vacaciones",
  HOLIDAY: "Día festivo",
  OTHER: "Otro",
};

export const BARBER_PHOTO_KIND_LABELS: Record<BarberPhotoKind, string> = {
  BEFORE: "Antes",
  AFTER: "Después",
  REFERENCE: "Referencia",
};

export const BARBER_TICKET_STATUS_UI: Record<
  BarberTicketStatus,
  { label: string; tone: "info" | "brand" | "warning" | "success" | "danger" | "neutral" }
> = {
  OPEN: { label: "Abierto", tone: "info" },
  IN_PROGRESS: { label: "En curso", tone: "brand" },
  WAITING_REPLY: { label: "Esperando respuesta", tone: "warning" },
  CLOSED: { label: "Cerrado", tone: "neutral" },
};

export const BARBER_TICKET_PRIORITY_LABELS: Record<BarberTicketPriority, string> = {
  LOW: "Baja",
  NORMAL: "Normal",
  HIGH: "Alta",
};

/** Catálogo canónico de categorías de ticket (String en BD, como el dental). */
export const BARBER_TICKET_CATEGORIES = ["BUG", "DUDA", "FACTURACION", "SUGERENCIA"] as const;
export type BarberTicketCategory = (typeof BARBER_TICKET_CATEGORIES)[number];
export const BARBER_TICKET_CATEGORY_LABELS: Record<BarberTicketCategory, string> = {
  BUG: "Algo falla",
  DUDA: "Tengo una duda",
  FACTURACION: "Facturación y pagos",
  SUGERENCIA: "Sugerencia",
};

export const BARBER_STOCK_MOVEMENT_TYPE_LABELS: Record<BarberStockMovementType, string> = {
  IN: "Entrada",
  OUT: "Salida",
  ADJUST: "Ajuste",
  SALE: "Venta",
  RETURN: "Devolución",
};

// ── Catálogo SEMILLA de servicios (se insertan al registrar la barbería). ──
// price = precio SUGERIDO inicial (MXN); la barbería lo edita a su gusto.
// NO es un precio de plan de DaleControl (esos viven en barber_plan_configs).
export const BARBER_DEFAULT_SERVICES: ReadonlyArray<{
  key: string;
  name: string;
  durationMin: number;
  price: number;
  category: string;
  sortOrder: number;
}> = [
  { key: "corte", name: "Corte de cabello", durationMin: 30, price: 180, category: "corte", sortOrder: 0 },
  { key: "corte-barba", name: "Corte + barba", durationMin: 50, price: 280, category: "combo", sortOrder: 1 },
  { key: "barba", name: "Arreglo de barba", durationMin: 25, price: 140, category: "barba", sortOrder: 2 },
  { key: "delineado", name: "Delineado", durationMin: 15, price: 80, category: "corte", sortOrder: 3 },
  { key: "tinte", name: "Tinte / color", durationMin: 60, price: 350, category: "color", sortOrder: 4 },
  { key: "mascarilla", name: "Mascarilla negra", durationMin: 20, price: 120, category: "facial", sortOrder: 5 },
  { key: "cejas", name: "Perfilado de cejas", durationMin: 10, price: 60, category: "facial", sortOrder: 6 },
  { key: "nino", name: "Corte de niño", durationMin: 25, price: 150, category: "corte", sortOrder: 7 },
  { key: "ritual", name: "Ritual completo", durationMin: 75, price: 450, category: "combo", sortOrder: 8 },
] as const;

// ── Slug ────────────────────────────────────────────────────────────────
/** Slug URL-safe a partir del nombre de la barbería (para /b/[slug]). */
export function makeBarberSlug(name: string): string {
  const base = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 40);
  return base || "barberia";
}

// ── Navegación del panel (la consume el layout + BarberSidebar). ────────
// label se resuelve vía i18n: barber.shell.nav.<key> (src/i18n/dictionaries/barber).
// featureKey gatea por plan (barber_plan_configs.features); permission por rol
// (src/lib/barber/permissions.ts). Sin featureKey = siempre visible (si el rol
// tiene el permiso). icon = nombre lucide que BarberSidebar sabe mapear.
export interface BarberNavItemDef {
  key: string;
  href: string;
  icon: string;
  section: "operacion" | "negocio" | "crecimiento" | "cuenta";
  permission: string | null;
  featureKey: string | null;
  /**
   * Para pantallas que se abren con CUALQUIERA de varios permisos (Reportes:
   * cash.view o commissions.view, igual que canViewReports en stats.ts). Si
   * viene, basta uno. Se suma a `permission`, no lo reemplaza.
   */
  anyPermission?: string[];
  /**
   * Solo estos roles la ven, tengan o no el permiso delegado (Saldo IA: «solo
   * Dueño», ws6-t8 — ahí se mete la tarjeta y se gasta dinero de la matriz).
   */
  roles?: string[];
}

export const BARBER_NAV_ITEMS: BarberNavItemDef[] = [
  { key: "inicio", href: "/barber/inicio", icon: "home", section: "operacion", permission: null, featureKey: null },
  { key: "agenda", href: "/barber/agenda", icon: "calendar", section: "operacion", permission: "agenda.view", featureKey: "agenda" },
  { key: "fila", href: "/barber/fila", icon: "timer", section: "operacion", permission: "walkin.manage", featureKey: "walkinQueue" },
  // Checador (ws6-t5 · idea 26): quien marca lo suyo, quien marca por otros o quien ve el reporte.
  { key: "checador", href: "/barber/checador", icon: "clock", section: "operacion", permission: null, featureKey: null, anyPermission: ["timeclock.own", "timeclock.punch", "timeclock.view", "timeclock.edit"] },
  { key: "solicitudes", href: "/barber/solicitudes", icon: "inbox", section: "operacion", permission: "requests.manage", featureKey: "publicBooking" },
  { key: "clientes", href: "/barber/clientes", icon: "users", section: "operacion", permission: "clients.view", featureKey: "clients" },
  // Mensajes (15-nov, pedido de Rafael): la bandeja de WhatsApp sale de la
  // pestaña «Conversaciones» y tiene entrada propia, justo bajo Clientes.
  // MISMO candado que sus APIs (/api/barber/whatsapp/threads y messages):
  // permiso whatsapp.view + feature whatsappInbox (Avanzado y Profesional).
  { key: "mensajes", href: "/barber/mensajes", icon: "message-circle", section: "operacion", permission: "whatsapp.view", featureKey: "whatsappInbox" },
  { key: "servicios", href: "/barber/servicios", icon: "scissors", section: "negocio", permission: "services.manage", featureKey: null },
  { key: "barberos", href: "/barber/barberos", icon: "contact", section: "negocio", permission: "barbers.manage", featureKey: null },
  // Equipo (16-nov, Rafael: «¿No tenemos la opción de Equipo igual que en
  // dental?»): las CUENTAS para entrar al panel (correo, rol, permisos). Solo
  // existía como pestaña dentro de Barberos y el dueño no la encontraba.
  // Mismo candado que la pantalla y sus APIs: team.manage.
  { key: "equipo", href: "/barber/equipo", icon: "users", section: "negocio", permission: "team.manage", featureKey: null },
  // Sucursales (16-nov, Rafael: «no encuentro "Sucursales" para abrirlas»):
  // solo era una pestaña dentro de Barberos, igual que Equipo. Mismo permiso
  // que la pantalla y sus APIs (branches.manage). Con featureKey multiBranch:
  // si el plan no trae sedes, la entrada no sale (la pantalla sigue
  // existiendo y explica el plan Profesional desde la pestaña de Barberos).
  { key: "sucursales", href: "/barber/sucursales", icon: "store", section: "negocio", permission: "branches.manage", featureKey: "multiBranch" },
  { key: "caja", href: "/barber/caja", icon: "wallet", section: "negocio", permission: "cash.view", featureKey: "cash" },
  { key: "comisiones", href: "/barber/comisiones", icon: "percent", section: "negocio", permission: "commissions.view", featureKey: "commissions" },
  { key: "membresias", href: "/barber/membresias", icon: "crown", section: "negocio", permission: "memberships.sell", featureKey: "memberships" },
  { key: "productos", href: "/barber/productos", icon: "package", section: "negocio", permission: "products.view", featureKey: "products" },
  // Reportes solo se alcanzaba por el botón «Ver reportes» de Inicio. Mismo
  // gate que la pantalla: plan con `analytics` + cash.view o commissions.view
  // (un rol Barbero entra y ve solo lo suyo: lo recorta getReportsSummary).
  { key: "reportes", href: "/barber/reportes", icon: "bar-chart", section: "negocio", permission: null, featureKey: "analytics", anyPermission: ["cash.view", "commissions.view"] },
  { key: "mi-web", href: "/barber/mi-web", icon: "globe", section: "crecimiento", permission: "web.edit", featureKey: "miniWebEditor" },
  // featureKey `whatsappReminders` (TODOS los planes) y NO `whatsappInbox`
  // (solo Avanzado y Profesional): la pantalla es también donde la barbería
  // CONECTA su número, y los recordatorios sí están incluidos en el Básico.
  // Con el gate anterior, un Básico no veía nunca el menú, no podía conectar
  // WhatsApp y los recordatorios de su plan jamás salían. La bandeja de
  // entrada sigue gateada por `whatsappInbox` DENTRO de la pantalla.
  { key: "whatsapp", href: "/barber/whatsapp", icon: "message-circle", section: "crecimiento", permission: "whatsapp.view", featureKey: "whatsappReminders" },
  // Campañas SÍ va con `whatsappInbox` (Avanzado y Profesional): a
  // diferencia de la pantalla de WhatsApp, aquí no se conecta nada — solo
  // se manda marketing de pago, que es justo lo que el Básico no incluye.
  // Icono "message-circle" y no "megaphone" porque el mapa ICONS del
  // sidebar no tiene megáfono y un icono desconocido cae a Scissors (que
  // ya significa "servicios"). Añadir Megaphone a ese mapa es UNA línea en
  // barber-sidebar.tsx, que esta ola tiene prohibido tocar.
  { key: "campanas", href: "/barber/campanas", icon: "message-circle", section: "crecimiento", permission: "whatsapp.view", featureKey: "whatsappInbox" },
  { key: "suscripcion", href: "/barber/suscripcion", icon: "credit-card", section: "cuenta", permission: "billing.manage", featureKey: null },
  // Saldo IA (ws6-t8): el monedero del bot. Solo el Dueño y solo con el plan
  // que trae el bot (whatsappBot); la pantalla y sus APIs cortan igual.
  { key: "saldo-ia", href: "/barber/saldo-ia", icon: "wallet", section: "cuenta", permission: "billing.manage", featureKey: "whatsappBot", roles: ["OWNER"] },
  { key: "configuracion", href: "/barber/configuracion", icon: "settings", section: "cuenta", permission: "settings.edit", featureKey: null },
  // Programa de socios: se anuncia en la portada y en la tarjeta del plan,
  // pero solo se llegaba escribiendo la dirección (auditoría 14-nov, G6).
  // Mismo gate que la pantalla: feature `affiliates` + billing.manage.
  { key: "afiliados", href: "/barber/afiliados", icon: "handshake", section: "cuenta", permission: "billing.manage", featureKey: "affiliates" },
  // Soporte: en TODOS los planes y también con la suscripción sin pagar (la
  // pantalla está exenta del candado a propósito). Antes solo se llegaba por
  // una pestaña dentro de Barberos: quien no podía pagar no tenía a quién
  // escribirle (auditoría 14-nov, G4). Ver BARBER_UNPAID_NAV_KEYS.
  { key: "soporte", href: "/barber/soporte", icon: "life-buoy", section: "cuenta", permission: "support.view", featureKey: null },
];

/** Item de navegación YA resuelto (label + visibilidad) que recibe el sidebar. */
export interface BarberNavItem {
  key: string;
  href: string;
  icon: string;
  section: "operacion" | "negocio" | "crecimiento" | "cuenta";
  label: string;
  /** Contador junto a la entrada. Hoy solo Soporte: tickets que esperan a la barbería. */
  count?: number;
}

// ── DTOs — shape JSON que devuelven las APIs del vertical. ──────────────
// Fechas como ISO string; Decimals de Prisma como number (Number(x)).
export interface BarbershopDTO {
  id: string;
  name: string;
  slug: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  timezone: string;
  locale: string;
  logoUrl: string | null;
  plan: BarberPlanId;
  subscriptionStatus: string;
  isActive: boolean;
  // Multisucursal (complemento B):
  parentId: string | null;
  branchName: string | null;
  isMainBranch: boolean;
}

export interface BarberDTO {
  id: string;
  name: string;
  nickname: string | null;
  photoUrl: string | null;
  bio: string | null;
  commissionType: BarberCommissionType;
  commissionPct: number | null;
  chairRent: number | null;
  isActive: boolean;
  sortOrder: number;
}

export interface BarberClientDTO {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  birthday: string | null;
  notes: string | null;
  preferences: Record<string, unknown> | null;
  photoUrl: string | null;
  loyaltyCount: number;
  totalVisits: number;
  lastVisitAt: string | null;
  blockedAt: string | null;
  // Portal del cliente (complemento B):
  portalEnabled: boolean;
  lastPortalLoginAt: string | null;
}

export interface BarberServiceDTO {
  id: string;
  name: string;
  description: string | null;
  durationMin: number;
  price: number;
  category: string;
  isActive: boolean;
  sortOrder: number;
}

export interface BarberAppointmentServiceDTO {
  id: string;
  serviceId: string;
  serviceName: string;
  priceAtBooking: number;
}

export interface BarberAppointmentDTO {
  id: string;
  clientId: string | null;
  clientName: string | null;
  clientPhone: string | null;
  barberId: string | null;
  barberName: string | null;
  startAt: string;
  endAt: string;
  status: BarberAppointmentStatus;
  source: BarberAppointmentSource;
  depositAmount: number | null;
  depositStatus: BarberDepositStatus | null;
  notes: string | null;
  services: BarberAppointmentServiceDTO[];
  // ── Cita «B» (ws6-t5). Opcionales: las rutas que no enriquecen no los traen. ──
  /** «Ya llegó» (ISO) o null. Columna de sql/barber_cita_b.sql. */
  arrivedAt?: string | null;
  /** Motivo de la cancelación o null. Columna de sql/barber_cita_b.sql. */
  cancelReason?: string | null;
  /** El anticipo de la cita (estado y monto) o null si no tiene. */
  deposit?: { status: BarberDepositStatus; amount: number | null } | null;
  /** Del cliente ligado: visitas y estrellas (caché de su ficha), o null. */
  client?: { totalVisits: number; stars: number } | null;
}

export interface BarberWalkInDTO {
  id: string;
  clientName: string;
  phone: string | null;
  barberId: string | null;
  joinedAt: string;
  calledAt: string | null;
  servedAt: string | null;
  status: BarberWalkInStatus;
  position: number;
}

export interface BarberMembershipDTO {
  id: string;
  name: string;
  description: string | null;
  price: number;
  includedCuts: number | null;
  periodDays: number;
  isActive: boolean;
  sortOrder: number;
}

export interface BarberClientMembershipDTO {
  id: string;
  clientId: string;
  membershipId: string;
  status: BarberClientMembershipStatus;
  startAt: string;
  endAt: string;
  cutsUsed: number;
  paymentMethod: BarberPaymentMethod;
}

export interface BarberSaleItemDTO {
  id: string;
  serviceId: string | null;
  productId: string | null;
  description: string;
  qty: number;
  unitPrice: number;
}

export interface BarberSaleDTO {
  id: string;
  appointmentId: string | null;
  clientId: string | null;
  barberId: string | null;
  subtotal: number;
  tip: number;
  total: number;
  paymentMethod: BarberPaymentMethod;
  cashSessionId: string | null;
  soldByUserId: string;
  notes: string | null;
  createdAt: string;
  items: BarberSaleItemDTO[];
}

export interface BarberProductDTO {
  id: string;
  name: string;
  sku: string | null;
  price: number;
  cost: number | null;
  stock: number;
  /** Umbral de alerta de stock bajo (null = sin alerta). */
  minStock: number | null;
  /** Unidad de venta/medida: "pieza", "ml", "g"… (texto libre). */
  unit: string | null;
  isActive: boolean;
}

export interface BarberCashSessionDTO {
  id: string;
  openedAt: string;
  closedAt: string | null;
  openingAmount: number;
  countedAmount: number | null;
  expectedAmount: number | null;
  notes: string | null;
  openedByUserId: string;
  closedByUserId: string | null;
}

export interface BarberCommissionEntryDTO {
  id: string;
  barberId: string;
  saleId: string | null;
  appointmentId: string | null;
  base: number;
  pct: number | null;
  amount: number;
  periodKey: string;
  paidAt: string | null;
}

export interface BarberMessageDTO {
  id: string;
  direction: BarberMessageDirection;
  waMessageId: string | null;
  phone: string;
  body: string | null;
  templateName: string | null;
  status: BarberMessageStatus;
  errorMessage: string | null;
  clientId: string | null;
  appointmentId: string | null;
  createdAt: string;
}

// ── DTOs del complemento B (horarios, fotos, portal, soporte, landing,
//    inventario, sucursales) ────────────────────────────────────────────

export interface BarberScheduleDTO {
  id: string;
  barberId: string;
  /** 0-6 con 0 = domingo (criterio JS getDay()). */
  dayOfWeek: number;
  /** Minutos desde medianoche en la zona de la barbería. */
  startMinute: number;
  endMinute: number;
  isActive: boolean;
}

export interface BarberTimeOffDTO {
  id: string;
  /** null = TODA la barbería cerrada (p.ej. día festivo). */
  barberId: string | null;
  startAt: string;
  endAt: string;
  reason: string | null;
  type: BarberTimeOffType;
  createdByUserId: string;
}

export interface BarberVisitPhotoDTO {
  id: string;
  clientId: string;
  appointmentId: string | null;
  url: string;
  kind: BarberPhotoKind;
  /** El portal del cliente muestra SOLO las marcadas true. */
  visibleToClient: boolean;
  uploadedByUserId: string;
  createdAt: string;
}

/**
 * Lo que el PORTAL le muestra al cliente sobre sí mismo. El token de acceso
 * (BarberClientAuthToken) NO tiene DTO: codeHash jamás sale del server y el
 * código en claro jamás se guarda.
 */
export interface BarberPortalClientDTO {
  clientId: string;
  name: string;
  phone: string;
  portalEnabled: boolean;
  lastPortalLoginAt: string | null;
}

/** Adjunto de soporte (espejo del dental): archivo en BARBER_FILES_BUCKET. */
export interface BarberSupportAttachment {
  path: string;
  name: string;
  size: number;
  type: string;
}

export interface BarberSupportTicketDTO {
  id: string;
  subject: string;
  /** Ver BARBER_TICKET_CATEGORIES (String en BD, como el dental). */
  category: string;
  status: BarberTicketStatus;
  priority: BarberTicketPriority;
  lastMessageAt: string;
  closedAt: string | null;
  createdByUserId: string;
  createdAt: string;
}

export interface BarberSupportMessageDTO {
  id: string;
  ticketId: string;
  authorType: BarberTicketAuthor;
  /** SHOP → barber_users.id; ADMIN → id del admin DaleControl (sin FK). */
  authorUserId: string | null;
  body: string;
  attachments: BarberSupportAttachment[];
  createdAt: string;
}

export interface BarberLandingConfigDTO {
  id: string;
  template: string;
  config: Record<string, unknown>;
  /** Bloqueo optimista: se manda de vuelta al guardar; si no coincide → 409. */
  version: number;
  publishedAt: string | null;
  updatedAt: string;
}

export interface BarberStockMovementDTO {
  id: string;
  productId: string;
  type: BarberStockMovementType;
  /** SIGNADO: positivo suma stock, negativo resta. stock = inicial + Σ qty. */
  qty: number;
  reason: string | null;
  saleId: string | null;
  userId: string;
  createdAt: string;
}

/** Sede visible en el switcher multisucursal (via getAccessibleBranchIds). */
export interface BarberBranchDTO {
  id: string;
  name: string;
  branchName: string | null;
  isMainBranch: boolean;
  isActive: boolean;
}
