"use client";
/**
 * Mando superpuesto del visor 3D (esquina inferior derecha del lienzo): girar
 * ↑ ↓ ← → 15° por clic (mantener = giro continuo), ladear ⟲ ⟳, acercar/alejar,
 * «Enderezar» e «Inicio». Plegable; el estado se recuerda en localStorage
 * (sin preferencia: abierto, y plegado en celular para no tapar el modelo).
 * Blancos de 44 px para tablet. La lógica vive en ./giro-libre.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsDownUp,
  Home,
  Minus,
  Move,
  Plus,
  RotateCcw,
  RotateCw,
  Compass,
} from "lucide-react";
import { useT } from "@/i18n/i18n-provider";
import type { TipoGiro } from "./giro-libre";

export interface AccionesMando {
  paso: (tipo: TipoGiro, signo: 1 | -1) => void;
  iniciarContinuo: (tipo: TipoGiro, signo: 1 | -1) => void;
  detenerContinuo: () => void;
  enderezar: () => void;
  inicio: () => void;
}

const CLAVE_PLEGADO = "dc:visor3d:mando-plegado";
/** Tras este tiempo pulsado, el paso de 15° se vuelve giro continuo. */
const RETARDO_CONTINUO_MS = 400;

// En px, no en rem: en celular el panel baja el font-size raíz y 2.75rem
// quedaba en 36 px. 44 px es el blanco táctil mínimo.
const BTN = [
  "w-[44px] h-[44px] min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg",
  "bg-black/55 text-white border border-white/15 backdrop-blur-sm",
  "hover:bg-black/75 active:bg-brand-600 transition-colors touch-none select-none",
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
].join(" ");

export function MandoVisor3D({ acciones }: { acciones: () => AccionesMando | null }) {
  const t = useT();
  const [plegado, setPlegado] = useState(false);
  useEffect(() => {
    // Sin preferencia guardada: abierto, salvo en celular (lienzo angosto),
    // donde taparía buena parte del modelo y arranca plegado.
    let guardado: string | null = null;
    try {
      guardado = window.localStorage.getItem(CLAVE_PLEGADO);
    } catch {
      /* sin almacenamiento */
    }
    setPlegado(guardado === null ? window.matchMedia?.("(max-width: 639px)").matches === true : guardado === "1");
  }, []);
  const plegar = (v: boolean) => {
    setPlegado(v);
    try {
      window.localStorage.setItem(CLAVE_PLEGADO, v ? "1" : "0");
    } catch {
      /* sin almacenamiento: no se recuerda */
    }
  };

  const temporizador = useRef<number | null>(null);
  const parar = useCallback(() => {
    if (temporizador.current !== null) window.clearTimeout(temporizador.current);
    temporizador.current = null;
    acciones()?.detenerContinuo();
  }, [acciones]);
  useEffect(() => parar, [parar]);

  // Clic = un paso exacto; mantener pulsado = giro continuo hasta soltar.
  const sostener = (tipo: TipoGiro, signo: 1 | -1) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      e.preventDefault(); // sin foco ni ratón de compatibilidad: el clic de teclado va por onClick.
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* puntero sintético */
      }
      parar();
      acciones()?.paso(tipo, signo);
      temporizador.current = window.setTimeout(() => acciones()?.iniciarContinuo(tipo, signo), RETARDO_CONTINUO_MS);
    },
    onPointerUp: parar,
    onPointerCancel: parar,
    onLostPointerCapture: parar,
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    // Enter/Espacio (detail 0): un paso. El clic del puntero ya dio su paso en pointerdown.
    onClick: (e: React.MouseEvent) => {
      if (e.detail === 0) acciones()?.paso(tipo, signo);
    },
  });

  const boton = (tipo: TipoGiro, signo: 1 | -1, clave: string, Icono: typeof ChevronUp) => (
    <button type="button" className={BTN} aria-label={t(`patients.models3d.mando.${clave}`)} title={t(`patients.models3d.mando.${clave}`)} {...sostener(tipo, signo)}>
      <Icono className="w-[20px] h-[20px]" aria-hidden />
    </button>
  );

  if (plegado) {
    return (
      <div className="absolute bottom-[8px] right-[8px] z-20">
        <button
          type="button"
          className={BTN}
          onClick={() => plegar(false)}
          aria-label={t("patients.models3d.mando.mostrar")}
          title={t("patients.models3d.mando.mostrar")}
          aria-expanded={false}
        >
          <Move className="w-5 h-5" aria-hidden />
        </button>
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label={t("patients.models3d.mando.titulo")}
      className="absolute bottom-[8px] right-[8px] z-20 flex flex-col items-end gap-[4px] select-none"
      data-mando-visor-3d=""
    >
      <div className="flex gap-[4px]">
        <button
          type="button"
          className={`${BTN} !w-auto px-3 gap-1.5 text-[12px] font-semibold`}
          onClick={() => acciones()?.enderezar()}
          title={t("patients.models3d.mando.enderezarAyuda")}
        >
          <Compass className="w-4 h-4" aria-hidden /> {t("patients.models3d.mando.enderezar")}
        </button>
        <button
          type="button"
          className={BTN}
          onClick={() => plegar(true)}
          aria-label={t("patients.models3d.mando.ocultar")}
          title={t("patients.models3d.mando.ocultar")}
          aria-expanded={true}
        >
          <ChevronsDownUp className="w-5 h-5" aria-hidden />
        </button>
      </div>
      <div className="grid grid-cols-3 gap-[4px]">
        {boton("roll", -1, "ladearIzq", RotateCcw)}
        {boton("v", 1, "arriba", ChevronUp)}
        {boton("roll", 1, "ladearDer", RotateCw)}
        {boton("h", -1, "izquierda", ChevronLeft)}
        <button
          type="button"
          className={BTN}
          onClick={() => acciones()?.inicio()}
          aria-label={t("patients.models3d.mando.inicio")}
          title={t("patients.models3d.mando.inicio")}
        >
          <Home className="w-5 h-5" aria-hidden />
        </button>
        {boton("h", 1, "derecha", ChevronRight)}
        {boton("zoom", -1, "alejar", Minus)}
        {boton("v", -1, "abajo", ChevronDown)}
        {boton("zoom", 1, "acercar", Plus)}
      </div>
    </div>
  );
}
