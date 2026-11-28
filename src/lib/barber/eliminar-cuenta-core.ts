// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — ELIMINAR UNA CUENTA DE EQUIPO, la parte pura
// (ws6-t2, 28-nov-2026).
//
// Rafael: «eliminar una cuenta de Equipo igual que eliminar barbero: botón
// rojo, escribir eliminar, lo registrado queda como Usuario eliminado».
//
// CÓMO SE ELIMINA: la fila de barber_users se queda como LÁPIDA y deja de
// ser una cuenta. Por qué así y no un DELETE con todo desenlazado a null:
//   · seis columnas OBLIGATORIAS (sin NULL, llave NO ACTION) apuntan a la
//     cuenta: quién cobró cada venta, quién abrió cada corte, quién creó cada
//     día libre, cada foto de visita, cada ticket de soporte y cada movimiento
//     de inventario. Volverlas opcionales es SQL en las tablas más leídas
//     (ventas, caja) y deja tronando a cualquier deploy o cliente de Prisma
//     anterior que lea una venta sin vendedor;
//   · hay ~30 columnas más y llaves dentro de JSON (estrellas, bloqueos,
//     bajas de campañas en la ficha del cliente) con el id: con la lápida
//     NINGUNA queda apuntando a un id muerto, sin reescribir nada;
//   · el nombre que ya se pinta en Caja, cortes, tickets impresos, CSV,
//     Soporte y /admin sale solo como «Usuario eliminado (Beto Pérez)»,
//     también en un deploy viejo.
// Lo que deja de existir es la CUENTA: su liga con Supabase (supabaseId), su
// correo, sus permisos personales, su acceso a otras sedes, su ficha de
// barbero ligada (el barbero se queda) y, si nadie más la usa, su usuario de
// Supabase Auth.
//
// Aquí vive lo que no toca la base, para probarlo y para que la pantalla y el
// servidor digan lo mismo.
// ═══════════════════════════════════════════════════════════════════════

export { confirmaEliminar, PALABRA_ELIMINAR } from "@/lib/barber/eliminar-barbero-core";

/**
 * Prefijo del supabaseId de una lápida. Un id de Supabase es un UUID: nunca
 * empieza así, así que ninguna sesión vuelve a encontrar la fila.
 */
export const MARCA_CUENTA_ELIMINADA = "eliminado:";

/** ¿Esa fila de barber_users es una cuenta eliminada (lápida)? */
export function esCuentaEliminada(supabaseId: string | null | undefined): boolean {
  return typeof supabaseId === "string" && supabaseId.startsWith(MARCA_CUENTA_ELIMINADA);
}

/**
 * r1 m1: mientras su usuario de Supabase Auth NO se haya podido borrar, la
 * lápida guarda su id en la propia marca: `eliminado:<id>:auth:<authId>`.
 * Ninguna sesión la encuentra (getBarberContext compara el UUID exacto) y
 * soporte —o el reintento al volver a dar de alta ese correo— sabe qué
 * usuario de Auth falta borrar. Al borrarlo (o si era compartido) la marca
 * vuelve a `eliminado:<id>`.
 */
export const MARCA_AUTH_PENDIENTE = ":auth:";

/** La marca de lápida, con o sin el usuario de Auth pendiente de borrar. */
export function marcaLapida(id: string, authPendiente: string | null = null): string {
  return authPendiente ? `${MARCA_CUENTA_ELIMINADA}${id}${MARCA_AUTH_PENDIENTE}${authPendiente}` : `${MARCA_CUENTA_ELIMINADA}${id}`;
}

/** El id de Supabase Auth que una lápida todavía tiene pendiente de borrar (o null). */
export function authPendienteDe(supabaseId: string | null | undefined): string | null {
  if (!esCuentaEliminada(supabaseId)) return null;
  const i = (supabaseId as string).indexOf(MARCA_AUTH_PENDIENTE);
  if (i < 0) return null;
  const auth = (supabaseId as string).slice(i + MARCA_AUTH_PENDIENTE.length);
  return auth.length > 0 ? auth : null;
}

/** Filtro de Prisma: solo cuentas de verdad (sin lápidas). */
export const SIN_LAPIDAS = { NOT: { supabaseId: { startsWith: MARCA_CUENTA_ELIMINADA } } } as const;

