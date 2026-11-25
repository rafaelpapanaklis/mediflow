import Link from "next/link";
import { AyudaIndice } from "./indice";
import { AyudaMarkdown } from "./markdown";
import { AyudaVideo } from "./video";
import { IconoDeCapitulo } from "./icono-capitulo";
import { LateralFijo } from "./lateral-fijo";
import { idDeYoutube } from "@/lib/ayuda/contenido";
import {
  agruparEnCategorias,
  cuantosArticulos,
  nombreDeCategoria,
  rutaCategoria,
  slugDeCategoria,
  type CategoriaAyuda,
} from "@/lib/ayuda/capitulos";
import {
  AYUDA_BASE_PANEL,
  AYUDA_NOMBRE,
  AYUDA_NOMBRE_CORTO,
  AYUDA_WHATSAPP_E164,
  agruparPorCapitulo,
  vecinos,
  type AyudaArticulo,
  type AyudaBase,
  type AyudaTarjeta,
} from "@/lib/ayuda/tipos";

// Las dos vistas del Centro de Ayuda. Server components: el texto sale en el
// HTML del servidor. La página pública y la del panel montan las MISMAS
// vistas; solo cambian `base` (a dónde van las ligas) y el cierre
// «¿No se resolvió?» (Soporte en el panel, WhatsApp y prueba en público).

const fecha = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Mexico_City" });

