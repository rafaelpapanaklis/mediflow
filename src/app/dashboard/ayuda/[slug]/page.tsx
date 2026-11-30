import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { AyudaArticuloVista } from "@/components/ayuda/vistas";
import { listarArticulosAyuda, obtenerArticuloAyuda } from "@/lib/ayuda/consultas";
import { metadataPanel } from "@/lib/ayuda/seo";
import { AYUDA_BASE_PANEL } from "@/lib/ayuda/tipos";
import "@/components/ayuda/ayuda.css";

interface Props {
  params: Promise<{ slug: string }>;
}

// /dashboard/ayuda/<slug> — el mismo artículo que /ayuda/<slug>, dentro del
// layout del panel. noindex (la versión indexable es la pública). Sin JSON-LD:
// Google no entra aquí.
export async function generateMetadata(props: Props): Promise<Metadata> {
  const { slug } = await props.params;
  const articulo = await obtenerArticuloAyuda(slug).catch(() => null);
  return metadataPanel(articulo?.titulo);
}

export default async function AyudaPanelArticuloPage(props: Props) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { slug } = await props.params;
  const articulo = await obtenerArticuloAyuda(slug);
  if (!articulo) notFound();
  const { articulos } = await listarArticulosAyuda();
  return (
    <div className="cda cda--panel">
      <AyudaArticuloVista articulo={articulo} todos={articulos} base={AYUDA_BASE_PANEL} />
    </div>
  );
}
