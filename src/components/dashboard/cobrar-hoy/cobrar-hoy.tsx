"use client";

// «Cobrar hoy» (ws1-t4, ticket 3 de BEVADENT, 8d) — concepto, importe, pago recibido,
// saldo que queda y comprobante opcional en UN paso.
//
// No es un cuarto camino de cobro: por dentro hace, en este orden, lo que ya hacen
// «Nueva factura» (POST /api/invoices, mismo cuerpo, mismos impuestos por defecto) y
// «Registrar pago» (POST /api/invoices/:id, mismo cuerpo que useCobro/PaymentModal, con
// el mismo freno de «caja cerrada»). La nota y el pago quedan con su folio, su bitácora
// (Movimientos) y su corte de Caja como cualquier otro. Las cuentas en vivo salen de
// lib/invoices/cobrar-hoy (puras, con pruebas).
//
// Avisos: NO manda ningún aviso de cobro (el tope de uno al día no se toca). La única
// salida opcional es el comprobante del pago (POST …/send-receipt, `payment_receipt`):
// confirma dinero recibido, no pide dinero, y viene APAGADO.
//
// Reintento sin duplicar: si la nota se creó y el pago falló, la nota se recuerda y el
// siguiente clic solo registra el pago.

import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Search, Trash2, Check, ExternalLink } from "lucide-react";
import toast from "react-hot-toast";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { ButtonNew } from "@/components/ui/design-system/button-new";
import { useLocale, useT } from "@/i18n/i18n-provider";
import { textosDinero } from "@/lib/dinero/textos";
import { distintivosDeRepetidos } from "@/lib/invoices/procedimientos-repetidos";
import { fmtMXNdec } from "@/lib/format";
import { paidAtInstant } from "@/lib/billing/paid-at";
import { useHoyDeLaClinica } from "@/lib/billing/zona-clinica";
import { mensajeDeError } from "@/lib/errores/mensaje-de-error";
import { CLASES_FACTURA_REDISENO, clasesFactura as c } from "@/components/dashboard/factura-rediseno/raiz";
import h from "./cobrar-hoy.module.css";
import { METHODS, type PaymentMethod } from "@/components/dashboard/billing/payment-modal";
import { useFrenoCajaCerrada } from "@/components/dashboard/billing/aviso-caja-cerrada";
import { AvisoCajaCerrada, AvisoCajaDeOtraPersona } from "@/components/dashboard/billing/aviso-caja-cerrada.component";
import { AvisoPresupuestoPorCargar } from "./aviso-presupuesto-por-cargar";
import { AbonoAlPlan } from "./abono-al-plan";
// ws1-t11 «Doctor que cobró» (solo interno; sin el SQL no se pinta).
import { SelectorDoctorQueCobro, useDoctorQueCobro } from "@/components/dashboard/billing/doctor-que-cobro";
import { conceptosQueYaSonDelPlan, modoInicialCobroHoy, type ModoCobroHoy, type PlanConCuenta } from "@/lib/treatments/sin-doble-cobro";
import {
  conceptoDeLaCita,
  cuerpoNotaCobroHoy,
  pagoTrasCrear,
  vistaCobroHoy,
  type ConceptoCobroHoy,
  type FaltaCobroHoy,
  type ProcedimientoDelCatalogo,
} from "@/lib/invoices/cobrar-hoy";

export interface CobrarHoyProps {
  open: boolean;
  onClose: () => void;
  patientId: string;
  patientName?: string;
  /** Abierta desde una cita: la nota queda ligada a ella y el concepto nace de su motivo. */
  cita?: { id: string; motivo?: string | null } | null;
  clinicTaxMode?: string | null;
  /**
   * "billing.charge": sin él la hoja no ofrece el pago y solo crea el cargo (queda todo
   * por cobrar). Falla cerrado: quien no lo pasa no cobra. El servidor lo exige igual.
   */
  puedeCobrar?: boolean;
  /** "whatsapp.send": sin él no se ofrece el comprobante por WhatsApp. */
  puedeEnviarComprobante?: boolean;
  /** Notas anteriores por cobrar: se enlazan («Cobrar esas»), no se mezclan con la de hoy. */
  pendientes?: { cuantas: number; saldo: number } | null;
  onCobrarPendientes?: () => void;
  /** Al terminar (nota creada, con o sin pago): para refrescar la pantalla de origen. */
  onListo?: (nota: { id: string; invoiceNumber: string }) => void;
}

interface Linea extends ConceptoCobroHoy { key: string; texto: string }

let _seq = 0;
const nuevaClave = () => `ch-${++_seq}`;
const comoTexto = (n: number) => (Number.isFinite(n) ? String(n) : "");

const LLAVE_FALTA: Record<FaltaCobroHoy, string> = {
  sin_conceptos: "cobrarHoy.faltaSinConceptos",
  concepto_sin_nombre: "cobrarHoy.faltaNombre",
  importe_invalido: "cobrarHoy.faltaImporte",
  total_cero: "cobrarHoy.faltaTotalCero",
  pago_invalido: "cobrarHoy.faltaPago",
  pago_mayor: "cobrarHoy.faltaPagoMayor",
};

