import type { TFunction } from "@/i18n/t";
import { variantesParaSlug } from "@/lib/barber/blog/anuncios";
import { planDeAnuncios, type SeccionBlog } from "@/lib/barber/blog/secciones";
import { AnuncioBlog } from "./anuncio";
import { BarberBlogMarkdown } from "./markdown";

/* ═══════════════════════════════════════════════════════════════════════
   El cuerpo del artículo: intro + secciones `##`, con los 2 anuncios
   insertados donde dice planDeAnuncios() (franja antes de la 2.ª sección,
   grande a media lectura). Cada `##` se pinta aquí con su id para la tabla
   de contenido; el resto de cada sección lo pinta el Markdown.
   ═══════════════════════════════════════════════════════════════════════ */

export function ArticuloCuerpo({
  t,
  slug,
  titulo,
  secciones,
  from,
  planDelBot,
  enlaceVivo,
}: {
  t: TFunction;
  slug: string;
  titulo: string;
  secciones: SeccionBlog[];
  from: string;
  planDelBot: string | null;
  /** ¿El artículo con este slug ya está publicado? (sin él, todo enlace vale) */
  enlaceVivo?: (slug: string) => boolean;
}) {
  const plan = planDeAnuncios(secciones);
  const variantes = variantesParaSlug(slug);
  const comun = { t, slug, tituloArticulo: titulo, from, planDelBot };

  const anunciosEn = (i: number) => (
    <>
      {plan.franja === i ? <AnuncioBlog {...comun} posicion="franja" variante={variantes.franja} /> : null}
      {plan.grande === i ? <AnuncioBlog {...comun} posicion="grande" variante={variantes.grande} /> : null}
    </>
  );

  return (
    <div className="dcbb-prose">
      {secciones.map((s, i) => (
        <div key={s.id ?? `intro-${i}`} className="dcbb-seccion">
          {anunciosEn(i)}
          {s.titulo !== null && s.id !== null ? <h2 id={s.id}>{s.titulo}</h2> : null}
          <BarberBlogMarkdown md={s.md} enlaceVivo={enlaceVivo} />
        </div>
      ))}
      {anunciosEn(secciones.length)}
    </div>
  );
}
