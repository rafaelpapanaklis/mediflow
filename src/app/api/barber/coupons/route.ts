import { type NextRequest, NextResponse } from "next/server";
import { getBarberContext, hasBarberPermission } from "@/lib/barber-auth";
import { prisma } from "@/lib/prisma";
import { assertBarberFeature, moneyErrorResponse } from "@/lib/barber/cash";
import { listCoupons, saveCoupon } from "@/lib/barber/cupones";

export const dynamic = "force-dynamic";

// GET /api/barber/coupons → cupones de la sede con sus usos (cash.view) y los
// servicios para elegir a cuáles aplica. `ready: false` = falta el SQL.
export async function GET() {
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  try {
    await assertBarberFeature(ctx, "cash");
    const coupons = await listCoupons(ctx);
    const services =
      coupons === null
        ? []
        : await prisma.barberService.findMany({
            where: { barbershopId: ctx.barbershopId, isActive: true },
            select: { id: true, name: true },
            orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
          });
    return NextResponse.json(
      {
        ready: coupons !== null,
        coupons: coupons ?? [],
        services,
        canManage: hasBarberPermission({ role: ctx.role, permissionsOverride: ctx.user.permissionsOverride }, "coupons.manage"),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return moneyErrorResponse(e);
  }
}

// POST /api/barber/coupons → cupón nuevo (coupons.manage).
export async function POST(req: NextRequest) {
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  try {
    await assertBarberFeature(ctx, "cash");
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const id = await saveCoupon(ctx, null, body);
    return NextResponse.json({ id }, { status: 201 });
  } catch (e) {
    return moneyErrorResponse(e);
  }
}
