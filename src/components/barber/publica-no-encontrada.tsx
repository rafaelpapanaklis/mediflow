"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { idiomaDeLaListaDelNavegador, type IdiomaPublico } from "@/lib/barber/idioma-navegador";

/**
 * Cuerpo de la 404 pública de barbería (`src/app/b/not-found.tsx`).
 *
 * Un solo idioma (m14 de ws6-t1): el que pide el navegador; español si no
 * pide español ni inglés. Se decide AQUÍ, en el cliente, y no con `headers()`
 * en el servidor: la 404 forma parte del árbol de cada página ISR de
 * /b/<slug> (`revalidate = 300`), y un `headers()` en ella la volvía dinámica
 * en tiempo de ejecución → 500 en la página pública de toda barbería.
 * Primero pinta español (lo que sale del servidor) y, si el navegador pide
 * inglés, cambia al montar.
 */
export const TEXTOS_NO_ENCONTRADA: Record<IdiomaPublico, { titulo: string; cuerpo: string }> = {
  es: {
    titulo: "No encontramos esta barbería",
    cuerpo: "Revisa que la liga esté completa o pídele a tu barbería que te la mande otra vez.",
  },
  en: {
    titulo: "We couldn't find this barbershop",
    cuerpo: "Check that the link is complete or ask your barbershop to send it again.",
  },
};

export function PublicaNoEncontrada({ idiomaInicial = "es" }: { idiomaInicial?: IdiomaPublico }) {
  const [idioma, setIdioma] = useState<IdiomaPublico>(idiomaInicial);
  useEffect(() => {
    setIdioma(idiomaDeLaListaDelNavegador(navigator.languages, navigator.language));
  }, []);
  const tx = TEXTOS_NO_ENCONTRADA[idioma];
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
