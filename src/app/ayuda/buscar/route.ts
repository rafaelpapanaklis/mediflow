import { NextResponse } from "next/server";
import { indiceDeBusquedaAyuda } from "@/lib/ayuda/consultas";

// /ayuda/buscar — el índice ligero para buscar dentro del texto de los
// artículos (slug → palabras únicas normalizadas; ver src/lib/ayuda/busqueda.ts).
// Lo pide el buscador de /ayuda y de /dashboard/ayuda SOLO cuando alguien
// escribe, una vez por visita. Contenido público (lo mismo que ya se ve en
// /ayuda/<slug>), estático con ISR de 5 min: ni una consulta por petición.
// No se indexa: es un JSON para el buscador.
export const revalidate = 300;

export async function GET() {
  const indice = await indiceDeBusquedaAyuda();
  return NextResponse.json(indice, {
    headers: {
      "X-Robots-Tag": "noindex",
      "Cache-Control": "public, max-age=300, s-maxage=300, stale-while-revalidate=600",
    },
  });
}
