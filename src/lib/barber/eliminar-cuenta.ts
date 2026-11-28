// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — ELIMINAR UNA CUENTA DE EQUIPO (ws6-t2, 28-nov-2026).
//
// Antes solo existía la baja (isActive:false), que se puede revertir. Esto
// quita la CUENTA para siempre, con la regla de Rafael:
//   · se borra su acceso al panel (al momento, también la sesión abierta);
//   · lo que registró (ventas, caja, cortes, notas, citas…) se queda y sale
//     como «Usuario eliminado (nombre)»;
//   · no al dueño ni a uno mismo; siempre queda al menos un dueño activo;
//   · si estaba ligada a una ficha de barbero, el BARBERO SE QUEDA.
//
// Cómo (por qué lápida y no DELETE: eliminar-cuenta-core.ts): la fila de
// barber_users se queda como lápida (sin supabaseId de verdad, sin correo,
// sin permisos, sin ficha, inactiva) y se borra lo que es solo suyo (acceso a
// otras sedes). Todo en UNA transacción que empieza bloqueando FOR UPDATE las
// cuentas activas de su sede (así dos bajas a la vez no dejan la sede sin
// quien administre el equipo).
//
// Lo externo va FUERA del candado y DESPUÉS del commit: su usuario de
// Supabase Auth se borra solo si ningún otro registro usa ese id (cuenta del
// dental, otra barbería, otro panel de DaleControl, portal de cliente). Si
// Supabase falla, el acceso al panel ya murió igual: getBarberContext ya no
// encuentra la fila (busca por supabaseId).
//
// Tenant: la cuenta se busca en las sedes que la SESIÓN alcanza
// (getAccessibleBranchIds); si no está ahí, 404 aunque exista en otra
// barbería. Los conteos van acotados a las sedes de SU cadena.
//
// Sin "server-only" a propósito (como eliminar-barbero.ts): las pruebas de
// tsx lo cargan sin el bundler de Next.
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { assertBarberPermission, getAccessibleBranchIds, type BarberContext } from "@/lib/barber-auth";
import { BarberAdminError } from "@/lib/barber/branches";
import { resolveBarberPermissions } from "@/lib/barber/permissions";
import { getBarberT } from "@/i18n/dictionaries/barber";
import { desconectarGoogle } from "@/lib/barber/google-calendar";
import { desconectarSiLaConecto, estadoCuentaMp, pedidosEnCurso } from "@/lib/barber/mercadopago";
import {
  authPendienteDe,
  bloqueoFijo,
  confirmaEliminar,
  datosLapida,
  esCuentaEliminada,
  GRUPOS_REGISTRO,
  identificadorSeguro,
  marcaLapida,
  MARCA_AUTH_PENDIENTE,
  MARCA_CUENTA_ELIMINADA,
  MENSAJE_BLOQUEO,
  MENSAJE_SOLO_DUENO_ENCARGADO,
  PALABRA_ELIMINAR,
  puedeEliminarRol,
  REGISTROS_CUENTA,
  SIN_LAPIDAS,
  type DestinoAcceso,
  type GrupoRegistro,
  type ImpactoEliminarCuenta,
} from "@/lib/barber/eliminar-cuenta-core";

type Db = Pick<typeof prisma, "$queryRaw">;

interface CuentaEncontrada {
  id: string;
  barbershopId: string;
  supabaseId: string;
  email: string;
  firstName: string;
  lastName: string;
  role: string;
  isActive: boolean;
  barberId: string | null;
  permissionsOverride: string[];
  barber: { id: string; name: string } | null;
  barbershop: { parentId: string | null; locale: string };
  _count: { branchAccess: number };
}

const nombreDe = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.replace(/\s+/g, " ").trim();

