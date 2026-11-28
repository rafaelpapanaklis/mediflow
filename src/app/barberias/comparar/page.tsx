// ═══════════════════════════════════════════════════════════════════════
// /barberias/comparar — RETIRADA (28-nov-2026, decisión de Rafael).
//
// Regla: nunca se nombra a la competencia ante clientes. La página ya no
// pinta nada: redirige PERMANENTE (308) a la landing para que Google la
// saque del índice y pase lo que tenga a /barberias. Ya no está en el
// sitemap (src/lib/barber/seo.ts).
//
// El contenido viejo (comparativas.ts, comparar-ui.tsx, comparar.css,
// comparar.*.json) se quedó en el repo SIN USO, para que Rafael decida;
// ninguna ruta pública lo importa (lo vigila sin-competencia.test.ts).
// ═══════════════════════════════════════════════════════════════════════
import { permanentRedirect } from "next/navigation";
import { BARBER_LANDING_PATH } from "@/lib/barber/seo";

// Se resuelve en cada petición: el servidor responde 308 de verdad.
export const dynamic = "force-dynamic";

export default function CompararRetiradaPage(): never {
  permanentRedirect(BARBER_LANDING_PATH);
}
