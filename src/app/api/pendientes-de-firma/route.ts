// GET /api/pendientes-de-firma — «Pendientes de mi firma» (28-nov-2026): las notas
// de evolución y las consultas que OTRA persona capturó a nombre de quien tiene
// la sesión y que esperan SU firma. clinicId y doctor = la sesión; solo
// pacientes que puede ver.

import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-context";
import { denyIfNotClinical } from "@/lib/auth/guardia-clinica";
import { rateLimit } from "@/lib/rate-limit";
import { pendientesDeFirmaDe } from "@/lib/clinical/pendientes-de-firma.server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const limited = rateLimit(req, 60);
  if (limited) return limited;
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = denyIfNotClinical(ctx, "ver");
  if (denied) return denied;
  try {
    const items = await pendientesDeFirmaDe({ id: ctx.userId, role: ctx.role, clinicId: ctx.clinicId });
    return NextResponse.json({ items, total: items.length });
  } catch (err) {
    console.error("GET /api/pendientes-de-firma:", err);
    return NextResponse.json({ error: "Error al cargar las notas pendientes" }, { status: 500 });
  }
}
