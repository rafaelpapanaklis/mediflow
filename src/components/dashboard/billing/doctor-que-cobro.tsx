"use client";

// «Doctor que cobró» (ws1-t11, White Smile) — las piezas de pantalla, UNA vez para todas las ventanas de cobro:
//   · useDoctorQueCobro      → lee la lista, el sugerido y (con factura) quién cobró cada pago;
//   · SelectorDoctorQueCobro → el selector al cobrar, con el texto de dónde salió el sugerido;
//   · LineaCobro             → «Cobró: Mariana Cortés» bajo un pago del historial + «Cambiar» en línea.
//
// Regla del cuerpo (la misma del servidor, lib/dinero/doctor-que-cobro.ts): si nadie toca el selector NO se
// manda `doctorCobroId` y el servidor aplica el mismo defecto que aquí se enseña (factura → cita de hoy →
// nadie). Tocado: se manda lo elegido ("" = «Sin asignar»). Sin el SQL pegado (`activo: false`) no se pinta
// nada y no se manda nada.
//
// ⛔ Solo panel. Nada de esto se usa en el portal, recibos, PDF, WhatsApp ni correos (regla 5).

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useLocale } from "@/i18n/i18n-provider";
import { textosDinero } from "@/lib/dinero/textos";
import type { OrigenDoctorQueCobro } from "@/lib/dinero/doctor-que-cobro";

const BORDE = { borderColor: "var(--border-soft)" } as const;
/** En la fila del rediseño (grid de 2 columnas) la línea ocupa la fila entera; en la clásica (flex) no cambia nada. */
const FILA_ENTERA = { gridColumn: "1 / -1" } as const;

export interface CobroDePago {
  doctorId: string | null;
  nombre: string | null;
  guardado: boolean;
}

export interface DatosDoctorQueCobro {
  activo: boolean;
  doctores: Array<{ id: string; nombre: string }>;
  sugerido: { doctorId: string | null; origen: OrigenDoctorQueCobro };
  porPago?: Record<string, CobroDePago>;
  puedeCambiar?: boolean;
  cancelada?: boolean;
}

export interface DoctorQueCobro {
  datos: DatosDoctorQueCobro | null;
  /** Lo que enseña el selector ("" = «Sin asignar»). */
  valor: string;
  tocado: boolean;
  elegir: (id: string) => void;
  /** Lo que se suma al cuerpo del cobro: nada si no se tocó (o sin el SQL). */
  cuerpo: () => { doctorCobroId?: string | null };
  recargar: () => void;
  /** Pinta localmente el doctor de un pago tras cambiarlo. */
  ponerDePago: (paymentId: string, c: CobroDePago) => void;
}

/**
 * Con `invoiceId` lee /api/invoices/:id/doctor-que-cobro (lista + sugerido + quién cobró cada pago); sin
 * factura (cobrar hoy, abono de un presupuesto) lee /api/invoices/doctor-que-cobro con el paciente.
 * `facturaDoctorId`: el doctor que la pantalla ya eligió para la factura nueva (solo sin `invoiceId`).
 */
