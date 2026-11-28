// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — ELIMINAR UN BARBERO (ws6-t1, 27-nov-2026).
//
// Antes solo existía apagar «Puede recibir citas» (isActive:false). Esto borra
// la FICHA para siempre, con la regla de Rafael:
//   · lo que es SOLO del barbero se borra: horario, días libres, foto, precios
//     y duraciones propias, comisiones, sueldos pagados, checador y Google;
//   · lo que es de la barbería o del cliente NO se borra: citas, clientes,
//     ventas, caja, walk-ins y lista de espera quedan «sin barbero»;
//   · su cuenta del panel (BarberUser) se desenlaza, no se borra.
//
// El plan (qué tabla, qué columna, borrar o desenlazar) es uno solo y vive en
// eliminar-barbero-core.ts. Todo corre en UNA transacción que empieza tomando
// la fila del barbero FOR UPDATE: una cita o una comisión que se intente
// escribir a la vez espera y luego falla por la llave (el barbero ya no
// existe), en vez de colarse a medias.
//
// Tenant: el barbero se busca en las sedes que la SESIÓN alcanza
// (getAccessibleBranchIds); si no está ahí, 404 — aunque exista en otra
// barbería. Cada UPDATE/DELETE va además acotado a las sedes de SU cadena.
//
// Sin "server-only" a propósito (como agenda-comun.ts): las pruebas de tsx lo
// cargan sin el bundler de Next.
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { assertBarberPermission, getAccessibleBranchIds, type BarberContext } from "@/lib/barber-auth";
import { BarberAdminError } from "@/lib/barber/branches";
import { BARBER_NON_BLOCKING_STATUSES } from "@/lib/barber/agenda";
import { carpetaFotoBarbero } from "@/lib/barber/barber-photo";
import { BUCKETS } from "@/lib/storage-paths";
import { canMarkCommissionsPaid } from "@/lib/barber/permissions";
import { retirarBarberoDeGoogle } from "@/lib/barber/google-calendar";
import {
  columnaSede,
  confirmaEliminar,
  identificadorSeguro,
  PALABRA_ELIMINAR,
  PLAN_ELIMINAR_BARBERO,
  tocaDinero,
  type ImpactoEliminarBarbero,
  type PasoEliminar,
} from "@/lib/barber/eliminar-barbero-core";

type Lector = Pick<typeof prisma, "$queryRaw">;

/** Comisiones y sueldos pagados registrados del barbero (sueldos = 0 sin su SQL). */
async function contarDinero(db: Lector, barberId: string, sedes: string[]): Promise<{ comisiones: number; sueldos: number }> {
  const [c] = await db.$queryRaw<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS "n" FROM "barber_commission_entries"
    WHERE "barberId" = ${barberId} AND "barbershopId" IN (${Prisma.join(sedes)})`;
  const [hay] = await db.$queryRaw<Array<{ ok: boolean }>>`
    SELECT to_regclass('public.barber_salary_payments') IS NOT NULL AS "ok"`;
  let sueldos = 0;
  if (hay?.ok) {
    const [s] = await db.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS "n" FROM "barber_salary_payments"
      WHERE "barberId" = ${barberId} AND "barbershopId" IN (${Prisma.join(sedes)})`;
    sueldos = Number(s?.n ?? 0);
  }
  return { comisiones: Number(c?.n ?? 0), sueldos };
}

const permUser = (ctx: BarberContext) => ({ role: ctx.role, permissionsOverride: ctx.user.permissionsOverride });

/** r1 m6: con dinero registrado, borrar también exige poder marcar comisiones pagadas. */
function exigirPermisoDeDinero(ctx: BarberContext, n: { comisiones: number; sueldos: number }): void {
  if (tocaDinero(n) && !canMarkCommissionsPaid(permUser(ctx))) {
    throw new BarberAdminError(
      "Tiene comisiones o sueldos registrados: para eliminarlo también necesitas el permiso «Administrar comisiones».",
      403,
    );
  }
}

interface BarberoEncontrado {
  id: string;
  name: string;
  isActive: boolean;
  barbershopId: string;
  photoUrl: string | null;
  barbershop: { slug: string; parentId: string | null };
}

