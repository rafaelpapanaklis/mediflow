// Barberías NUEVAS nacen en confirmación automática (Rafael, 28-nov-2026;
// grave 2a / t1-M1), con Postgres REAL:
//   · el registro (/api/barber/auth/register) crea la barbería en «auto»;
//   · una sede nueva hereda la política de SU matriz (manual o auto);
//   · las barberías que ya existen NO cambian (la columna sigue con DEFAULT
//     'manual': una fila creada sin decir nada nace manual, como hoy).
//
// 🔴 Crea y borra barberías: solo corre con DATABASE_URL local.
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/alta-nace-auto-integration.test.ts
import "./_sin-server-only";
import Module from "node:module";
import path from "node:path";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { BarberContext } from "@/lib/barber-auth";
import { BarberForbiddenError, hasBarberPermission } from "@/lib/barber/permissions";
import { BASE_LOCAL as HAS_DB, skip } from "./_base-local";

const ROOT = path.resolve(__dirname, "../../../..");
const RUN = `alta${Date.now().toString(36)}`;

// Supabase Auth simulado: nada sale a la red.
const supabaseDoble = {
  __esModule: true,
  createClient: () => ({
    auth: {
      admin: {
        createUser: async () => ({ data: { user: { id: `sb-${RUN}-${Math.random().toString(36).slice(2, 8)}` } }, error: null }),
        deleteUser: async () => ({ data: null, error: null }),
      },
    },
  }),
};
const barberAuthDoble = {
  __esModule: true,
  assertBarberPermission: (ctx: Pick<BarberContext, "role" | "user">, key: Parameters<typeof hasBarberPermission>[1]) => {
    if (!hasBarberPermission({ role: ctx.role, permissionsOverride: ctx.user.permissionsOverride }, key)) {
      throw new BarberForbiddenError(key);
    }
  },
  getAccessibleBranchIds: async (ctx: BarberContext) => [ctx.barbershopId],
  BarberForbiddenError,
};
const M = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown) => string;
};
const originalLoad = M._load;
M._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === "@supabase/supabase-js") return supabaseDoble;
  try {
    if (M._resolveFilename(request, parent) === path.join(ROOT, "src/lib/barber-auth.ts")) return barberAuthDoble;
  } catch {
    /* que lo resuelva el cargador original */
  }
  return originalLoad.call(this, request, parent, isMain);
};

let prisma: typeof import("@/lib/prisma")["prisma"];
const creadas: string[] = [];

before(async () => {
  if (!HAS_DB) return;
  ({ prisma } = await import("@/lib/prisma"));
});

after(async () => {
  if (!HAS_DB) return;
  const ids = [...creadas];
  const hijas = await prisma.barbershop.findMany({ where: { parentId: { in: ids } }, select: { id: true } });
  const todas = [...hijas.map((h) => h.id), ...ids];
  await prisma.barberService.deleteMany({ where: { barbershopId: { in: todas } } });
  await prisma.barberUser.deleteMany({ where: { barbershopId: { in: todas } } });
  await prisma.barbershop.deleteMany({ where: { id: { in: hijas.map((h) => h.id) } } });
  await prisma.barbershop.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

function ctxDe(shop: { id: string; plan: string; parentId: string | null }): BarberContext {
  return {
    barbershopId: shop.id,
    barberUserId: `u-${shop.id}`,
    role: "OWNER",
    user: { permissionsOverride: null },
    barbershop: { id: shop.id, plan: shop.plan, parentId: shop.parentId, timezone: "America/Mexico_City" },
  } as unknown as BarberContext;
}

test("registro: la barbería nueva nace en «Las reservas entran solas»", { skip }, async () => {
  const { POST } = await import("@/app/api/barber/auth/register/route");
  const email = `${RUN}@prueba.test`;
  const res = await POST(
    new NextRequest("http://localhost/api/barber/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "10.9.8.7" },
      body: JSON.stringify({
        shopName: `Barbería ${RUN}`,
        firstName: "Ana",
        lastName: "Pérez",
        email,
        password: "UnaClaveLarga-2026!",
        phone: "5512345678",
        country: "MX",
      }),
    }),
  );
  assert.equal(res.status, 201, await res.clone().text());
  const shop = await prisma.barbershop.findFirstOrThrow({ where: { email }, select: { id: true, bookingPolicy: true } });
  creadas.push(shop.id);
  assert.equal(shop.bookingPolicy, "auto");
});

test("una barbería que ya existe (creada sin decir nada) sigue en manual: la base no cambió", { skip }, async () => {
  const vieja = await prisma.barbershop.create({ data: { name: "Vieja", slug: `${RUN}-vieja` }, select: { id: true, bookingPolicy: true } });
  creadas.push(vieja.id);
  assert.equal(vieja.bookingPolicy, "manual");
});

test("sede nueva: hereda la política de su matriz", { skip }, async () => {
  const { createBranch } = await import("../branches");
  for (const policy of ["manual", "auto"] as const) {
    const matriz = await prisma.barbershop.create({
      data: { name: `Matriz ${policy}`, slug: `${RUN}-m-${policy}`, plan: "PROFESIONAL", subscriptionStatus: "active", bookingPolicy: policy },
      select: { id: true, plan: true, parentId: true },
    });
    creadas.push(matriz.id);
    const sede = await createBranch(ctxDe({ id: matriz.id, plan: String(matriz.plan), parentId: null }), { branchName: "Centro" });
    const fila = await prisma.barbershop.findUniqueOrThrow({ where: { id: sede.id }, select: { bookingPolicy: true, parentId: true } });
    assert.equal(fila.parentId, matriz.id);
    assert.equal(fila.bookingPolicy, policy, `matriz ${policy} → sede ${policy}`);
  }
});
