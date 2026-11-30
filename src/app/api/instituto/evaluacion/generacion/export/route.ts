import { eduApiError, eduApiGuard } from "@/lib/edu/api-guard";
import { eduAuditRequestMeta } from "@/lib/edu/auditoria";
import { exportEduReporteGeneracion } from "@/lib/edu/reporte-generacion";

export const dynamic = "force-dynamic";

/**
 * GET /api/instituto/evaluacion/generacion/export?generacion=… — EL REPORTE
 * POR GENERACIÓN, para Excel (CSV con BOM, como la bitácora del estudiante).
 *
 * 🔴 DOS CERRADURAS, las mismas de la pantalla: el permiso «evaluacion.view»
 * aquí, y dentro del cargador el alcance sobre la escuela ENTERA — un
 * docente o un estudiante reciben 403 aunque tengan el permiso. La escritura
 * del renglón de bitácora también vive allí.
 */
export async function GET(request: Request) {
  const g = await eduApiGuard("evaluacion.view");
  if ("response" in g) return g.response;

  try {
    const url = new URL(request.url);
    const { csv, fileName } = await exportEduReporteGeneracion(
      g.ctx,
      { cohortId: url.searchParams.get("generacion") },
      eduAuditRequestMeta(request),
    );

    return new Response(csv, {
      status: 200,
      headers: {
        // charset=utf-8 ADEMÁS del BOM del archivo: uno es para el navegador
        // y el otro para Excel, que ignora la cabecera.
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return eduApiError(err, "GET /api/instituto/evaluacion/generacion/export");
  }
}
