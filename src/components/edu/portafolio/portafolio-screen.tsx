"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArrowDown, ArrowLeft, ArrowUp, Printer } from "lucide-react";
import {
  EDU_PORTAFOLIO_MAX_CASOS,
  eduPortafolioAlternar,
  eduPortafolioFotoEntra,
  eduPortafolioHojas,
  eduPortafolioLeerSeleccion,
  eduPortafolioMover,
  eduPortafolioPares,
  eduPortafolioPeriodo,
  eduPortafolioSeleccionInicial,
  type EduPortafolioCaso,
  type EduPortafolioData,
} from "@/lib/edu/portafolio-core";
import {
  EduPortafolioDocumento,
  type EduPortafolioFotoEstado,
} from "@/components/edu/portafolio/portafolio-documento";

/**
 * LA PANTALLA DEL PORTAFOLIO.
 *
 * A la izquierda se ELIGE (qué casos entran y en qué orden); a la derecha
 * está el DOCUMENTO tal como va a salir, hoja por hoja. El único botón
 * lleno es «Imprimir o guardar como PDF»: abre el diálogo del navegador, que
 * es donde se imprime o se guarda el PDF.
 *
 * 🔴 LA SELECCIÓN SE GUARDA EN ESTE NAVEGADOR (localStorage), no en la
 * cuenta: son solo los identificadores de los casos y su orden —ni un dato
 * del paciente—. En otro equipo se empieza de la selección por defecto.
 * Guardarla en la cuenta pediría una tabla nueva, y no se inventó una.
 */

const CLAVE = "dc-edu-portafolio:v1:";

interface Props {
  data: EduPortafolioData;
  volver: { href: string; label: string } | null;
}

function fotosDelCaso(caso: EduPortafolioCaso, incluirRestringidas: boolean): number {
  const visibles = caso.fotos.filter((f) => eduPortafolioFotoEntra(f.photoType, incluirRestringidas));
  const { pares, proceso } = eduPortafolioPares(visibles);
  return proceso.length + pares.reduce((n, p) => n + (p.antes ? 1 : 0) + (p.despues ? 1 : 0), 0);
}

function urlsDelDocumento(casos: EduPortafolioCaso[], incluirRestringidas: boolean): string[] {
  const out: string[] = [];
  for (const caso of casos) {
    const visibles = caso.fotos.filter((f) => eduPortafolioFotoEntra(f.photoType, incluirRestringidas));
    const { pares, proceso } = eduPortafolioPares(visibles);
    for (const p of pares) {
      if (p.antes) out.push(`${p.antes.id}|${p.antes.url}`);
      if (p.despues) out.push(`${p.despues.id}|${p.despues.url}`);
    }
    for (const f of proceso) out.push(`${f.id}|${f.url}`);
  }
  return out;
}