/** La cuenta, SOLO si es de una sede que la sesión alcanza y no es ya una lápida; si no, 404. */
async function cuentaDeLaSesion(ctx: BarberContext, memberId: string): Promise<CuentaEncontrada> {
  assertBarberPermission(ctx, "team.manage");
  if (typeof memberId !== "string" || !memberId) throw new BarberAdminError("Usuario no encontrado.", 404);
  const ids = await getAccessibleBranchIds(ctx);
  if (ids.length === 0) throw new BarberAdminError("Usuario no encontrado.", 404);
  const u = await prisma.barberUser.findFirst({
    where: { id: memberId, barbershopId: { in: ids }, ...SIN_LAPIDAS },
    select: {
      id: true,
      barbershopId: true,
      supabaseId: true,
      email: true,
      firstName: true,
      lastName: true,
      role: true,
      isActive: true,
      barberId: true,
      permissionsOverride: true,
      barber: { select: { id: true, name: true } },
      barbershop: { select: { parentId: true, locale: true } },
      _count: { select: { branchAccess: true } },
    },
  });
  if (!u) throw new BarberAdminError("Usuario no encontrado.", 404);
  // A un dueño solo lo toca otro dueño (mismo freno que Equipo, assertCanTouchMember).
  if (u.role === "OWNER" && ctx.role !== "OWNER") {
    throw new BarberAdminError("Solo un dueño puede hacer cambios en la cuenta de otro dueño.", 403);
  }
  // Decisión 1 de Rafael (anexo r1): a un Encargado solo lo elimina el dueño.
  // (A uno mismo lo frena bloqueoFijo con su propio mensaje, 409.)
  if (!bloqueoFijo(u, { barberUserId: ctx.barberUserId, supabaseId: ctx.user?.supabaseId }) && !puedeEliminarRol(u.role, ctx.role)) throw new BarberAdminError(MENSAJE_SOLO_DUENO_ENCARGADO, 403);
  return u as CuentaEncontrada;
}

/** Todas las sedes de la cadena de la cuenta (matriz + sucursales). */
async function sedesDeLaCadena(u: CuentaEncontrada): Promise<string[]> {
  const raiz = u.barbershop.parentId ?? u.barbershopId;
  const sedes = await prisma.barbershop.findMany({
    where: { OR: [{ id: raiz }, { parentId: raiz }] },
    select: { id: true },
  });
  const ids = sedes.map((s) => s.id);
  return ids.includes(u.barbershopId) ? ids : [...ids, u.barbershopId];
}

const puedeAdministrarEquipo = (u: { role: string; permissionsOverride: string[] | null }) =>
  resolveBarberPermissions(u.role as Parameters<typeof resolveBarberPermissions>[0], u.permissionsOverride ?? []).has("team.manage");

/**
 * Conteo de lo que registró, por grupo, en UNA consulta: una subconsulta
 * COUNT por TABLA (no por fila), cada una acotada a las sedes de la cadena
 * ("barbershopId" tiene índice en todas). Las tablas de SQL a mano que esta
 * base no tenga se saltan.
 */
export async function contarRegistros(db: Db, userId: string, sedes: string[]): Promise<Record<GrupoRegistro, number>> {
  const out = Object.fromEntries(GRUPOS_REGISTRO.map((g) => [g, 0])) as Record<GrupoRegistro, number>;
  if (sedes.length === 0) return out;
  const tablas = REGISTROS_CUENTA.map((r) => r.tabla);
  const cols = await db.$queryRaw<Array<{ table_name: string; column_name: string }>>`
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name IN (${Prisma.join(tablas)})`;
  const existe = new Set(cols.map((c) => `${c.table_name}.${c.column_name}`));
  const partes: Prisma.Sql[] = [];
  const grupos: GrupoRegistro[] = [];
  for (const r of REGISTROS_CUENTA) {
    if (!existe.has(`${r.tabla}.barbershopId`)) continue;
    const columnas = r.columnas.filter((c) => existe.has(`${r.tabla}.${c}`));
    if (columnas.length === 0) continue;
    for (const id of [r.tabla, ...columnas]) {
      if (!identificadorSeguro(id)) throw new Error(`identificador no válido: ${id}`);
    }
    const cond = Prisma.join(
      columnas.map((c) => Prisma.sql`${Prisma.raw(`"${c}"`)} = ${userId}`),
      " OR ",
    );
    partes.push(Prisma.sql`(SELECT COUNT(*)::int FROM ${Prisma.raw(`"${r.tabla}"`)}
      WHERE "barbershopId" IN (${Prisma.join(sedes)}) AND (${cond}))`);
    grupos.push(r.grupo);
  }
  if (partes.length === 0) return out;
  const [fila] = await db.$queryRaw<Array<{ n: number[] }>>`SELECT ARRAY[${Prisma.join(partes)}]::int[] AS "n"`;
  (fila?.n ?? []).forEach((n, i) => {
    out[grupos[i]] += Number(n ?? 0);
  });
  return out;
}

