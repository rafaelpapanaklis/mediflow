import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { BarberAdminError, barberApiError } from "@/lib/barber/branches";
import {
  ajustesReady,
  guardarAjustesDeServicio,
  listarAjustes,
} from "@/lib/barber/precio-barbero";
import { isAjusteEntradaError, leerAjusteEntrada } from "@/lib/barber/precio-barbero-core";
import type { BarberContext } from "@/lib/barber-auth";
import { gateServices, readJson, revalidateShopWeb } from "../../_gate";

export const dynamic = "force-dynamic";

/**
 * GET /api/barber/services/[id]/barberos → precio y duración de ESTE servicio
 *   con cada barbero (idea 9). `ready: false` = falta pegar
 *   sql/barber_precio_barbero.sql: la pantalla avisa «falta activar».
 * PUT → reemplaza los ajustes de los barberos que vengan en `filas`.
 *   Vacío = «lo del servicio» (se borra el ajuste).
 *
 * Misma puerta que el resto del catálogo: services.manage, y el
 * barbershopId SIEMPRE de la sesión. Un servicio o barbero de otra
 * barbería responde 404 / 400, igual que uno inexistente.
 */

async function servicioPropio(ctx: BarberContext, id: string) {
  const s = await prisma.barberService.findFirst({
    where: { id, barbershopId: ctx.barbershopId },
    select: { id: true, name: true, price: true, durationMin: true },
  });
  if (!s) throw new BarberAdminError("Ese servicio no existe en tu barbería.", 404);
  return s;
}

async function respuesta(ctx: BarberContext, serviceId: string) {
  const service = await servicioPropio(ctx, serviceId);
  const [ready, barbers] = await Promise.all([
    ajustesReady(prisma),
    prisma.barber.findMany({
      where: { barbershopId: ctx.barbershopId, isActive: true },
      select: { id: true, name: true, nickname: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    }),
  ]);
  const ajustes = ready ? await listarAjustes(prisma, ctx.barbershopId, { serviceIds: [serviceId] }) : [];
  return {
    ready,
    service: {
      id: service.id,
      name: service.name,
      price: Number(service.price),
      durationMin: service.durationMin,
    },
    barbers,
    ajustes,
  };
}

export async function GET(_req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const gate = await gateServices();
  if ("response" in gate) return gate.response;
  try {
    return NextResponse.json(await respuesta(gate.ctx, params.id));
  } catch (e) {
    return barberApiError(e, "services/[id]/barberos:GET");
  }
}

export async function PUT(req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const gate = await gateServices();
  if ("response" in gate) return gate.response;
  const { ctx } = gate;
  try {
    const service = await servicioPropio(ctx, params.id);
    if (!(await ajustesReady(prisma))) {
      throw new BarberAdminError("Falta activar el precio por barbero (sql/barber_precio_barbero.sql).", 409);
    }
    const body = await readJson(req);
    const raw = Array.isArray(body.filas) ? body.filas.slice(0, 100) : null;
    if (!raw) throw new BarberAdminError("No llegó ningún barbero.");

    const filas: { barberId: string; price: number | null; durationMin: number | null }[] = [];
    const vistos = new Set<string>();
    for (const item of raw) {
      const f = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
      const barberId = typeof f.barberId === "string" ? f.barberId.trim() : "";
      if (!barberId || vistos.has(barberId)) continue;
      vistos.add(barberId);
      const leido = leerAjusteEntrada({ price: f.price, durationMin: f.durationMin }, service);
      if (isAjusteEntradaError(leido)) {
        throw new BarberAdminError(
          leido.error === "price"
            ? "Revisa el precio: de $0 a $99,999.99, con hasta dos decimales."
            : "Revisa la duración: de 5 en 5 minutos, entre 5 y 480.",
        );
      }
      filas.push({ barberId, price: leido.price, durationMin: leido.durationMin });
    }
    if (filas.length > 0) {
      // Los barberos tienen que ser de ESTA barbería (activos o no: quitarle el
      // ajuste a uno inactivo también se vale).
      const propios = await prisma.barber.findMany({
        where: { barbershopId: ctx.barbershopId, id: { in: filas.map((f) => f.barberId) } },
        select: { id: true },
      });
      if (propios.length !== filas.length) {
        throw new BarberAdminError("Hay barberos que no son de tu barbería.", 400);
      }
      await prisma.$transaction(async (tx) => {
        await guardarAjustesDeServicio(tx, {
          barbershopId: ctx.barbershopId,
          serviceId: service.id,
          userId: ctx.barberUserId,
          filas,
        });
      });
    }
    // La reserva pública lee el precio en vivo; la mini-web (ISR) se refresca.
    revalidateShopWeb(ctx.barbershop.slug);
    return NextResponse.json(await respuesta(ctx, service.id));
  } catch (e) {
    return barberApiError(e, "services/[id]/barberos:PUT");
  }
}
