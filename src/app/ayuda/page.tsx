import type { Metadata } from "next";
import { JsonLd } from "@/components/blog/json-ld";
import { AyudaIndiceVista } from "@/components/ayuda/vistas";
import { listarArticulosAyuda } from "@/lib/ayuda/consultas";
import { breadcrumbIndiceLd, metadataIndice } from "@/lib/ayuda/seo";
import { AYUDA_BASE_PUBLICA } from "@/lib/ayuda/tipos";

// Índice público del Centro de Ayuda. ISR de 5 min (igual que el blog): la
// lista viene de la caché de @/lib/ayuda/consultas, así que regenerar tampoco
// consulta la base si el dato sigue vigente. Si la tabla todavía no existe,
// sale el índice vacío con su aviso (nunca un 500).
export const revalidate = 300;

export function generateMetadata(): Metadata {
  return metadataIndice();
}

export default async function AyudaPage() {
  const { articulos, ok } = await listarArticulosAyuda();
  return (
    <>
      <AyudaIndiceVista articulos={articulos} base={AYUDA_BASE_PUBLICA} ok={ok} />
      <JsonLd data={breadcrumbIndiceLd()} />
    </>
  );
}