/** ¿Queda otra cuenta activa de esa sede que pueda administrar el equipo? */
async function hayOtroAdministrador(db: Db, barbershopId: string, exceptoId: string): Promise<boolean> {
  const otros = await db.$queryRaw<Array<{ role: string; permissionsOverride: string[] | null }>>`
    SELECT "role"::text AS "role", "permissionsOverride" FROM "barber_users"
    WHERE "barbershopId" = ${barbershopId} AND "isActive" = true AND "id" <> ${exceptoId}`;
  return otros.some(puedeAdministrarEquipo);
}

/**
 * r1 M1: fichas de barbero cuyo Google Calendar conectó ESTA cuenta (con SU
 * Google personal) y siguen conectadas. Sin sql/barber_google_calendar.sql, [].
 */
async function googleConectadoPor(db: Db, userId: string, sedes: string[]): Promise<Array<{ barberId: string; name: string }>> {
  if (sedes.length === 0) return [];
  const [hay] = await db.$queryRaw<Array<{ ok: boolean }>>`
    SELECT to_regclass('public.barber_google_calendar_accounts') IS NOT NULL AS "ok"`;
  if (!hay?.ok) return [];
  return db.$queryRaw<Array<{ barberId: string; name: string }>>`
    SELECT g.barber_id AS "barberId", COALESCE(b."name", '') AS "name"
    FROM barber_google_calendar_accounts g
    LEFT JOIN "barber_barbers" b ON b."id" = g.barber_id
    WHERE g.connected_by_id = ${userId} AND g.refresh_token IS NOT NULL
      AND g.barbershop_id IN (${Prisma.join(sedes)})
    ORDER BY b."name"`;
}

/**
 * r2 (decisión de Rafael): la cuenta de Mercado Pago de la cadena (una fila
 * por matriz) si la conectó ESTA cuenta y sigue conectada. Solo el dueño
 * conecta, así que esto pasa con un ex dueño al que le bajaron el rol.
 * Sin sql/barber_mercadopago.sql, [].
 */
async function mpConectadoPor(db: Db, userId: string, sedes: string[]): Promise<string[]> {
  if (sedes.length === 0) return [];
  const [hay] = await db.$queryRaw<Array<{ ok: boolean }>>`
    SELECT to_regclass('public.barber_mercadopago_accounts') IS NOT NULL AS "ok"`;
  if (!hay?.ok) return [];
  const filas = await db.$queryRaw<Array<{ rootId: string }>>`
    SELECT barbershop_id AS "rootId" FROM barber_mercadopago_accounts
    WHERE connected_by_id = ${userId} AND access_token IS NOT NULL
      AND barbershop_id IN (${Prisma.join(sedes)})`;
  return filas.map((f) => f.rootId);
}

