/**
 * POST /api/instituto/portafolio/[id]/exportar
 *
 * El portafolio se imprime o se guarda como PDF DESDE EL NAVEGADOR, así que
 * el servidor no ve salir ningún archivo. La pantalla llama aquí justo antes
 * de abrir el diálogo de impresión y esta ruta deja el renglón «Exportó» en
 * la bitácora de accesos, con el mismo ayudante que el PDF del presupuesto y
 * el CSV de facturación.
 *
 * Permiso: `evaluacion.view` (el de la bitácora académica; caja no lo trae).
 * Alcance: el de siempre — un estudiante solo se alcanza a sí mismo, un
 * docente a los suyos; fuera de eso, 404.
 */
import { NextResponse } from "next/server";
import { eduApiError, eduApiGuard } from "@/lib/edu/api-guard";
import { eduAuditRequestMeta } from "@/lib/edu/auditoria";
import { registrarEduPortafolioExport } from "@/lib/edu/portafolio";

export const dynamic = "force-dynamic";

export async function POST(request: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const g = await eduApiGuard("evaluacion.view");
  if ("response" in g) return g.response;

  try {
    let body: { caseIds?: unknown; conRestringidas?: unknown; conComentarios?: unknown } = {};
    try {
      body = (await request.json()) ?? {};
    } catch {
      body = {};
    }
    const out = await registrarEduPortafolioExport(g.ctx, params.id, {
      caseIds: body?.caseIds,
      conRestringidas: body?.conRestringidas,
      conComentarios: body?.conComentarios,
      ...eduAuditRequestMeta(request),
    });
    return NextResponse.json({ ok: true, casos: out.casos });
  } catch (err) {
    return eduApiError(err, "POST /api/instituto/portafolio/[id]/exportar");
  }
}
