"use client";

import { useEffect, useRef, useState } from "react";
import { EDU_PHOTO_STAGE_LABELS } from "@/lib/edu/types";
import {
  EDU_PORTAFOLIO_LEYENDA,
  EDU_PORTAFOLIO_LEYENDA_CORTA,
  EDU_PORTAFOLIO_TITULO,
  eduPortafolioFotoEntra,
  eduPortafolioFotoRotulo,
  eduPortafolioPares,
  eduPortafolioPeriodo,
  type EduPortafolioBloque,
  type EduPortafolioCaso,
  type EduPortafolioCriterio,
  type EduPortafolioData,
  type EduPortafolioEvaluacion,
  type EduPortafolioFoto,
  type EduPortafolioHoja,
} from "@/lib/edu/portafolio-core";

/**
 * LA PLANTILLA DEL PORTAFOLIO — una sola, para la pantalla, el papel y el PDF.
 *
 * Cada `.edu-pf-hoja` es UNA hoja carta. Qué va en cada una lo decide
 * `eduPortafolioHojas` (portafolio-core.ts), no el navegador: por eso un
 * caso o una foto nunca se parten, y cada hoja lleva su encabezado y su pie
 * con «Hoja 3 de 8» sin depender de lo que cada navegador sepa imprimir en
 * los márgenes.
 *
 * En pantalla ancha la hoja se ve como papel, a escala; en un teléfono se
 * lee corrida. Al imprimir mide 8.5 × 11 in exactos (funcion-portafolio.css).
 */

export type EduPortafolioFotoEstado = "ok" | "rota";
/** `url` identifica el intento: al renovar los enlaces, la foto se vuelve a contar. */
export type EduPortafolioOnFoto = (id: string, estado: EduPortafolioFotoEstado, url: string) => void;

interface DocumentoProps {
  data: EduPortafolioData;
  hojas: EduPortafolioHoja[];
  incluirRestringidas: boolean;
  onFoto: EduPortafolioOnFoto;
}

export function EduPortafolioDocumento({ data, hojas, incluirRestringidas, onFoto }: DocumentoProps) {
  const total = hojas.length;
  const casosEnDocumento = hojas.filter((h) => h.tipo === "caso").length;
  // En qué hoja cae cada caso, para el índice.
  const hojaDeCaso = new Map<string, number>();
  hojas.forEach((h, i) => {
    if (h.tipo === "caso") hojaDeCaso.set(h.caso.id, i + 1);
  });

  return (
    <div className="edu-pf-doc">
      {hojas.map((hoja, i) => {
        const n = i + 1;
        if (hoja.tipo === "portada") {
          return (
            <section className="edu-pf-hoja edu-pf-hoja--portada" key="portada" aria-label="Portada">
              <div className="edu-pf-hoja__in">
                <Portada data={data} casos={casosEnDocumento} />
              </div>
            </section>
          );
        }
        const clave =
          hoja.tipo === "resumen" ? `resumen-${n}` : `${hoja.tipo}-${hoja.caso.id}-${n}`;
        return (
          <section className="edu-pf-hoja" key={clave} aria-label={`Hoja ${n} de ${total}`}>
            <div className="edu-pf-hoja__in">
              <header className="edu-pf-cabeza">
                <span className="edu-pf-cabeza__escuela">{data.escuela}</span>
                <span className="edu-pf-cabeza__quien">
                  {EDU_PORTAFOLIO_TITULO} · {data.estudiante} · {data.matricula}
                </span>
              </header>

              <div className="edu-pf-cuerpo">
                {hoja.tipo === "resumen" &&
                  hoja.bloques.map((b, j) => (
                    <Bloque
                      key={`${b.tipo}-${j}`}
                      bloque={b}
                      data={data}
                      casosEnDocumento={casosEnDocumento}
                      hojaDeCaso={hojaDeCaso}
                    />
                  ))}
                {hoja.tipo === "caso" && (
                  <Caso
                    caso={hoja.caso}
                    numero={hoja.numero}
                    de={casosEnDocumento}
                    conEvaluacion={hoja.conEvaluacion}
                    conProceso={hoja.conProceso}
                    incluirRestringidas={incluirRestringidas}
                    fotosNoDisponibles={data.fotosCerradas !== null || data.sinPermisoDeFotos}
                    onFoto={onFoto}
                  />
                )}
                {hoja.tipo === "evaluacion" && hoja.caso.evaluacion && (
                  <div className="edu-pf-caso">
                    <div className="edu-pf-caso__cabeza">
                      <p className="edu-pf-caso__n">
                        Caso {hoja.numero} de {casosEnDocumento} · continuación
                      </p>
                      <h2 className="edu-pf-caso__titulo">
                        {hoja.caso.procedimiento ?? "Sin procedimiento registrado"}
                      </h2>
                    </div>
                    {hoja.conProceso && (
                      <Proceso
                        fotos={
                          eduPortafolioPares(
                            hoja.caso.fotos.filter((f) =>
                              eduPortafolioFotoEntra(f.photoType, incluirRestringidas),
                            ),
                          ).proceso
                        }
                        onFoto={onFoto}
                      />
                    )}
                    <Evaluacion
                      evaluacion={hoja.caso.evaluacion}
                      criterios={hoja.criterios}
                      conResumen={hoja.inicio}
                    />
                  </div>
                )}
              </div>

              <footer className="edu-pf-pie">
                <span>{EDU_PORTAFOLIO_LEYENDA_CORTA}</span>
                <span className="edu-pf-pie__hoja">
                  Hoja {n} de {total}
                </span>
              </footer>
            </div>
          </section>
        );
      })}
    </div>
  );
}