/** Conteos reales para el diálogo. Exige team.manage (como Equipo). */
export async function impactoEliminarCuenta(ctx: BarberContext, memberId: string): Promise<ImpactoEliminarCuenta> {
  const u = await cuentaDeLaSesion(ctx, memberId);
  const sedes = await sedesDeLaCadena(u);
  const registros = await contarRegistros(prisma, u.id, sedes);
  const google = await googleConectadoPor(prisma, u.id, sedes);
  const mp = await mpConectadoPor(prisma, u.id, sedes);
  // «Cuenta de cobro» = hoy la barbería cobra en línea con ella (token legible y plataforma lista).
  const mercadoPago =
    mp.length > 0
      ? { cobro: (await estadoCuentaMp(mp[0])).connected, pedidosEnCurso: (await pedidosEnCurso(mp[0])).length }
      : null;
  let bloqueo = bloqueoFijo(u, { barberUserId: ctx.barberUserId, supabaseId: ctx.user?.supabaseId });
  if (!bloqueo && u.isActive && puedeAdministrarEquipo(u) && !(await hayOtroAdministrador(prisma, u.barbershopId, u.id))) {
    bloqueo = "LAST_ADMIN";
  }
  return {
    member: { id: u.id, name: nombreDe(u), email: u.email, role: u.role, isActive: u.isActive },
    barbero: u.barber ? { id: u.barber.id, name: u.barber.name } : null,
    registros,
    total: GRUPOS_REGISTRO.reduce((s, g) => s + registros[g], 0),
    sedesExtra: u._count.branchAccess,
    google: google.map((g) => g.name),
    mercadoPago,
    bloqueo,
  };
}

export interface ResultadoEliminarCuenta {
  memberId: string;
  name: string;
  /** Ficha de barbero que tenía ligada: se quedó. */
  barbero: { id: string; name: string } | null;
  /** Lo que registró (se quedó, como «Usuario eliminado»). */
  registros: Record<GrupoRegistro, number>;
  /** Accesos a otras sedes que se borraron. */
  sedesBorradas: number;
  /** Qué pasó con su usuario de Supabase Auth. */
  acceso: DestinoAcceso;
  /** r1 M1: Google Calendar de fichas que ESTA cuenta había conectado y se desconectaron. */
  google: number;
  /**
   * r2: su Mercado Pago (si lo conectó ella). «pendiente» = no se pudo tras 3
   * intentos; se reintenta solo al abrir Equipo. null = no tenía.
   */
  mercadoPago: ResultadoMp;
}

/** «Usuario eliminado» en el idioma de la barbería (es / en). */
function etiquetaEliminado(locale: string | null | undefined): string {
  return getBarberT(locale)("barber.admin.team.delete.deletedLabel");
}

/**
 * Elimina la cuenta. `confirmacion` es lo que escribieron en el diálogo: el
 * servidor la vuelve a revisar (esconder el botón no basta).
 */
