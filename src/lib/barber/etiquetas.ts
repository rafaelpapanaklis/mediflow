// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — ETIQUETAS DE CLIENTE, con base (ws6-t5 · idea 18).
//
// Las tablas "barber_client_tags" y "barber_client_tag_links" nacen en
// sql/barber_etiquetas.sql, que Rafael pega a mano. El cliente de Prisma NO
// las conoce: todo va en SQL crudo y, sin el SQL, tagsReady() = false y
// Clientes / Campañas se ven como hoy.
//
// Aislamiento: TODA lectura y escritura lleva el barbershopId de la SESIÓN
// (ctx.barbershopId). Los ids de etiqueta y de cliente que manda el
// navegador se comprueban contra esa sede antes de usarse.
//
// Permisos (sin claves nuevas, decisión de ws6-t5): ver etiquetas va con
// «Ver clientes» (clients.view); crear, cambiar, borrar y poner/quitar a un
// cliente, con «Crear y editar clientes» (clients.edit). El rol Barbero solo
// ve las de SUS clientes (el recorte de clients.ts).
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { BarberContext } from "@/lib/barber-auth";
import { BarberForbiddenError, hasBarberPermission, type BarberPermissionKey } from "@/lib/barber/permissions";

function assertBarberPermission(ctx: BarberContext, key: BarberPermissionKey): void {
  if (!hasBarberPermission({ role: ctx.role, permissionsOverride: ctx.user.permissionsOverride }, key)) throw new BarberForbiddenError(key);
}
import {
  cleanTagIds,
  cleanTagName,
  isTagColor,
  nextTagColor,
  sameTagName,
  TAG_MAX_PER_SHOP,
  type ClientTag,
  type ClientTagWithCount,
} from "@/lib/barber/etiquetas-core";

export class TagError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "TagError";
    this.status = status;
  }
}