export function AyudaIndiceVista({
  articulos,
  base,
  ok,
}: {
  articulos: AyudaTarjeta[];
  base: AyudaBase;
  ok: boolean;
}) {
  const categorias = agruparEnCategorias(articulos);
  const panel = base === AYUDA_BASE_PANEL;
  return (
    <>
      <header className="cda-cabecera">
        <div className="cda-wrap">
          <h1 className="cda-titulo">{AYUDA_NOMBRE}</h1>
          <p className="cda-lede">
            Guías cortas, paso a paso, para sacarle provecho a DaleControl en tu clínica. Busca un tema o elige una categoría.
          </p>
          <AyudaIndice categorias={categorias} base={base} />
        </div>
      </header>
      {articulos.length === 0 && (
        <div className="cda-wrap">
          <div className="cda-vacio" role="status">
            <p className="cda-vacio__titulo">{ok ? "Muy pronto, los primeros artículos" : "No pudimos cargar los artículos"}</p>
            <p className="cda-vacio__texto">
              {ok
                ? "Estamos preparando las guías del Centro de Ayuda. Mientras tanto, escríbenos y te ayudamos."
                : "Vuelve a intentarlo en unos minutos. Si es urgente, escríbenos y te ayudamos."}
            </p>
            <div className="cda-contacto__botones" style={{ justifyContent: "center", marginTop: 18 }}>
              <Contactos panel={panel} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function Contactos({ panel, articulo }: { panel: boolean; articulo?: AyudaArticulo }) {
  if (panel) {
    return (
      <Link href="/dashboard/soporte" className="cda-boton cda-boton--principal">
        Abrir un ticket de soporte
      </Link>
    );
  }
  const texto = articulo
    ? `Hola, leí «${articulo.numero} ${articulo.titulo}» en el Centro de Ayuda de DaleControl y tengo una duda.`
    : "Hola, tengo una duda sobre DaleControl.";
  return (
    <>
      <a
        href={`https://wa.me/${AYUDA_WHATSAPP_E164}?text=${encodeURIComponent(texto)}`}
        className="cda-boton cda-boton--principal"
        target="_blank"
        rel="noopener noreferrer"
      >
        Escríbenos por WhatsApp
      </a>
      <Link href="/signup" className="cda-boton">
        Prueba DaleControl
      </Link>
    </>
  );
}

function ListaCapitulo({ hermanos, actual, base }: { hermanos: AyudaTarjeta[]; actual: string; base: AyudaBase }) {
  return (
    <ol className="cda-lateral__lista">
      {hermanos.map((h) => (
        <li key={h.slug}>
          <Link
            href={`${base}/${h.slug}`}
            className="cda-lateral__liga"
            aria-current={h.slug === actual ? "page" : undefined}
            prefetch={false}
          >
            <span className="cda-lateral__num">{h.numero}</span>
            <span>{h.titulo}</span>
          </Link>
        </li>
      ))}
    </ol>
  );
}

export function AyudaArticuloVista({
  articulo,
  todos,
  base,
}: {
  articulo: AyudaArticulo;
  todos: AyudaTarjeta[];
  base: AyudaBase;
}) {
  const panel = base === AYUDA_BASE_PANEL;
  const { anterior, siguiente } = vecinos(todos, articulo.slug);
  const hermanos = agruparPorCapitulo(todos).find((c) => c.capitulo === articulo.capitulo)?.articulos ?? [];
  const videoId = idDeYoutube(articulo.video);
  const capituloHref = rutaCategoria(base, slugDeCategoria(articulo));
  const capituloNombre = nombreDeCategoria(articulo);

  return (
    <div className="cda-articulo">
      <div className="cda-wrap">
        <div className="cda-rejilla">
          <article className="cda-principal">
            <nav aria-label="Migas de pan">
              <ol className="cda-migas">
                <li>
                  <Link href={base}>{AYUDA_NOMBRE_CORTO}</Link>
                </li>
                <li className="cda-migas__sep" aria-hidden="true">›</li>
                <li>
                  <Link href={capituloHref}>{capituloNombre}</Link>
                </li>
                <li className="cda-migas__sep" aria-hidden="true">›</li>
                <li aria-current="page">{articulo.titulo}</li>
              </ol>
            </nav>

            <span className="cda-articulo__numero">{articulo.numero}</span>
            <h1 className="cda-titulo">{articulo.titulo}</h1>
            <p className="cda-lede">{articulo.resumen}</p>
            <p className="cda-articulo__meta">
              Actualizado el <time dateTime={articulo.updatedAt}>{fecha.format(new Date(articulo.updatedAt))}</time>
            </p>

            {hermanos.length > 1 && (
              <details className="cda-plegable">
                <summary>Más de «{capituloNombre}»</summary>
                <ListaCapitulo hermanos={hermanos} actual={articulo.slug} base={base} />
                <Link href={capituloHref} className="cda-lateral__todo">Ver la categoría</Link>
              </details>
            )}

            {videoId && <AyudaVideo id={videoId} titulo={articulo.titulo} />}

            <AyudaMarkdown content={articulo.contentMd} base={base} />

            {(anterior || siguiente) && (
              <nav className="cda-vecinos" aria-label="Artículo anterior y siguiente">
                {anterior ? (
                  <Link href={`${base}/${anterior.slug}`} className="cda-vecino" prefetch={false}>
                    <span className="cda-vecino__rotulo">← Anterior · {anterior.numero}</span>
                    <span className="cda-vecino__titulo">{anterior.titulo}</span>
                  </Link>
                ) : (
                  <span />
                )}
                {siguiente && (
                  <Link href={`${base}/${siguiente.slug}`} className="cda-vecino cda-vecino--siguiente" prefetch={false}>
                    <span className="cda-vecino__rotulo">Siguiente · {siguiente.numero} →</span>
                    <span className="cda-vecino__titulo">{siguiente.titulo}</span>
                  </Link>
                )}
              </nav>
            )}

            <section className="cda-contacto" aria-labelledby="cda-contacto-t">
              <div style={{ minWidth: 0 }}>
                <h2 id="cda-contacto-t" className="cda-contacto__titulo">¿No se resolvió? Escríbenos</h2>
                <p className="cda-contacto__texto">
                  {panel
                    ? `Abre un ticket en Soporte y cuéntanos qué pasó. Si nos dices que vienes del artículo ${articulo.numero}, vamos directo al punto.`
                    : "Mándanos un WhatsApp con tu duda y te ayudamos. Y si todavía no usas DaleControl, pruébalo con tu equipo."}
                </p>
              </div>
              <div className="cda-contacto__botones">
                <Contactos panel={panel} articulo={articulo} />
              </div>
            </section>
          </article>

          {hermanos.length > 0 && (
            <LateralFijo etiqueta={`Artículos de «${capituloNombre}»`}>
              <p className="cda-lateral__titulo">
                <Link href={capituloHref}>
                  {articulo.capitulo}. {capituloNombre}
                </Link>
              </p>
              <ListaCapitulo hermanos={hermanos} actual={articulo.slug} base={base} />
              <Link href={base} className="cda-lateral__todo">Todas las categorías</Link>
            </LateralFijo>
          )}
        </div>
      </div>
    </div>
  );
}


/** /ayuda/c/<slug>: migas, nombre, descripción y la lista de sus artículos en orden. */
export function AyudaCategoriaVista({ categoria: c, base }: { categoria: CategoriaAyuda; base: AyudaBase }) {
  const panel = base === AYUDA_BASE_PANEL;
  return (
    <div className="cda-articulo">
      <div className="cda-wrap">
        <div className="cda-principal cda-principal--ancha">
          <nav aria-label="Migas de pan">
            <ol className="cda-migas">
              <li>
                <Link href={base}>{AYUDA_NOMBRE_CORTO}</Link>
              </li>
              <li className="cda-migas__sep" aria-hidden="true">›</li>
              <li aria-current="page">{c.nombre}</li>
            </ol>
          </nav>

          <div className="cda-categoria-cab">
            <span className="cda-categoria__icono cda-categoria__icono--grande">
              <IconoDeCapitulo icono={c.icono} size={24} />
            </span>
            <span className="cda-articulo__numero">Categoría {c.numero}</span>
          </div>
          <h1 className="cda-titulo">{c.nombre}</h1>
          {c.descripcion && <p className="cda-lede">{c.descripcion}</p>}
          <p className="cda-articulo__meta">{cuantosArticulos(c.articulos.length)}</p>

          <ol className="cda-resultados cda-resultados--categoria" aria-label={`Artículos de ${c.nombre}`}>
            {c.articulos.map((a) => (
              <li key={a.slug}>
                <Link href={`${base}/${a.slug}`} className="cda-fila" prefetch={false}>
                  <span className="cda-fila__num">{a.numero}</span>
                  <span className="cda-fila__cuerpo">
                    <span className="cda-fila__titulo">{a.titulo}</span>
                    <span className="cda-fila__resumen">{a.resumen}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ol>

          <p style={{ marginTop: 20 }}>
            <Link href={base} className="cda-lateral__todo">← Todas las categorías</Link>
          </p>

          <section className="cda-contacto" aria-labelledby="cda-contacto-t">
            <div style={{ minWidth: 0 }}>
              <h2 id="cda-contacto-t" className="cda-contacto__titulo">¿No encuentras lo que buscas?</h2>
              <p className="cda-contacto__texto">
                {panel
                  ? "Abre un ticket en Soporte y cuéntanos qué necesitas."
                  : "Mándanos un WhatsApp con tu duda y te ayudamos. Y si todavía no usas DaleControl, pruébalo con tu equipo."}
              </p>
            </div>
            <div className="cda-contacto__botones">
              <Contactos panel={panel} />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
