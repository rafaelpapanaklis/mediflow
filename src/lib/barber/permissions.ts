/**
 * DaleControl BARBER — permisos por rol. Módulo PURO y client-safe (sin
 * prisma, sin "server-only"): lo usan el sidebar (visibilidad de items),
 * las páginas y las APIs (vía assertBarberPermission en barber-auth).
 *
 * REGLA (misma semántica que User.permissionsOverride del dental): si
 * permissionsOverride tiene keys, esas REEMPLAZAN el default del rol — no se
 * suman. «Ningún permiso» se guarda como [BARBER_NO_PERMISSIONS], nunca
 * como [] (que es «hereda el rol»). Un permiso NUEVO agregado a un rol NO le llega a un usuario con
 * override; hay que agregarlo a su override también.
 *
 * Las otras olas NO inventan su propio check: usan hasBarberPermission /
 * assertBarberPermission. Punto único.
 */
import type { BarberRole } from "@/lib/barber/types";

export const BARBER_PERMISSIONS = [
  { key: "agenda.view", label: "Ver agenda" },
  { key: "agenda.edit", label: "Crear y editar citas" },
  { key: "clients.view", label: "Ver clientes" },
  { key: "clients.edit", label: "Crear y editar clientes" },
  // Habilitar/deshabilitar el portal, reenviar códigos y marcar fotos
  // visibles al cliente. Las fotos de visita en sí van con clients.view/edit.
  { key: "portal.manage", label: "Administrar el portal del cliente" },
  { key: "services.manage", label: "Administrar servicios" },
  { key: "barbers.manage", label: "Administrar barberos" },
  // Horario recurrente (BarberSchedule) y bloqueos (BarberTimeOff).
  { key: "schedule.manage", label: "Administrar horarios y bloqueos" },
  // Bloqueos sin horario (L3 ronda 2, decisión del gerente 15-nov): Recepción
  // bloquea al barbero que se enfermó; el Barbero pone y quita SOLO los suyos
  // (comida, permiso). Ninguno de los dos toca el horario recurrente.
  { key: "timeoff.manage", label: "Poner y quitar bloqueos de cualquiera" },
  { key: "timeoff.own", label: "Poner y quitar sus propios bloqueos" },
  // Checador (ws6-t5 · idea 26, 17-nov): el barbero marca SU entrada y
  // salida; Recepción puede marcar por cualquiera (queda quién lo hizo); el
  // reporte de todos es de Dueño/Encargado; corregir, solo ellos y con nota.
  { key: "timeclock.own", label: "Marcar su entrada y salida (checador)" },
  { key: "timeclock.punch", label: "Marcar entrada y salida de cualquier barbero" },
  { key: "timeclock.view", label: "Ver horas y retardos de todos" },
  { key: "timeclock.edit", label: "Corregir marcas del checador y la tolerancia" },
  { key: "walkin.manage", label: "Operar la fila virtual" },
  { key: "requests.manage", label: "Atender solicitudes de reserva" },
  // Lista de espera (ws6-t4, 17-nov): ver a los apuntados, apuntar a alguien
  // desde el mostrador y quitarlo. Encender o apagar la lista (y con ella el
  // WhatsApp automático, que paga la barbería) pide settings.edit.
  { key: "waitlist.manage", label: "Atender la lista de espera" },
  { key: "cash.view", label: "Ver caja" },
  { key: "cash.manage", label: "Cobrar y hacer cortes" },
  // Caja completa (ws6-t1, 16-nov): el dinero que entra o sale del cajón sin
  // ser un ticket. Gastos y entradas (meter cambio) por un lado; sacar
  // efectivo y pagar a barberos por otro, porque eso es lo que se pierde.
  // Ninguno exige cash.manage: Recepción anota el garrafón sin poder sacar.
  { key: "cash.expenses", label: "Registrar gastos y entradas" },
  { key: "cash.withdraw", label: "Sacar efectivo y pagar a barberos" },
  // Tarjetas de regalo (ws6-t1 regalo, 17-nov): vender en Caja ≠ administrar.
  // Vender = venderla, imprimirla y mandarla. Administrar = los montos fijos
  // y cambiarle el vencimiento. Cobrar CON una tarjeta es cobrar (cash.manage).
  { key: "giftcards.sell", label: "Vender tarjetas de regalo" },
  { key: "giftcards.manage", label: "Administrar tarjetas de regalo (montos y vencimiento)" },
  // Cupones (ws6-t1 regalo, idea 16): crearlos, editarlos y pausarlos. APLICAR
  // uno al cobrar es cobrar (cash.manage); verlos en Caja es cash.view.
  { key: "coupons.manage", label: "Crear y editar cupones" },
  { key: "commissions.view", label: "Ver comisiones" },
  { key: "commissions.manage", label: "Administrar comisiones" },
  // Vender ≠ administrar (decisión #13 de Rafael, 15-nov: «que la Recepción
  // sí pueda vender membresías, productos, etc.»). Vender = vender y renovar
  // en mostrador, con los planes que ya existen. Administrar = crear, editar,
  // precios, archivar, y pausar/cancelar lo vendido. Administrar INCLUYE
  // vender (BARBER_PERMISSION_IMPLIES): nadie que ya administraba pierde nada.
  { key: "memberships.sell", label: "Vender y renovar membresías" },
  { key: "memberships.manage", label: "Administrar planes de membresía" },
  // Ver el catálogo y sus existencias (sin costo ni margen). La venta en Caja
  // sigue colgando de cash.manage.
  { key: "products.view", label: "Ver productos y existencias" },
  { key: "products.manage", label: "Administrar productos (catálogo, precio y costo)" },
  // Entradas/ajustes/devoluciones manuales (BarberStockMovement). La venta
  // descuenta stock sola bajo cash.manage — NO exige esta clave.
  { key: "inventory.manage", label: "Registrar movimientos de inventario" },
  { key: "web.edit", label: "Editar la mini-web" },
  { key: "whatsapp.view", label: "Ver WhatsApp" },
  { key: "whatsapp.send", label: "Enviar WhatsApp" },
  // Mensajes automáticos (ws6-t4, 17-nov): encenderlos y editarlos es decidir
  // que la barbería pague a Meta mensajes que salen solos. Solo Dueño y
  // Encargado (llegan por ALL); Recepción y Barbero los ven, no los encienden.
  { key: "campaigns.auto", label: "Encender y configurar mensajes automáticos" },
  { key: "support.view", label: "Ver tickets de soporte" },
  { key: "support.manage", label: "Abrir y responder tickets de soporte" },
  { key: "billing.manage", label: "Suscripción y pagos DaleControl" },
  { key: "settings.edit", label: "Configuración de la barbería" },
  { key: "team.manage", label: "Administrar el equipo" },
  // Crear/editar sedes y otorgar accesos (BarberUserBranchAccess). El
  // CAMBIO de sede no es permiso: lo resuelve getAccessibleBranchIds().
  { key: "branches.manage", label: "Administrar sucursales" },
  // Google Calendar por barbero (ws6-t1, idea 14): la persona conecta SU
  // Google y le llegan SUS citas. Solo sirve a quien tiene ficha de barbero
  // ligada (sin ficha no hay «suyas»); no da acceso a nada de los demás.
  { key: "google.own", label: "Conectar su Google Calendar" },
] as const;

