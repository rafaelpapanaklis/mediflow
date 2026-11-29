// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — ELIMINAR UN BARBERO (ws6-t1, 27-nov-2026).
//
// Antes solo existía apagar «Puede recibir citas» (isActive:false). Esto borra
// la FICHA para siempre, con la regla de Rafael:
//   · lo que es SOLO del barbero se borra: horario, días libres, foto, precios
//     y duraciones propias, checador y Google;
//   · lo que es de la barbería o del cliente NO se borra: citas, clientes,
//     ventas, caja, walk-ins y lista de espera quedan «sin barbero»;
//   · M1 (Rafael, 27-nov: «Guardarlas sin barbero»): sus comisiones y sueldos
//     pagados TAMPOCO se borran; quedan sin barbero, con su dinero, marcados
//     con su foto (barberos-eliminados.ts). Sin sql/barber_eliminar_barbero.sql
//     no se puede hacer eso: a un barbero con dinero, sueldo o renta se le
//     niega el borrado (409) en vez de cambiar los números de meses pasados;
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
import { carpetaFotoBarbero } from "@/lib/barber/barber-photo";
import { BUCKETS } from "@/lib/storage-paths";
import { canMarkCommissionsPaid } from "@/lib/barber/permissions";
import { ejecutarRetiroDeGoogle, prepararRetiroDeGoogle } from "@/lib/barber/google-calendar";
import { eliminadosListo } from "@/lib/barber/barberos-eliminados";
import { loadSalaries, salaryReady } from "@/lib/barber/sueldo";
import { activeSalary, type BarberSalary } from "@/lib/barber/sueldo-core";
import {
  columnaSede,
  confirmaEliminar,
  identificadorSeguro,
  PALABRA_ELIMINAR,
  pideSqlEliminar,
  PLAN_ELIMINAR_BARBERO,
  tocaDinero,
  type ImpactoEliminarBarbero,
  type PasoEliminar,
} from "@/lib/barber/eliminar-barbero-core";

type Lector = Pick<typeof prisma, "$queryRaw">;

interface Dinero {
  comisiones: number;
  /** Σ amount de sus comisiones sin pagar. */
  comisionPendiente: number;
  sueldos: number;
  pagosCaja: number;
}

/**
 * Su dinero registrado: comisiones (y cuánto está sin pagar), sueldos pagados
 * (0 sin sql/barber_sueldo.sql) y movimientos de caja ligados a él (0 sin
 * sql/barber_caja_completa.sql).
 */
async function contarDinero(db: Lector, barberId: string, sedes: string[]): Promise<Dinero> {
  const [c] = await db.$queryRaw<Array<{ n: number; pendiente: Prisma.Decimal | string | number | null }>>`
    SELECT COUNT(*)::int AS "n", COALESCE(SUM("amount") FILTER (WHERE "paidAt" IS NULL), 0) AS "pendiente"
    FROM "barber_commission_entries"
    WHERE "barberId" = ${barberId} AND "barbershopId" IN (${Prisma.join(sedes)})`;
  const [hay] = await db.$queryRaw<Array<{ sueldos: boolean; caja: boolean }>>`
    SELECT to_regclass('public.barber_salary_payments') IS NOT NULL AS "sueldos",
           to_regclass('public.barber_cash_movements') IS NOT NULL AS "caja"`;
  let sueldos = 0;
  if (hay?.sueldos) {
    const [s] = await db.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS "n" FROM "barber_salary_payments"
      WHERE "barberId" = ${barberId} AND "barbershopId" IN (${Prisma.join(sedes)})`;
    sueldos = Number(s?.n ?? 0);
  }
  let pagosCaja = 0;
  if (hay?.caja) {
    const [m] = await db.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS "n" FROM "barber_cash_movements"
      WHERE "barberId" = ${barberId} AND "barbershopId" IN (${Prisma.join(sedes)})`;
    pagosCaja = Number(m?.n ?? 0);
  }
  return {
    comisiones: Number(c?.n ?? 0),
    comisionPendiente: new Prisma.Decimal(c?.pendiente ?? 0).toDecimalPlaces(2).toNumber(),
    sueldos,
    pagosCaja,
  };
}

/** Su sueldo guardado (null sin sueldo o sin sql/barber_sueldo.sql). */
async function sueldoDe(db: Parameters<typeof loadSalaries>[0], barberId: string): Promise<BarberSalary | null> {
  if (!(await salaryReady(db))) return null;
  return (await loadSalaries(db, [barberId])).get(barberId) ?? null;
}

