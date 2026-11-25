import Link from "next/link";
import { AyudaIndice } from "./indice";
import { AyudaMarkdown } from "./markdown";
import { AyudaVideo } from "./video";
import { idDeYoutube } from "@/lib/ayuda/contenido";
import {
  AYUDA_BASE_PANEL,
  AYUDA_NOMBRE,
  AYUDA_NOMBRE_CORTO,
  AYUDA_WHATSAPP_E164,
  agruparPorCapitulo,
  anclaCapitulo,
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
  const capitulos = agruparPorCapitulo(articulos);
  const panel = base === AYUDA_BASE_PANEL;
  return (
    <>
      <header className="cda-cabecera">
        <div className="cda-wrap">
          <h1 className="cda-titulo">{AYUDA_NOMBRE}</h1>
          <p className="cda-lede">
            Guías cortas, paso a paso, para sacarle provecho a DaleControl en tu clínica. Busca un tema o recorre los capítulos.
          </p>
          {capitulos.length > 0 && <AyudaIndice capitulos={capitulos} base={base} />}
        </div>
      </header>
      {capitulos.length === 0 && (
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
  const capituloHref = `${base}#${anclaCapitulo(articulo.capitulo)}`;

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
                  <Link href={capituloHref}>{articulo.capituloTitulo}</Link>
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
                <summary>Más de «{articulo.capituloTitulo}»</summary>
                <ListaCapitulo hermanos={hermanos} actual={articulo.slug} base={base} />
                <Link href={base} className="cda-lateral__todo">Ver todos los capítulos</Link>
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
            <aside className="cda-lateral" aria-label={`Artículos de «${articulo.capituloTitulo}»`}>
              <p className="cda-lateral__titulo">
                {articulo.capitulo}. {articulo.capituloTitulo}
              </p>
              <ListaCapitulo hermanos={hermanos} actual={articulo.slug} base={base} />
              <Link href={base} className="cda-lateral__todo">Todos los capítulos</Link>
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}

