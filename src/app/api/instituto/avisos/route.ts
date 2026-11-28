import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { eduApiError, eduApiGuard } from "@/lib/edu/api-guard";
import { eduAvisosAlcanceDeSesion, getEduAvisos } from "@/lib/edu/avisos";
import { eduAvisosHayAlgo, type EduAvisosRespuesta } from "@/lib/edu/avisos-core";

export const dynamic = "force-dynamic";

const SIN_CACHE = { "Cache-Control": "private, no-store" };

/**
 * GET /api/instituto/avisos — la campana y los contadores del menú.
 *
 * La pide el armazón del panel al cargar, luego cada 60 s SOLO con la
 * pestaña a la vista, y al volver a la pestaña. Nada de websockets ni de
 * conexiones abiertas: la base tiene UNA conexión.
 *
 * Exige "inicio.view" (la llave de entrar al panel, que traen los cuatro
 * roles). Lo que cada quien recibe lo decide el ALCANCE de su sesión
 * (avisos.ts → visibility.ts), no un parámetro: esta ruta no lee nada del
 * cliente. Un estudiante recibe lo suyo, un docente lo de sus estudiantes
 * vigentes, dirección solo el número de su bandeja y caja nada.
 */
export async function GET() {
  const g = await eduApiGuard("inicio.view");
  if ("response" in g) return g.response;

  try {
    const ctx = g.ctx;
    const alcance = eduAvisosAlcanceDeSesion(ctx, {
      role: ctx.role,
      permissionsOverride: ctx.user.permissionsOverride,
    });
    if (!eduAvisosHayAlgo(alcance)) {
      const vacio: EduAvisosRespuesta = {
        contadores: {},
        avisos: [],
        ahora: new Date().toISOString(),
      };
      return NextResponse.json(vacio, { headers: SIN_CACHE });
    }
    const body = await getEduAvisos(prisma, ctx, alcance, ctx.institution.timezone);
    return NextResponse.json(body, { headers: SIN_CACHE });
  } catch (err) {
    return eduApiError(err, "GET /api/instituto/avisos");
  }
}
