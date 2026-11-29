"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { EduModal } from "@/components/edu/edu-modal";
import {
  EDU_AVISOS_REFRESCO_MIN_MS,
  EDU_AVISOS_SONDEO_MS,
  EDU_AVISOS_VENTANA_DIAS,
  eduAvisoHace,
  eduAvisosCifra,
  eduAvisosEtiqueta,
  eduAvisosLeeRespuesta,
  eduAvisosNuevos,
  type EduAviso,
  type EduAvisosRespuesta,
} from "@/lib/edu/avisos-core";
import "./avisos.css";

/**
 * LA CAMPANA DEL PANEL y los contadores del menú.
 *
 * Lo decide el servidor (layout + GET /api/instituto/avisos); aquí solo se
 * pregunta y se pinta. Se pregunta al cargar el armazón, cada 60 s SOLO con
 * la pestaña a la vista, al volver a la pestaña y —si la última respuesta ya
 * tiene más de 20 s— al cambiar de pantalla. Nada de conexiones abiertas.
 *
 * «Leído»: la hora de la última vez que la persona abrió la campana, en SU
 * navegador (localStorage, con try/catch: en navegación privada funciona
 * igual, solo que no recuerda). Solo decide qué se marca como nuevo; los
 * contadores del menú cuentan lo pendiente de verdad.
 */

export interface EduAvisosConfig {
  /** Si se pinta la campana (docente y estudiante). */
  campana: boolean;
  /** Para la clave del «visto»: dos cuentas en un navegador no se pisan. */
  clave: string;
  /** El texto del estado vacío, según a quién le habla. */
  vacio: string;
}

type Estado = "cargando" | "listo" | "error";

function claveVisto(clave: string): string {
  return `edu-avisos-visto:${clave}`;
}

function leerVisto(clave: string): string | null {
  try {
    const v = window.localStorage.getItem(claveVisto(clave));
    return v && Number.isFinite(Date.parse(v)) ? v : null;
  } catch {
    return null;
  }
}

function guardarVisto(clave: string, iso: string) {
  try {
    window.localStorage.setItem(claveVisto(clave), iso);
  } catch {
    // Ver leerVisto.
  }
}

export interface EduAvisosEstado {
  datos: EduAvisosRespuesta | null;
  estado: Estado;
  /** Cuántos llegaron después de la última vez que se abrió la campana. */
  nuevos: number;
  /** Los que se pintan como nuevos dentro de la hoja abierta. */
  marcados: Set<string>;
  abierta: boolean;
  abrir: () => void;
  cerrar: () => void;
}

export function useEduAvisos(config: EduAvisosConfig | null, pathname: string | null): EduAvisosEstado {
  const [datos, setDatos] = useState<EduAvisosRespuesta | null>(null);
  const [estado, setEstado] = useState<Estado>("cargando");
  const [visto, setVisto] = useState<string | null>(null);
  const [abierta, setAbierta] = useState(false);
  const [marcados, setMarcados] = useState<Set<string>>(() => new Set());
  const marcadoAbierta = useRef(false);

  const ultima = useRef(0);
  const enCurso = useRef(false);
  const parado = useRef(false);
  const vivo = useRef(true);
  const activo = config !== null;
  const clave = config?.clave ?? "";

  const pedir = useCallback(async () => {
    if (enCurso.current || parado.current) return;
    enCurso.current = true;
    ultima.current = Date.now();
    try {
      const r = await fetch("/api/instituto/avisos", {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (r.status === 401 || r.status === 403) {
        // Sesión vencida o sin permiso: no se insiste cada minuto.
        parado.current = true;
        return;
      }
      if (!r.ok) {
        if (vivo.current) setEstado("error");
        return;
      }
      const d = eduAvisosLeeRespuesta(await r.json());
      if (!vivo.current) return;
      if (d) {
        setDatos(d);
        setEstado("listo");
      } else {
        setEstado("error");
      }
    } catch {
      // Sin red: se queda lo último que se supo y se reintenta en el sondeo.
      if (vivo.current) setEstado("error");
    } finally {
      enCurso.current = false;
    }
  }, []);

  // Al montar el armazón y luego cada minuto, solo con la pestaña a la vista.
  // ⚠️ Va ANTES del efecto de `pathname`: deja `ultima` puesta y así el
  // primer render no pregunta dos veces.
  useEffect(() => {
    vivo.current = true;
    if (!activo) return;
    setVisto(leerVisto(clave));
    void pedir();
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") void pedir();
    }, EDU_AVISOS_SONDEO_MS);
    const alVolver = () => {
      if (document.visibilityState === "visible" && Date.now() - ultima.current > 5_000) {
        void pedir();
      }
    };
    document.addEventListener("visibilitychange", alVolver);
    return () => {
      vivo.current = false;
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", alVolver);
    };
  }, [activo, clave, pedir]);

  // Al cambiar de pantalla dentro del panel (el layout no se vuelve a pintar).
  useEffect(() => {
    if (!activo) return;
    if (Date.now() - ultima.current > EDU_AVISOS_REFRESCO_MIN_MS) void pedir();
  }, [activo, pathname, pedir]);

  // Al abrir: se congelan los que eran nuevos (para pintarlos así mientras
  // la hoja sigue abierta) y se guarda la hora del servidor como «visto».
  useEffect(() => {
    if (!abierta) {
      marcadoAbierta.current = false;
      return;
    }
    if (!datos || marcadoAbierta.current) return;
    marcadoAbierta.current = true;
    setMarcados(eduAvisosNuevos(datos.avisos, visto));
    setVisto(datos.ahora);
    guardarVisto(clave, datos.ahora);
  }, [abierta, datos, visto, clave]);

  const nuevos = datos ? eduAvisosNuevos(datos.avisos, visto).size : 0;

  return {
    datos,
    estado,
    nuevos: abierta ? 0 : nuevos,
    marcados,
    abierta,
    abrir: () => {
      setAbierta(true);
      // Abrir también pregunta, si lo último ya tiene rato.
      if (Date.now() - ultima.current > EDU_AVISOS_REFRESCO_MIN_MS) void pedir();
    },
    cerrar: () => setAbierta(false),
  };
}