// ── Portada ─────────────────────────────────────────────────────────────

function Portada({ data, casos }: { data: EduPortafolioData; casos: number }) {
  return (
    <>
      <div className="edu-pf-portada__escuela">
        {data.logoUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="edu-pf-portada__logo" src={data.logoUrl} alt="" />
        )}
        <div>
          <p className="edu-pf-portada__nombre-escuela">{data.escuela}</p>
          {data.escuelaLugar && <p className="edu-pf-portada__lugar">{data.escuelaLugar}</p>}
        </div>
      </div>

      <div className="edu-pf-portada__centro">
        <p className="edu-pf-portada__tipo">{EDU_PORTAFOLIO_TITULO}</p>
        <h2 className="edu-pf-portada__estudiante">{data.estudiante}</h2>
        <p className="edu-pf-portada__especialidad">{data.especialidad}</p>

        <dl className="edu-pf-portada__datos">
          <div>
            <dt>Matrícula</dt>
            <dd>{data.matricula}</dd>
          </div>
          <div>
            <dt>Generación</dt>
            <dd>{data.generacion}</dd>
          </div>
          <div>
            <dt>Semestre</dt>
            <dd>{data.semestre}.º</dd>
          </div>
          <div>
            <dt>Casos presentados</dt>
            <dd>{casos}</dd>
          </div>
          <div>
            <dt>Fecha de emisión</dt>
            <dd>{data.fechaLabel}</dd>
          </div>
        </dl>
      </div>

      <p className="edu-pf-portada__leyenda">{EDU_PORTAFOLIO_LEYENDA}</p>
    </>
  );
}

// ── Resumen ─────────────────────────────────────────────────────────────