/** Lo que se le escribe a la fila al eliminarla. */
export interface DatosLapida {
  supabaseId: string;
  email: string;
  firstName: string;
  lastName: string;
  isActive: false;
  barberId: null;
  permissionsOverride: string[];
}

/**
 * La lápida. `etiqueta` es «Usuario eliminado» en el idioma de la barbería.
 * El nombre queda entre paréntesis en lastName para que cualquier pantalla
 * que pinte «firstName lastName» diga «Usuario eliminado (Beto Pérez)».
 * El correo se cambia por uno que no existe (.invalid, RFC 2606): queda libre
 * para volver a darlo de alta y nunca le llega nada. Su «último acceso» SE
 * QUEDA (r1 m2: sí entró; /admin lo sigue enseñando). `authPendiente` = su
 * id de Supabase Auth, guardado en la marca hasta que se borre (r1 m1).
 */
export function datosLapida(
  u: { id: string; firstName: string; lastName: string },
  etiqueta: string,
  authPendiente: string | null = null,
): DatosLapida {
  const nombre = `${u.firstName ?? ""} ${u.lastName ?? ""}`.replace(/\s+/g, " ").trim();
  return {
    supabaseId: marcaLapida(u.id, authPendiente),
    email: `eliminado-${u.id}@cuenta-eliminada.invalid`,
    firstName: etiqueta,
    lastName: nombre ? `(${nombre})` : "",
    isActive: false,
    barberId: null,
    permissionsOverride: [],
  };
}

/** Grupos que enseña el diálogo («Lo que registró…»). */
export type GrupoRegistro =
  | "ventas"
  | "cortes"
  | "caja"
  | "porCobrar"
  | "diasLibres"
  | "inventario"
  | "fotos"
  | "soporte"
  | "otros";

export const GRUPOS_REGISTRO: readonly GrupoRegistro[] = [
  "ventas",
  "cortes",
  "caja",
  "porCobrar",
  "diasLibres",
  "inventario",
  "fotos",
  "soporte",
  "otros",
];

export interface TablaRegistro {
  tabla: string;
  /** Columnas que guardan el id de la cuenta (cualquiera cuenta). */
  columnas: string[];
  grupo: GrupoRegistro;
  /** true = la creó un sql/*.sql pegado a mano: puede no existir en esa base. */
  cruda: boolean;
  que: string;
}

/**
 * TODO lo que guarda el id de una cuenta y es de la BARBERÍA: se QUEDA, tal
 * cual, apuntando a la lápida. Solo se cuenta para el diálogo (y una prueba
 * revisa contra la base que no falte ninguna columna con llave a barber_users).
 * Todas tienen "barbershopId": el conteo va acotado a las sedes de la cadena
 * (usa su índice y nunca recorre otras barberías).
 */
