// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — guardar y leer el origen de anuncio de la barbería
// (tabla barber_origen, sql/barber_origen.sql). ws6-t5. Ver origen-core.ts.
//
// TABLA APARTE y SIN modelo de Prisma, igual que clinic_ads_clicks del dental:
// una columna nueva en barber_shops dentro de schema.prisma tumbaría TODAS las
// lecturas de barbería (P2022) mientras el SQL no esté pegado. Aquí todo es SQL
// crudo y el código anda sin el SQL:
//   · antes de tocar la tabla se pregunta si existe (to_regclass, que nunca
//     falla) y la respuesta se recuerda en globalThis — sobrevive a las
//     recargas de `next dev` — para no llenar el log de Postgres de
//     «relation does not exist»; se vuelve a preguntar cada 10 min;
//   · sin tabla: el alta sigue igual y la ficha dice «Sin dato».
// Un alta NUNCA falla por medir: guardarOrigenDeAlta no lanza.
//
// TENANT: la fila es de la barbería que el servidor ACABA de crear (su id sale
// del create, nunca del cliente). La lectura es de /admin, cross-tenant a
// propósito y protegida por la sesión de admin (como admin-origen.ts).
// Sin "server-only" (como admin-origen.ts): las pruebas lo importan con tsx.
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import {
  dtoOrigenAnuncio,
  elegirOrigenDeAlta,
  ORIGEN_SIN_DATO,
  type FilaOrigenBarber,
  type FilaOrigenBarberLeida,
  type FuenteOrigenBarber,
  type OrigenAnuncioBarberDTO,
} from "./origen-core";

/** Acceso mínimo a SQL crudo (PrismaClient lo cumple; la prueba pone un falso). */
export interface DbOrigen {
  $queryRaw<T = unknown>(query: Prisma.Sql): Promise<T>;
  $executeRaw(query: Prisma.Sql): Promise<number>;
}

const REPREGUNTAR_MS = 10 * 60 * 1000;
const LLAVE = Symbol.for("dalecontrol.barber.origen.tabla");
type Memo = { existe: boolean; at: number };
const g = globalThis as unknown as Record<symbol, Memo | undefined>;

/** Solo para las pruebas: olvida si la tabla existe. */
export function olvidarTablaOrigen(): void {
  g[LLAVE] = undefined;
}

/**
 * ¿Existe barber_origen? Recordado 10 min (si existe, para siempre en el
 * proceso). null = no se pudo preguntar (red, pooler): no se recuerda, y quien
 * llama decide (el alta intenta el INSERT igual; la ficha dice «Sin dato»).
 * Nunca lanza.
 */
export async function tablaOrigenExiste(db: DbOrigen, ahora: number = Date.now()): Promise<boolean | null> {
  const m = g[LLAVE];
  if (m && (m.existe || ahora - m.at < REPREGUNTAR_MS)) return m.existe;
  try {
    const r = await db.$queryRaw<Array<{ existe: boolean }>>(
      Prisma.sql`SELECT to_regclass('public.barber_origen') IS NOT NULL AS existe`,
    );
    const existe = r?.[0]?.existe === true;
    g[LLAVE] = { existe, at: ahora };
    if (!existe) console.warn("[barber-origen] falta la tabla barber_origen: aplica sql/barber_origen.sql (el alta sigue igual)");
    return existe;
  } catch (e) {
    console.warn("[barber-origen] no se pudo preguntar por barber_origen:", (e as Error)?.message ?? e);
    return null;
  }
}

/** Tope de espera del guardado dentro del alta: medir nunca alarga el alta más que esto. */
export const ORIGEN_TOPE_MS = 2000;

/** La promesa, o `alTope` si tarda más de `ms` (la promesa sigue sola, sin que nadie la espere). */
export function conTope<T>(p: Promise<T>, ms: number, alTope: T): Promise<T> {
  let reloj: ReturnType<typeof setTimeout> | undefined;
  const tope = new Promise<T>((r) => {
    reloj = setTimeout(() => r(alTope), ms);
  });
  return Promise.race([p, tope]).finally(() => clearTimeout(reloj));
}