type Db = {
  $queryRaw: <T = unknown>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<T>;
  $executeRaw: (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<number>;
};

let seen = false;

/** ¿Ya se pegó sql/barber_etiquetas.sql? Nunca lanza. */
export async function tagsReady(db: Db = prisma): Promise<boolean> {
  if (seen) return true;
  try {
    const rows = await db.$queryRaw<Array<{ n: number }>>`
      SELECT ((to_regclass('public.barber_client_tags') IS NOT NULL)::int
            + (to_regclass('public.barber_client_tag_links') IS NOT NULL)::int) AS "n"
    `;
    const ok = Number(rows[0]?.n ?? 0) === 2;
    if (ok) seen = true;
    return ok;
  } catch {
    return false;
  }
}

/** Solo para las pruebas. */
export function resetTagsReadyCache(): void {
  seen = false;
}

// ── Catálogo ────────────────────────────────────────────────────────────

/** Etiquetas de la sede con cuántos clientes tiene cada una. [] sin SQL. */
export async function listTags(ctx: BarberContext): Promise<ClientTagWithCount[]> {
  assertBarberPermission(ctx, "clients.view");
  if (!(await tagsReady())) return [];
  const shopId = ctx.barbershopId;
  const rows = await prisma.$queryRaw<Array<{ id: string; name: string; color: string; clients: number }>>`
    SELECT t."id", t."name", t."color",
           (SELECT COUNT(*)::int FROM "barber_client_tag_links" l
             WHERE l."tagId" = t."id" AND l."barbershopId" = ${shopId}) AS "clients"
    FROM "barber_client_tags" t
    WHERE t."barbershopId" = ${shopId}
    ORDER BY lower(t."name") ASC
  `;
  return rows.map((r) => ({ id: r.id, name: r.name, color: r.color, clients: Number(r.clients) }));
}

async function shopTags(shopId: string): Promise<ClientTag[]> {
  return prisma.$queryRaw<ClientTag[]>`
    SELECT "id", "name", "color" FROM "barber_client_tags" WHERE "barbershopId" = ${shopId}
  `;
}

function nameError(e: string | undefined): string {
  return e === "long" ? "El nombre de la etiqueta es de máximo 30 letras." : "Escribe el nombre de la etiqueta.";
}

export async function createTag(ctx: BarberContext, input: { name?: unknown; color?: unknown }): Promise<ClientTag> {
  assertBarberPermission(ctx, "clients.edit");
  if (!(await tagsReady())) throw new TagError(409, "Las etiquetas aún no están activadas (falta sql/barber_etiquetas.sql).");
  const n = cleanTagName(input.name);
  if (!n.ok || !n.name) throw new TagError(400, nameError(n.error));
  const shopId = ctx.barbershopId;
  const existing = await shopTags(shopId);
  if (existing.some((t) => sameTagName(t.name, n.name!))) throw new TagError(409, `Ya existe la etiqueta «${n.name}».`);
  if (existing.length >= TAG_MAX_PER_SHOP) throw new TagError(409, `Llegaste al tope de ${TAG_MAX_PER_SHOP} etiquetas. Borra alguna que ya no uses.`);
  const color = isTagColor(input.color) ? String(input.color).toLowerCase() : nextTagColor(existing.map((t) => t.color));
  const id = randomUUID();
  try {
    await prisma.$executeRaw`
      INSERT INTO "barber_client_tags" ("id", "barbershopId", "name", "color") VALUES (${id}, ${shopId}, ${n.name}, ${color})
    `;
  } catch (e) {
    // Dos altas iguales al mismo tiempo: el índice único decide.
    if (String((e as Error)?.message ?? "").includes("barber_client_tags_shop_name_key")) throw new TagError(409, `Ya existe la etiqueta «${n.name}».`);
    throw e;
  }
  return { id, name: n.name, color };
}

export async function updateTag(ctx: BarberContext, tagId: string, input: { name?: unknown; color?: unknown }): Promise<ClientTag> {
  assertBarberPermission(ctx, "clients.edit");
  if (!(await tagsReady())) throw new TagError(409, "Las etiquetas aún no están activadas.");
  const shopId = ctx.barbershopId;
  const existing = await shopTags(shopId);
  const tag = existing.find((t) => t.id === tagId);
  if (!tag) throw new TagError(404, "Esa etiqueta no existe en esta sede.");
  let name = tag.name;
  if (input.name !== undefined) {
    const n = cleanTagName(input.name);
    if (!n.ok || !n.name) throw new TagError(400, nameError(n.error));
    if (existing.some((t) => t.id !== tagId && sameTagName(t.name, n.name!))) throw new TagError(409, `Ya existe la etiqueta «${n.name}».`);
    name = n.name;
  }
  let color = tag.color;
  if (input.color !== undefined) {
    if (!isTagColor(input.color)) throw new TagError(400, "Elige uno de los colores de la lista.");
    color = String(input.color).toLowerCase();
  }
  await prisma.$executeRaw`
    UPDATE "barber_client_tags" SET "name" = ${name}, "color" = ${color} WHERE "id" = ${tagId} AND "barbershopId" = ${shopId}
  `;
  return { id: tagId, name, color };
}

/** Borra la etiqueta y la quita de todos sus clientes (ON DELETE CASCADE). */
export async function deleteTag(ctx: BarberContext, tagId: string): Promise<void> {
  assertBarberPermission(ctx, "clients.edit");
  if (!(await tagsReady())) throw new TagError(409, "Las etiquetas aún no están activadas.");
  const n = await prisma.$executeRaw`
    DELETE FROM "barber_client_tags" WHERE "id" = ${tagId} AND "barbershopId" = ${ctx.barbershopId}
  `;
  if (n === 0) throw new TagError(404, "Esa etiqueta no existe en esta sede.");
}

// ── Etiquetas de los clientes ───────────────────────────────────────────

/** Etiquetas de cada cliente (solo de esta sede). Sin SQL o sin ids, mapa vacío. */
export async function tagsForClients(shopId: string, clientIds: string[]): Promise<Map<string, ClientTag[]>> {
  const out = new Map<string, ClientTag[]>();
  if (clientIds.length === 0 || !(await tagsReady())) return out;
  const rows = await prisma.$queryRaw<Array<{ clientId: string; id: string; name: string; color: string }>>`
    SELECT l."clientId", t."id", t."name", t."color"
    FROM "barber_client_tag_links" l
    JOIN "barber_client_tags" t ON t."id" = l."tagId" AND t."barbershopId" = ${shopId}
    WHERE l."barbershopId" = ${shopId} AND l."clientId" = ANY(${clientIds}::text[])
    ORDER BY lower(t."name") ASC
  `;
  for (const r of rows) {
    const list = out.get(r.clientId) ?? [];
    list.push({ id: r.id, name: r.name, color: r.color });
    out.set(r.clientId, list);
  }
  return out;
}

/**
 * Ids de los clientes de la sede con esa etiqueta (para el filtro de
 * Clientes y el público de Campañas). null = la etiqueta no es de esta sede
 * o no hay SQL (quien llama decide: lista vacía).
 */
export async function clientIdsWithTag(shopId: string, tagId: string, limit = 5000): Promise<string[] | null> {
  if (!tagId || !(await tagsReady())) return null;
  const rows = await prisma.$queryRaw<Array<{ clientId: string }>>`
    SELECT l."clientId" FROM "barber_client_tag_links" l
    JOIN "barber_client_tags" t ON t."id" = l."tagId" AND t."barbershopId" = ${shopId}
    WHERE l."barbershopId" = ${shopId} AND l."tagId" = ${tagId}
    LIMIT ${limit}
  `;
  if (rows.length > 0) return rows.map((r) => r.clientId);
  const exists = await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS "n" FROM "barber_client_tags" WHERE "id" = ${tagId} AND "barbershopId" = ${shopId}
  `;
  return Number(exists[0]?.n ?? 0) > 0 ? [] : null;
}

/**
 * Deja al cliente EXACTAMENTE con esas etiquetas (de esta sede). El cliente
 * ya se comprobó (barberCanSeeClient) en la ruta. Devuelve las que quedaron.
 */
export async function setClientTags(ctx: BarberContext, clientId: string, rawTagIds: unknown): Promise<ClientTag[]> {
  assertBarberPermission(ctx, "clients.edit");
  if (!(await tagsReady())) throw new TagError(409, "Las etiquetas aún no están activadas.");
  const shopId = ctx.barbershopId;
  const owned = await prisma.barberClient.count({ where: { id: clientId, barbershopId: shopId } });
  if (owned === 0) throw new TagError(404, "Cliente no encontrado.");
  const all = await shopTags(shopId);
  const ids = cleanTagIds(rawTagIds, all.map((t) => t.id));
  await prisma.$transaction([
    prisma.$executeRaw`
      DELETE FROM "barber_client_tag_links"
      WHERE "barbershopId" = ${shopId} AND "clientId" = ${clientId}
        AND NOT ("tagId" = ANY(${ids}::text[]))
    `,
    ...ids.map(
      (tagId) => prisma.$executeRaw`
        INSERT INTO "barber_client_tag_links" ("clientId", "tagId", "barbershopId") VALUES (${clientId}, ${tagId}, ${shopId})
        ON CONFLICT ("clientId", "tagId") DO NOTHING
      `,
    ),
  ]);
  const byId = new Map(all.map((t) => [t.id, t]));
  return ids
    .map((id) => byId.get(id))
    .filter((t): t is ClientTag => Boolean(t))
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
}
