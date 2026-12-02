import { NextRequest, NextResponse } from "next/server";
import { persistentRateLimit } from "@/lib/failban";
import { getPortalSession, resolvePortalShop } from "@/lib/barber/client-portal";
import { getRescheduleOptions } from "@/lib/barber/reagendar";

/**
 * GET /api/barber/portal/[slug]/citas/[id]/horarios — a dónde puede mover
 * el cliente SU cita (ws6-t4).
 *
 *   ?modo=dias                 → { days: ["YYYY-MM-DD", …] } (28 días)
 *   ?modo=horas&fecha=YYYY-MM-DD → { slots: [{ time, available }] }
 *
 * Misma duración y mismo barbero de la cita; la propia cita no cuenta como
 * ocupada. Pertenencia: clientId de la cookie + barbería del slug dentro del
 * WHERE. Dentro de las horas mínimas de la barbería ya no se ofrece nada (`tooLate`).
 */

export const dynamic = "force-dynamic";

const RL = { limit: 60, windowSec: 600 };

export async function GET(req: NextRequest, props: { params: Promise<{ slug: string; id: string }> }) {
  const params = await props.params;
  try {
    const limited = await persistentRateLimit(req, { ...RL, scope: "barber-portal-horarios" });
    if (limited) return limited;

    const shop = await resolvePortalShop(params.slug);
    if (!shop) return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });
    const session = await getPortalSession(shop.id);
    if (!session) return NextResponse.json({ error: "Sesión no válida" }, { status: 401 });

    const q = req.nextUrl.searchParams;
    const r = await getRescheduleOptions({
      shop: { id: shop.id, timezone: shop.timezone },
      clientId: session.clientId,
      appointmentId: params.id,
      mode: q.get("modo") === "horas" ? "horas" : "dias",
      dateISO: q.get("fecha"),
    });
    if (r.ok === false) {
      const status = r.code === "notFound" ? 404 : r.code === "tooLate" || r.code === "grupoManual" ? 409 : 400;
      return NextResponse.json({ error: r.code, code: r.code, ...(r.grupo ? { grupo: r.grupo } : {}) }, { status });
    }
    // grupo: la cita de quien reservó un grupo se mueve con TODOS (ws6-t2, vuelta 3).
    const grupo = r.grupo ? { grupo: r.grupo } : {};
    return NextResponse.json(r.days ? { days: r.days, ...grupo } : { slots: r.slots ?? [], ...grupo });
  } catch (err) {
    console.error("[barber/portal/horarios] error:", err);
    return NextResponse.json({ error: "No pudimos leer los horarios." }, { status: 500 });
  }
}