export async function eliminarCuenta(
  ctx: BarberContext,
  memberId: string,
  confirmacion: unknown,
): Promise<ResultadoEliminarCuenta> {
  const u = await cuentaDeLaSesion(ctx, memberId);
  const fijo = bloqueoFijo(u, { barberUserId: ctx.barberUserId, supabaseId: ctx.user?.supabaseId });
  if (fijo) throw new BarberAdminError(MENSAJE_BLOQUEO[fijo], 409);
  if (!confirmaEliminar(confirmacion)) {
    throw new BarberAdminError(`Para eliminarla escribe «${PALABRA_ELIMINAR}».`, 400);
  }
  const sedes = await sedesDeLaCadena(u);
  const etiqueta = etiquetaEliminado(u.barbershop.locale);

  const hecho = await prisma.$transaction(
    async (tx) => {
      // Si una fila está ocupada, mejor fallar a los 5 s que formar en la cola a Caja.
      await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
      // Las cuentas ACTIVAS de su sede, bloqueadas en orden (sin abrazos
      // mortales): nada cambia de rol, de permisos ni de baja mientras se
      // decide si queda quien administre el equipo. Y la suya, aunque esté de baja.
      await tx.$queryRaw`
        SELECT "id" FROM "barber_users"
        WHERE "barbershopId" = ${u.barbershopId} AND ("isActive" = true OR "id" = ${u.id})
        ORDER BY "id" FOR UPDATE`;
      const vivas = await tx.$queryRaw<
        Array<{
          id: string;
          supabaseId: string;
          firstName: string;
          lastName: string;
          role: string;
          isActive: boolean;
          permissionsOverride: string[] | null;
        }>
      >`
        SELECT "id", "supabaseId", "firstName", "lastName", "role"::text AS "role", "isActive", "permissionsOverride"
        FROM "barber_users"
        WHERE "id" = ${u.id} AND "barbershopId" IN (${Prisma.join(sedes)})`;
      const viva = vivas[0];
      // Otro la eliminó primero (o la movieron fuera de la cadena).
      if (!viva || esCuentaEliminada(viva.supabaseId)) throw new BarberAdminError("Usuario no encontrado.", 404);
      // Releída ya bloqueada: un cambio de rol de hace un segundo cuenta.
      const fijoVivo = bloqueoFijo(viva, { barberUserId: ctx.barberUserId, supabaseId: ctx.user?.supabaseId });
      if (fijoVivo) throw new BarberAdminError(MENSAJE_BLOQUEO[fijoVivo], 409);
      // …y si mientras tanto lo subieron a Encargado, ya solo el dueño.
      if (!puedeEliminarRol(viva.role, ctx.role)) throw new BarberAdminError(MENSAJE_SOLO_DUENO_ENCARGADO, 403);
      if (viva.isActive && puedeAdministrarEquipo({ role: viva.role, permissionsOverride: viva.permissionsOverride ?? [] })) {
        if (!(await hayOtroAdministrador(tx, u.barbershopId, u.id))) {
          throw new BarberAdminError(MENSAJE_BLOQUEO.LAST_ADMIN, 409);
        }
      }
      // Siempre al menos un dueño activo en la cadena (esta cuenta no es dueña,
      // así que no lo quita; el freno se queda por si la regla de arriba cambia).
      const [duenos] = await tx.$queryRaw<Array<{ n: number }>>`
        SELECT COUNT(*)::int AS "n" FROM "barber_users"
        WHERE "barbershopId" IN (${Prisma.join(sedes)}) AND "role"::text = 'OWNER' AND "isActive" = true AND "id" <> ${u.id}`;
      if (Number(duenos?.n ?? 0) < 1) {
        throw new BarberAdminError("Tiene que quedar al menos un dueño activo en la barbería.", 409);
      }

      // Lo que registró, con la fila bloqueada: el conteo final para el log.
      const registros = await contarRegistros(tx, u.id, sedes);

      // Lo que es solo suyo: su acceso a otras sedes.
      const sedesBorradas = await tx.barberUserBranchAccess.deleteMany({ where: { userId: u.id } });

      // La lápida: sin login, sin correo, sin permisos, sin ficha, inactiva.
      // Desde la siguiente petición getBarberContext ya no la encuentra.
      // r1 m1: la marca guarda su id de Supabase Auth hasta que se borre (si el
      // proceso muere o Supabase falla después del commit, no se pierde).
      const lapida = datosLapida(viva, etiqueta, viva.supabaseId);
      const cambiadas = await tx.barberUser.updateMany({
        where: { id: u.id, supabaseId: viva.supabaseId },
        data: lapida,
      });
      if (cambiadas.count !== 1) throw new BarberAdminError("Usuario no encontrado.", 404);
      return { registros, sedesBorradas: sedesBorradas.count, supabaseId: viva.supabaseId, name: nombreDe(viva) };
    },
    { maxWait: 5000, timeout: 20000 },
  );

  // Fuera de la transacción y después del commit: su usuario de Supabase Auth…
  const acceso = await liberarYMarcar(u.id, hecho.supabaseId);
  // …y el Google Calendar que ESTA cuenta conectó para una ficha (r1 M1): la
  // ficha se queda, pero su Google personal ya no recibe citas de la barbería.
  const google = await desconectarSuGoogle(u.id, sedes);
  // …y su Mercado Pago (r2, decisión de Rafael), igual: después del commit, fuera del candado.
  const mercadoPago = await desconectarSuMercadoPago(u.id, sedes);

  // Bitácora: el vertical no tiene tabla de auditoría del panel. Queda en el
  // log del servidor (sin correos ni nombres: ids y conteos).
  console.info(
    "[barber/eliminar-cuenta]",
    JSON.stringify({
      barbershopId: u.barbershopId,
      memberId: u.id,
      rolEliminado: u.role,
      barberoQueSeQueda: u.barberId,
      porUsuario: ctx.barberUserId,
      rol: ctx.role,
      verComo: ctx.verComo?.adminEmail ?? null,
      registros: hecho.registros,
      sedesBorradas: hecho.sedesBorradas,
      acceso,
      google,
      mercadoPago,
      // r1 m1: solo si NO se pudo borrar, para que soporte lo encuentre (también queda en la marca de la lápida).
      authPendiente: acceso === "borrado" || acceso === "compartido" ? null : hecho.supabaseId,
      at: new Date().toISOString(),
    }),
  );

  return {
    memberId: u.id,
    name: hecho.name,
    barbero: u.barber ? { id: u.barber.id, name: u.barber.name } : null,
    registros: hecho.registros,
    sedesBorradas: hecho.sedesBorradas,
    acceso,
    google,
    mercadoPago,
  };
}