export function useDoctorQueCobro(args: {
  invoiceId?: string | null;
  patientId?: string | null;
  quoteId?: string | null;
  facturaDoctorId?: string | null;
  activo?: boolean;
  /** Cambia cuando cambian los pagos de la factura (p. ej. su número): se relee y el selector vuelve al sugerido. */
  version?: number | string;
}): DoctorQueCobro {
  const { invoiceId, patientId, quoteId, facturaDoctorId, version } = args;
  const encendido = args.activo !== false;
  const [datos, setDatos] = useState<DatosDoctorQueCobro | null>(null);
  const [valor, setValor] = useState("");
  const [tocado, setTocado] = useState(false);
  const tocadoRef = useRef(false);
  const [vuelta, setVuelta] = useState(0);

  // Otra factura u otro cobro: lo elegido para el anterior no se arrastra.
  useEffect(() => {
    tocadoRef.current = false;
    setTocado(false);
  }, [invoiceId, patientId, version]);

  useEffect(() => {
    if (!encendido) return;
    let url: string | null = null;
    if (invoiceId) url = `/api/invoices/${encodeURIComponent(invoiceId)}/doctor-que-cobro`;
    else if (patientId) {
      const q = new URLSearchParams({ patientId });
      if (quoteId) q.set("quoteId", quoteId);
      if (facturaDoctorId) q.set("facturaDoctorId", facturaDoctorId);
      url = `/api/invoices/doctor-que-cobro?${q.toString()}`;
    }
    if (!url) return;
    let vivo = true;
    fetch(url, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: DatosDoctorQueCobro | null) => {
        if (!vivo || !d) return;
        setDatos(d);
        // El sugerido solo si nadie eligió mientras tanto.
        if (!tocadoRef.current) setValor(d.sugerido?.doctorId ?? "");
      })
      .catch(() => {});
    return () => { vivo = false; };
  }, [encendido, invoiceId, patientId, quoteId, facturaDoctorId, vuelta, version]);

  const elegir = useCallback((id: string) => {
    tocadoRef.current = true;
    setTocado(true);
    setValor(id);
  }, []);

  const cuerpo = useCallback((): { doctorCobroId?: string | null } => {
    if (!datos?.activo || !tocadoRef.current) return {};
    return { doctorCobroId: valor || null };
  }, [datos?.activo, valor]);

  const recargar = useCallback(() => setVuelta((n) => n + 1), []);
  const ponerDePago = useCallback((paymentId: string, c: CobroDePago) => {
    setDatos((d) => (d ? { ...d, porPago: { ...(d.porPago ?? {}), [paymentId]: c } } : d));
  }, []);

  return { datos, valor, tocado, elegir, cuerpo, recargar, ponerDePago };
}

/** Clases para vestir el selector como la ventana que lo usa (rediseño). Sin ellas, las de siempre. */
export interface ClasesSelector {
  campo?: string;
  rotulo?: string;
  input?: string;
  ayuda?: string;
}

/** El selector «Doctor que cobró» de una ventana de cobro. Sin el SQL no pinta nada. */
export function SelectorDoctorQueCobro({ doctor, bloqueado, clases }: {
  doctor: DoctorQueCobro;
  bloqueado?: boolean;
  clases?: ClasesSelector;
}) {
  const tx = textosDinero(useLocale()).doctorQueCobro;
  const id = useId();
  const { datos, valor } = doctor;
  if (!datos?.activo) return null;
  const origen = !doctor.tocado && valor && datos.sugerido?.doctorId === valor ? datos.sugerido.origen : null;
  const enLista = !valor || datos.doctores.some((d) => d.id === valor);
  const ayuda = origen && tx.origen[origen] ? tx.origen[origen] : null;
  return (
    <div className={clases?.campo ?? "flex flex-col gap-1"} data-doctor-que-cobro>
      <div className={clases?.campo ? undefined : "flex items-center gap-2"}>
        <label htmlFor={`${id}-doctor`} className={clases?.rotulo ?? "text-xs whitespace-nowrap"} style={clases?.rotulo ? undefined : { color: "var(--text-2)" }}>
          {tx.rotulo}
        </label>
        <select
          id={`${id}-doctor`}
          className={clases?.input ?? "rounded-md border bg-background text-foreground px-2 py-1 text-xs min-w-0 flex-1 max-w-[260px]"}
          style={clases?.input ? undefined : BORDE}
          value={enLista ? valor : ""}
          disabled={bloqueado}
          onChange={(e) => doctor.elegir(e.target.value)}
          data-doctor-que-cobro-select
        >
          <option value="">{tx.sinAsignar}</option>
          {datos.doctores.map((d) => <option key={d.id} value={d.id}>{d.nombre}</option>)}
        </select>
      </div>
      <span className={clases?.ayuda ?? "text-[11px]"} style={clases?.ayuda ? undefined : { color: "var(--text-3)" }} data-doctor-que-cobro-ayuda>
        {ayuda ? `${ayuda} ` : ""}{tx.soloInterno}
      </span>
    </div>
  );
}

