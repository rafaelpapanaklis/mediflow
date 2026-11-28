// ═══════════════════════════════════════════════════════════════════════
// /barberias/comparar/<cualquiera> — RETIRADA (28-nov-2026, decisión de
// Rafael): nunca se nombra a la competencia ante clientes.
//
// Cualquier valor del segmento redirige PERMANENTE (308) a la landing. Sin
// generateStaticParams: no se prerenderiza ninguna página con el nombre de
// otro sistema, y sin dynamicParams = false, así que las tres URLs que ya
// estaban en Google también redirigen (no dan 404). Ver ../page.tsx.
// ═══════════════════════════════════════════════════════════════════════
import { permanentRedirect } from "next/navigation";
import { BARBER_LANDING_PATH } from "@/lib/barber/seo";

export const dynamic = "force-dynamic";

export default function CompararCompetidorRetiradaPage(): never {
  permanentRedirect(BARBER_LANDING_PATH);
}
