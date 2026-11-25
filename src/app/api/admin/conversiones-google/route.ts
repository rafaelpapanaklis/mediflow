import { NextResponse } from "next/server";
import { isAdminAuthed } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { armarCsv, leerConversionesGoogle, nombreArchivoCsv } from "./csv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/conversiones-google — CSV «Importar conversiones de clics» de Google Ads (ws1-t5).
 *
 * Solo para administradores de DaleControl (misma sesión de /admin que el resto de /api/admin) y SOLO LECTURA:
 * un SELECT, nada se escribe ni se marca como enviado. El criterio y el formato están en ./csv.ts.
 * El archivo lo sube Rafael a mano en Google Ads → Objetivos → Cargas.
 */
export async function GET() {
  if (!(await isAdminAuthed())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const ahora = new Date();
  let filas;
  try {
    filas = await leerConversionesGoogle(prisma, ahora);
  } catch (err) {
    // Típico: falta la tabla clinic_ads_clicks (sql/ws1-t6-ads-clics.sql sin aplicar). No se inventa un CSV vacío.
    console.error("[admin/conversiones-google] lectura fallida:", err);
    return NextResponse.json({ error: "No se pudo leer la base. Intenta de nuevo." }, { status: 503 });
  }

  const { csv, filas: n, descartadas } = armarCsv(filas);
  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${nombreArchivoCsv(ahora)}"`,
      "Cache-Control": "no-store",
      "X-Conversiones": String(n),
      "X-Descartadas": String(descartadas),
    },
  });
}
