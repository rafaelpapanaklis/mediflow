import Link from "next/link";
import { headers } from "next/headers";
import { idiomaDelNavegador, type IdiomaPublico } from "@/lib/barber/idioma-navegador";

/**
 * 404 de las páginas públicas de barbería (`/b/<slug>…`).
 *
 * Antes caía en el 404 de la raíz, que es el del dental: un hospital 🏥 y
 * «Volver al inicio» llevando a otro producto. Aquí el cliente de una barbería
 * que ya no existe (o cuya página se apagó) lee algo que sí le sirve.
 *
 * Un solo idioma (m14 de ws6-t1): aquí no hay barbería de la que leerlo, así
 * que se usa el que pide el navegador (español si no pide español ni inglés).
 * Antes salía en español y debajo, en chico, en inglés.
 */
const TEXTOS: Record<IdiomaPublico, { titulo: string; cuerpo: string }> = {
  es: {
    titulo: "No encontramos esta barbería",
    cuerpo: "Revisa que la liga esté completa o pídele a tu barbería que te la mande otra vez.",
  },
  en: {
    titulo: "We couldn't find this barbershop",
    cuerpo: "Check that the link is complete or ask your barbershop to send it again.",
  },
};

export default async function BarberPublicNotFound() {
  const idioma = idiomaDelNavegador((await headers()).get("accept-language"));
  const tx = TEXTOS[idioma];
  return (
    <main lang={idioma} className="flex min-h-screen items-center justify-center bg-slate-50 px-6">
      <div className="max-w-sm text-center">
        <p className="mb-2 text-sm font-semibold uppercase tracking-widest text-slate-500">404</p>
        <h1 className="mb-2 text-2xl font-extrabold text-slate-900">{tx.titulo}</h1>
        <p className="mb-6 text-slate-600">{tx.cuerpo}</p>
        <Link
          href="/barberias"
          className="inline-block rounded-xl bg-slate-900 px-6 py-2.5 font-bold text-white transition-opacity hover:opacity-90"
        >
          DaleControl Barber
        </Link>
      </div>
    </main>
  );
}