export type ResultadoOrigen = "guardado" | "ya-habia" | "sin-tabla" | "error" | "tope";

/** INSERT de la fila (la primera gana: si ya había, no se toca). */
export async function insertarOrigen(db: DbOrigen, barbershopId: string, f: FilaOrigenBarber): Promise<number> {
  return db.$executeRaw(Prisma.sql`
    INSERT INTO "barber_origen" (
      "barbershopId", "utmSource", "utmMedium", "utmCampaign", "utmContent",
      "fbclid", "gclid", "landingPath", "firstSeenAt", "fuente"
    ) VALUES (
      ${barbershopId}, ${f.utmSource}, ${f.utmMedium}, ${f.utmCampaign}, ${f.utmContent},
      ${f.fbclid}, ${f.gclid}, ${f.landingPath}, ${f.firstSeenAt}, ${f.fuente}
    )
    ON CONFLICT ("barbershopId") DO NOTHING`);
}

/**
 * Guarda de dónde llegó la barbería recién creada. Se llama DESPUÉS de la
 * transacción del alta (un fallo aquí no deshace nada). Nunca lanza.
 *
 * @param barbershopId el id que devolvió el create — nunca uno del cliente.
 * @param cuerpoOrigen `body.origen` del alta (la primera visita del navegador).
 */
export async function guardarOrigenDeAlta(
  db: DbOrigen,
  barbershopId: string,
  cuerpoOrigen: unknown,
  leerCookie: (nombre: string) => string | null | undefined,
  ahora: number = Date.now(),
): Promise<{ resultado: ResultadoOrigen; fuente: FuenteOrigenBarber | null }> {
  try {
    if (!barbershopId) return { resultado: "error", fuente: null };
    // false = no existe (no se intenta). null = no se supo: se intenta igual,
    // para no perder el origen por un fallo pasajero de la primera pregunta.
    if ((await tablaOrigenExiste(db, ahora)) === false) return { resultado: "sin-tabla", fuente: null };
    const fila = elegirOrigenDeAlta(cuerpoOrigen, leerCookie, ahora);
    const n = await insertarOrigen(db, barbershopId, fila);
    return { resultado: n > 0 ? "guardado" : "ya-habia", fuente: fila.fuente };
  } catch (e) {
    console.warn("[barber-origen] no se pudo guardar el origen del alta:", (e as Error)?.message ?? e);
    return { resultado: "error", fuente: null };
  }
}

/**
 * El origen de anuncio de una barbería para su ficha de /admin. Una sucursal
 * enseña el de su matriz (las sucursales no pasan por el alta pública).
 * Sin tabla o sin fila: «Sin dato». Nunca lanza.
 */
export async function cargarOrigenAnuncioBarberia(db: DbOrigen, barbershopId: string): Promise<OrigenAnuncioBarberDTO> {
  try {
    if (!barbershopId) return ORIGEN_SIN_DATO;
    if ((await tablaOrigenExiste(db)) !== true) return ORIGEN_SIN_DATO;
    const filas = await db.$queryRaw<FilaOrigenBarberLeida[]>(Prisma.sql`
      SELECT o."utmSource", o."utmMedium", o."utmCampaign", o."utmContent",
             o."fbclid", o."gclid", o."landingPath", o."firstSeenAt", o."fuente", o."createdAt"
        FROM "barber_origen" o
       WHERE o."barbershopId" =
             (SELECT coalesce(x."parentId", x."id") FROM "barber_shops" x WHERE x."id" = ${barbershopId})
       LIMIT 1`);
    return dtoOrigenAnuncio(filas?.[0] ?? null);
  } catch (e) {
    console.warn("[barber-origen] no se pudo leer el origen:", (e as Error)?.message ?? e);
    return ORIGEN_SIN_DATO;
  }
}