function Bloque({
  bloque,
  data,
  casosEnDocumento,
  hojaDeCaso,
}: {
  bloque: EduPortafolioBloque;
  data: EduPortafolioData;
  casosEnDocumento: number;
  hojaDeCaso: Map<string, number>;
}) {
  if (bloque.tipo === "cifras") {
    return (
      <section className="edu-pf-bloque">
        <h2 className="edu-pf-titulo">Resumen académico</h2>
        <div className="edu-pf-cifras">
          <div className="edu-pf-cifra">
            <span className="edu-pf-cifra__n">{data.casosTerminados}</span>
            <span className="edu-pf-cifra__rotulo">
              {data.casosTerminados === 1 ? "Caso terminado" : "Casos terminados"}
            </span>
            {data.casosEnCurso > 0 && (
              <span className="edu-pf-cifra__nota">y {data.casosEnCurso} en curso</span>
            )}
          </div>
          <div className="edu-pf-cifra">
            <span className="edu-pf-cifra__n">{data.horasLabel}</span>
            <span className="edu-pf-cifra__rotulo">Horas de clínica</span>
            <span className="edu-pf-cifra__nota">de sus citas terminadas</span>
          </div>
          <div className="edu-pf-cifra">
            <span className="edu-pf-cifra__n">{data.promedioLabel ?? "—"}</span>
            <span className="edu-pf-cifra__rotulo">Promedio</span>
            <span className="edu-pf-cifra__nota">
              {data.promedioLabel && data.promedioEscalaMax
                ? `sobre ${data.promedioEscalaMax}`
                : "sin casos calificados"}
            </span>
          </div>
          <div className="edu-pf-cifra">
            <span className="edu-pf-cifra__n">{casosEnDocumento}</span>
            <span className="edu-pf-cifra__rotulo">
              {casosEnDocumento === 1 ? "Caso en este portafolio" : "Casos en este portafolio"}
            </span>
            <span className="edu-pf-cifra__nota">
              {data.casos.length === 0 ? "todavía sin casos" : `elegidos de ${data.casos.length}`}
            </span>
          </div>
        </div>
      </section>
    );
  }

  if (bloque.tipo === "procedimientos") {
    return (
      <section className="edu-pf-bloque">
        <h2 className="edu-pf-titulo">
          Procedimientos realizados{bloque.continua ? " (continúa)" : ""}
        </h2>
        <table className="edu-pf-tabla">
          <thead>
            <tr>
              <th>Procedimiento</th>
              <th className="edu-pf-num">Terminados</th>
              <th className="edu-pf-num">En curso</th>
            </tr>
          </thead>
          <tbody>
            {bloque.filas.map((f) => (
              <tr key={f.nombre}>
                <td>{f.nombre}</td>
                <td className="edu-pf-num">{f.terminados}</td>
                <td className="edu-pf-num">{f.enCurso || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  }

  if (bloque.tipo === "requisitos") {
    return (
      <section className="edu-pf-bloque">
        <h2 className="edu-pf-titulo">
          Avance contra los requisitos del plan{bloque.continua ? " (continúa)" : ""}
        </h2>
        <div className="edu-pf-reqs">
          {bloque.filas.map((r) => {
            const pct = r.pedidos > 0 ? Math.min(100, Math.round((r.hechos / r.pedidos) * 100)) : 100;
            const falta = Math.max(0, r.pedidos - r.hechos);
            return (
              <div className="edu-pf-req" key={r.nombre}>
                <span className="edu-pf-req__nombre">{r.nombre}</span>
                <span className="edu-pf-req__barra" aria-hidden="true">
                  <span style={{ width: `${pct}%` }} />
                </span>
                <span className="edu-pf-req__cuenta">
                  {r.hechos} de {r.pedidos}
                </span>
                <span className="edu-pf-req__estado">
                  {r.cumplido
                    ? "Cumplido"
                    : r.desdeSemestre
                      ? `Desde ${r.desdeSemestre}.º semestre`
                      : `Faltan ${falta}`}
                </span>
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  if (bloque.tipo === "indice") {
    return (
      <section className="edu-pf-bloque">
        <h2 className="edu-pf-titulo">Casos presentados{bloque.continua ? " (continúa)" : ""}</h2>
        <table className="edu-pf-tabla edu-pf-tabla--indice">
          <thead>
            <tr>
              <th className="edu-pf-num">N.º</th>
              <th>Procedimiento</th>
              <th>Paciente</th>
              <th>Periodo</th>
              <th className="edu-pf-num">Calificación</th>
              <th className="edu-pf-num">Hoja</th>
            </tr>
          </thead>
          <tbody>
            {bloque.filas.map((f) => (
              <tr key={f.casoId}>
                <td className="edu-pf-num">{f.numero}</td>
                <td>{f.procedimiento}</td>
                <td>{f.folio}</td>
                <td>{f.periodo}</td>
                <td className="edu-pf-num">{f.calificacion ?? "—"}</td>
                <td className="edu-pf-num">{hojaDeCaso.get(f.casoId) ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  }

  if (bloque.tipo === "firmas") {
    return (
      <section className="edu-pf-bloque edu-pf-firmas">
        <div className="edu-pf-firma">
          <span className="edu-pf-firma__linea" />
          <span className="edu-pf-firma__nombre">{data.estudiante}</span>
          <span className="edu-pf-firma__rol">Estudiante · {data.matricula}</span>
        </div>
        <div className="edu-pf-firma">
          <span className="edu-pf-firma__linea" />
          <span className="edu-pf-firma__nombre">Nombre y firma</span>
          <span className="edu-pf-firma__rol">Docente o coordinación que valida</span>
        </div>
      </section>
    );
  }

  return <p className="edu-pf-bloque edu-pf-leyenda">{EDU_PORTAFOLIO_LEYENDA}</p>;
}

// ── Un caso ─────────────────────────────────────────────────────────────

function Caso({
  caso,
  numero,
  de,
  conEvaluacion,
  conProceso,
  incluirRestringidas,
  fotosNoDisponibles,
  onFoto,
}: {
  caso: EduPortafolioCaso;
  numero: number;
  de: number;
  conEvaluacion: boolean;
  conProceso: boolean;
  incluirRestringidas: boolean;
  /** Las fotos existen pero esta cuenta no las ve: no se afirma que no hay. */
  fotosNoDisponibles: boolean;
  onFoto: EduPortafolioOnFoto;
}) {
  const visibles = caso.fotos.filter((f) => eduPortafolioFotoEntra(f.photoType, incluirRestringidas));
  const { pares, proceso } = eduPortafolioPares(visibles);
  const hayFotos = pares.length > 0 || proceso.length > 0;

  return (
    <div className="edu-pf-caso">
      <div className="edu-pf-caso__cabeza">
        <p className="edu-pf-caso__n">
          Caso {numero} de {de}
          <span className="edu-pf-caso__estado">{caso.statusLabel}</span>
        </p>
        <h2 className="edu-pf-caso__titulo">
          {caso.procedimiento ?? "Sin procedimiento registrado"}
        </h2>
        <p className="edu-pf-caso__sub">
          {[caso.especialidad, caso.categoria].filter(Boolean).join(" · ")}
        </p>
        <dl className="edu-pf-caso__datos">
          <div>
            <dt>Paciente</dt>
            <dd>{caso.paciente.replace(/^Paciente\s+/, "")}</dd>
          </div>
          <div>
            <dt>Periodo</dt>
            <dd>{eduPortafolioPeriodo(caso)}</dd>
          </div>
          <div>
            <dt>Docente que supervisó</dt>
            <dd>{caso.supervisor ?? "Sin docente registrado"}</dd>
          </div>
        </dl>
      </div>

      {pares.length > 0 && (
        <div className="edu-pf-fotos" data-pares={pares.length}>
          <div className="edu-pf-fotos__rotulos" aria-hidden="true">
            <span>Antes</span>
            <span>Después</span>
          </div>
          {pares.map((par, i) => (
            <div className="edu-pf-par" key={`${par.antes?.id ?? "x"}-${par.despues?.id ?? "x"}-${i}`}>
              <Foto foto={par.antes} hueco="Sin foto de antes" onFoto={onFoto} />
              <Foto foto={par.despues} hueco="Sin foto de después" onFoto={onFoto} />
            </div>
          ))}
        </div>
      )}

      {conProceso && <Proceso fotos={proceso} onFoto={onFoto} />}

      {!hayFotos && (
        <p className="edu-pf-sinfotos">
          {fotosNoDisponibles
            ? "Fotos no disponibles para esta cuenta."
            : "Este caso no tiene registro fotográfico en el portafolio."}
        </p>
      )}

      {conEvaluacion && caso.evaluacion && (
        <Evaluacion evaluacion={caso.evaluacion} criterios={caso.evaluacion.criterios} conResumen />
      )}
      {!caso.evaluacion && (
        <p className="edu-pf-sineval">
          {caso.terminado ? "Caso sin calificación registrada." : "Caso en curso: todavía no se califica."}
        </p>
      )}
      {caso.evaluacion && !conEvaluacion && (
        <p className="edu-pf-sineval">
          Calificación: {caso.evaluacion.puntaje} / {caso.evaluacion.escalaMax}. La evaluación completa
          {!conProceso && proceso.length > 0 ? " y las fotos del proceso están" : " está"} en la hoja
          siguiente.
        </p>
      )}
    </div>
  );
}

/** La tira de «durante» y «control»: hasta cuatro fotos en un renglón. */
function Proceso({ fotos, onFoto }: { fotos: EduPortafolioFoto[]; onFoto: EduPortafolioOnFoto }) {
  if (fotos.length === 0) return null;
  return (
    <div className="edu-pf-proceso">
      <p className="edu-pf-proceso__rotulo">Durante el tratamiento y controles</p>
      <div className="edu-pf-proceso__tira">
        {fotos.map((f) => (
          <Foto key={f.id} foto={f} hueco="" corto onFoto={onFoto} />
        ))}
      </div>
    </div>
  );
}

function Evaluacion({
  evaluacion,
  criterios,
  conResumen,
}: {
  evaluacion: EduPortafolioEvaluacion;
  criterios: EduPortafolioCriterio[];
  conResumen: boolean;
}) {
  return (
    <div className="edu-pf-eval">
      {conResumen && (
        <>
          <div className="edu-pf-eval__cabeza">
            <p className="edu-pf-eval__nota">
              <span className="edu-pf-eval__puntaje">{evaluacion.puntaje}</span>
              <span className="edu-pf-eval__escala">/ {evaluacion.escalaMax}</span>
            </p>
            <div className="edu-pf-eval__quien">
              <p className="edu-pf-eval__rubrica">Evaluación · {evaluacion.rubrica}</p>
              <p className="edu-pf-eval__docente">
                Calificó {evaluacion.docente} el {evaluacion.fecha}
              </p>
            </div>
          </div>
          {evaluacion.comentario && <p className="edu-pf-eval__comentario">{evaluacion.comentario}</p>}
        </>
      )}
      {criterios.length > 0 && (
        <table className="edu-pf-tabla edu-pf-tabla--criterios">
          <thead>
            <tr>
              <th>Criterio</th>
              <th className="edu-pf-num">Peso</th>
              <th className="edu-pf-num">Puntaje</th>
            </tr>
          </thead>
          <tbody>
            {criterios.map((c, i) => (
              <tr key={`${c.nombre}-${i}`}>
                <td>
                  {c.nombre}
                  {c.comentario && <span className="edu-pf-criterio__nota">{c.comentario}</span>}
                </td>
                <td className="edu-pf-num">{c.peso} %</td>
                <td className="edu-pf-num">{c.puntaje}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ── Una foto ────────────────────────────────────────────────────────────

function Foto({
  foto,
  hueco,
  corto = false,
  onFoto,
}: {
  foto: EduPortafolioFoto | null;
  hueco: string;
  /** En la tira de proceso no cabe el ángulo: etapa y fecha. */
  corto?: boolean;
  onFoto: EduPortafolioOnFoto;
}) {
  const ref = useRef<HTMLImageElement | null>(null);
  const id = foto?.id ?? null;
  const url = foto?.url ?? "";
  // Con qué enlace falló: al renovarse el enlace se vuelve a intentar sola.
  const [rotaCon, setRotaCon] = useState<string | null>(null);
  const rota = rotaCon !== null && rotaCon === url;

  // Una imagen que llegó pintada desde el servidor puede haber terminado de
  // cargar ANTES de que React escuche su `onLoad`: se le pregunta al montar.
  useEffect(() => {
    if (!id) return;
    if (!url) {
      onFoto(id, "rota", url);
      return;
    }
    const img = ref.current;
    if (!img || !img.complete) return;
    if (img.naturalWidth > 0) onFoto(id, "ok", url);
    else {
      setRotaCon(url);
      onFoto(id, "rota", url);
    }
  }, [id, url, onFoto]);

  if (!foto) {
    return (
      <figure className="edu-pf-foto edu-pf-foto--hueco">
        <div className="edu-pf-foto__marco">
          <span>{hueco}</span>
        </div>
        <figcaption>&nbsp;</figcaption>
      </figure>
    );
  }

  const rotulo = eduPortafolioFotoRotulo(foto);
  return (
    <figure className={`edu-pf-foto${!url || rota ? " edu-pf-foto--hueco" : ""}`}>
      <div className="edu-pf-foto__marco">
        {url && !rota ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={ref}
            src={url}
            alt={rotulo}
            loading="eager"
            decoding="async"
            onLoad={() => onFoto(foto.id, "ok", url)}
            onError={() => {
              setRotaCon(url);
              onFoto(foto.id, "rota", url);
            }}
          />
        ) : (
          <span>Foto no disponible</span>
        )}
      </div>
      <figcaption title={rotulo}>
        {corto ? `${EDU_PHOTO_STAGE_LABELS[foto.stage] ?? "Foto"} · ${foto.capturedLabel}` : rotulo}
      </figcaption>
    </figure>
  );
}
