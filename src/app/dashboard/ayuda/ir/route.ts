import { NextResponse, type NextRequest } from "next/server";
import { obtenerArticuloAyuda } from "@/lib/ayuda/consultas";
import { destinoAyuda } from "@/lib/ayuda/destino";
import { urlPublicaDe } from "@/lib/url-publica";

// /dashboard/ayuda/ir — a dónde lleva el botón «?» de la barra superior y las
// ligas «Ver cómo» de «Primeros pasos».
//   ?ruta=<pantalla actual>  → el artículo de esa pantalla (mapa-pantallas.ts)
//   ?a=<slug>                → ese artículo
// Si el artículo no está publicado todavía (o la tabla no existe, o la base
// no contesta), va a la portada del Centro de Ayuda: NUNCA un 404.
// Sin consulta propia: el artículo sale de la misma lectura en caché que las
// páginas. La sesión la exigen las páginas de destino (y el middleware).
export async function GET(req: NextRequest) {
  const destino = await destinoAyuda(req.nextUrl.searchParams, async (slug) => {
    try {
      return Boolean(await obtenerArticuloAyuda(slug));
    } catch {
      return false;
    }
  });
  // Con el host PÚBLICO (url-publica.ts): detrás del proxy de panel.108 el origen de la petición es el puerto
  // interno y el «?» mandaba a https://localhost:3300/… En Vercel sale igual que antes.
  return NextResponse.redirect(urlPublicaDe(req, destino), 307);
}