export const REGISTROS_CUENTA: readonly TablaRegistro[] = [
  { tabla: "barber_sales", columnas: ["soldByUserId"], grupo: "ventas", cruda: false, que: "ventas que cobró" },
  { tabla: "barber_cash_sessions", columnas: ["openedByUserId", "closedByUserId"], grupo: "cortes", cruda: false, que: "turnos de caja que abrió o cerró" },
  { tabla: "barber_cash_movements", columnas: ["createdByUserId", "voidedByUserId"], grupo: "caja", cruda: true, que: "entradas, gastos, retiros, adelantos y pagos de caja (o su anulación)" },
  { tabla: "barber_sale_drafts", columnas: ["createdByUserId", "updatedByUserId", "closedByUserId"], grupo: "porCobrar", cruda: true, que: "cuentas «Por cobrar»" },
  { tabla: "barber_time_off", columnas: ["createdByUserId"], grupo: "diasLibres", cruda: false, que: "días libres y bloqueos de agenda" },
  { tabla: "barber_stock_movements", columnas: ["userId"], grupo: "inventario", cruda: false, que: "movimientos de inventario" },
  { tabla: "barber_visit_photos", columnas: ["uploadedByUserId"], grupo: "fotos", cruda: false, que: "fotos de visitas" },
  { tabla: "barber_support_tickets", columnas: ["createdByUserId"], grupo: "soporte", cruda: false, que: "tickets de soporte" },
  { tabla: "barber_support_messages", columnas: ["authorUserId"], grupo: "soporte", cruda: false, que: "mensajes de soporte" },
  { tabla: "barber_time_punches", columnas: ["createdByUserId", "voidedByUserId"], grupo: "otros", cruda: true, que: "marcas del checador" },
  { tabla: "barber_time_punch_edits", columnas: ["userId"], grupo: "otros", cruda: true, que: "correcciones del checador" },
  { tabla: "barber_gift_cards", columnas: ["createdByUserId", "cancelledByUserId"], grupo: "otros", cruda: true, que: "tarjetas de regalo" },
  { tabla: "barber_gift_card_moves", columnas: ["userId"], grupo: "otros", cruda: true, que: "movimientos de tarjetas de regalo" },
  { tabla: "barber_coupons", columnas: ["createdByUserId"], grupo: "otros", cruda: true, que: "cupones" },
  { tabla: "barber_appointment_series", columnas: ["createdByUserId"], grupo: "otros", cruda: true, que: "citas repetidas" },
  { tabla: "barber_waitlist", columnas: ["createdByUserId"], grupo: "otros", cruda: true, que: "lista de espera" },
  { tabla: "barber_reschedule_requests", columnas: ["resolvedByUserId"], grupo: "otros", cruda: true, que: "solicitudes para mover una cita que resolvió" },
  { tabla: "barber_salary_payments", columnas: ["paidByUserId"], grupo: "otros", cruda: true, que: "sueldos que pagó" },
  { tabla: "barber_service_barber_prices", columnas: ["updatedByUserId"], grupo: "otros", cruda: true, que: "precios por barbero que cambió" },
  { tabla: "barber_ia_topups", columnas: ["createdByUserId"], grupo: "otros", cruda: true, que: "recargas del Saldo IA" },
  { tabla: "barber_ia_wallet_tx", columnas: ["createdByUserId"], grupo: "otros", cruda: true, que: "movimientos del Saldo IA" },
];

/**
 * Columnas con el id de la cuenta que NO se cuentan en el diálogo pero
 * también se quedan apuntando a la lápida (revisadas una por una).
 */
export const SE_QUEDAN_SIN_CONTAR: readonly { tabla: string; columna: string; que: string }[] = [
  { tabla: "barber_landing_configs", columna: "updatedByUserId", que: "último cambio de Mi web" },
  // r1 M1: la FILA se queda (es de la ficha), pero si la conectó esta cuenta se DESCONECTA (tokens en NULL, revocado).
  { tabla: "barber_google_calendar_accounts", columna: "connected_by_id", que: "quién conectó el Google Calendar de un barbero (si fue esta cuenta, se desconecta)" },
  { tabla: "barber_mercadopago_accounts", columna: "connected_by_id", que: "quién conectó Mercado Pago" },
  { tabla: "barber_deleted_barbers", columna: "deletedByUserId", que: "quién eliminó a un barbero" },
  { tabla: "barber_usage_events", columna: "userId", que: "uso del panel (estadística de DaleControl)" },
  { tabla: "barber_admin_impersonation_sessions", columna: "targetBarberUserId", que: "bitácora de «Ver como barbería» (solo dueños)" },
];

/** Lo que es SOLO de la cuenta: se BORRA. */
export const SE_BORRA_DE_LA_CUENTA: readonly { tabla: string; columna: string; que: string }[] = [
  { tabla: "barber_user_branch_access", columna: "userId", que: "su acceso a otras sedes" },
];

