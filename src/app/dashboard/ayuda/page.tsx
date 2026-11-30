import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { AyudaIndiceVista } from "@/components/ayuda/vistas";
import { listarArticulosAyuda } from "@/lib/ayuda/consultas";
import { metadataPanel } from "@/lib/ayuda/seo";
import { AYUDA_BASE_PANEL } from "@/lib/ayuda/tipos";
import "@/components/ayuda/ayuda.css";

// /dashboard/ayuda — el Centro de Ayuda DENTRO del panel, para todos los
// roles (sin permiso propio, como Soporte). Mismo contenido que /ayuda, con
// los tokens del panel. Contenido global de marca: no hay nada por clinicId.
// La sesión se exige también aquí (un layout no se re-ejecuta al navegar).
export const metadata: Metadata = metadataPanel();

export default async function AyudaPanelPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { articulos, ok } = await listarArticulosAyuda();
  return (
    <div className="cda cda--panel">
      <AyudaIndiceVista articulos={articulos} base={AYUDA_BASE_PANEL} ok={ok} />
    </div>
  );
}
