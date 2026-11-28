import Link from "next/link";
import type { ReactNode } from "react";

/**
 * Las piezas de la portada del docente, del estudiante y de caja: un bloque
 * con su cifra, una lista corta, «Ver todo» y el estado vacío. Son de
 * servidor (sin estado): todo les llega resuelto.
 *
 * El CSS vive en tema/inicio-por-rol.css; lo demás (etiquetas, botones,
 * enlaces, texto de vacío) son las piezas del tema.
 */

/** El filo de la izquierda: el mismo semáforo del tablero de Dirección. */
export type EduIxrTono = "actuar" | "vigilar" | "ok" | null;

export function EduIxrBloque({
  id,
  titulo,
  tono = null,
  verTodo,
  children,
}: {
  id: string;
  titulo: string;
  tono?: EduIxrTono;
  verTodo?: { href: string; label?: string } | null;
  children: ReactNode;
}) {
  return (
    <section
      className={`edu-ixr__bloque ${tono ? `edu-ixr__bloque--${tono}` : ""}`}
      aria-labelledby={id}
    >
      <header className="edu-ixr__head">
        <h2 className="edu-section__title" id={id}>
          {titulo}
        </h2>
        {verTodo && (
          <Link href={verTodo.href} className="edu-link edu-ixr__todo">
            {verTodo.label ?? "Ver todo"}
          </Link>
        )}
      </header>
      {children}
    </section>
  );
}

/** El número grande con su frase al lado. */
export function EduIxrCifra({ valor, children }: { valor: ReactNode; children?: ReactNode }) {
  return (
    <p className="edu-ixr__cifra">
      <span className="edu-ixr__num">{valor}</span>
      {children && <span className="edu-ixr__apoyo">{children}</span>}
    </p>
  );
}

export function EduIxrLista({ children }: { children: ReactNode }) {
  return <ul className="edu-ixr__lista">{children}</ul>;
}

/** Un renglón. Con `href` es un enlace entero; sin él (no puede abrir la
 *  ficha), texto. */
export function EduIxrFila({
  href,
  nombre,
  detalle,
  derecha,
}: {
  href?: string | null;
  nombre: ReactNode;
  detalle?: ReactNode;
  derecha?: ReactNode;
}) {
  const dentro = (
    <>
      <span className="edu-ixr__texto">
        <span className="edu-ixr__nombre">{nombre}</span>
        {detalle && <span className="edu-ixr__sub">{detalle}</span>}
      </span>
      {derecha && <span className="edu-ixr__der">{derecha}</span>}
    </>
  );
  return (
    <li>
      {href ? (
        <Link href={href} className="edu-ixr__fila edu-ixr__fila--liga">
          {dentro}
        </Link>
      ) : (
        <div className="edu-ixr__fila">{dentro}</div>
      )}
    </li>
  );
}

export function EduIxrVacio({ titulo, children }: { titulo: string; children?: ReactNode }) {
  return (
    <div className="edu-ixr__vacio">
      <p className="edu-empty__title">{titulo}</p>
      {children && <p className="edu-empty__detail">{children}</p>}
    </div>
  );
}

/** Cuando la lectura de un bloque falló: se dice, y se deja la puerta. */
export function EduIxrSinDatos({ href, donde }: { href: string; donde: string }) {
  return (
    <div className="edu-ixr__vacio" role="status">
      <p className="edu-empty__title">No pudimos cargar esto</p>
      <p className="edu-empty__detail">
        Recarga la página o ábrelo en{" "}
        <Link href={href} className="edu-link">
          {donde}
        </Link>
        .
      </p>
    </div>
  );
}