/** El barbero, SOLO si es de una sede que la sesión alcanza; si no, 404. */
async function barberoDeLaSesion(ctx: BarberContext, barberId: string): Promise<BarberoEncontrado> {
  assertBarberPermission(ctx, "barbers.manage");
  if (typeof barberId !== "string" || !barberId) throw new BarberAdminError("Barbero no encontrado.", 404);
  const ids = await getAccessibleBranchIds(ctx);
  if (ids.length === 0) throw new BarberAdminError("Barbero no encontrado.", 404);
  const b = await prisma.barber.findFirst({
    where: { id: barberId, barbershopId: { in: ids } },
    select: {
      id: true,
      name: true,
      isActive: true,
      barbershopId: true,
      photoUrl: true,
      barbershop: { select: { slug: true, parentId: true } },
    },
  });
  if (!b) throw new BarberAdminError("Barbero no encontrado.", 404);
  return b as BarberoEncontrado;
}

/** Todas las sedes de la cadena del barbero (matriz + sucursales). */
async function sedesDeLaCadena(b: BarberoEncontrado): Promise<string[]> {
  const raiz = b.barbershop.parentId ?? b.barbershopId;
  const sedes = await prisma.barbershop.findMany({
    where: { OR: [{ id: raiz }, { parentId: raiz }] },
    select: { id: true },
  });
  const ids = sedes.map((s) => s.id);
  return ids.includes(b.barbershopId) ? ids : [...ids, b.barbershopId];
}