/** Hasta 3 intentos (250 ms, 500 ms entre ellos); lanza el último error. */
async function conReintentos<T>(fn: () => Promise<T>): Promise<T> {
  let ultimo: unknown = null;
  for (let intento = 0; intento < 3; intento++) {
    if (intento > 0) await new Promise((r) => setTimeout(r, 250 * intento));
    try {
      return await fn();
    } catch (e) {
      ultimo = e;
    }
  }
  throw ultimo;
}

/**
 * r1 M1: desconecta (como «Desconectar»: revoca en Google, tokens en NULL,
 * disconnected_at) cada Google Calendar de ficha que conectó ESTA cuenta.
 * Después del commit y fuera del candado. r2 m1: el UPDATE va condicionado a
 * que la conexión siga siendo la suya (connected_by_id y el refresh token
 * leído): si otra persona la rehízo en medio, no se toca. r2 m2: 3 intentos;
 * si aun así falla, la reintenta reintentarDesconexionesPendientes. Nunca lanza.
 */
async function desconectarSuGoogle(userId: string, sedes: string[]): Promise<number> {
  let n = 0;
  try {
    for (const g of await googleConectadoPor(prisma, userId, sedes)) {
      try {
        if (await conReintentos(() => desconectarGoogle(g.barberId, undefined, userId))) n++;
      } catch (e) {
        console.warn("[barber/eliminar-cuenta] no se pudo desconectar Google de una ficha:", (e as Error)?.message ?? e);
      }
    }
  } catch (e) {
    console.warn("[barber/eliminar-cuenta] no se pudo revisar su Google Calendar:", (e as Error)?.message ?? e);
  }
  return n;
}

/**
 * r2 (decisión de Rafael): su Mercado Pago, si lo conectó ella. Condicionado a
 * connected_by_id (si alguien reconectó con la suya, no se toca), 3 intentos.
 * Nunca lanza.
 */
/**
 * «desconectado» = tokens borrados; «retiro» (r3) = ya no cobra, pero guarda el
 * token SOLO para verificar pagos de pedidos en curso; «pendiente» = no se
 * pudo (se reintenta al abrir Equipo); null = no lo había conectado.
 */
export type ResultadoMp = "desconectado" | "retiro" | "pendiente" | null;

async function desconectarSuMercadoPago(userId: string, sedes: string[]): Promise<ResultadoMp> {
  try {
    if ((await mpConectadoPor(prisma, userId, sedes)).length === 0) return null;
  } catch (e) {
    console.warn("[barber/eliminar-cuenta] no se pudo revisar su Mercado Pago:", (e as Error)?.message ?? e);
    return "pendiente";
  }
  try {
    return (await conReintentos(() => desconectarSiLaConecto(userId, sedes))) ?? "desconectado";
  } catch (e) {
    console.warn("[barber/eliminar-cuenta] no se pudo desconectar su Mercado Pago:", (e as Error)?.message ?? e);
    return "pendiente";
  }
}

/** ¿Ya se sabe que las dos tablas existen? (no desaparecen: se recuerda por proceso) */
let tablasConexion: { google: boolean; mp: boolean } | null = null;