/**
 * ¿Cobra por sueldo o renta de silla (y está activo)? Entonces su costo de los
 * meses en que trabajó vive en SU fila: sin la foto (SQL de M1) desaparecería
 * de la ganancia al eliminarlo. Misma regla que costoBarberos (caja-dinero.ts).
 */
function tieneCostoFijo(b: BarberoEncontrado, salary: BarberSalary | null): boolean {
  if (!b.isActive) return false;
  if (b.commissionType === "CHAIR_RENT" && b.chairRent !== null && new Prisma.Decimal(b.chairRent).gt(0)) return true;
  return activeSalary(b.commissionType, salary) !== null;
}

/** M1: sin el SQL, a un barbero con dinero no se le elimina (los números cambiarían). */
function exigirSqlSiHaceFalta(listo: boolean, n: Dinero & { costoFijo: boolean }): void {
  if (!listo && pideSqlEliminar(n)) {
    console.warn("[barber/eliminar-barbero] falta pegar sql/barber_eliminar_barbero.sql: se niega el borrado de un barbero con dinero");
    throw new BarberAdminError(
      // Lo lee el DUEÑO (r2 m8): nada de nombres de archivo; el log sí lo dice.
      "Tiene comisiones, sueldo, renta de silla o pagos registrados, y para eliminarlo sin cambiar los números de los meses pasados falta una actualización del sistema. Pídesela a soporte de DaleControl. Mientras tanto, apaga «Puede recibir citas».",
      409,
    );
  }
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
  nickname: string | null;
  isActive: boolean;
  commissionType: "COMMISSION" | "CHAIR_RENT" | "SALARY";
  commissionPct: Prisma.Decimal | null;
  chairRent: Prisma.Decimal | null;
  createdAt: Date;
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
      nickname: true,
      isActive: true,
      commissionType: true,
      commissionPct: true,
      chairRent: true,
      createdAt: true,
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

/**
 * Qué cuenta como «cita próxima» al eliminar un barbero: solo lo que todavía
 * va a pasar (pendiente, confirmada o en la silla). Una visita COMPLETADA o
 * «no llegó» cuya hora agendada aún no llega (el cliente vino antes) ya
 * ocurrió: no queda «sin barbero» (revisión 28-nov, t1-m4). Canceladas,
 * tampoco.
 */
export const ESTADOS_CITA_PROXIMA = ["PENDING", "CONFIRMED", "IN_PROGRESS"] as const;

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
      where: { ...enCadena, startAt: { gte: ahora }, status: { in: [...ESTADOS_CITA_PROXIMA] } },
    }),
    prisma.barberAppointment.count({ where: { ...enCadena, startAt: { lt: ahora } } }),
    prisma.barberSale.count({ where: enCadena }),
    contarDinero(prisma, b.id, sedes),
  ]);
  const [clientes, accesos, salary, sqlListo] = await Promise.all([
    contarClientesConEsteBarbero(sedes, b.id),
    prisma.barberUser.findMany({
      where: enCadena,
      select: { id: true, email: true, firstName: true, lastName: true },
      orderBy: { createdAt: "asc" },
    }),
    sueldoDe(prisma, b.id),
    eliminadosListo(prisma, { fresco: true }),
  ]);
  const costoFijo = tieneCostoFijo(b, salary);
  return {
    barber: { id: b.id, name: b.name, isActive: b.isActive },
    citasProximas,
    citasPasadas,
    clientes,
    ventas,
    comisiones: dinero.comisiones,
    comisionPendiente: dinero.comisionPendiente,
    sueldos: dinero.sueldos,
    pagosCaja: dinero.pagosCaja,
    costoFijo,
    sqlListo,
    necesitaSql: !sqlListo && pideSqlEliminar({ ...dinero, costoFijo }),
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
  /** M1: con el SQL pegado, el dinero desenlazado queda marcado con su foto. */
  marcar: boolean,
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
    const marca = marcar && paso.marca ? Prisma.sql`, "deletedBarberId" = ${barberId}` : Prisma.empty;
    return tx.$executeRaw`UPDATE ${t} SET ${c} = NULL${marca}${extra} WHERE ${c} = ${barberId} AND ${s} IN (${Prisma.join(sedes)})`;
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
  // r1 m6: con comisiones o sueldos, también el permiso de comisiones. M1: y
  // sin el SQL, nada de borrar a quien tiene dinero. Se revisa ANTES de hablar
  // con Google (eso no se deshace) y otra vez dentro, con la fila bloqueada.
  const salary = await sueldoDe(prisma, b.id);
  const costoFijo = tieneCostoFijo(b, salary);
  // r3 n2: sin el «no» guardado de 60 s; decidir si se puede eliminar pregunta siempre al esquema.
  const sqlListo = await eliminadosListo(prisma, { fresco: true });
  {
    const dinero = await contarDinero(prisma, b.id, sedes);
    exigirPermisoDeDinero(ctx, dinero);
    exigirSqlSiHaceFalta(sqlListo, { ...dinero, costoFijo });
  }

  // r1 m4 + r2 m5: su conexión con Google y sus citas FUTURAS se LEEN aquí (la
  // transacción borra esas filas), pero a Google se le habla solo DESPUÉS del
  // commit: si el borrado falla, el barbero se queda con su Google intacto.
  const google = await prepararRetiroDeGoogle(b.id);

  const resultado = await prisma.$transaction(
    async (tx) => {
      // La fila del barbero, bloqueada: nada nuevo se le liga mientras se borra.
      // r2 m6: y su esquema de cobro se RELEE ya bloqueado: un PATCH de la ficha
      // entre la primera lectura y el candado no deja una foto vieja.
      const bloqueada = await tx.$queryRaw<
        Array<{
          id: string;
          name: string;
          nickname: string | null;
          isActive: boolean;
          commissionType: BarberoEncontrado["commissionType"];
          commissionPct: Prisma.Decimal | null;
          chairRent: Prisma.Decimal | null;
        }>
      >`
        SELECT "id", "name", "nickname", "isActive", "commissionType"::text AS "commissionType",
               "commissionPct", "chairRent"
        FROM "barber_barbers"
        WHERE "id" = ${b.id} AND "barbershopId" IN (${Prisma.join(sedes)})
        FOR UPDATE`;
      if (bloqueada.length === 0) throw new BarberAdminError("Barbero no encontrado.", 404);
      // (El alta, createdAt, no la cambia nadie: se queda la de Prisma, que ya viene en UTC.)
      const vivo: BarberoEncontrado = { ...b, ...bloqueada[0] };
      const salarioVivo = await sueldoDe(tx, b.id);
      const costoFijoVivo = tieneCostoFijo(vivo, salarioVivo);
      // Con la fila bloqueada ya no le llega dinero nuevo: el conteo es el final.
      const dinero = await contarDinero(tx, b.id, sedes);
      exigirPermisoDeDinero(ctx, dinero);
      exigirSqlSiHaceFalta(sqlListo, { ...dinero, costoFijo: costoFijoVivo });

      // M1: la FOTO de sus datos de cobro, ANTES de desenlazar (las marcas la
      // apuntan). Con ella su sueldo / renta de los meses en que trabajó sigue
      // contando, y su comisión pendiente tiene a quién pagarse.
      if (sqlListo) {
        await tx.$executeRaw`
          INSERT INTO "barber_deleted_barbers"
            ("id", "barbershopId", "name", "nickname", "commissionType", "commissionPct", "chairRent",
             "salaryAmount", "salaryPeriod", "isActive", "hiredAt", "deletedAt", "deletedByUserId")
          VALUES (${vivo.id}, ${vivo.barbershopId}, ${vivo.name}, ${vivo.nickname}, ${vivo.commissionType},
                  ${vivo.commissionPct === null ? null : new Prisma.Decimal(vivo.commissionPct).toFixed(2)}::numeric,
                  ${vivo.chairRent === null ? null : new Prisma.Decimal(vivo.chairRent).toFixed(2)}::numeric,
                  ${salarioVivo ? new Prisma.Decimal(salarioVivo.amount).toFixed(2) : null}::numeric, ${salarioVivo ? salarioVivo.period : null},
                  ${vivo.isActive}, ${vivo.createdAt}, now(), ${ctx.barberUserId ?? null})`;
      }

      const { existe, conUpdatedAt } = await columnasPresentes(tx);
      const filas: Record<string, number> = {};
      const saltadas: string[] = [];
      for (const paso of PLAN_ELIMINAR_BARBERO) {
        const faltaJson = paso.json && !existe.has(`${paso.tabla}.${paso.json.columna}`);
        if (!existe.has(`${paso.tabla}.${paso.columna}`) || !existe.has(`${paso.tabla}.${columnaSede(paso)}`) || faltaJson) {
          saltadas.push(paso.tabla);
          continue;
        }
        // La marca solo si la columna existe en esa tabla (sueldos sin su SQL: ni la tabla).
        const marcar = sqlListo && existe.has(`${paso.tabla}.deletedBarberId`);
        filas[paso.tabla] = await correrPaso(tx, paso, b.id, sedes, conUpdatedAt.has(paso.tabla), marcar);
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

  // Fuera de la transacción y sin poder tumbarla: Google (r2 m5) y la foto del bucket.
  const googleQuitados = await ejecutarRetiroDeGoogle(google);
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
