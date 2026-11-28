// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — ELIMINAR UN BARBERO, la parte pura (ws6-t1, 27-nov).
//
// Rafael: «borrar todo desde barberos a ese barbero… que tengan que escribir
// "eliminar"… si un barbero que se elimina tiene una cita o clientes
// asignados, no se elimina la cita o los clientes, simplemente se desenlazan
// de él».
//
// Aquí vive lo que no toca la base, para probarlo y para que la pantalla y el
// servidor digan exactamente lo mismo:
//   · la palabra que hay que escribir y cómo se compara;
//   · el PLAN: qué tabla se desenlaza (barberId → null) y cuál se borra.
//
// El servicio (eliminar-barbero.ts) recorre ESTE plan dentro de una sola
// transacción; si una tabla de SQL a mano no existe en esa base, se salta.
// ═══════════════════════════════════════════════════════════════════════

/** Lo que hay que escribir para que se habilite el botón final. */
export const PALABRA_ELIMINAR = "eliminar";

/** Sin distinguir mayúsculas y sin los espacios de los lados. */
export function confirmaEliminar(texto: unknown): boolean {
  if (typeof texto !== "string") return false;
  return texto.trim().toLocaleLowerCase("es-MX") === PALABRA_ELIMINAR;
}

/** Lo que el diálogo enseña ANTES de borrar (conteos reales del barbero). */
export interface ImpactoEliminarBarbero {
  barber: { id: string; name: string; isActive: boolean };
  /** Desde ahora, sin canceladas ni «no llegó»: las que se quedan sin barbero. */
  citasProximas: number;
  /** Ya pasaron (cualquier estado). */
  citasPasadas: number;
  /** Clientes que lo tienen como «Su barbero» en su ficha. */
  clientes: number;
  /** Ventas / tickets cobrados con él. */
  ventas: number;
  /** Renglones de comisión (pagados o pendientes): ESTOS sí se borran. */
  comisiones: number;
  /** Sueldos pagados registrados (0 sin sql/barber_sueldo.sql): también se borran. */
  sueldos: number;
  /**
   * r1 m6: con comisiones o sueldos, borrar es tocar dinero: además de
   * barbers.manage hace falta poder marcar comisiones pagadas.
   */
  requierePermisoComisiones: boolean;
  /** ¿La sesión tiene ese permiso? Si hace falta y no, el botón final no se activa. */
  puedeComisiones: boolean;
  /** Cuentas del panel ligadas a esta ficha (se desenlazan, no se borran). */
  accesos: Array<{ id: string; email: string; name: string }>;
}

export type AccionEliminar = "desenlazar" | "borrar";

export interface PasoEliminar {
  /** Tabla real en Postgres. */
  tabla: string;
  /** Columna que guarda el id del barbero. */
  columna: string;
  accion: AccionEliminar;
  /** true = la creó un sql/*.sql pegado a mano (el cliente de Prisma no la conoce): puede no existir. */
  cruda: boolean;
  /** Para el reporte y las pruebas: qué es en palabras. */
  que: string;
  /**
   * Además de la columna, el id vive dentro de un JSON (jsonb) de la fila: se
   * pone en null ahí también. Solo para «desenlazar».
   */
  json?: { columna: string; clave: string };
}

/**
 * EL PLAN, en orden. Primero se desenlaza (nada de lo que es del cliente o del
 * dinero de la barbería se pierde), luego se borra lo que solo es del barbero
 * y al final la ficha. Las FK de la base harían casi todo solas (SetNull /
 * Cascade), pero se hace explícito: dos tablas guardan el id SIN llave
 * (barber_sale_drafts, barber_google_calendar_events) y una lo tiene en
 * NoAction (barber_commission_entries), que sin este paso tumbaría el borrado.
 */
export const PLAN_ELIMINAR_BARBERO: readonly PasoEliminar[] = [
  // ── Se DESENLAZAN: quedan «sin barbero» ────────────────────────────────
  { tabla: "barber_appointments", columna: "barberId", accion: "desenlazar", cruda: false, que: "citas (pasadas y futuras)" },
  { tabla: "barber_walkins", columna: "barberId", accion: "desenlazar", cruda: false, que: "walk-ins (fila sin cita)" },
  { tabla: "barber_sales", columna: "barberId", accion: "desenlazar", cruda: false, que: "ventas y cobros" },
  { tabla: "barber_users", columna: "barberId", accion: "desenlazar", cruda: false, que: "acceso al panel (la cuenta sigue)" },
  { tabla: "barber_cash_movements", columna: "barberId", accion: "desenlazar", cruda: true, que: "movimientos de caja (adelantos y pagos)" },
  // La nota «Por cobrar» guarda el barbero en la columna Y en payload.barberId (r1 m5).
  { tabla: "barber_sale_drafts", columna: "barberId", accion: "desenlazar", cruda: true, que: "cuentas por cobrar abiertas", json: { columna: "payload", clave: "barberId" } },
  { tabla: "barber_waitlist", columna: "barberId", accion: "desenlazar", cruda: true, que: "lista de espera" },
  { tabla: "barber_reschedule_requests", columna: "barberId", accion: "desenlazar", cruda: true, que: "solicitudes para mover una cita" },
  // ── Se BORRAN: solo eran de él ─────────────────────────────────────────
  { tabla: "barber_commission_entries", columna: "barberId", accion: "borrar", cruda: false, que: "historial de comisiones" },
  { tabla: "barber_salary_payments", columna: "barberId", accion: "borrar", cruda: true, que: "sueldos pagados" },
  { tabla: "barber_schedules", columna: "barberId", accion: "borrar", cruda: false, que: "horario" },
  { tabla: "barber_time_off", columna: "barberId", accion: "borrar", cruda: false, que: "días libres y bloqueos" },
  { tabla: "barber_service_barber_prices", columna: "barberId", accion: "borrar", cruda: true, que: "precios y duraciones propias" },
  { tabla: "barber_time_punch_edits", columna: "barberId", accion: "borrar", cruda: true, que: "correcciones del checador" },
  { tabla: "barber_time_punches", columna: "barberId", accion: "borrar", cruda: true, que: "entradas y salidas del checador" },
  { tabla: "barber_google_calendar_events", columna: "barber_id", accion: "borrar", cruda: true, que: "citas copiadas a su Google Calendar" },
  { tabla: "barber_google_calendar_accounts", columna: "barber_id", accion: "borrar", cruda: true, que: "conexión con Google Calendar" },
];

/** ¿Borrarlo toca dinero ya registrado (comisiones o sueldos)? (r1 m6) */
export function tocaDinero(n: { comisiones: number; sueldos: number }): boolean {
  return n.comisiones > 0 || n.sueldos > 0;
}

/** Columna de la sede en cada tabla (dos tablas de Google la escriben con guion bajo). */
export function columnaSede(paso: PasoEliminar): string {
  return paso.columna === "barber_id" ? "barbershop_id" : "barbershopId";
}

/** Solo letras, números y guion bajo: el nombre va pegado en el SQL. */
export function identificadorSeguro(nombre: string): boolean {
  return /^[a-z_][a-zA-Z0-9_]*$/.test(nombre);
}