export type BarberPermissionKey = (typeof BARBER_PERMISSIONS)[number]["key"];

export const BARBER_PERMISSION_KEYS: BarberPermissionKey[] = BARBER_PERMISSIONS.map(
  (p) => p.key,
);

const ALL: BarberPermissionKey[] = [...BARBER_PERMISSION_KEYS];

/**
 * Defaults por rol. OWNER todo; MANAGER todo menos billing (suscripción y
 * facturación) — ambos absorben claves nuevas solos vía ALL. RECEPTION opera
 * el mostrador (agenda, clientes + portal, fila, caja, WhatsApp) y VENDE
 * (membresías, anticipos, productos, lealtad), sin administrar. BARBER ve
 * SOLO lo suyo: la ola de cada área recorta ADEMÁS por su barberId (su
 * agenda, sus clientes, sus comisiones) — el permiso da la puerta, no el
 * alcance.
 */
export const BARBER_ROLE_DEFAULT_PERMISSIONS: Record<BarberRole, BarberPermissionKey[]> = {
  OWNER: ALL,
  MANAGER: ALL.filter((k) => k !== "billing.manage"),
  RECEPTION: [
    "agenda.view",
    "agenda.edit",
    "clients.view",
    "clients.edit",
    "portal.manage",
    "walkin.manage",
    "requests.manage",
    // La lista de espera es del mostrador, como las solicitudes (ws6-t4).
    "waitlist.manage",
    "cash.view",
    "cash.manage",
    // Gastos y entradas sí; sacar efectivo y pagar a barberos no (ws6-t1).
    "cash.expenses",
    // Recepción vende (decisión #13, 15-nov): membresías (vender y renovar),
    // anticipos y productos en Caja (cash.manage), premios de lealtad al
    // cobrar (cash.manage), y ve las existencias. NO administra planes,
    // precios, catálogo, costos, comisiones, configuración, equipo ni
    // suscripción.
    "memberships.sell",
    // Y tarjetas de regalo (ws6-t1 regalo): vende, no administra.
    "giftcards.sell",
    "products.view",
    "whatsapp.view",
    "whatsapp.send",
    // Bloqueos sí, horarios no (L3 ronda 2).
    "timeoff.manage",
    // Checador (idea 26): marca por el barbero que llega; no ve el reporte ni corrige.
    "timeclock.punch",
  ],
  BARBER: ["agenda.view", "clients.view", "walkin.manage", "commissions.view", "timeoff.own", "timeclock.own", "google.own"],
};

