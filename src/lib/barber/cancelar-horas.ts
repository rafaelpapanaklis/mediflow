import "server-only";
import { prisma } from "@/lib/prisma";
import { isMissingColumnError } from "@/lib/barber/db-errors";
import {
  BARBER_CANCEL_HOURS_DEFAULT,
  isBarberCancelHours,
  normalizeBarberCancelHours,
} from "@/lib/barber/cancelar-horas-core";

/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — «Horas mínimas para que el cliente cancele o
   cambie» (ws6-t3, 1-dic-2026): leer y guardar el ajuste de UNA barbería.

   Vive en la columna "cancelMinHours" de barber_shops
   (sql/barber_cancelar_horas.sql), leída y escrita con SQL crudo como la
   tarjeta de estrellas: el schema de Prisma no se toca y el cliente viejo
   no se entera.

   SIN el SQL vale 0 (el defecto que eligió Rafael: el cliente siempre puede
   mientras la cita no haya empezado) y lo único que no se puede es
   cambiarlo; Configuración lo dice. La regla en sí está en
   cancelar-horas-core.ts.

   barbershopId sale SIEMPRE del servidor (sesión del panel, cookie del
   portal o el número de WhatsApp que recibió el mensaje): nunca del cliente.
   ═══════════════════════════════════════════════════════════════════════ */

export const CANCEL_HOURS_SQL_FILE = "sql/barber_cancelar_horas.sql";

export interface BarberCancelHoursSetting {
  hours: number;
  /** false = falta pegar sql/barber_cancelar_horas.sql (vale 0 y no se puede cambiar). */
  persisted: boolean;
}

/**
 * Recuerda, por proceso, que la columna no existe todavía: así un bot sin
 * el SQL no repite la consulta fallida en cada mensaje (ni la escribe en el
 * log). Al pegar el SQL, la siguiente instancia ya la ve.
 */
let columnMissing = false;

/** Solo para pruebas. */
export function _reiniciarCancelarHoras() {
  columnMissing = false;
}

function requireShop(barbershopId: string): string {
  // Un id vacío no puede llegar al WHERE: sería leer «alguna» barbería.
  if (typeof barbershopId !== "string" || !barbershopId) throw new Error("barbershopId requerido");
  return barbershopId;
}

/** El ajuste con su estado. Nunca lanza: ante cualquier duda, 0. */
export async function readBarberCancelHoursSetting(barbershopId: string): Promise<BarberCancelHoursSetting> {
  const shopId = requireShop(barbershopId);
  if (columnMissing) return { hours: BARBER_CANCEL_HOURS_DEFAULT, persisted: false };
  try {
    const rows = await prisma.$queryRaw<Array<{ v: unknown }>>`
      SELECT "cancelMinHours" AS "v" FROM "barber_shops" WHERE "id" = ${shopId} LIMIT 1
    `;
    return { hours: normalizeBarberCancelHours(rows[0]?.v), persisted: true };
  } catch (e) {
    if (isMissingColumnError(e)) {
      columnMissing = true;
      return { hours: BARBER_CANCEL_HOURS_DEFAULT, persisted: false };
    }
    console.warn(`[barber/cancelar-horas] no se pudo leer el ajuste (${shopId}):`, (e as Error).message);
    return { hours: BARBER_CANCEL_HOURS_DEFAULT, persisted: true };
  }
}

/** Solo la N (lo que usan el bot y «Mi cuenta»). */
export async function readBarberCancelHours(barbershopId: string): Promise<number> {
  return (await readBarberCancelHoursSetting(barbershopId)).hours;
}

/** Guarda la N. `ok: false, reason: "sql_pendiente"` si falta el SQL. */
export async function saveBarberCancelHours(
  barbershopId: string,
  hours: unknown,
): Promise<{ ok: boolean; reason?: "sql_pendiente" | "error"; value: BarberCancelHoursSetting }> {
  const shopId = requireShop(barbershopId);
  if (!isBarberCancelHours(hours)) throw new Error("Las horas tienen que ser un número entero de 0 a 72.");
  if (columnMissing) return { ok: false, reason: "sql_pendiente", value: await readBarberCancelHoursSetting(shopId) };
  try {
    await prisma.$executeRaw`
      UPDATE "barber_shops" SET "cancelMinHours" = ${hours} WHERE "id" = ${shopId}
    `;
    return { ok: true, value: { hours, persisted: true } };
  } catch (e) {
    if (isMissingColumnError(e)) {
      columnMissing = true;
      return { ok: false, reason: "sql_pendiente", value: { hours: BARBER_CANCEL_HOURS_DEFAULT, persisted: false } };
    }
    console.warn(`[barber/cancelar-horas] no se pudo guardar el ajuste (${shopId}):`, (e as Error).message);
    return { ok: false, reason: "error", value: await readBarberCancelHoursSetting(shopId) };
  }
}