export function CobrarHoy(props: CobrarHoyProps) {
  // Mientras guarda no se cierra (ni Esc ni clic fuera): la nota podría quedar a medias.
  const ocupado = useRef(false);
  return (
    <Dialog open={props.open} onOpenChange={(o) => { if (!o && !ocupado.current) props.onClose(); }}>
      <DialogContent className={`${CLASES_FACTURA_REDISENO} ${c.modal} ${c.modalEstrecho}`}>
        {/* Se monta de cero en cada apertura: nunca arrastra lo de la vez anterior. */}
        {props.open && <CuerpoCobrarHoy {...props} ocupado={ocupado} />}
      </DialogContent>
    </Dialog>
  );
}

function CuerpoCobrarHoy({
  onClose, patientId, patientName, cita, clinicTaxMode, puedeCobrar = false, puedeEnviarComprobante, pendientes, onCobrarPendientes, onListo, ocupado,
}: CobrarHoyProps & { ocupado: React.MutableRefObject<boolean> }) {
  const t = useT();
  const [lineas, setLineas] = useState<Linea[]>([]);
  const [catalogo, setCatalogo] = useState<ProcedimientoDelCatalogo[]>([]);
  const [buscando, setBuscando] = useState(false);
  const [busqueda, setBusqueda] = useState("");
  const [pago, setPago] = useState<string>("");
  const [pagoTocado, setPagoTocado] = useState(false);
  const [metodo, setMetodo] = useState<PaymentMethod>("cash");
  const [referencia, setReferencia] = useState("");
  const [comprobante, setComprobante] = useState(false);
  const [guardando, setGuardando] = useState(false);
  // La nota ya creada en este intento (reintento = solo el pago).
  const [nota, setNota] = useState<{ id: string; invoiceNumber: string; balance: number } | null>(null);
  const [hecho, setHecho] = useState<{ id: string; invoiceNumber: string; cobrado: number; queda: number; comprobante: string | null } | null>(null);
  const freno = useFrenoCajaCerrada(true, metodo === "cash");
  // C-33: el «hoy» de la clínica.
  const hoy = useHoyDeLaClinica();
  // Auditoría de uso C-07: «Cobrar hoy» también dice de qué doctor es el cobro. Nace con
  // el que propone el servidor (cita de hoy → plan → cabecera, la regla del POST); si nadie
  // lo toca no se manda y el servidor aplica esa misma regla.
  const locale = useLocale();
  const txDoctor = textosDinero(locale).doctorCobro;
  const [doctores, setDoctores] = useState<Array<{ id: string; name: string }>>([]);
  const [doctorId, setDoctorId] = useState("");
  const [doctorTocado, setDoctorTocado] = useState(false);
  const doctorTocadoRef = useRef(false);
  const [origenDoctor, setOrigenDoctor] = useState<string | null>(null);
  // ws1-t11: el doctor que COBRA el pago de hoy, con la regla de Caja para la factura que se va a crear:
  // su cita (si se cobra desde una) → su doctor (el selector «Doctor» de arriba) → la cita de hoy → nadie.
  const doctorCobro = useDoctorQueCobro({ patientId, facturaDoctorId: doctorId || null, citaId: cita?.id ?? null });
  useEffect(() => {
    let vivo = true;
    fetch("/api/agenda/doctors")
      .then((r) => (r.ok ? r.json() : { doctors: [] }))
      .then((d) => { if (vivo) setDoctores(Array.isArray(d?.doctors) ? d.doctors.map((x: { id: string; name: string }) => ({ id: x.id, name: x.name })) : []); })
      .catch(() => {});
    // C-07 (segunda auditoría): desde una cita, su doctor (antes «Sin asignar» en la cita completada de la Fila).
    fetch(`/api/invoices/doctor-sugerido?patientId=${encodeURIComponent(patientId)}${cita?.id ? `&appointmentId=${encodeURIComponent(cita.id)}` : ""}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { doctorId?: string | null; origen?: string } | null) => {
        // Solo si nadie eligió mientras tanto.
        if (!vivo || !d || doctorTocadoRef.current) return;
        setDoctorId(d.doctorId ?? "");
        setOrigenDoctor(d.doctorId ? (d.origen ?? null) : null);
      })
      .catch(() => {});
    return () => { vivo = false; };
  }, [patientId, cita?.id]);

  // Tarifario (el mismo que usa «Nueva factura») y, desde una cita, el concepto de su motivo.
  useEffect(() => {
    let vivo = true;
    fetch("/api/procedures")
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => {
        if (!vivo) return;
        const lista: ProcedimientoDelCatalogo[] = (Array.isArray(d) ? d : d?.procedures ?? [])
          .filter((p: any) => p && p.id && p.name && p.isActive !== false)
          .map((p: any) => ({ id: String(p.id), name: String(p.name), basePrice: Number(p.basePrice) || 0, category: p.category ?? null, duration: p.duration ?? null, description: p.description ?? null }));
        setCatalogo(lista);
        const inicial = conceptoDeLaCita(cita?.motivo, lista);
        if (inicial) {
          setLineas((prev) => (prev.length ? prev : [{ ...inicial, key: nuevaClave(), texto: comoTexto(inicial.importe) }]));
        }
      })
      .catch(() => {
        const inicial = conceptoDeLaCita(cita?.motivo, []);
        if (vivo && inicial) setLineas((prev) => (prev.length ? prev : [{ ...inicial, key: nuevaClave(), texto: "" }]));
      });
    return () => { vivo = false; };
  }, [cita?.motivo]);

  // ws1-t12 · fase 2: con un plan de tratamiento que tiene (o debe tener) nota de cobro, lo de hoy es un
  // ABONO a esa nota, no una factura nueva (decisión de Rafael, 20-oct-2026). Sin permiso para ver
  // planes o dinero, o sin planes con filas, la hoja es la de siempre.
  const [planes, setPlanes] = useState<PlanConCuenta[] | null>(null);
  const [modo, setModo] = useState<ModoCobroHoy>("nota_nueva");
  const [planElegido, setPlanElegido] = useState<string | null>(null);
  const modoTocado = useRef(false);
  const [confirmaFuera, setConfirmaFuera] = useState(false);
  // Si no se pudo saber (error, sin permiso), no se cobra a ciegas: se avisa y se pide confirmar.
  const [planesError, setPlanesError] = useState(false);
  // Al unir la fase 2 (REPORTE-ws1-t1 §6): los planes con filas AGENDADAS en esta cita. Lo dicen las
  // filas ligadas (servidor), no el «Plan: » del motivo, que se puede borrar al editar la cita.
  const [planesDeLaCita, setPlanesDeLaCita] = useState<string[]>([]);
  const leerPlanes = async (): Promise<{ planes: PlanConCuenta[]; deLaCita: string[] } | null> => {
    try {
      const deCita = cita?.id ? `&appointmentId=${encodeURIComponent(cita.id)}` : "";
      const r = await fetch(`/api/treatments/cuentas?patientId=${encodeURIComponent(patientId)}${deCita}`);
      const d = r.ok ? await r.json() : null;
      if (!Array.isArray(d?.planes)) return null;
      const deLaCita = Array.isArray(d.planesDeLaCita) ? d.planesDeLaCita.filter((x: unknown): x is string => typeof x === "string") : [];
      return { planes: d.planes as PlanConCuenta[], deLaCita };
    } catch {
      return null;
    }
  };
  useEffect(() => {
    let vivo = true;
    leerPlanes().then((leida) => {
      if (!vivo) return;
      const lista = leida?.planes ?? [];
      setPlanesError(leida === null);
      setPlanes(lista);
      setPlanesDeLaCita(leida?.deLaCita ?? []);
      if (modoTocado.current) return;
      const inicial = modoInicialCobroHoy(lista, leida?.deLaCita ?? []);
      setModo(inicial.modo);
      setPlanElegido(inicial.planId);
    });
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patientId]);
  const opcionesPlan = (planes ?? []).filter((p) => p.conFilas && (p.saldo > 0.005 || (p.porFacturar > 0.005 && p.notas.length === 0 && p.estado !== "ABANDONED")));
  const planSel = opcionesPlan.find((p) => p.planId === planElegido) ?? null;
  const elegir = (m: ModoCobroHoy, planId: string | null) => { modoTocado.current = true; setModo(m); setPlanElegido(planId); };

  const conceptos: ConceptoCobroHoy[] = lineas.map((l) => ({ nombre: l.nombre, importe: l.texto === "" ? NaN : Number(l.texto), procedureId: l.procedureId }));
  // Conceptos de la nota nueva que ya son de un plan: cobrarlos aparte sería cobrarlos dos veces.
  const yaDelPlan = planes && nota === null ? conceptosQueYaSonDelPlan(conceptos, planes) : [];
  // Mientras no se sabe si el paciente tiene plan, no se cobra (revisión, hallazgo 2): la nota nueva
  // podría ser lo que su nota del plan ya cobra.
  // La cita misma es del plan: la nota nueva solo si es OTRO procedimiento (el servidor lo exige igual).
  const citaDelPlan = planesDeLaCita.length > 0;
  const bloqueoDelPlan = nota === null && (planes === null || ((yaDelPlan.length > 0 || planesError || citaDelPlan) && !confirmaFuera));
  // Mientras no se toque, «paga hoy» sigue al total: lo normal es que pague todo.
  // Sin "billing.charge" el pago es 0: solo se crea el cargo (revisión ws1-t1, fallo 1).
  const vista = vistaCobroHoy({ conceptos, puedeCobrar, pagoTocado, pago, clinicTaxMode });
  const pagoEfectivo = vista.pago;

  const coincidencias = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return (q ? catalogo.filter((p) => p.name.toLowerCase().includes(q)) : catalogo).slice(0, 30);
  }, [catalogo, busqueda]);

  // N-08 (segunda auditoría): los procedimientos repetidos se distinguen en la lista.
  const repetidos = useMemo(() => distintivosDeRepetidos(catalogo), [catalogo]);

  const ponLinea = (key: string, cambio: Partial<Linea>) => setLineas((prev) => prev.map((l) => (l.key === key ? { ...l, ...cambio } : l)));

  async function guardar(sinAvisoCaja?: unknown) {
    if (guardando || vista.falta || bloqueoDelPlan) return;
    // C-15: transferencia sin referencia no (misma regla que el anticipo recibido).
    if (pagoEfectivo > 0 && metodo === "transfer" && !referencia.trim()) {
      toast.error(textosDinero(locale).cobro.faltaReferencia);
      return;
    }
    setGuardando(true);
    ocupado.current = true;
    try {
      // Efectivo con la caja cerrada: se avisa ANTES de crear nada (mismo freno que «Registrar pago»).
      if (pagoEfectivo > 0 && sinAvisoCaja !== true && (await freno.frenar())) return;
      freno.ocultar();

      // 1) La nota (una sola vez por apertura).
      let actual = nota;
      if (!actual) {
        const res = await fetch("/api/invoices", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(cuerpoNotaCobroHoy({
            patientId, appointmentId: cita?.id ?? null, conceptos, clinicTaxMode, conPagoHoy: pagoEfectivo > 0,
            // C-07: lo elegido a mano viaja (null = «Sin asignar» a propósito); si no, hereda.
            ...(doctorTocado ? { doctorId: doctorId || null } : {}),
            // Solo confirma «es otro procedimiento» quien lo marcó VIENDO un aviso del plan (el de la cita o el
            // del concepto). La casilla de «no se pudo comprobar el plan» no dice nada de ESTA cita: ahí el
            // servidor decide (409 cita_del_plan) y la hoja enseña su aviso.
            fueraDelPlan: confirmaFuera && (citaDelPlan || yaDelPlan.length > 0),
          })),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (out?.code === "cita_del_plan" && Array.isArray(out.planIds)) {
            // El servidor sabe que la cita es del plan y la hoja no lo sabía: se enseña su aviso y su casilla.
            setPlanesDeLaCita(out.planIds.filter((x: unknown): x is string => typeof x === "string"));
            setConfirmaFuera(false);
          }
          toast.error(mensajeDeError(out, t, { estado: res.status, porDefecto: t("cobrarHoy.errorCrear") }));
          return;
        }
        actual = { id: String(out.id), invoiceNumber: String(out.invoiceNumber ?? ""), balance: Number(out.balance ?? vista.total) };
        setNota(actual);
      }

      // 2) El pago, sobre lo que de verdad quedó (el anticipo pudo descontar al crear).
      let cobrado = 0;
      const { monto, recortado } = pagoTrasCrear(pagoEfectivo, actual.balance);
      if (recortado) {
        toast(t("cobrarHoy.anticipo", { cobra: fmtMXNdec(monto), pedido: fmtMXNdec(pagoEfectivo) }), { duration: 10000 });
      }
      if (monto > 0) {
        const res = await fetch(`/api/invoices/${actual.id}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            amount: monto,
            method: metodo,
            paidAt: paidAtInstant(hoy, undefined, hoy)?.toISOString(),
            reference: referencia.trim() || undefined,
            ...doctorCobro.cuerpo(),
          }),
        });
        if (!res.ok) {
          const cuerpo = await res.json().catch(() => ({}));
          toast.error(t("cobrarHoy.errorPago", {
            folio: actual.invoiceNumber,
            motivo: mensajeDeError(cuerpo, t, { estado: res.status, porDefecto: t("clinical.paymentModal.registerErrorGeneric") }),
          }), { duration: 12000 });
          return;
        }
        cobrado = monto;
      }

      // 3) Comprobante, solo si se pidió y hubo pago. Si no sale, el cobro sigue hecho.
      let estadoComprobante: string | null = null;
      if (comprobante && cobrado > 0 && freno.whatsappConectado !== false) {
        try {
          const res = await fetch(`/api/invoices/${actual.id}/send-receipt`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          });
          const out = await res.json().catch(() => ({}));
          estadoComprobante = res.ok
            ? t("cobrarHoy.comprobanteEnviado")
            : t("cobrarHoy.comprobanteNo", { motivo: mensajeDeError(out, t, { estado: res.status }) });
        } catch (e) {
          estadoComprobante = t("cobrarHoy.comprobanteNo", { motivo: mensajeDeError(e, t) });
        }
      }

      const queda = Math.max(0, Math.round((actual.balance - cobrado) * 100) / 100);
      setHecho({ id: actual.id, invoiceNumber: actual.invoiceNumber, cobrado, queda, comprobante: estadoComprobante });
      toast.success(cobrado > 0
        ? t("cobrarHoy.toastCobrado", { monto: fmtMXNdec(cobrado), folio: actual.invoiceNumber })
        : t("cobrarHoy.toastCargo", { folio: actual.invoiceNumber }));
      onListo?.({ id: actual.id, invoiceNumber: actual.invoiceNumber });
    } catch (e) {
      toast.error(mensajeDeError(e, t, { porDefecto: t("cobrarHoy.errorCrear") }));
    } finally {
      setGuardando(false);
      ocupado.current = false;
    }
  }

  const titulo = patientName ? t("cobrarHoy.tituloCon", { patient: patientName }) : t("cobrarHoy.titulo");

  // «¿Qué se cobra hoy?»: abono a un plan (o crear su nota) u otra cosa (la nota nueva de siempre).
  const selector = opcionesPlan.length > 0 && nota === null && !hecho ? (
    <div className={c.bloque} role="radiogroup" aria-label={t("planTratamiento.cobro.queSeCobra")} data-cobrar-hoy-modo>
      <h3 className={c.bloqueTitulo}>{t("planTratamiento.cobro.queSeCobra")}</h3>
      <div className={h.opciones}>
        {opcionesPlan.map((p) => {
          const m: ModoCobroHoy = p.saldo > 0.005 ? "abono" : "nota_del_plan";
          const activo = modo === m && planElegido === p.planId;
          return (
            <button key={p.planId} type="button" role="radio" aria-checked={activo} className={`${c.metodo} ${activo ? c.metodoActivo : ""}`}
              onClick={() => elegir(m, p.planId)} disabled={guardando} data-cobrar-hoy-plan={p.planId}>
              {m === "abono"
                // «debe» = lo hecho menos lo pagado (26-oct); se puede abonar hasta lo aceptado (adelanto).
                ? t("planTratamiento.cobro.opcionAbono", { plan: p.nombre, saldo: fmtMXNdec(p.debe ?? p.saldo) })
                : t("planTratamiento.cobro.opcionNota", { plan: p.nombre, monto: fmtMXNdec(p.porFacturar) })}
            </button>
          );
        })}
        <button type="button" role="radio" aria-checked={modo === "nota_nueva"} className={`${c.metodo} ${modo === "nota_nueva" ? c.metodoActivo : ""}`}
          onClick={() => elegir("nota_nueva", null)} disabled={guardando} data-cobrar-hoy-otra>
          {t("planTratamiento.cobro.opcionOtra")}
        </button>
      </div>
    </div>
  ) : null;

  if (modo !== "nota_nueva" && planSel) {
    return (
      <AbonoAlPlan
        key={`${planSel.planId}:${modo}`}
        titulo={titulo}
        plan={planSel}
        modo={modo}
        puedeCobrar={puedeCobrar}
        puedeEnviarComprobante={puedeEnviarComprobante}
        releer={async () => {
          const leida = await leerPlanes();
          if (leida) setPlanes(leida.planes);
          return leida?.planes.find((p) => p.planId === planSel.planId) ?? null;
        }}
        ocupado={ocupado}
        onClose={onClose}
        onListo={onListo}
        selector={selector}
        patientId={patientId}
      />
    );
  }

  if (hecho) {
    return (
      <>
        <DialogHeader className={c.cabecera}>
          <DialogTitle className={c.titulo}>{titulo}</DialogTitle>
        </DialogHeader>
        <div className={c.cuerpo}>
          <div className={c.resumen} role="status">
            <div className={c.resumenFila}>
              <span className={c.rotulo}>{t("cobrarHoy.nota")}</span>
              <span className={`${c.cifra} ${c.folio}`}>{hecho.invoiceNumber}</span>
            </div>
            <div className={c.resumenFila}>
              <span className={c.rotulo}>{t("cobrarHoy.cobrado")}</span>
              <span className={`${c.cifra} ${c.cifraExito}`}>{fmtMXNdec(hecho.cobrado)}</span>
            </div>
            <div className={c.resumenFila}>
              <span className={c.rotulo}>{hecho.queda > 0 ? t("cobrarHoy.quedaPorCobrar") : t("cobrarHoy.liquidada")}</span>
              <span className={`${c.cifra} ${c.cifraTotal} ${hecho.queda > 0 ? c.cifraPeligro : c.cifraExito}`}>{fmtMXNdec(hecho.queda)}</span>
            </div>
          </div>
          {hecho.comprobante && <p className={c.ayuda}>{hecho.comprobante}</p>}
        </div>
        <DialogFooter className={c.pie}>
          <a className={c.enlace} href={`/api/invoices/${hecho.id}/print`} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={13} aria-hidden /> {t("cobrarHoy.verComprobante")}
          </a>
          <ButtonNew variant="primary" onClick={onClose}>{t("cobrarHoy.cerrar")}</ButtonNew>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader className={c.cabecera}>
        <DialogTitle className={c.titulo}>{titulo}</DialogTitle>
      </DialogHeader>

      <div className={c.cuerpo}>
        <p className={c.ayuda}>{t("cobrarHoy.intro")}</p>
        {selector}
        {/* ws1-t5 (F10): presupuesto aceptado con conceptos sin cargar → no cobrarlo dos veces. */}
        {nota === null && <AvisoPresupuestoPorCargar patientId={patientId} />}

        {/* Qué se cobra */}
        <div className={c.bloque}>
          <div className={`${c.bloqueCabeza} ${h.cabeza}`}>
            <h3 className={c.bloqueTitulo}>{t("cobrarHoy.conceptos")}</h3>
            {nota === null && (
              <div className={c.bloqueAcciones}>
                <button type="button" className={c.enlace} onClick={() => setBuscando((v) => !v)}>
                  <Search size={13} aria-hidden /> {t("cobrarHoy.delCatalogo")}
                </button>
                <button type="button" className={`${c.enlace} ${c.enlaceSuave}`}
                  onClick={() => setLineas((prev) => [...prev, { key: nuevaClave(), nombre: "", importe: NaN, texto: "", procedureId: null }])}>
                  <Plus size={13} aria-hidden /> {t("cobrarHoy.lineaLibre")}
                </button>
              </div>
            )}
          </div>

          {buscando && nota === null && (
            <div className={c.buscador}>
              <input
                autoFocus
                className={c.input}
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                placeholder={t("cobrarHoy.buscar")}
                aria-label={t("cobrarHoy.buscar")}
              />
              <div className={c.opciones}>
                {coincidencias.length === 0 ? (
                  <p className={c.vacio}>{t("cobrarHoy.sinCoincidencias")}</p>
                ) : coincidencias.map((p) => (
                  <button key={p.id} type="button" className={c.opcion}
                    onClick={() => {
                      // N-07 (segunda auditoría): si hay un renglón sin importe (el motivo de la
                      // cita, una línea libre en blanco), se LLENA ese; antes se añadía otro y
                      // «Cobrar» quedaba apagado hasta borrar el vacío.
                      setLineas((prev) => {
                        const nuevo = { nombre: p.name, importe: p.basePrice, texto: comoTexto(p.basePrice), procedureId: p.id };
                        const i = prev.findIndex((l) => l.texto.trim() === "" || !l.nombre.trim());
                        return i >= 0 ? prev.map((l, j) => (j === i ? { ...l, ...nuevo } : l)) : [...prev, { key: nuevaClave(), ...nuevo }];
                      });
                      setBusqueda("");
                      setBuscando(false);
                    }}>
                    <span>
                      {p.name}
                      {repetidos.get(p.id) && <span className={c.ayuda} style={{ display: "block" }}>{repetidos.get(p.id)}</span>}
                    </span>
                    <span className={`${c.cifra} ${c.cifraApagada}`}>{fmtMXNdec(p.basePrice)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {lineas.length === 0 ? (
            <p className={c.vacio}>{t("cobrarHoy.vacio")}</p>
          ) : (
            <div className={c.conceptos}>
              {lineas.map((l) => (
                <div key={l.key} className={c.concepto}>
                  <div className={c.conceptoCabeza}>
                    <input
                      className={c.conceptoNombre}
                      value={l.nombre}
                      disabled={nota !== null}
                      onChange={(e) => ponLinea(l.key, { nombre: e.target.value })}
                      placeholder={t("cobrarHoy.conceptoPlaceholder")}
                      aria-label={t("cobrarHoy.conceptoPlaceholder")}
                    />
                    {nota === null && (
                      <button type="button" className={c.botonIcono} onClick={() => setLineas((prev) => prev.filter((x) => x.key !== l.key))}
                        aria-label={t("cobrarHoy.quitar")} title={t("cobrarHoy.quitar")}>
                        <Trash2 size={14} aria-hidden />
                      </button>
                    )}
                  </div>
                  <label className={c.campo}>
                    <span className={c.campoRotulo}>{t("cobrarHoy.importe")}</span>
                    <input
                      className={c.input}
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="0.01"
                      value={l.texto}
                      disabled={nota !== null}
                      onChange={(e) => ponLinea(l.key, { texto: e.target.value })}
                    />
                  </label>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* C-07: de qué doctor es el cobro (comisiones y «Por doctor»). */}
        {nota === null && (
          <label className={c.campo}>
            <span className={c.campoRotulo}>{txDoctor.doctor}</span>
            <select
              className={c.input}
              value={doctorId}
              onChange={(e) => { doctorTocadoRef.current = true; setDoctorTocado(true); setOrigenDoctor(null); setDoctorId(e.target.value); }}
              disabled={guardando}
              data-cobrar-hoy-doctor
            >
              <option value="">{txDoctor.sinAsignar}</option>
              {doctores.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            {doctorId && origenDoctor && txDoctor.origen[origenDoctor] && (
              <span className={c.ayuda}>{txDoctor.origen[origenDoctor]}</span>
            )}
            {!doctorId && <span className={c.ayuda}>{txDoctor.sinDoctor}</span>}
          </label>
        )}

        {/* Pago recibido hoy. Sin "billing.charge" (p. ej. un doctor) no se ofrece: se
            crea el cargo y lo cobra quien tiene el permiso. */}
        {!puedeCobrar ? (
          <div className={c.bloque}>
            <h3 className={c.bloqueTitulo}>{t("cobrarHoy.pagoTitulo")}</h3>
            <p className={c.ayuda}>{t("cobrarHoy.sinPermisoCobro")}</p>
          </div>
        ) : (
        <div className={c.bloque}>
          <div className={`${c.bloqueCabeza} ${h.cabeza}`}>
            <h3 className={c.bloqueTitulo}>{t("cobrarHoy.pagoTitulo")}</h3>
            <div className={c.bloqueAcciones}>
              <button type="button" className={c.enlace} onClick={() => { setPagoTocado(false); setPago(""); }} disabled={guardando}>
                {t("cobrarHoy.todo")}
              </button>
              <button type="button" className={`${c.enlace} ${c.enlaceSuave}`} onClick={() => { setPagoTocado(true); setPago("0"); }} disabled={guardando}>
                {t("cobrarHoy.sinPago")}
              </button>
            </div>
          </div>
          <label className={c.campo}>
            <span className={c.campoRotulo}>{t("cobrarHoy.monto")}</span>
            <input
              className={c.input}
              type="number"
              inputMode="decimal"
              min={0}
              step="0.01"
              value={pagoTocado ? pago : comoTexto(vista.total)}
              onChange={(e) => { setPagoTocado(true); setPago(e.target.value); }}
              disabled={guardando}
            />
          </label>
          {pagoEfectivo > 0 && (
            <div className={c.campo}>
              <span className={c.campoRotulo}>{t("clinical.paymentModal.paymentMethod")}</span>
              <div className={c.metodos}>
                {METHODS.map((m) => {
                  const Icono = m.icon;
                  const activo = m.value === metodo;
                  return (
                    <button key={m.value} type="button" aria-pressed={activo}
                      className={`${c.metodo} ${activo ? c.metodoActivo : ""}`}
                      onClick={() => setMetodo(m.value)} disabled={guardando}>
                      <Icono size={14} aria-hidden /> {t(m.labelKey)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {/* Decisión 16: la caja la abrió otra persona; va bajo los métodos (N-07: antes se encimaba). */}
          {pagoEfectivo > 0 && <AvisoCajaDeOtraPersona nombre={freno.cajaDe} />}
          {pagoEfectivo > 0 && metodo !== "cash" && (
            <label className={c.campo}>
              {/* F1 (tercera auditoría): en transferencia es obligatoria (C-15); la etiqueta lo dice. */}
              <span className={c.campoRotulo}>{metodo === "transfer" ? textosDinero(locale).cobro.referenciaObligatoria : t("cobrarHoy.referencia")}</span>
              <input className={c.input} value={referencia} onChange={(e) => setReferencia(e.target.value)} disabled={guardando} required={metodo === "transfer"} aria-required={metodo === "transfer"} />
            </label>
          )}
          {/* ws1-t11: «Doctor que cobró» (por defecto el de la factura; solo interno). */}
          {pagoEfectivo > 0 && <SelectorDoctorQueCobro doctor={doctorCobro} bloqueado={guardando} clases={{ campo: c.campo, rotulo: c.campoRotulo, input: c.input, ayuda: c.ayuda }} />}
          {/* N-06 (segunda auditoría): sin WhatsApp conectado no se ofrece mandarlo; se dice. */}
          {puedeEnviarComprobante && pagoEfectivo > 0 && freno.whatsappConectado === false && (
            <p className={c.ayuda}>{textosDinero(locale).cobro.sinWhatsapp}</p>
          )}
          {puedeEnviarComprobante && pagoEfectivo > 0 && freno.whatsappConectado !== false && (
            <label className={c.casilla}>
              <input type="checkbox" checked={comprobante} onChange={(e) => setComprobante(e.target.checked)} disabled={guardando} />
              <span>
                {t("cobrarHoy.comprobante")}
                <span className={`${c.ayuda} ${h.ayudaCasilla}`}>{t("cobrarHoy.comprobanteAyuda")}</span>
              </span>
            </label>
          )}
        </div>
        )}

        {/* Lo que va a quedar, antes de guardar */}
        <div className={c.totales} aria-live="polite">
          <div className={c.totalFila}>
            <span>{t("cobrarHoy.total")}</span>
            <span className={c.cifra}>{fmtMXNdec(vista.total)}</span>
          </div>
          <div className={c.totalFila}>
            <span>{t("cobrarHoy.pagaHoy")}</span>
            <span className={`${c.cifra} ${c.cifraExito}`}>{fmtMXNdec(vista.pago)}</span>
          </div>
          <div className={`${c.totalFila} ${c.totalFinal}`}>
            <span>{vista.saldoQueda > 0 ? t("cobrarHoy.quedaPorCobrar") : t("cobrarHoy.liquidada")}</span>
            <span className={`${c.cifra} ${c.cifraTotal} ${vista.saldoQueda > 0 ? c.cifraPeligro : c.cifraExito}`}>{fmtMXNdec(vista.saldoQueda)}</span>
          </div>
        </div>

        {/* ws1-t12 · fase 2: no se pudo comprobar el plan del paciente: confirmar antes de cobrar aparte. */}
        {planesError && nota === null && yaDelPlan.length === 0 && !citaDelPlan && (
          <div className={`${c.aviso} ${c.avisoAlerta}`} role="alert" data-cobrar-hoy-plan-sin-leer>
            <span>{t("planTratamiento.cobro.planSinLeer")}</span>
            <label className={c.casilla}>
              <input type="checkbox" checked={confirmaFuera} onChange={(e) => setConfirmaFuera(e.target.checked)} disabled={guardando} />
              <span>{t("planTratamiento.cobro.esOtro")}</span>
            </label>
          </div>
        )}
        {/* Al unir la fase 2: la CITA es del plan (tiene sus procedimientos agendados): lo de hoy se abona. */}
        {citaDelPlan && nota === null && yaDelPlan.length === 0 && (
          <div className={`${c.aviso} ${c.avisoAlerta}`} role="alert" data-cobrar-hoy-cita-del-plan>
            <span>
              {(() => {
                // Sin poder leer los planes (lo dijo el servidor al cobrar) no hay nombre que enseñar.
                const nombres = (planes ?? []).filter((p) => planesDeLaCita.includes(p.planId)).map((p) => p.nombre).join(", ");
                return nombres ? t("planTratamiento.cobro.citaDelPlan", { plan: nombres }) : t("planTratamiento.cobro.citaDelPlanSinNombre");
              })()}
            </span>
            {opcionesPlan.some((p) => planesDeLaCita.includes(p.planId)) && (
              <button type="button" className={`${c.enlace} ${h.enlaceAviso}`} disabled={guardando}
                onClick={() => { const p = opcionesPlan.find((x) => planesDeLaCita.includes(x.planId))!; elegir(p.saldo > 0.005 ? "abono" : "nota_del_plan", p.planId); }}>
                {t("planTratamiento.cobro.irAlAbono")}
              </button>
            )}
            <label className={c.casilla}>
              <input type="checkbox" checked={confirmaFuera} onChange={(e) => setConfirmaFuera(e.target.checked)} disabled={guardando} data-cobrar-hoy-confirma-fuera />
              <span>{t("planTratamiento.cobro.esOtro")}</span>
            </label>
          </div>
        )}
        {/* ws1-t12 · fase 2: lo que ya es de un plan se abona a su nota; aparte, solo si es OTRO procedimiento. */}
        {yaDelPlan.length > 0 && (
          <div className={`${c.aviso} ${c.avisoAlerta}`} role="alert" data-cobrar-hoy-ya-del-plan>
            <span>
              {t("planTratamiento.cobro.yaDelPlan", {
                conceptos: yaDelPlan.map((x) => conceptos[x.indice]?.nombre).filter(Boolean).join(", "),
                plan: Array.from(new Set(yaDelPlan.map((x) => x.plan))).join(", "),
              })}
            </span>
            {opcionesPlan.length > 0 && (
              <button type="button" className={`${c.enlace} ${h.enlaceAviso}`} disabled={guardando}
                onClick={() => { const p = opcionesPlan[0]; elegir(p.saldo > 0.005 ? "abono" : "nota_del_plan", p.planId); }}>
                {t("planTratamiento.cobro.irAlAbono")}
              </button>
            )}
            <label className={c.casilla}>
              <input type="checkbox" checked={confirmaFuera} onChange={(e) => setConfirmaFuera(e.target.checked)} disabled={guardando} data-cobrar-hoy-confirma-fuera />
              <span>{t("planTratamiento.cobro.esOtro")}</span>
            </label>
          </div>
        )}

        {vista.falta && lineas.length > 0 && (
          <p className={`${c.ayuda} ${c.cifraPeligro}`} role="alert">
            {t(LLAVE_FALTA[vista.falta], { total: fmtMXNdec(vista.total) })}
          </p>
        )}
        {pendientes && pendientes.cuantas > 0 && (
          <div className={`${c.aviso} ${c.avisoAlerta}`}>
            <span>{t("cobrarHoy.pendientes", { monto: fmtMXNdec(pendientes.saldo), n: pendientes.cuantas })}</span>
            {onCobrarPendientes && (
              <button type="button" className={`${c.enlace} ${h.enlaceAviso}`} onClick={onCobrarPendientes} disabled={guardando || nota !== null}>
                {t("cobrarHoy.cobrarPendientes")}
              </button>
            )}
          </div>
        )}

        {nota && (
          <p className={`${c.aviso} ${c.avisoAlerta}`}>{t("cobrarHoy.notaCreada", { folio: nota.invoiceNumber })}</p>
        )}
      </div>

      {freno.visible && <AvisoCajaCerrada onCobrarDeTodosModos={() => guardar(true)} ocupado={guardando} />}


      <DialogFooter className={c.pie}>
        <ButtonNew variant="ghost" onClick={onClose} disabled={guardando}>
          {nota ? t("cobrarHoy.cerrar") : t("common.cancel")}
        </ButtonNew>
        <ButtonNew variant="primary" onClick={() => guardar()} disabled={guardando || vista.falta !== null || bloqueoDelPlan}>
          {guardando ? t("cobrarHoy.guardando") : (
            <>
              <Check size={14} aria-hidden />{" "}
              {pagoEfectivo > 0 ? t("cobrarHoy.boton", { monto: fmtMXNdec(vista.pago) }) : t("cobrarHoy.botonSinPago")}
            </>
          )}
        </ButtonNew>
      </DialogFooter>
    </>
  );
}