/**
 * «Cobró: Mariana Cortés» bajo un pago del historial y, a quien puede, «Cambiar» en la misma fila (sin
 * abrir otro diálogo encima del de la factura). Un reembolso no lleva la línea.
 */
export function LineaCobro({ doctor, invoiceId, paymentId, alCambiar }: {
  doctor: DoctorQueCobro;
  invoiceId: string;
  paymentId: string;
  /** Tras guardar (para refrescar Movimientos u otras cifras). */
  alCambiar?: () => void;
}) {
  const tx = textosDinero(useLocale()).doctorQueCobro;
  const id = useId();
  const [editando, setEditando] = useState(false);
  const [elegido, setElegido] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const datos = doctor.datos;
  const info = datos?.porPago?.[paymentId];
  if (!datos?.activo || !info) return null;
  const nombre = info.nombre || tx.sinAsignar;
  const puede = !!datos.puedeCambiar && !datos.cancelada;

  async function guardar() {
    setGuardando(true);
    setError(null);
    try {
      const res = await fetch(`/api/invoices/${encodeURIComponent(invoiceId)}/doctor-que-cobro`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paymentId, doctorId: elegido || null }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : tx.error);
      const nuevo = datos?.doctores.find((d) => d.id === elegido);
      doctor.ponerDePago(paymentId, { doctorId: elegido || null, nombre: nuevo?.nombre ?? null, guardado: true });
      setEditando(false);
      alCambiar?.();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : tx.error);
    } finally {
      setGuardando(false);
    }
  }

  if (editando) {
    return (
      <div className="flex flex-col gap-1 mt-1" style={FILA_ENTERA} data-doctor-que-cobro-editar={paymentId}>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={`${id}-cambiar`} className="text-[11px] whitespace-nowrap" style={{ color: "var(--text-2)" }}>{tx.tituloCambiar}</label>
          <select
            id={`${id}-cambiar`}
            className="rounded-md border bg-background text-foreground px-2 py-1 text-xs min-w-[160px] flex-1 max-w-[240px]"
            style={BORDE}
            value={elegido}
            disabled={guardando}
            onChange={(e) => setElegido(e.target.value)}
            data-doctor-que-cobro-cambiar-select
          >
            <option value="">{tx.sinAsignar}</option>
            {datos.doctores.map((d) => <option key={d.id} value={d.id}>{d.nombre}</option>)}
          </select>
          <button type="button" className="text-[11px] font-semibold underline" style={{ color: "var(--text-1)" }} onClick={guardar} disabled={guardando} data-doctor-que-cobro-guardar>
            {guardando ? tx.guardando : tx.guardar}
          </button>
          <button type="button" className="text-[11px] underline" style={{ color: "var(--text-2)" }} onClick={() => { setEditando(false); setError(null); }} disabled={guardando}>
            {tx.cancelar}
          </button>
        </div>
        <span className="text-[10px]" style={{ color: "var(--text-3)" }}>{tx.ayudaCambiar}</span>
        {error && <span className="text-[11px]" style={{ color: "var(--danger)" }} role="alert">{error}</span>}
      </div>
    );
  }

  return (
    <div className="text-[10px] flex flex-wrap items-center gap-x-2" style={{ ...FILA_ENTERA, color: "var(--text-2)" }} data-doctor-que-cobro-linea={paymentId}>
      <span>{tx.cobro(nombre)}</span>
      {puede && (
        <button
          type="button"
          className="underline font-medium"
          style={{ color: "var(--text-1)" }}
          onClick={() => { setElegido(info.doctorId && datos.doctores.some((d) => d.id === info.doctorId) ? info.doctorId : ""); setEditando(true); }}
          data-doctor-que-cobro-cambiar
        >
          {tx.cambiar}
        </button>
      )}
    </div>
  );
}