/** Conteos reales para el diálogo. Exige barbers.manage (como editar). */
export async function impactoEliminarBarbero(
  ctx: BarberContext,
  barberId: string,
): Promise<ImpactoEliminarBarbero> {
  const b = await barberoDeLaSesion(ctx, barberId);
  const sedes = await sedesDeLaCadena(b);
  const ahora = new Date();
  const enCadena = { barberId: b.id, barbershopId: { in: sedes } };
  // Dos tandas (< 7 consultas por Promise.all, regla del pooler).
  const [citasProximas, citasPasadas, ventas, dinero] = await Promise.all([
    prisma.barberAppointment.count({
      where: { ...enCadena, startAt: { gte: ahora }, status: { notIn: BARBER_NON_BLOCKING_STATUSES } },
    }),
    prisma.barberAppointment.count({ where: { ...enCadena, startAt: { lt: ahora } } }),
    prisma.barberSale.count({ where: enCadena }),
    contarDinero(prisma, b.id, sedes),
  ]);
  const [clientes, accesos] = await Promise.all([
    contarClientesConEsteBarbero(sedes, b.id),
    prisma.barberUser.findMany({
      where: enCadena,
      select: { id: true, email: true, firstName: true, lastName: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  return {
    barber: { id: b.id, name: b.name, isActive: b.isActive },
    citasProximas,
    citasPasadas,
    clientes,
    ventas,
    comisiones: dinero.comisiones,
    sueldos: dinero.sueldos,
    requierePermisoComisiones: tocaDinero(dinero),
    puedeComisiones: canMarkCommissionsPaid(permUser(ctx)),
    accesos: accesos.map((u) => ({
      id: u.id,
      email: u.email,
      name: [u.firstName, u.lastName].filter(Boolean).join(" ").trim(),
    })),
  };
}

/** Clientes con este barbero como «Su barbero» (preferences.favoriteBarberId). */
async function contarClientesConEsteBarbero(sedes: string[], barberId: string): Promise<number> {
  const filas = await prisma.$queryRaw<Array<{ n: bigint | number }>>`
    SELECT COUNT(*)::int AS "n" FROM "barber_clients"
    WHERE "barbershopId" IN (${Prisma.join(sedes)})
      AND "preferences" IS NOT NULL
      AND "preferences"->>'favoriteBarberId' = ${barberId}`;
  return Number(filas[0]?.n ?? 0);
}

export interface ResultadoEliminarBarbero {
  barberId: string;
  name: string;
  /** Filas tocadas por tabla (lo que se borró o desenlazó). */
  filas: Record<string, number>;
  /** Clientes a los que se les quitó «Su barbero». */
  clientes: number;
  /** Tablas de SQL a mano que esta base todavía no tiene (se saltaron). */
  saltadas: string[];
  slug: string;
}

type Tx = Prisma.TransactionClient;

/** Qué tablas/columnas del plan existen en ESTA base (y si llevan updatedAt). */
async function columnasPresentes(tx: Tx): Promise<{ existe: Set<string>; conUpdatedAt: Set<string> }> {
  const tablas = Array.from(new Set(PLAN_ELIMINAR_BARBERO.map((p) => p.tabla)));
  const filas = await tx.$queryRaw<Array<{ table_name: string; column_name: string }>>`
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name IN (${Prisma.join(tablas)})`;
  const existe = new Set<string>();
  const conUpdatedAt = new Set<string>();
  for (const f of filas) {
    existe.add(`${f.table_name}.${f.column_name}`);
    if (f.column_name === "updatedAt") conUpdatedAt.add(f.table_name);
  }
  return { existe, conUpdatedAt };
}

async function correrPaso(
  tx: Tx,
  paso: PasoEliminar,
  barberId: string,
  sedes: string[],
  conUpdatedAt: boolean,
): Promise<number> {
  const sede = columnaSede(paso);
  for (const id of [paso.tabla, paso.columna, sede]) {
    if (!identificadorSeguro(id)) throw new Error(`identificador no válido: ${id}`);
  }
  const t = Prisma.raw(`"${paso.tabla}"`);
  const c = Prisma.raw(`"${paso.columna}"`);
  const s = Prisma.raw(`"${sede}"`);
  if (paso.accion === "desenlazar") {
    const extra = conUpdatedAt ? Prisma.sql`, "updatedAt" = now()` : Prisma.empty;
    if (paso.json) {
      // El id también vive dentro del JSON (r1 m5): fuera de los dos lados.
      for (const id of [paso.json.columna, paso.json.clave]) {
        if (!identificadorSeguro(id)) throw new Error(`identificador no válido: ${id}`);
      }
      const j = Prisma.raw(`"${paso.json.columna}"`);
      const ruta = Prisma.raw(`'{${paso.json.clave}}'`);
      const clave = paso.json.clave;
      return tx.$executeRaw`
        UPDATE ${t}
        SET ${c} = CASE WHEN ${c} = ${barberId} THEN NULL ELSE ${c} END,
            ${j} = CASE WHEN jsonb_typeof(${j}) = 'object' AND ${j}->>${clave} = ${barberId}
                        THEN jsonb_set(${j}, ${ruta}, 'null'::jsonb) ELSE ${j} END${extra}
        WHERE (${c} = ${barberId} OR (jsonb_typeof(${j}) = 'object' AND ${j}->>${clave} = ${barberId}))
          AND ${s} IN (${Prisma.join(sedes)})`;
    }
    return tx.$executeRaw`UPDATE ${t} SET ${c} = NULL${extra} WHERE ${c} = ${barberId} AND ${s} IN (${Prisma.join(sedes)})`;
  }
  return tx.$executeRaw`DELETE FROM ${t} WHERE ${c} = ${barberId} AND ${s} IN (${Prisma.join(sedes)})`;
}

/**
 * Borra la ficha. `confirmacion` es lo que escribieron en el diálogo: el
 * servidor la vuelve a revisar (esconder el botón no basta).
 */
export async function eliminarBarbero(
  ctx: BarberContext,
  barberId: string,
  confirmacion: unknown,
): Promise<ResultadoEliminarBarbero> {
  const b = await barberoDeLaSesion(ctx, barberId);
  if (!confirmaEliminar(confirmacion)) {
    throw new BarberAdminError(`Para eliminarlo escribe «${PALABRA_ELIMINAR}».`, 400);
  }
  const sedes = await sedesDeLaCadena(b);
  // r1 m6: con comisiones o sueldos, también el permiso de comisiones. Se
  // revisa ANTES de hablar con Google (eso no se deshace) y otra vez dentro.
  exigirPermisoDeDinero(ctx, await contarDinero(prisma, b.id, sedes));

  // r1 m4: sus citas FUTURAS fuera de su Google Calendar y el acceso revocado.
  // Antes de la transacción (después ya no quedan tokens). Nunca lanza.
  const googleQuitados = await retirarBarberoDeGoogle(b.id);

  const resultado = await prisma.$transaction(
    async (tx) => {
      // La fila del barbero, bloqueada: nada nuevo se le liga mientras se borra.
      const bloqueada = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "barber_barbers"
        WHERE "id" = ${b.id} AND "barbershopId" IN (${Prisma.join(sedes)})
        FOR UPDATE`;
      if (bloqueada.length === 0) throw new BarberAdminError("Barbero no encontrado.", 404);
      // Con la fila bloqueada ya no le llega dinero nuevo: el conteo es el final.
      exigirPermisoDeDinero(ctx, await contarDinero(tx, b.id, sedes));

      const { existe, conUpdatedAt } = await columnasPresentes(tx);
      const filas: Record<string, number> = {};
      const saltadas: string[] = [];
      for (const paso of PLAN_ELIMINAR_BARBERO) {
        const faltaJson = paso.json && !existe.has(`${paso.tabla}.${paso.json.columna}`);
        if (!existe.has(`${paso.tabla}.${paso.columna}`) || !existe.has(`${paso.tabla}.${columnaSede(paso)}`) || faltaJson) {
          saltadas.push(paso.tabla);
          continue;
        }
        filas[paso.tabla] = await correrPaso(tx, paso, b.id, sedes, conUpdatedAt.has(paso.tabla));
      }

      // «Su barbero» en la ficha del cliente: se quita la llave, el cliente se queda.
      const clientes = await tx.$executeRaw`
        UPDATE "barber_clients"
        SET "preferences" = "preferences" - 'favoriteBarberId', "updatedAt" = now()
        WHERE "barbershopId" IN (${Prisma.join(sedes)})
          AND "preferences" IS NOT NULL
          AND jsonb_typeof("preferences") = 'object'
          AND "preferences"->>'favoriteBarberId' = ${b.id}`;

      const borrado = await tx.$executeRaw`
        DELETE FROM "barber_barbers" WHERE "id" = ${b.id} AND "barbershopId" IN (${Prisma.join(sedes)})`;
      if (borrado !== 1) throw new BarberAdminError("Barbero no encontrado.", 404);
      filas["barber_barbers"] = borrado;
      return { filas, saltadas, clientes };
    },
    { maxWait: 5000, timeout: 20000 },
  );

  // Fuera de la transacción y sin poder tumbarla: la foto del bucket.
  await borrarFotos(b.barbershopId, b.id);

  // Bitácora: el vertical no tiene tabla de auditoría para el panel (la de
  // barber_admin_actions es de DaleControl). Queda en el log del servidor.
  console.info(
    "[barber/eliminar-barbero]",
    JSON.stringify({
      barbershopId: b.barbershopId,
      barberId: b.id,
      porUsuario: ctx.barberUserId,
      rol: ctx.role,
      // «Ver como barbería» ya no llega aquí (403 en la ruta); si algún día
      // llegara, que se sepa que fue un admin de DaleControl (r1 m2).
      verComo: ctx.verComo?.adminEmail ?? null,
      filas: resultado.filas,
      clientes: resultado.clientes,
      saltadas: resultado.saltadas,
      googleQuitados,
      at: new Date().toISOString(),
    }),
  );

  return {
    barberId: b.id,
    name: b.name,
    filas: resultado.filas,
    clientes: resultado.clientes,
    saltadas: resultado.saltadas,
    slug: b.barbershop.slug,
  };
}

/**
 * Borra TODO lo que haya en la carpeta del barbero en el bucket público
 * (la foto de ahora y cualquier resto). Nunca sale de esa carpeta. Si
 * Supabase falla, la ficha ya está borrada: solo se avisa en el log.
 */
async function borrarFotos(barbershopId: string, barberId: string): Promise<void> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return;
  try {
    const carpeta = carpetaFotoBarbero(barbershopId, barberId);
    const sb = createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const bucket = sb.storage.from(BUCKETS.CLINIC_PUBLIC);
    const { data, error } = await bucket.list(carpeta, { limit: 1000 });
    if (error) throw error;
    const objetos = (data ?? [])
      .map((o: { name?: string }) => o?.name)
      .filter((n): n is string => typeof n === "string" && n.length > 0 && !n.includes("/") && n !== "..")
      .map((n) => `${carpeta}/${n}`);
    if (objetos.length > 0) await bucket.remove(objetos);
  } catch (e) {
    console.warn("[barber/eliminar-barbero] no se pudo borrar la foto del bucket:", (e as Error)?.message ?? e);
  }
}