/**
 * r2 m2: REINTENTO de lo que una cuenta eliminada dejó conectado (su Google
 * Calendar de una ficha, su Mercado Pago): si Google o la base fallaron, o el
 * proceso murió después del commit. Busca conexiones vivas cuyo
 * connected_by_id es una LÁPIDA de esas sedes y las desconecta con la misma
 * condición. Se llama al abrir Equipo (en paralelo con la lista). Un viaje a
 * la base cuando no hay nada pendiente. Nunca lanza.
 */
export async function reintentarDesconexionesPendientes(sedes: string[]): Promise<number> {
  if (!Array.isArray(sedes) || sedes.length === 0) return 0;
  try {
    if (!tablasConexion?.google || !tablasConexion?.mp) {
      const [t] = await prisma.$queryRaw<Array<{ google: boolean; mp: boolean }>>`
        SELECT to_regclass('public.barber_google_calendar_accounts') IS NOT NULL AS "google",
               to_regclass('public.barber_mercadopago_accounts') IS NOT NULL AS "mp"`;
      tablasConexion = { google: t?.google === true, mp: t?.mp === true };
    }
    const partes: Prisma.Sql[] = [];
    const lapida = `${MARCA_CUENTA_ELIMINADA}%`;
    if (tablasConexion.google) {
      partes.push(Prisma.sql`
        SELECT 'g' AS "k", g.barber_id AS "id", g.connected_by_id AS "por"
        FROM barber_google_calendar_accounts g JOIN "barber_users" u ON u."id" = g.connected_by_id
        WHERE g.refresh_token IS NOT NULL AND u."barbershopId" IN (${Prisma.join(sedes)}) AND u."supabaseId" LIKE ${lapida}`);
    }
    if (tablasConexion.mp) {
      partes.push(Prisma.sql`
        SELECT 'm' AS "k", a.barbershop_id AS "id", a.connected_by_id AS "por"
        FROM barber_mercadopago_accounts a JOIN "barber_users" u ON u."id" = a.connected_by_id
        WHERE a.access_token IS NOT NULL AND u."barbershopId" IN (${Prisma.join(sedes)}) AND u."supabaseId" LIKE ${lapida}`);
    }
    if (partes.length === 0) return 0;
    const pendientes = await prisma.$queryRaw<Array<{ k: string; id: string; por: string }>>`${Prisma.join(partes, " UNION ALL ")} LIMIT 50`;
    if (!Array.isArray(pendientes)) return 0;
    let n = 0;
    for (const p of pendientes) {
      try {
        // Mercado Pago: un retiro que sigue esperando pagos no cuenta (r3); al terminar, se borra.
        const hecho = p.k === "g" ? await desconectarGoogle(p.id, undefined, p.por) : (await desconectarSiLaConecto(p.por, [p.id])) === "desconectado";
        if (hecho) n++;
      } catch (e) {
        console.warn("[barber/eliminar-cuenta] reintento de desconexión falló:", (e as Error)?.message ?? e);
      }
    }
    if (n > 0) console.info("[barber/eliminar-cuenta]", JSON.stringify({ reintentoDesconexiones: n, at: new Date().toISOString() }));
    return n;
  } catch (e) {
    console.warn("[barber/eliminar-cuenta] reintento de desconexiones falló:", (e as Error)?.message ?? e);
    return 0;
  }
}

/**
 * Libera su usuario de Supabase Auth y, si quedó resuelto (borrado o
 * compartido), quita el id de la marca de la lápida. Si falló, la marca lo
 * conserva (r1 m1).
 */
async function liberarYMarcar(memberId: string, authId: string): Promise<DestinoAcceso> {
  const acceso = await liberarAcceso(authId);
  if (acceso === "borrado" || acceso === "compartido") {
    try {
      await prisma.barberUser.updateMany({
        where: { id: memberId, supabaseId: marcaLapida(memberId, authId) },
        data: { supabaseId: marcaLapida(memberId) },
      });
    } catch (e) {
      console.warn("[barber/eliminar-cuenta] no se pudo limpiar la marca de la lápida:", (e as Error)?.message ?? e);
    }
  }
  return acceso;
}