/**
 * Permisos que vienen INCLUIDOS en otro: quien administra, también vende y
 * ve. Se aplica sobre el set final (rol u override), así que una persona a
 * la que hoy le dieron «Administrar membresías» a mano sigue pudiendo
 * vender sin tocar su ficha. No funciona al revés: vender no da administrar.
 */
export const BARBER_PERMISSION_IMPLIES: Partial<Record<BarberPermissionKey, BarberPermissionKey[]>> = {
  "memberships.manage": ["memberships.sell"],
  "giftcards.manage": ["giftcards.sell"],
  "products.manage": ["products.view"],
  "schedule.manage": ["timeoff.manage", "timeoff.own"],
  "timeoff.manage": ["timeoff.own"],
  // Auditoría 16-nov (M1): pagar comisiones devuelve la fila del periodo, que
  // se lee con commissions.view. Con «Administrar» sin «Ver», el pago SÍ se
  // guardaba y la respuesta era un 403: la pantalla decía que falló.
  "commissions.manage": ["commissions.view"],
  // Quien corrige marcas necesita verlas.
  "timeclock.edit": ["timeclock.view"],
};

/**
 * Lo que viene INCLUIDO en otro permiso encendido, y de cuál viene (D4,
 * 16-nov): la matriz bloquea ese interruptor con «Viene con «…»» en vez de
 * dejar apagarlo y que al guardar vuelva solo. Si dos encendidos lo incluyen,
 * manda el primero de BARBER_PERMISSION_IMPLIES.
 */
export function includedBy(keys: Iterable<string>): Map<BarberPermissionKey, BarberPermissionKey> {
  const on = new Set<string>(keys);
  const out = new Map<BarberPermissionKey, BarberPermissionKey>();
  for (const [src, implied] of Object.entries(BARBER_PERMISSION_IMPLIES)) {
    if (!on.has(src)) continue;
    for (const k of implied ?? []) if (!out.has(k)) out.set(k, src as BarberPermissionKey);
  }
  return out;
}

/**
 * Qué bloqueos puede poner y quitar esta persona (L3 ronda 2):
 * - "all": de cualquier barbero y de toda la barbería (día festivo);
 * - { barberId }: solo los de SU ficha (rol Barbero ligado);
 * - null: ninguno (solo mira).
 * Sin ficha ligada, timeoff.own no da nada: no hay «suyos».
 */
export type BarberTimeOffScope = "all" | { barberId: string } | null;

export function timeOffScope(user: {
  role: BarberRole;
  permissionsOverride?: string[] | null;
  ownBarberId: string | null;
}): BarberTimeOffScope {
  const set = resolveBarberPermissions(user.role, user.permissionsOverride);
  if (set.has("timeoff.manage")) return "all";
  if (set.has("timeoff.own") && user.ownBarberId) return { barberId: user.ownBarberId };
  return null;
}

/** ¿Este alcance permite tocar un bloqueo de este barbero (null = toda la barbería)? */
export function timeOffAllowed(scope: BarberTimeOffScope, barberId: string | null): boolean {
  if (scope === "all") return true;
  if (!scope) return false;
  return barberId !== null && barberId === scope.barberId;
}

/**
 * Marca que se guarda en permissionsOverride cuando el dueño le apaga TODO a
 * alguien (auditoría de permisos 16-nov, G1). Sin ella, «ningún permiso» se
 * guardaba como [] — que el motor lee como «hereda el rol» — y la persona
 * recuperaba todos los permisos de fábrica justo al quitárselos. No es una
 * clave de permiso: nunca sale en la matriz ni da nada.
 */
export const BARBER_NO_PERMISSIONS = "__ninguno";

