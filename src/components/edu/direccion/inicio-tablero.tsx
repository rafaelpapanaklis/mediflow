"use client";

import { useCallback, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import {
  EDU_DIR_INICIO_PERIODOS,
  EDU_DIR_PERIODO_LABELS,
  EDU_DIR_SEMAFORO_LABELS,
  EDU_DIR_SEMAFORO_TAG,
  type EduDirInicio,
  type EduDirInicioAcceso,
  type EduDirInicioPeriodo,
  type EduDirSemaforo,
  type EduDirSerie,
} from "@/lib/edu/direccion-core";

/**
 * EL INICIO DE QUIEN DIRIGE LA ESCUELA.
 *
 * ═══════════════════════════════════════════════════════════════════════
 * 🔴 SOLO PARA DIRECCIÓN. Un DOCENTE, un ALUMNO y CAJA ven el Inicio de
 * siempre: este componente ni siquiera se monta para ellos, y los datos no
 * llegan a pedirse — el servidor los NIEGA antes (eduDirAlcance, que
 * pregunta a visibility.ts). Pegar la URL no sirve de nada.
 *
 * 🔴 LAS TRES GRÁFICAS SON EL TABLERO DE DIRECCIÓN PARTIDO POR DÍA, no un
 * segundo cálculo: mismo periodo, mismos topes, misma variación y mismo
 * alcance. Por eso los totales de aquí y los del tablero son el MISMO
 * número, y por eso cada gráfica lleva debajo el enlace a la lista que hay
 * detrás.
 *
 * 🔴 EL CONMUTADOR NAVEGA, no guarda estado en el cliente. Cambiar de
 * semana a mes es cambiar la consulta, así que se hace donde vive la
 * consulta: `?periodo=` en la URL, que además deja el mes compartible y
 * recargable. Es el mismo mecanismo que usa el tablero de Dirección.
 *
 * ── DISEÑO A «ORDENADO» · EL ORDEN ──────────────────────────────────────
 * PRIMERO «Lo que está esperando» y DESPUÉS «Cómo va la clínica» (antes era
 * al revés): lo que pide una decisión va arriba, sobre todo en el teléfono,
 * donde las tres gráficas ocupan tres pantallas. Los datos son los mismos;
 * solo cambió el orden y cómo se dibujan.
 * ═══════════════════════════════════════════════════════════════════════
 */

// recharts pesa ~95 kB: se carga aparte y solo cuando esta pantalla se
// pinta de verdad. `ssr: false` porque mide el ancho del contenedor, que en
// el servidor no existe. Mismo patrón que revenue-trend-card.tsx del dental.
const EduInicioGrafica = dynamic(
  () => import("@/components/edu/direccion/inicio-grafica").then((m) => m.EduInicioGrafica),
  { ssr: false, loading: () => <div className="edu-ini-chart edu-ini-chart--cargando" /> },
);

/** El filo de la tarjeta. NEUTRO no lleva: no hay nada que juzgar. */
const FILO_POR_SEMAFORO: Record<EduDirSemaforo, string> = {
  ACTUAR: "edu-espera--actuar",
  VIGILAR: "edu-espera--vigilar",
  OK: "edu-espera--ok",
  NEUTRO: "",
};

export function EduInicioTablero({ inicio }: { inicio: EduDirInicio }) {
  const router = useRouter();
  const [navegando, startNav] = useTransition();

  const irA = useCallback(
    (periodo: EduDirInicioPeriodo) => {
      startNav(() => {
        router.replace(`/instituto/inicio?periodo=${periodo}`, { scroll: false });
      });
    },
    [router],
  );

  return (
    <>
      <section className="edu-section" aria-labelledby="edu-ini-espera">
        <div>
          <h2 className="edu-section__title" id="edu-ini-espera">
            Lo que está esperando
          </h2>
          <p className="edu-section__lead">
            Lo que hay ahora mismo sin resolver. Cada tarjeta lleva a la pantalla donde se
            resuelve.
          </p>
        </div>
        <div className="edu-esperas">
          {inicio.esperando.map((a) => (
            <Acceso key={a.key} acceso={a} />
          ))}
        </div>
      </section>

      <section className="edu-section" aria-labelledby="edu-ini-como">
        <div className="edu-section__head">
          <div>
            <h2 className="edu-section__title" id="edu-ini-como">
              Cómo va la clínica
            </h2>
            <p className="edu-section__lead">
              {inicio.ventana.label}
              {inicio.sede ? ` · ${inicio.sede}` : ""}. Cada total se compara{" "}
              {inicio.ventana.compara}. Los mismos números, abiertos por especialidad y por
              estudiante, están en{" "}
              <Link href="/instituto/direccion" className="edu-link">
                Dirección
              </Link>
              .
            </p>
          </div>
          <div className="edu-seg" role="group" aria-label="Periodo">
            {EDU_DIR_INICIO_PERIODOS.map((p) => (
              <button
                key={p}
                type="button"
                className={`edu-seg__btn ${inicio.periodo === p ? "edu-seg__btn--on" : ""}`}
                aria-pressed={inicio.periodo === p}
                disabled={navegando}
                onClick={() => irA(p)}
              >
                {EDU_DIR_PERIODO_LABELS[p]}
              </button>
            ))}
          </div>
        </div>

        {inicio.avisos.length > 0 && (
          <div className="edu-banner" role="status">
            <div>
              <p className="edu-banner__title">Lo que estas gráficas no pueden saber</p>
              {inicio.avisos.map((a) => (
                <p key={a} className="edu-banner__detail">
                  {a}
                </p>
              ))}
            </div>
          </div>
        )}

        <div className="edu-ini-graficas">
          {inicio.series.map((s) => (
            <Grafica
              key={s.key}
              serie={s}
              periodo={inicio.periodo}
              hoyISO={inicio.ventana.hastaISO}
            />
          ))}
        </div>
      </section>
    </>
  );
}

function Grafica({
  serie,
  periodo,
  hoyISO,
}: {
  serie: EduDirSerie;
  periodo: EduDirInicioPeriodo;
  hoyISO: string;
}) {
  const v = serie.variacion;
  const Flecha = v.sentido === 1 ? ArrowUpRight : v.sentido === -1 ? ArrowDownRight : Minus;

  return (
    <article className="edu-ini-grafica">
      <h3 className="edu-ini-grafica__titulo">{serie.titulo}</h3>
      <p className="edu-ini-grafica__detalle">{serie.detalle}</p>

      {/* DATO GRANDE, CONTEXTO CHICO: el total manda y la variación va
          debajo, en su propio renglón (en dinero el texto es largo y al
          lado del total lo empujaba a otra línea).

          La flecha dice la DIRECCIÓN y nada más: el color se reserva para
          lo que hay que atender, igual que en el tablero — subir no
          siempre es bueno y bajar no siempre es malo. */}
      <p className="edu-ini-grafica__total">{serie.totalLabel}</p>
      <p className="edu-ini-grafica__var">
        <Flecha size={15} aria-hidden="true" />
        {v.texto}
      </p>

      {serie.maximo === 0 ? (
        <p className="edu-ini-grafica__vacio">
          {periodo === "semana"
            ? "Ni un solo día del periodo tiene nada que contar. Prueba con el mes."
            : "Ni un solo día del periodo tiene nada que contar."}
        </p>
      ) : (
        <EduInicioGrafica serie={serie} hoyISO={hoyISO} />
      )}

      {serie.nota && <p className="edu-ini-grafica__nota">{serie.nota}</p>}

      {/* Al tablero CON EL MISMO PERIODO. Ahí la misma cifra se abre por
          especialidad, por estudiante y en la lista de registros que hay
          detrás. No se enlaza a una lista concreta porque el tablero no
          abre modales desde la URL: prometer aquí un enlace que llega a
          una pantalla sin abrir nada es peor que no ponerlo. */}
      <p className="edu-ini-grafica__pie">
        <Link href={`/instituto/direccion?periodo=${periodo}`} className="edu-link">
          Abrir en Dirección
        </Link>
      </p>
    </article>
  );
}

function Acceso({ acceso }: { acceso: EduDirInicioAcceso }) {
  // La etiqueta dice con PALABRAS lo que el filo dice con color: quien no
  // distingue el rojo del ámbar lee «Hay que actuar». Solo sale cuando hay
  // algo que decir; «Sin juicio» y «Va bien» no son un aviso.
  const avisa = acceso.semaforo === "ACTUAR" || acceso.semaforo === "VIGILAR";

  return (
    <Link href={acceso.href} className={`edu-espera ${FILO_POR_SEMAFORO[acceso.semaforo]}`}>
      <span className="edu-espera__fila">
        <span className="edu-espera__tit">{acceso.titulo}</span>
        {avisa && (
          <span className={`edu-tag ${EDU_DIR_SEMAFORO_TAG[acceso.semaforo]}`}>
            {EDU_DIR_SEMAFORO_LABELS[acceso.semaforo]}
          </span>
        )}
      </span>
      <span className="edu-espera__num">{acceso.valor}</span>
      <span className="edu-espera__fila">
        <span className="edu-espera__det">{acceso.detalle}</span>
        <span className="edu-espera__ir" aria-hidden="true">
          Abrir
        </span>
      </span>
    </Link>
  );
}
