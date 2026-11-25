"use client";

import Link from "next/link";
import { useId, useMemo, useState } from "react";
import { anclaCapitulo, coincide, type AyudaBase, type AyudaCapitulo } from "@/lib/ayuda/tipos";

// Índice por capítulos + buscador. Es componente de cliente por el buscador,
// pero Next lo pinta COMPLETO en el servidor (con la consulta vacía), así que
// el HTML que lee Google trae todos los títulos y resúmenes. Buscar solo
// oculta tarjetas: no hay viaje al servidor ni a la base por cada tecla.
export function AyudaIndice({ capitulos, base }: { capitulos: AyudaCapitulo[]; base: AyudaBase }) {
  const [consulta, setConsulta] = useState("");
  const idCampo = useId();

  const filtrados = useMemo(() => {
    if (!consulta.trim()) return capitulos;
    return capitulos
      .map((c) => ({ ...c, articulos: c.articulos.filter((a) => coincide(a, consulta)) }))
      .filter((c) => c.articulos.length > 0);
  }, [capitulos, consulta]);

  const total = filtrados.reduce((n, c) => n + c.articulos.length, 0);
  const buscando = consulta.trim().length > 0;

  return (
    <>
      <form className="cda-buscador" role="search" onSubmit={(e) => e.preventDefault()}>
        <label htmlFor={idCampo} className="sr-only">
          Buscar en el Centro de Ayuda
        </label>
        <svg className="cda-buscador__icono" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          id={idCampo}
          className="cda-buscador__campo"
          type="search"
          inputMode="search"
          autoComplete="off"
          placeholder="Busca: agenda, cobrar, WhatsApp…"
          value={consulta}
          onChange={(e) => setConsulta(e.target.value)}
        />
        {buscando && (
          <button type="button" className="cda-buscador__limpiar" aria-label="Borrar la búsqueda" onClick={() => setConsulta("")}>
            ×
          </button>
        )}
      </form>
      <p className="cda-buscador__estado" aria-live="polite">
        {buscando
          ? total === 0
            ? `No encontramos artículos con «${consulta.trim()}». Prueba con otra palabra.`
            : `${total} ${total === 1 ? "artículo" : "artículos"} con «${consulta.trim()}»`
          : ""}
      </p>

      <div className="cda-capitulos">
        {filtrados.map((c) => (
          <section key={c.capitulo} id={anclaCapitulo(c.capitulo)} className="cda-capitulo" aria-labelledby={`${anclaCapitulo(c.capitulo)}-t`}>
            <h2 id={`${anclaCapitulo(c.capitulo)}-t`} className="cda-capitulo__titulo">
              <span className="cda-capitulo__num">{c.capitulo}.</span>
              <span>{c.titulo}</span>
            </h2>
            <ul className="cda-lista">
              {c.articulos.map((a) => (
                <li key={a.slug}>
                  <Link href={`${base}/${a.slug}`} className="cda-tarjeta" prefetch={false}>
                    <span className="cda-tarjeta__num">{a.numero}</span>
                    <span className="cda-tarjeta__cuerpo">
                      <span className="cda-tarjeta__titulo">{a.titulo}</span>
                      <span className="cda-tarjeta__resumen">{a.resumen}</span>
                      {a.conVideo && (
                        <span className="cda-tarjeta__video">
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l10.6-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14Z" />
                          </svg>
                          Con video
                        </span>
                      )}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}
