"use client";

// «Doctor que cobró» (ws1-t11, White Smile) — las piezas de pantalla, UNA vez para todas las ventanas de cobro:
//   · useDoctorQueCobro      → lee la lista, el sugerido y (con factura) quién cobró cada pago;
//   · SelectorDoctorQueCobro → el selector al cobrar, con el texto de dónde salió el sugerido;
//   · LineaCobro             → «Cobró: Mariana Cortés» bajo un pago del historial + «Cambiar» en línea.
//
// Regla del cuerpo (arreglos 1, m3/m4): mientras el selector está PINTADO se manda SIEMPRE lo que enseña
// (`doctorCobroId: valor || null`), se toque o no: lo que se ve = lo que se guarda. Lo propuesto es la regla de
// Caja (cita de la factura → factura → cita de hoy → nadie). Sin selector pintado no se manda nada y el
// servidor aplica esa misma regla. Sin el SQL pegado (`activo: false`) no se pinta nada y no se manda nada.
//
// ⛔ Solo panel. Nada de esto se usa en el portal, recibos, PDF, WhatsApp ni correos (regla 5).

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useLocale } from "@/i18n/i18n-provider";
import { textosDinero } from "@/lib/dinero/textos";
import { cuerpoDelCobro, editorDeCambio, type OrigenDoctorQueCobro } from "@/lib/dinero/doctor-que-cobro";
// Tamaños para el dedo (≥ 44 px en táctil o ≤ 768 px) y nombres largos con «…» + title.
import t from "./doctor-que-cobro.module.css";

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
  /** Lo que se suma al cuerpo del cobro: lo que enseña el selector pintado; nada si no está pintado (o sin el SQL). */
  cuerpo: () => { doctorCobroId?: string | null };
  /** Lo llama el selector al pintarse; devuelve con qué avisar que dejó de pintarse. */
  registrarPintado: () => () => void;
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
  /** La cita con la que nace la factura (sin `invoiceId`): cuenta primero, como en Caja. */
  citaId?: string | null;
  activo?: boolean;
  /** Cambia cuando cambian los pagos de la factura (p. ej. su número): se relee y el selector vuelve al sugerido. */
  version?: number | string;
}): DoctorQueCobro {
  const { invoiceId, patientId, quoteId, facturaDoctorId, citaId, version } = args;
  const encendido = args.activo !== false;
  const [datos, setDatos] = useState<DatosDoctorQueCobro | null>(null);
  const [valor, setValor] = useState("");
  const [tocado, setTocado] = useState(false);
  const tocadoRef = useRef(false);
  const pintadoRef = useRef(0);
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
      if (citaId) q.set("appointmentId", citaId);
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
  }, [encendido, invoiceId, patientId, quoteId, facturaDoctorId, citaId, vuelta, version]);

  const elegir = useCallback((id: string) => {
    tocadoRef.current = true;
    setTocado(true);
    setValor(id);
  }, []);

  const cuerpo = useCallback(
    () => cuerpoDelCobro({ activo: !!datos?.activo, pintado: pintadoRef.current > 0, valor }),
    [datos?.activo, valor],
  );

  const registrarPintado = useCallback(() => {
    pintadoRef.current += 1;
    return () => { pintadoRef.current -= 1; };
  }, []);

  const recargar = useCallback(() => setVuelta((n) => n + 1), []);
  const ponerDePago = useCallback((paymentId: string, c: CobroDePago) => {
    setDatos((d) => (d ? { ...d, porPago: { ...(d.porPago ?? {}), [paymentId]: c } } : d));
  }, []);

  return { datos, valor, tocado, elegir, cuerpo, registrarPintado, recargar, ponerDePago };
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
  const { datos, valor, registrarPintado } = doctor;
  const activo = !!datos?.activo;
  // Pintado = lo que enseña viaja en el cuerpo del cobro (m3/m4).
  useEffect(() => (activo ? registrarPintado() : undefined), [activo, registrarPintado]);
  if (!datos?.activo) return null;
  const origen = !doctor.tocado && valor && datos.sugerido?.doctorId === valor ? datos.sugerido.origen : null;
  const enLista = !valor || datos.doctores.some((d) => d.id === valor);
  const ayuda = origen && tx.origen[origen] ? tx.origen[origen] : null;
  const nombreElegido = valor ? datos.doctores.find((d) => d.id === valor)?.nombre : tx.sinAsignar;
  return (
    <div className={clases?.campo ?? "flex flex-col gap-1"} data-doctor-que-cobro>
      <div className={clases?.campo ? undefined : "flex flex-wrap items-center gap-x-2 gap-y-1"}>
        <label htmlFor={`${id}-doctor`} className={clases?.rotulo ?? "text-xs whitespace-nowrap"} style={clases?.rotulo ? undefined : { color: "var(--text-2)" }}>
          {tx.rotulo}
        </label>
        <select
          id={`${id}-doctor`}
          className={`${clases?.input ?? "rounded-md border bg-background text-foreground px-2 py-1 text-xs min-w-[180px] flex-1 max-w-[260px]"} ${t.campo} ${t.selectNombre}`}
          style={clases?.input ? undefined : BORDE}
          title={nombreElegido}
          value={enLista ? valor : ""}
          disabled={bloqueado}
          onChange={(e) => doctor.elegir(e.target.value)}
          data-doctor-que-cobro-select
        >
          <option value="">{tx.sinAsignar}</option>
          {datos.doctores.map((d) => <option key={d.id} value={d.id}>{d.nombre}</option>)}
        </select>
      </div>
      <span className={clases?.ayuda ?? "text-[11px]"} style={clases?.ayuda ? undefined : { color: "var(--text-2)" }} data-doctor-que-cobro-ayuda>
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
  const [editando, setEditando] = useState(false);
  const [elegido, setElegido] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const botonCambiar = useRef<HTMLButtonElement>(null);
  const volverAlBoton = useRef(false);
  useEffect(() => {
    if (!editando && volverAlBoton.current) {
      volverAlBoton.current = false;
      botonCambiar.current?.focus();
    }
  }, [editando]);
  const cerrarEditor = () => { volverAlBoton.current = true; setEditando(false); };
  const datos = doctor.datos;
  const info = datos?.porPago?.[paymentId];
  if (!datos?.activo || !info) return null;
  const nombre = info.nombre || tx.sinAsignar;
  const puede = !!datos.puedeCambiar && !datos.cancelada;
  // m8: el doctor ACTUAL, aunque ya no reciba citas (no está en la lista): sale seleccionado y deshabilitado,
  // y «Guardar» no se enciende hasta elegir algo distinto. Un «Guardar» sin mirar nunca borra la atribución.
  const actual = info.doctorId ?? "";
  const { actualFueraDeLista, puedeGuardar } = editorDeCambio({ actualId: info.doctorId, doctores: datos.doctores, elegido });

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
      cerrarEditor();
      alCambiar?.();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : tx.error);
    } finally {
      setGuardando(false);
    }
  }

  if (editando) {
    return (
      <EditorDeCambio
        paymentId={paymentId}
        doctores={datos.doctores}
        actual={actual}
        nombreActual={info.nombre}
        actualFueraDeLista={actualFueraDeLista}
        elegido={elegido}
        puedeGuardar={puedeGuardar}
        guardando={guardando}
        error={error}
        alElegir={setElegido}
        alGuardar={guardar}
        alCancelar={() => { cerrarEditor(); setError(null); }}
      />
    );
  }

  return (
    <div className="text-[10px] flex items-center gap-x-2 min-w-0" style={{ ...FILA_ENTERA, color: "var(--text-2)" }} data-doctor-que-cobro-linea={paymentId}>
      <span className={t.nombre} title={tx.cobro(nombre)}>{tx.cobro(nombre)}</span>
      {puede && (
        <button
          ref={botonCambiar}
          type="button"
          className={`underline font-medium shrink-0 ${t.toque}`}
          style={{ color: "var(--text-1)" }}
          onClick={() => { setElegido(actual); setError(null); setEditando(true); }}
          data-doctor-que-cobro-cambiar
        >
          {tx.cambiar}
        </button>
      )}
    </div>
  );
}

