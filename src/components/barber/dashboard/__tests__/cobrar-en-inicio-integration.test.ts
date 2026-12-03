// ═══════════════════════════════════════════════════════════════════════
// «Cobrar» en Inicio (ws6-t2, 3-dic-2026): la PÁGINA real y el cobro real
// contra una base local.
//   · la página pinta el botón solo a quien puede cobrar en Caja;
//   · «solo cobrar» (barbero elegido, sin cliente ni cita ni turno) deja el
//     turno automático, la comisión, la propina e Inicio al día;
//   · «Toda la cadena» cobra en la sede propia, y lo dice.
// ═══════════════════════════════════════════════════════════════════════
import "../../../../lib/barber/__tests__/_sin-server-only";
import Module from "node:module";
import type { BarberContext } from "@/lib/barber-auth";

let session: BarberContext | null = null;
let cookie: string | undefined;
let destino = "";
{
  const M = Module as unknown as { _load: (r: string, ...rest: unknown[]) => unknown };
  const real = M._load;
  M._load = function (r: string, ...rest: unknown[]) {
    if (r === "next/navigation") {
      return {
        useRouter: () => ({ push() {}, refresh() {} }),
        usePathname: () => "/barber/inicio",
        redirect: (to: string) => { destino = to; throw new Error(`REDIRECT ${to}`); },
      };
    }
    if (r === "next/headers") return { cookies: async () => ({ get: () => (cookie ? { value: cookie } : undefined) }), headers: async () => new Headers() };
    if (r.endsWith(".css")) return {};
    if (/(^|\/)barber-auth(\.ts)?$/.test(r)) return { ...(real.call(this, r, ...rest) as object), getBarberContext: async () => session };
    return real.call(this, r, ...rest);
  };
}
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { ReactElement } from "react";
import { NextRequest } from "next/server";
import type { BarberRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { BARBER_BRANCH_ALL } from "@/lib/barber/branch-cookie";
import { BASE_LOCAL as HAS_DB, skip } from "../../../../lib/barber/__tests__/_base-local";

const RUN = `cin${Date.now().toString(36)}`;
let due: BarberContext;
let barbero = "";
let corte = "";
let n = 0;

async function usuario(role: BarberRole, permissionsOverride: string[] = []): Promise<BarberContext> {
  n += 1;
  const user = await prisma.barberUser.create({
    data: { barbershopId: due.barbershopId, supabaseId: `${RUN}-u${n}`, email: `${RUN}-u${n}@test.local`, firstName: "Uso", lastName: `U${n}`, role, permissionsOverride },
  });
  return { ...due, barberUserId: user.id, user, role } as BarberContext;
}

async function inicio(ctx: BarberContext): Promise<string> {
  session = ctx;
  const { default: Page } = await import("@/app/barber/(panel)/inicio/page");
  const { renderToStaticMarkup } = await import("react-dom/server");
  return renderToStaticMarkup((await Page()) as ReactElement);
}
const boton = (html: string) => html.match(/<button[^>]*data-accion="cobrar-inicio"[^>]*>(?:<svg.*?<\/svg>)?(?:<span[^>]*>)?([^<]*)<\/span><\/button>/)?.[1] ?? null;

before(async () => {
  if (!HAS_DB) return;
  const m = await prisma.barbershop.create({
    data: { name: "Barbería Inicio", slug: `${RUN}-m`, plan: "PROFESIONAL", subscriptionStatus: "active", isMainBranch: true, branchName: "Centro" },
  });
  await prisma.barbershop.create({
    data: { name: "Barbería Inicio", branchName: "Norte", slug: `${RUN}-n`, plan: "PROFESIONAL", subscriptionStatus: "active", parentId: m.id },
  });
  const user = await prisma.barberUser.create({
    data: { barbershopId: m.id, supabaseId: `${RUN}-o`, email: `${RUN}@test.local`, firstName: "Dueña", lastName: "Q", role: "OWNER" },
  });
  due = { barberUserId: user.id, barbershopId: m.id, barbershop: m, user, barber: null, role: "OWNER" } as BarberContext;
  barbero = (await prisma.barber.create({ data: { barbershopId: m.id, name: "Beto", commissionType: "COMMISSION", commissionPct: 50 } })).id;
  await prisma.barber.create({ data: { barbershopId: m.id, name: "Caro", commissionType: "COMMISSION", commissionPct: 40 } });
  corte = (await prisma.barberService.create({ data: { barbershopId: m.id, name: "Corte", durationMin: 30, price: 150 } })).id;
});

after(async () => {
  if (!HAS_DB) return;
  const ids = (await prisma.barbershop.findMany({ where: { slug: { startsWith: `${RUN}-` } }, select: { id: true } })).map((s) => s.id);
  await prisma.barberCommissionEntry.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberSaleItem.deleteMany({ where: { sale: { barbershopId: { in: ids } } } });
  await prisma.barberSale.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberCashSession.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barbershop.deleteMany({ where: { id: { in: ids }, parentId: { not: null } } });
  await prisma.barbershop.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

test("la página pinta «Cobrar» a quien cobra en Caja y a nadie más, a la izquierda de «Actualizar»", { skip }, async () => {
  for (const ctx of [due, await usuario("MANAGER"), await usuario("RECEPTION"), await usuario("BARBER", ["cash.view", "cash.manage"])]) {
    const html = await inicio(ctx);
    assert.equal(boton(html), "Cobrar", ctx.role);
    assert.ok(html.indexOf("cobrar-inicio") < html.indexOf("Actualizar"), "antes de Actualizar");
  }
  for (const ctx of [await usuario("BARBER"), await usuario("RECEPTION", ["cash.view", "agenda.view"]), await usuario("RECEPTION", ["cash.manage"])]) {
    const html = await inicio(ctx);
    assert.equal(boton(html), null, `${ctx.role} ${ctx.user.permissionsOverride}`);
    assert.match(html, /Actualizar/, "lo demás sigue");
  }
});

test("en inglés", { skip }, async () => {
  assert.equal(boton(await inicio({ ...due, barbershop: { ...due.barbershop, locale: "en" } } as BarberContext)), "Charge");
});

test("«Toda la cadena»: cobra en la sede propia (como Caja) y el botón dice cuál; con una sede elegida, «Cobrar»", { skip }, async () => {
  cookie = BARBER_BRANCH_ALL;
  assert.equal(boton(await inicio(due)), "Cobrar en Centro");
  cookie = due.barbershopId;
  assert.equal(boton(await inicio(due)), "Cobrar");
  cookie = undefined;
});

test("solo cobrar: barbero elegido, sin cliente, cita ni turno → turno automático, comisión, propina, e Inicio al día", { skip }, async () => {
  const { GET } = await import("@/app/api/barber/sales/checkout-context/route");
  const { POST } = await import("@/app/api/barber/sales/route");
  const { getInicioSummary } = await import("@/lib/barber/stats");
  session = await usuario("RECEPTION");
  const antes = await getInicioSummary(due, {});
  assert.equal(await prisma.barberCashSession.count({ where: { barbershopId: due.barbershopId } }), 0);

  // Lo que pide el puente al abrir: los mismos catálogos que Caja.
  const r = await GET(new Request("http://x/api/barber/sales/checkout-context"));
  assert.equal(r.status, 200);
  const ctx = (await r.json()) as { barbers: Array<{ id: string }>; services: Array<{ id: string }> };
  assert.equal(new Set(ctx.barbers.map((b) => b.id)).size, 2, "elige al barbero");
  assert.ok(ctx.services.some((s) => s.id === corte));

  // Lo que manda el ticket sin cliente ni cita.
  const body = { appointmentId: null, clientId: null, barberId: barbero, items: [{ kind: "service", id: corte, qty: 1 }], discount: 0, tip: 20, paymentMethod: "CASH" };
  const p = await POST(new NextRequest("http://x/api/barber/sales", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  assert.equal(p.status, 201, await p.clone().text());
  const sale = (await p.json()) as { id: string; cashSessionId: string; clientId: string | null };
  assert.equal(sale.clientId, null);
  const turno = await prisma.barberCashSession.findUniqueOrThrow({ where: { id: sale.cashSessionId } });
  assert.equal(Number(turno.openingAmount), 0, "turno automático en $0");
  assert.equal(turno.closedAt, null);
  const entries = await prisma.barberCommissionEntry.findMany({ where: { saleId: sale.id } });
  assert.ok(entries.length > 0 && entries.every((e) => e.barberId === barbero), "comisión del barbero elegido");
  const comision = entries.find((e) => Number(e.amount) === 75);
  assert.ok(comision, "50 % de 150");
  const venta = await prisma.barberSale.findUniqueOrThrow({ where: { id: sale.id } });
  assert.equal(Number(venta.tip), 20);
  assert.equal(venta.barberId, barbero);
  const despues = await getInicioSummary(due, {});
  assert.equal(despues.today.revenue - antes.today.revenue, 150);
  assert.equal(despues.today.tips - antes.today.tips, 20);
  assert.equal(despues.today.tickets - antes.today.tickets, 1);

  // Y sin permiso, el servidor dice que no aunque se llame a mano.
  session = await usuario("BARBER");
  assert.equal((await GET(new Request("http://x/api/barber/sales/checkout-context"))).status, 403);
  const no = await POST(new NextRequest("http://x/api/barber/sales", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  assert.equal(no.status, 403);
  assert.equal(destino, "", "ninguna página redirigió");
});