/** Lo que enseña el diálogo ANTES de eliminar (conteos reales). */
export interface ImpactoEliminarCuenta {
  member: {
    id: string;
    name: string;
    email: string;
    role: string;
    isActive: boolean;
  };
  /** Ficha de barbero ligada: SE QUEDA, solo pierde el acceso. */
  barbero: { id: string; name: string } | null;
  /** Registros por grupo (solo los que tienen algo). */
  registros: Record<GrupoRegistro, number>;
  /** Σ de los registros. */
  total: number;
  /** Sedes extra a las que tenía acceso (se borra). */
  sedesExtra: number;
  /**
   * r1 M1: fichas cuyo Google Calendar conectó ESTA cuenta (su Google
   * personal): se desconectan al eliminarla. Nombres de las fichas.
   */
  google: string[];
  /**
   * r2 (decisión de Rafael): la cuenta de Mercado Pago de la cadena, si la
   * conectó ESTA cuenta: se desconecta al eliminarla. `cobro` = hoy es con la
   * que la barbería cobra en línea (el diálogo lo destaca). null = no la conectó.
   */
  mercadoPago: {
    cobro: boolean;
    /**
     * r3 (m1 de t3): pedidos de la tienda con liga de ESA cuenta esperando
     * pago. Si ya se pagaron, se registran igual: la cuenta pasa a «retiro»
     * (no cobra, solo verifica) hasta que terminen.
     */
    pedidosEnCurso: number;
  } | null;
  /** ¿La sesión puede eliminarla? Si no, por qué (el servidor lo vuelve a revisar). */
  bloqueo: BloqueoEliminarCuenta | null;
}

export type BloqueoEliminarCuenta = "OWNER" | "SELF" | "LAST_ADMIN";

/**
 * Reglas fijas: al dueño no se le elimina (ni otro dueño: se le cambia el rol
 * primero), ni a uno mismo (tampoco con otra fila de la misma persona en otra
 * sede: mismo supabaseId). Devuelve el bloqueo o null.
 */
export function bloqueoFijo(
  objetivo: { id: string; role: string; supabaseId: string },
  sesion: { barberUserId: string; supabaseId: string | null | undefined },
): BloqueoEliminarCuenta | null {
  if (objetivo.role === "OWNER") return "OWNER";
  if (objetivo.id === sesion.barberUserId) return "SELF";
  if (sesion.supabaseId && objetivo.supabaseId === sesion.supabaseId) return "SELF";
  return null;
}

/**
 * Decisión de Rafael (28-nov, anexo r1): eliminar a un ENCARGADO es solo del
 * DUEÑO. Un Encargado elimina Recepción y Barbero, pero no a otro Encargado.
 * (A un dueño no lo elimina nadie: bloqueoFijo.)
 */
export function puedeEliminarRol(rolObjetivo: string, rolSesion: string): boolean {
  return rolObjetivo !== "MANAGER" || rolSesion === "OWNER";
}

export const MENSAJE_SOLO_DUENO_ENCARGADO = "Solo el dueño puede eliminar la cuenta de un Encargado.";

/**
 * Decisión de Rafael (28-nov, r2, M1-r2 de t5): CAMBIARLE EL ROL a un
 * Encargado también es solo del dueño. Sin esto la regla de arriba se brinca
 * en dos clics (bajarlo a Recepción y luego eliminarlo). Apagar «Activo»
 * sigue abierto: es reversible. Los permisos personales no la brincan porque
 * eliminar mira el ROL, no los permisos.
 */
export function puedeCambiarRolDe(rolActual: string, rolSesion: string): boolean {
  return rolActual !== "MANAGER" || rolSesion === "OWNER";
}

export const MENSAJE_SOLO_DUENO_ROL_ENCARGADO = "Solo el dueño puede cambiarle el rol a un Encargado.";

export const MENSAJE_BLOQUEO: Record<BloqueoEliminarCuenta, string> = {
  OWNER: "A un dueño no se le puede eliminar. Si ya no debe ser dueño, cámbiale el rol primero.",
  SELF: "No puedes eliminar tu propia cuenta.",
  LAST_ADMIN: "Es la única persona que puede administrar el equipo de esta sede: nombra a alguien más antes.",
};

/** Qué pasó con su usuario de Supabase Auth (después del commit). */
export type DestinoAcceso =
  /** Nadie más lo usaba: se borró; el correo queda libre. */
  | "borrado"
  /** Lo usa otra cuenta (dental, otra barbería, otro panel): se queda; solo se quitó esta. */
  | "compartido"
  /** No se pudo borrar (Supabase falló): el acceso al panel ya murió igual. */
  | "fallo"
  /** Sin credenciales de Supabase en este entorno (pruebas sin arnés). */
  | "sin-supabase";

/** Solo letras, números y guion bajo: el nombre va pegado en el SQL. */
export function identificadorSeguro(nombre: string): boolean {
  return /^[a-z_][a-zA-Z0-9_]*$/.test(nombre);
}