export function EduPortafolioScreen({ data, volver }: Props) {
  const router = useRouter();
  const ruta = usePathname();
  const [pidiendoComentarios, startComentarios] = useTransition();
  // Lo que se pidió con la casilla, para que se marque AL INSTANTE mientras
  // el servidor contesta (tarda unos segundos: vuelve a armar el portafolio).
  const [comentariosPedidos, setComentariosPedidos] = useState<boolean | null>(null);
  const elegibles = useMemo(() => data.casos.map((c) => c.id), [data.casos]);
  const porDefecto = useMemo(() => eduPortafolioSeleccionInicial(data.casos), [data.casos]);

  const [orden, setOrden] = useState<string[]>(porDefecto);
  // Solo se guarda lo que la persona TOCÓ: si nunca eligió nada, la próxima
  // vez vuelve a ver la selección por defecto, con sus casos nuevos.
  const [tocada, setTocada] = useState(false);
  const [sinEspera, setSinEspera] = useState(false);
  const [restringidas, setRestringidas] = useState(false);
  const [fotos, setFotos] = useState<Record<string, EduPortafolioFotoEstado>>({});

  // ── La selección guardada en este navegador ───────────────────────────
  useEffect(() => {
    try {
      const guardada = eduPortafolioLeerSeleccion(
        window.localStorage.getItem(CLAVE + data.studentId),
        elegibles,
      );
      if (guardada) setOrden(guardada);
    } catch {
      // Sin almacenamiento (modo privado estricto): se trabaja con la de por defecto.
    }
  }, [data.studentId, elegibles]);

  useEffect(() => {
    if (!tocada) return;
    try {
      window.localStorage.setItem(CLAVE + data.studentId, JSON.stringify({ orden }));
    } catch {
      // Ver arriba.
    }
  }, [tocada, orden, data.studentId]);

  const cambiar = useCallback((hacer: (o: string[]) => string[]) => {
    setTocada(true);
    setOrden(hacer);
  }, []);

  const restablecer = useCallback(() => {
    setTocada(false);
    setOrden(porDefecto);
    try {
      window.localStorage.removeItem(CLAVE + data.studentId);
    } catch {
      // Ver arriba.
    }
  }, [porDefecto, data.studentId]);

  const incluir = data.puedeIncluirRestringidas && restringidas;
  const porId = useMemo(() => new Map(data.casos.map((c) => [c.id, c])), [data.casos]);
  const dentro = useMemo(
    () => orden.map((id) => porId.get(id)).filter((c): c is EduPortafolioCaso => Boolean(c)),
    [orden, porId],
  );
  const fuera = useMemo(() => data.casos.filter((c) => !orden.includes(c.id)), [data.casos, orden]);
  const hojas = useMemo(
    () => eduPortafolioHojas(data, orden, { incluirRestringidas: incluir }),
    [data, orden, incluir],
  );

  // ── Las fotos: no se imprime hasta que están todas ────────────────────
  const claves = useMemo(() => urlsDelDocumento(dentro, incluir), [dentro, incluir]);
  const onFoto = useCallback((id: string, estado: EduPortafolioFotoEstado, url: string) => {
    const clave = `${id}|${url}`;
    setFotos((prev) => (prev[clave] === estado ? prev : { ...prev, [clave]: estado }));
  }, []);
  const listas = claves.filter((k) => fotos[k] === "ok").length;
  const rotas = claves.filter((k) => fotos[k] === "rota").length;
  const cargando = claves.length - listas - rotas;

  // Una foto que ni carga ni falla no puede dejar el botón apagado para
  // siempre: a los 25 s se deja imprimir con lo que haya.
  const firma = claves.join(",");
  useEffect(() => {
    setSinEspera(false);
    const t = window.setTimeout(() => setSinEspera(true), 25000);
    return () => window.clearTimeout(t);
  }, [firma]);

  const retenidas = dentro.reduce((n, c) => n + c.fotosRetenidas, 0);
  const lleno = orden.length >= EDU_PORTAFOLIO_MAX_CASOS;

  // ── Imprimir ──────────────────────────────────────────────────────────
  // El renglón «Exportó» sale UNA vez por cada apertura del diálogo de
  // impresión, venga del botón o de Ctrl+P / el menú del navegador
  // (`beforeprint`). `enDialogo` evita el doble cuando el botón llama a
  // print() y el navegador dispara además `beforeprint`; `afterprint` lo
  // rearma para la siguiente vez.
  const carga = useRef({ orden, incluir, comentarios: data.comentariosIncluidos });
  useEffect(() => {
    carga.current = { orden, incluir, comentarios: data.comentariosIncluidos };
  }, [orden, incluir, data.comentariosIncluidos]);
  const enDialogo = useRef(false);

  const registrar = useCallback(() => {
    if (enDialogo.current) return;
    enDialogo.current = true;
    // No se espera: si la red falla, el estudiante igual se lleva su documento.
    try {
      void fetch(`/api/instituto/portafolio/${data.studentId}/exportar`, {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          caseIds: carga.current.orden,
          conRestringidas: carga.current.incluir,
          conComentarios: carga.current.comentarios,
        }),
      }).catch(() => undefined);
    } catch {
      // Sin red no hay renglón; el documento sale igual.
    }
  }, [data.studentId]);

  useEffect(() => {
    const antes = () => registrar();
    const despues = () => {
      enDialogo.current = false;
    };
    window.addEventListener("beforeprint", antes);
    window.addEventListener("afterprint", despues);
    return () => {
      window.removeEventListener("beforeprint", antes);
      window.removeEventListener("afterprint", despues);
    };
  }, [registrar]);

  const imprimir = useCallback(() => {
    // El renglón sale ANTES de abrir el diálogo.
    registrar();
    // El navegador propone el título de la pestaña como nombre del PDF.
    const antes = document.title;
    document.title = `Portafolio - ${data.estudiante} - ${data.matricula}`;
    const restaurar = () => {
      document.title = antes;
      window.removeEventListener("afterprint", restaurar);
    };
    window.addEventListener("afterprint", restaurar);
    window.print();
  }, [registrar, data.estudiante, data.matricula]);

  // Los comentarios del docente NO vienen con la página: al marcar la
  // casilla se vuelven a pedir al servidor con ?comentarios=1.
  const alternarComentarios = useCallback(
    (si: boolean) => {
      setFotos({});
      setComentariosPedidos(si);
      startComentarios(() => {
        router.replace(si ? `${ruta}?comentarios=1` : ruta, { scroll: false });
      });
    },
    [router, ruta],
  );

  const titulo = data.esPropio ? "Mi portafolio" : `Portafolio de ${data.estudiante}`;
  const totalFotos = claves.length;

  return (
    <div className="edu-page edu-pf-pagina">
      {/* El papel es carta y sin márgenes de navegador: los pone la hoja.
          Vive aquí y no en la hoja de estilos para que deje de valer en
          cuanto se sale de esta pantalla (el recibo y el corte imprimen con
          los márgenes de siempre). */}
      <style>{"@page { size: letter; margin: 0; }"}</style>

      <header className="edu-pagehead edu-pf-noprint">
        <div>
          {volver && (
            <Link href={volver.href} className="edu-btn edu-btn--quiet edu-btn--sm">
              <ArrowLeft size={15} />
              {volver.label}
            </Link>
          )}
          <h1 className="edu-page__title">{titulo}</h1>
          <p className="edu-page__lead">
            {data.esPropio
              ? "Tus casos, con sus fotos de antes y después, tus calificaciones y tus horas, en un documento listo para entregar. Elige qué casos entran y en qué orden."
              : "Sus casos, con fotos de antes y después, calificaciones y horas, en un documento listo para entregar. Elige qué casos entran y en qué orden."}
          </p>
        </div>
        <div className="edu-pagehead__actions">
          <button
            type="button"
            className="edu-btn edu-btn--primary"
            onClick={imprimir}
            disabled={cargando > 0 && !sinEspera}
          >
            <Printer size={15} />
            Imprimir o guardar como PDF
          </button>
        </div>
      </header>

      <div className="edu-pf">
        <aside className="edu-pf-panel edu-pf-noprint" aria-label="Qué entra en el portafolio">
          <div className="edu-pf-panel__estado" role="status">
            <span className="edu-count">
              {hojas.length} {hojas.length === 1 ? "hoja" : "hojas"} · {dentro.length}{" "}
              {dentro.length === 1 ? "caso" : "casos"} · {totalFotos}{" "}
              {totalFotos === 1 ? "foto" : "fotos"}
            </span>
            {cargando > 0 && (
              <span className="edu-pf-panel__cargando">
                Cargando fotos: {listas + rotas} de {totalFotos}
              </span>
            )}
          </div>

          {data.fotosCerradas && (
            <div className="edu-banner edu-banner--warn" role="status">
              <div>
                <p className="edu-banner__title">Con tu baja ya no puedes ver fotos de pacientes.</p>
                <p className="edu-banner__detail">
                  Pide a la dirección que genere tu portafolio. Si lo imprimes desde aquí, cada caso
                  dice «Fotos no disponibles para esta cuenta».
                </p>
              </div>
            </div>
          )}

          {rotas > 0 && (
            <div className="edu-banner edu-banner--warn" role="alert">
              <div>
                <p className="edu-banner__title">
                  {rotas === 1 ? "Una foto no se pudo cargar" : `${rotas} fotos no se pudieron cargar`}
                </p>
                <p className="edu-banner__detail">
                  Si llevas un rato en esta pantalla, sus enlaces caducaron. Vuelve a cargarlas antes
                  de imprimir.
                </p>
                <button
                  type="button"
                  className="edu-btn edu-btn--quiet edu-btn--sm"
                  onClick={() => {
                    setFotos({});
                    router.refresh();
                  }}
                >
                  Volver a cargar las fotos
                </button>
              </div>
            </div>
          )}

          <section className="edu-pf-grupo">
            <h2 className="edu-section__title">
              Casos que entran <span className="edu-section__n">{dentro.length}</span>
            </h2>
            <p className="edu-section__lead">
              Marca los que quieras presentar y ordénalos con las flechas. Así salen en el documento.
            </p>
            {dentro.length === 0 ? (
              <div className="edu-empty">
                <p className="edu-empty__title">Ningún caso marcado</p>
                <p className="edu-empty__detail">
                  {data.casos.length === 0
                    ? "Cuando haya casos terminados o en tratamiento, aparecerán aquí."
                    : "El documento sale solo con la portada y el resumen. Marca abajo los casos que quieras presentar."}
                </p>
              </div>
            ) : (
              <ol className="edu-pf-lista">
                {dentro.map((caso, i) => (
                  <li className="edu-pf-item edu-pf-item--on" key={caso.id}>
                    <ItemCaso
                      caso={caso}
                      numero={i + 1}
                      marcado
                      fotos={fotosDelCaso(caso, incluir)}
                      onCambio={() => cambiar((o) => eduPortafolioAlternar(o, caso.id))}
                    />
                    <span className="edu-pf-item__orden">
                      <button
                        type="button"
                        className="edu-iconbtn"
                        aria-label={`Subir el caso ${i + 1}`}
                        disabled={i === 0}
                        onClick={() => cambiar((o) => eduPortafolioMover(o, caso.id, -1))}
                      >
                        <ArrowUp size={17} />
                      </button>
                      <button
                        type="button"
                        className="edu-iconbtn"
                        aria-label={`Bajar el caso ${i + 1}`}
                        disabled={i === dentro.length - 1}
                        onClick={() => cambiar((o) => eduPortafolioMover(o, caso.id, 1))}
                      >
                        <ArrowDown size={17} />
                      </button>
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          {fuera.length > 0 && (
            <section className="edu-pf-grupo">
              <h2 className="edu-section__title">
                No entran <span className="edu-section__n">{fuera.length}</span>
              </h2>
              {lleno && (
                <p className="edu-section__lead">
                  El documento ya lleva {EDU_PORTAFOLIO_MAX_CASOS} casos, que es el tope. Quita uno
                  para añadir otro.
                </p>
              )}
              <ul className="edu-pf-lista">
                {fuera.map((caso) => (
                  <li className="edu-pf-item" key={caso.id}>
                    <ItemCaso
                      caso={caso}
                      numero={null}
                      marcado={false}
                      deshabilitado={lleno}
                      fotos={fotosDelCaso(caso, incluir)}
                      onCambio={() => cambiar((o) => eduPortafolioAlternar(o, caso.id))}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="edu-pf-panel__acciones">
            <button
              type="button"
              className="edu-btn edu-btn--quiet edu-btn--sm"
              onClick={restablecer}
            >
              Volver a la selección inicial
            </button>
          </div>

          <label className="edu-check">
            <input
              type="checkbox"
              checked={
                pidiendoComentarios && comentariosPedidos !== null
                  ? comentariosPedidos
                  : data.comentariosIncluidos
              }
              disabled={pidiendoComentarios || !data.hayComentarios}
              aria-busy={pidiendoComentarios}
              onChange={(e) => alternarComentarios(e.target.checked)}
            />
            <span className="edu-check__body">
              <span className="edu-check__label">Incluir comentarios del docente</span>
              <span className="edu-check__hint">
                {pidiendoComentarios
                  ? "Armando el documento…"
                  : data.hayComentarios
                  ? "Revisa que no mencionen al paciente por su nombre. Si lo encontramos, lo cambiamos por «[paciente]»."
                  : "Estos casos no tienen comentarios del docente."}
              </span>
            </span>
          </label>

          {data.puedeIncluirRestringidas && (
            <label className="edu-check">
              <input
                type="checkbox"
                checked={restringidas}
                onChange={(e) => setRestringidas(e.target.checked)}
              />
              <span className="edu-check__body">
                <span className="edu-check__label">Incluir fotos de rostro y sin clasificar</span>
                <span className="edu-check__hint">
                  Solo dirección puede hacerlo, y vale para esta impresión. Úsalo cuando el paciente
                  autorizó el uso de su imagen: este documento sale de la escuela.
                </span>
              </span>
            </label>
          )}

          <div className="edu-pf-notas">
            <p className="edu-note">
              El paciente nunca sale con su nombre: aparece con su folio, su sexo y su edad.
            </p>
            {data.egresadoConservaFotos && (
              <p className="edu-note">Como egresado conservas tu portafolio con las fotos de tus casos.</p>
            )}
            {data.fotosCerradas ? null : data.sinPermisoDeFotos ? (
              <p className="edu-note">
                Tu cuenta no tiene permiso para ver fotos clínicas, así que el documento sale sin
                ellas.
              </p>
            ) : (
              <p className="edu-note">
                {!data.puedeIncluirRestringidas && retenidas > 0
                  ? `${retenidas} ${retenidas === 1 ? "foto de estos casos no entra" : "fotos de estos casos no entran"} por ser de rostro o no tener tipo. `
                  : "Las fotos de rostro y las que no tienen tipo («Otra») no entran. "}
                {/* El egresado ya no abre la ficha del paciente: no se le manda a ella. */}
                {data.egresadoConservaFotos
                  ? "Si una foto «Otra» es de la boca, la dirección puede cambiarle el tipo."
                  : "Si una foto «Otra» es de la boca, cámbiale el tipo en la ficha del paciente, pestaña Fotos."}
              </p>
            )}
            {data.fotosSinCasoFuera > 0 && (
              <p className="edu-note">
                {data.fotosSinCasoFuera === 1
                  ? "Una foto subida sin caso no entra"
                  : `${data.fotosSinCasoFuera} fotos subidas sin caso no entran`}
                : su paciente tiene más de un caso o la foto no es de las fechas del caso.
                {data.egresadoConservaFotos ? "" : " Para que una foto entre, súbela ligada a su caso."}
              </p>
            )}
            {data.fotosTruncadas && (
              <p className="edu-note">
                Estos casos tienen más fotos de las que se pueden cargar de una vez: las más
                recientes pueden no salir.
              </p>
            )}
            <p className="edu-note">
              Lo que marcas se queda guardado en este navegador. En otro equipo empiezas con los
              casos terminados más recientes.
            </p>
          </div>
        </aside>

        <EduPortafolioDocumento
          data={data}
          hojas={hojas}
          incluirRestringidas={incluir}
          onFoto={onFoto}
        />
      </div>
    </div>
  );
}

function ItemCaso({
  caso,
  numero,
  marcado,
  deshabilitado = false,
  fotos,
  onCambio,
}: {
  caso: EduPortafolioCaso;
  numero: number | null;
  marcado: boolean;
  deshabilitado?: boolean;
  fotos: number;
  onCambio: () => void;
}) {
  const detalle = [
    caso.evaluacion
      ? `Calificación ${caso.evaluacion.puntaje} / ${caso.evaluacion.escalaMax}`
      : caso.terminado
        ? "Sin calificar"
        : caso.statusLabel,
    fotos === 0 ? "sin fotos" : fotos === 1 ? "1 foto" : `${fotos} fotos`,
  ].join(" · ");
  return (
    <label className="edu-pf-item__marca">
      <input type="checkbox" checked={marcado} disabled={deshabilitado} onChange={onCambio} />
      <span className="edu-pf-item__texto">
        <span className="edu-pf-item__titulo">
          {numero !== null && <span className="edu-pf-item__n">{numero}</span>}
          {caso.procedimiento ?? "Sin procedimiento registrado"}
        </span>
        <span className="edu-pf-item__sub">
          {caso.folio} · {eduPortafolioPeriodo(caso)}
        </span>
        <span className="edu-pf-item__sub">{detalle}</span>
      </span>
    </label>
  );
}