/**
 * Set efectivo de permisos: override REEMPLAZA al default del rol si trae
 * keys (mismo contrato que el dental). Keys desconocidas se ignoran. Un
 * override con BARBER_NO_PERMISSIONS es «nada» (no hereda el rol). Al
 * final se suman los permisos incluidos (BARBER_PERMISSION_IMPLIES).
 */
export function resolveBarberPermissions(
  role: BarberRole,
  permissionsOverride?: string[] | null,
): Set<BarberPermissionKey> {
  const raw = permissionsOverride ?? [];
  const override = raw.filter((k): k is BarberPermissionKey =>
    (BARBER_PERMISSION_KEYS as string[]).includes(k),
  );
  const replaces = override.length > 0 || raw.includes(BARBER_NO_PERMISSIONS);
  const set = new Set<BarberPermissionKey>(
    replaces ? override : BARBER_ROLE_DEFAULT_PERMISSIONS[role] ?? [],
  );
  for (const [key, implied] of Object.entries(BARBER_PERMISSION_IMPLIES)) {
    if (set.has(key as BarberPermissionKey)) for (const k of implied ?? []) set.add(k);
  }
  return set;
}

/** ¿El usuario (rol + override) tiene el permiso? */
export function hasBarberPermission(
  user: { role: BarberRole; permissionsOverride?: string[] | null },
  key: BarberPermissionKey,
): boolean {
  return resolveBarberPermissions(user.role, user.permissionsOverride).has(key);
}

/**
 * ¿Le sale «Cobrar» a esta persona? Lo mismo que en Caja: el plan trae caja,
 * entra a Caja («Ver caja») y puede cobrar («Cobrar y hacer cortes»). El
 * servidor lo vuelve a exigir al cargar el ticket y al cobrar. Puro.
 */
export function canChargeAtRegister(
  user: { role: BarberRole; permissionsOverride?: string[] | null },
  features: Record<string, boolean>,
): boolean {
  return features.cash === true && hasBarberPermission(user, "cash.view") && hasBarberPermission(user, "cash.manage");
}

/**
 * ¿Puede marcar comisiones (y sueldos) como PAGADOS? commissions.manage, y
 * NUNCA con rol Barbero aunque se lo hayan dado a mano (D2, 16-nov): sería
 * marcarse a sí mismo —o a un compañero— como pagado. Lo usan el servidor
 * (markCommissionsPaid) y la pantalla de Comisiones (botón «Marcar pagado»).
 */
export function canMarkCommissionsPaid(user: {
  role: BarberRole;
  permissionsOverride?: string[] | null;
}): boolean {
  return user.role !== "BARBER" && hasBarberPermission(user, "commissions.manage");
}

/**
 * Qué puede hacer esta persona en el Checador (ws6-t5 · idea 26). Puro.
 *   punchAll   → marcar por cualquier barbero de la sede (Recepción y arriba).
 *   ownBarberId→ su ficha, si tiene timeclock.own y está ligada: marca y ve SOLO lo suyo.
 *   viewAll    → reporte de horas y retardos de todos.
 *   correct    → corregir/anular/agregar marcas y cambiar la tolerancia:
 *                timeclock.edit Y rol Dueño o Encargado («solo Dueño/Encargado»,
 *                decisión de Rafael), aunque a alguien más se le diera a mano.
 */
export interface TimeclockAccess {
  punchAll: boolean;
  ownBarberId: string | null;
  viewAll: boolean;
  correct: boolean;
}

export function timeclockAccess(user: {
  role: BarberRole;
  permissionsOverride?: string[] | null;
  ownBarberId: string | null;
}): TimeclockAccess {
  const set = resolveBarberPermissions(user.role, user.permissionsOverride);
  return {
    punchAll: set.has("timeclock.punch"),
    ownBarberId: set.has("timeclock.own") && user.ownBarberId ? user.ownBarberId : null,
    viewAll: set.has("timeclock.view"),
    correct: (user.role === "OWNER" || user.role === "MANAGER") && set.has("timeclock.edit"),
  };
}

/** ¿Entra a la pantalla del Checador? (algo puede marcar o ver). */
export function canOpenTimeclock(a: TimeclockAccess): boolean {
  return a.punchAll || a.viewAll || a.correct || a.ownBarberId !== null;
}

/** Error tipado que lanzan los asserts; las APIs lo mapean a 403. */
export class BarberForbiddenError extends Error {
  readonly permission: BarberPermissionKey;
  constructor(permission: BarberPermissionKey) {
    super(`Permiso requerido: ${permission}`);
    this.name = "BarberForbiddenError";
    this.permission = permission;
  }
}
