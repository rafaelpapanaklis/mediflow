"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { buscarEnCategorias, cuantosArticulos, rutaCategoria, type CategoriaAyuda } from "@/lib/ayuda/capitulos";
import type { AyudaBase } from "@/lib/ayuda/tipos";
import { IconoDeCapitulo } from "./icono-capitulo";

// Portada del Centro de Ayuda (rediseño por categorías, Rafael 25-nov-2026):
//  · caja vacía → rejilla de CATEGORÍAS (los capítulos), cada una con su
//    número, nombre, una línea, ícono y «N artículos»; las que todavía no
//    tienen artículos salen atenuadas con «Próximamente» y sin liga;
//  · al escribir → LISTA de resultados de TODOS los artículos, con su
//    categoría al lado.
// Es componente de cliente por el buscador, pero Next lo pinta en el servidor
// con la caja vacía: el HTML trae la rejilla con sus ligas a cada categoría.
export function AyudaIndice({ categorias, base }: { categorias: CategoriaAyuda[]; base: AyudaBase }) {
  const [consulta, setConsulta] = useState("");
  const idCampo = useId();
  const buscando = consulta.trim().length > 0;

  // Índice del TEXTO de los artículos (/ayuda/buscar): se pide la primera vez
  // que alguien escribe, una sola vez. Mientras llega (o si falla), se busca
  // en título, resumen y keywords, que ya están aquí.
  const [cuerpos, setCuerpos] = useState<Record<string, string> | null>(null);
  const pedido = useRef(false);
  useEffect(() => {
    if (!buscando || pedido.current) return;
    pedido.current = true;
    fetch("/ayuda/buscar")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (j && typeof j === "object") setCuerpos(j as Record<string, string>); })
      .catch(() => {});
  }, [buscando]);

  const resultados = useMemo(() => buscarEnCategorias(categorias, consulta, cuerpos), [categorias, consulta, cuerpos]);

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
          ? resultados.length === 0
            ? `No encontramos artículos con «${consulta.trim()}». Prueba con otra palabra.`
            : `${cuantosArticulos(resultados.length)} con «${consulta.trim()}»`
          : ""}
      </p>

      {buscando ? (
        <ul className="cda-resultados" aria-label="Resultados de la búsqueda">
          {resultados.map(({ articulo: a, categoria: c, soloEnTexto }) => (
            <li key={a.slug}>
              <Link href={`${base}/${a.slug}`} className="cda-fila" prefetch={false}>
                <span className="cda-fila__num">{a.numero}</span>
                <span className="cda-fila__cuerpo">
                  <span className="cda-fila__titulo">{a.titulo}</span>
                  <span className="cda-fila__resumen">{a.resumen}</span>
                  {soloEnTexto && <span className="cda-fila__nota">Se menciona dentro del artículo</span>}
                </span>
                <span className="cda-fila__categoria">{c.nombre}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="cda-categorias" aria-label="Categorías">
          {categorias.map((c) => {
            const cuerpo = (
              <>
                <span className="cda-categoria__icono">
                  <IconoDeCapitulo icono={c.icono} />
                </span>
                <span className="cda-categoria__num">{c.numero}</span>
                <span className="cda-categoria__nombre">{c.nombre}</span>
                {c.descripcion && <span className="cda-categoria__desc">{c.descripcion}</span>}
                <span className="cda-categoria__cuenta">{c.activa ? cuantosArticulos(c.articulos.length) : "Próximamente"}</span>
              </>
            );
            return (
              <li key={c.slug}>
                {c.activa ? (
                  <Link href={rutaCategoria(base, c.slug)} className="cda-categoria" prefetch={false}>
                    {cuerpo}
                  </Link>
                ) : (
                  <div className="cda-categoria cda-categoria--pronto" aria-disabled="true">
                    {cuerpo}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