/**
 * El botón. Se pinta DOS veces, como el selector de sede: en la barra de
 * arriba (teléfono y tableta) y en la cabecera del menú lateral (computadora,
 * donde la barra no existe). Cada copia se esconde en el otro tamaño.
 */
export function EduCampana({
  slot,
  nuevos,
  abierta,
  onClick,
}: {
  slot: "barra" | "lateral";
  nuevos: number;
  abierta: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`edu-iconbtn edu-campana edu-campana--${slot}`}
      onClick={onClick}
      aria-label={eduAvisosEtiqueta(nuevos)}
      aria-haspopup="dialog"
      aria-expanded={abierta}
    >
      <Bell size={slot === "barra" ? 21 : 19} aria-hidden="true" />
      {nuevos > 0 && (
        <span className="edu-campana__cifra" aria-hidden="true">
          {eduAvisosCifra(nuevos)}
        </span>
      )}
    </button>
  );
}

function Renglon({
  aviso,
  nuevo,
  ahora,
  zona,
  onIr,
}: {
  aviso: EduAviso;
  nuevo: boolean;
  ahora: Date;
  /** La del instituto; sin ella, México (el valor por omisión de eduAvisoHace). */
  zona: string | undefined;
  onIr: () => void;
}) {
  return (
    <li className="edu-avisos__item">
      <Link
        href={aviso.href}
        onClick={onIr}
        className={`edu-aviso${nuevo ? " edu-aviso--nuevo" : ""}`}
      >
        <span className="edu-aviso__punto" aria-hidden="true" />
        <span className="edu-aviso__cuerpo">
          <span className="edu-aviso__titulo">
            {nuevo && <span className="edu-sr-only">Nuevo: </span>}
            {aviso.titulo}
          </span>
          {aviso.detalle && <span className="edu-aviso__detalle">{aviso.detalle}</span>}
          <span className="edu-aviso__pie">
            <time className="edu-aviso__hace" dateTime={aviso.at}>
              {eduAvisoHace(aviso.at, ahora, zona)}
            </time>
            {aviso.urgente && <span className="edu-tag edu-tag--danger">Urgencia</span>}
          </span>
        </span>
      </Link>
    </li>
  );
}

/** La lista. Hoja inferior en el teléfono; hoja lateral en computadora. */
export function EduAvisosHoja({
  avisos,
  vacio,
  onClose,
}: {
  avisos: EduAvisosEstado;
  vacio: string;
  onClose: () => void;
}) {
  const { datos, estado, marcados } = avisos;
  const ahora = new Date();
  const lista = datos?.avisos ?? [];

  return (
    <EduModal
      lado
      title="Avisos"
      subtitle={`Lo que te toca, de los últimos ${EDU_AVISOS_VENTANA_DIAS} días. Se actualiza solo.`}
      onClose={onClose}
    >
      {!datos && estado === "cargando" && <p className="edu-avisos__cargando">Buscando tus avisos…</p>}

      {!datos && estado === "error" && (
        <div className="edu-banner edu-banner--warn" role="status">
          <div>
            <p className="edu-banner__title">No pudimos traer tus avisos</p>
            <p className="edu-banner__detail">Se vuelve a intentar solo en un minuto.</p>
          </div>
        </div>
      )}

      {datos && lista.length === 0 && (
        <div className="edu-empty">
          <p className="edu-empty__title">No tienes avisos</p>
          <p className="edu-empty__detail">{vacio}</p>
        </div>
      )}

      {lista.length > 0 && (
        <ul className="edu-avisos" aria-label="Avisos, del más nuevo al más viejo">
          {lista.map((a) => (
            <Renglon
              key={a.id}
              aviso={a}
              nuevo={marcados.has(a.id)}
              ahora={ahora}
              zona={datos?.zona}
              onIr={onClose}
            />
          ))}
        </ul>
      )}
    </EduModal>
  );
}