/**
 * El editor de «Cambiar» (presentación pura: se prueba con renderToStaticMarkup). m8: el doctor actual sale
 * seleccionado aunque ya no reciba citas (opción deshabilitada que lo dice) y «Guardar» solo se enciende con
 * algo distinto.
 */
export function EditorDeCambio({ paymentId, doctores, actual, nombreActual, actualFueraDeLista, elegido, puedeGuardar, guardando, error, alElegir, alGuardar, alCancelar }: {
  paymentId: string;
  doctores: Array<{ id: string; nombre: string }>;
  actual: string;
  nombreActual: string | null;
  actualFueraDeLista: boolean;
  elegido: string;
  puedeGuardar: boolean;
  guardando: boolean;
  error: string | null;
  alElegir: (id: string) => void;
  alGuardar: () => void;
  alCancelar: () => void;
}) {
  const tx = textosDinero(useLocale()).doctorQueCobro;
  const id = useId();
  return (
    <div className="flex flex-col gap-1 mt-1" style={FILA_ENTERA} data-doctor-que-cobro-editar={paymentId}>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${id}-cambiar`} className="text-[11px] whitespace-nowrap" style={{ color: "var(--text-2)" }}>{tx.tituloCambiar}</label>
        <select
          id={`${id}-cambiar`}
          autoFocus
          className={`rounded-md border bg-background text-foreground px-2 py-1 text-xs min-w-[160px] flex-1 max-w-[240px] ${t.campo} ${t.selectNombre}`}
          style={BORDE}
          title={elegido === actual && actualFueraDeLista ? (nombreActual ?? undefined) : (elegido ? doctores.find((d) => d.id === elegido)?.nombre : tx.sinAsignar)}
          value={elegido}
          disabled={guardando}
          onChange={(e) => alElegir(e.target.value)}
          data-doctor-que-cobro-cambiar-select
        >
          {actualFueraDeLista && <option value={actual} disabled>{tx.yaNoRecibeCitas(nombreActual || "—")}</option>}
          <option value="">{tx.sinAsignar}</option>
          {doctores.map((d) => <option key={d.id} value={d.id}>{d.nombre}</option>)}
        </select>
        <button type="button" className={`text-[11px] font-semibold underline disabled:no-underline disabled:opacity-50 shrink-0 ${t.toque}`} style={{ color: "var(--text-1)" }} onClick={alGuardar} disabled={guardando || !puedeGuardar} data-doctor-que-cobro-guardar>
          {guardando ? tx.guardando : tx.guardar}
        </button>
        <button type="button" className={`text-[11px] underline shrink-0 ${t.toque}`} style={{ color: "var(--text-2)" }} onClick={alCancelar} disabled={guardando}>
          {tx.cancelar}
        </button>
      </div>
      <span className="text-[10px]" style={{ color: "var(--text-3)" }}>{tx.ayudaCambiar}</span>
      {error && <span className="text-[11px]" style={{ color: "var(--danger)" }} role="alert">{error}</span>}
    </div>
  );
}
