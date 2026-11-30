import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { AyudaCategoriaVista } from "@/components/ayuda/vistas";
import { listarArticulosAyuda } from "@/lib/ayuda/consultas";
import { capituloPorSlug, categoriaActiva } from "@/lib/ayuda/capitulos";
import { metadataPanel } from "@/lib/ayuda/seo";
import { AYUDA_BASE_PANEL } from "@/lib/ayuda/tipos";
import "@/components/ayuda/ayuda.css";

interface Props {
  params: Promise<{ categoria: string }>;
}

// /dashboard/ayuda/c/<slug> — la misma categoría dentro del panel (noindex).
// Sin artículos publicados → 404, igual que la pública.
export async function generateMetadata(props: Props): Promise<Metadata> {
  const { categoria } = await props.params;
  return metadataPanel(capituloPorSlug(categoria)?.nombre);
}

export default async function AyudaPanelCategoriaPage(props: Props) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { categoria } = await props.params;
  const { articulos } = await listarArticulosAyuda();
  const c = categoriaActiva(articulos, categoria);
  if (!c) notFound();
  return (
    <div className="cda cda--panel">
      <AyudaCategoriaVista categoria={c} base={AYUDA_BASE_PANEL} />
    </div>
  );
}