/**
 * r1 m1: REINTENTO. Borra los usuarios de Supabase Auth que quedaron
 * pendientes en las lápidas de esas sedes (marca `…:auth:<id>`). Se llama
 * al dar de alta un correo que Supabase dice que «ya tiene cuenta»: si era de
 * una cuenta eliminada cuyo borrado falló, así queda libre. Devuelve cuántos
 * se resolvieron. Nunca lanza.
 */
export async function reintentarAuthPendientes(sedes: string[]): Promise<number> {
  if (sedes.length === 0) return 0;
  try {
    const lapidas = await prisma.barberUser.findMany({
      where: {
        barbershopId: { in: sedes },
        supabaseId: { startsWith: MARCA_CUENTA_ELIMINADA, contains: MARCA_AUTH_PENDIENTE },
      },
      select: { id: true, supabaseId: true },
      take: 50,
    });
    let n = 0;
    for (const l of lapidas) {
      const auth = authPendienteDe(l.supabaseId);
      if (!auth) continue;
      const r = await liberarYMarcar(l.id, auth);
      if (r === "borrado" || r === "compartido") n++;
    }
    return n;
  } catch (e) {
    console.warn("[barber/eliminar-cuenta] reintento de Auth pendiente falló:", (e as Error)?.message ?? e);
    return 0;
  }
}

/**
 * ¿Algún otro registro usa ese id de Supabase Auth? Se revisan TODAS las
 * tablas con columna "supabaseId" (dental, barberías, inmobiliarias,
 * instituto, laboratorios, proveedores, afiliados, portal de clientes…): la
 * lista sale del esquema, así que una tabla nueva también cuenta.
 */
export async function authIdEnUso(db: Db, supabaseId: string): Promise<boolean> {
  const tablas = await db.$queryRaw<Array<{ table_name: string }>>`
    SELECT DISTINCT table_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND column_name = 'supabaseId'
    ORDER BY table_name`;
  const seguras = tablas.map((t) => t.table_name).filter(identificadorSeguro);
  if (seguras.length === 0) return false;
  const existe = Prisma.join(
    seguras.map((t) => Prisma.sql`EXISTS (SELECT 1 FROM ${Prisma.raw(`"${t}"`)} WHERE "supabaseId" = ${supabaseId})`),
    " OR ",
  );
  const [fila] = await db.$queryRaw<Array<{ usado: boolean }>>`SELECT (${existe}) AS "usado"`;
  return fila?.usado === true;
}

/**
 * Su usuario de Supabase Auth: se borra (y con él TODAS sus sesiones y el
 * correo queda libre) solo si nadie más lo usa. Nunca lanza: la cuenta del
 * panel ya está eliminada pase lo que pase aquí.
 */
async function liberarAcceso(supabaseId: string): Promise<DestinoAcceso> {
  if (!supabaseId || supabaseId.startsWith(MARCA_CUENTA_ELIMINADA)) return "fallo";
  try {
    if (await authIdEnUso(prisma, supabaseId)) return "compartido";
  } catch (e) {
    // Si no se puede saber, no se borra (lo seguro es no tocar otra cuenta).
    console.warn("[barber/eliminar-cuenta] no se pudo revisar si el acceso es compartido:", (e as Error)?.message ?? e);
    return "fallo";
  }
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return "sin-supabase";
  try {
    const sb = createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    // Hasta 3 intentos (Supabase a veces contesta 5xx un momento).
    let ultimo: unknown = null;
    for (let intento = 0; intento < 3; intento++) {
      if (intento > 0) await new Promise((r) => setTimeout(r, 250 * intento));
      const { error } = await sb.auth.admin.deleteUser(supabaseId);
      if (!error) return "borrado";
      // Ya no existe (p. ej. soporte lo borró a mano): el correo ya está libre.
      const st = (error as { status?: number }).status;
      if (st === 404 || /not.?found/i.test(String((error as { message?: string }).message ?? ""))) return "borrado";
      ultimo = error;
    }
    throw ultimo;
  } catch (e) {
    console.warn("[barber/eliminar-cuenta] no se pudo borrar el usuario de Supabase Auth:", (e as Error)?.message ?? e);
    return "fallo";
  }
}
