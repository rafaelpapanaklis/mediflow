"use client";

// «Paga otra persona» (ws1-t10, aprobado por Rafael). Tres piezas:
//   · SeccionPagaOtraPersona — en la pestaña Facturación de la ficha, ARRIBA del
//     estado de cuenta: alta, edición y baja (lógica) de quienes pagan por el paciente.
//   · FormularioPersonaQuePaga — el mismo formulario para la sección y para
//     «+ Agregar persona…» del cobro (sin salir del cobro).
//   · SelectorQuienPaga — el dropdown compacto «¿Quién paga?» al registrar un pago.
// Una sola lista (ped_guardians): los responsables de ortodoncia salen aquí también.
// Sin el SQL la sección lo dice y el selector no se pinta: el cobro es el de siempre.
// Estilo con tokens del tema (claro/oscuro), nada de hex.

import { useCallback, useEffect, useId, useRef, useState } from "react";
import toast from "react-hot-toast";
import { Plus, Pencil, Trash2, Users } from "lucide-react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ButtonNew } from "@/components/ui/design-system/button-new";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useT } from "@/i18n/i18n-provider";
import { REGIMENES_FISCALES } from "@/lib/cfdi-catalogs";
import { mensajeDeError } from "@/lib/errores/mensaje-de-error";
import { PARENTESCOS, avisoReceptorYaTimbrado, nombreYParentesco, type PagadorDePago } from "@/lib/invoices/pagadores";
import type { PersonaQuePaga } from "@/lib/invoices/pagadores-db";
import {
  ESPERA_MAXIMA_PAGADORES_MS, cargaAlFallar, cargaAlPedir, clasificarRespuestaPagadores, cobroEsperaPagadores, estadoDelSelector,
  leerFuncionSabida, valorFuncionSabida, type CargaPagadores,
} from "@/lib/invoices/carga-pagadores";

export type { PersonaQuePaga };

/** El borde de las tarjetas de Facturación (token del tema; claro y oscuro). */
const BORDE = { borderColor: "var(--border-soft)" } as const;

// ── Datos ──────────────────────────────────────────────────────────────────

export function usePersonasQuePagan(patientId: string | null | undefined, activo = true) {
  const [estado, setEstado] = useState<{ cargando: boolean; activo: boolean; personas: PersonaQuePaga[] }>({ cargando: true, activo: false, personas: [] });
  const [vuelta, setVuelta] = useState(0);
  useEffect(() => {
    if (!activo || !patientId) return;
    let vivo = true;
    fetch(`/api/payments/pagadores?patientId=${encodeURIComponent(patientId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (typeof d?.activo === "boolean") anotarFuncionPagadores(d.activo); if (vivo) setEstado({ cargando: false, activo: d?.activo === true, personas: Array.isArray(d?.personas) ? d.personas : [] }); })
      .catch(() => { if (vivo) setEstado({ cargando: false, activo: false, personas: [] }); });
    return () => { vivo = false; };
  }, [patientId, activo, vuelta]);
  return { ...estado, recargar: useCallback(() => setVuelta((n) => n + 1), []) };
}

export interface PagadoresDeFactura {
  activo: boolean;
  patientId: string | null;
  personas: PersonaQuePaga[];
  /** Quién pagó cada cobro (solo los que no pagó el paciente). */
  porPago: Record<string, PagadorDePago>;
  deLaFactura: { tipo: "paciente" } | { tipo: "persona"; pagador: PagadorDePago } | { tipo: "varios"; nombres: string[] };
  receptorTimbrado: { nombre: string; rfc: string } | null;
}

const SIN_PAGADORES: PagadoresDeFactura = { activo: false, patientId: null, personas: [], porPago: {}, deLaFactura: { tipo: "paciente" }, receptorTimbrado: null };

// ¿Está activa la función en esta clínica? Lo aprende la pestaña de la primera respuesta y lo
// guarda en sessionStorage: con la función apagada (sin el SQL) el cobro no espera nada, como
// antes. Mientras no se sabe, se espera (una sola vuelta; el servidor contesta rápido sin el SQL).
// ws1-t12 (m2): «apagada» caduca a los 60 s (ver leerFuncionSabida); «activa» la pisa al llegar.
const CLAVE_ACTIVO = "dc.pagaOtraPersona.activo";
let activoAnotado: string | null = null;
export function funcionPagadoresSabida(): boolean | null {
  if (activoAnotado === null && typeof window !== "undefined") {
    try { activoAnotado = window.sessionStorage.getItem(CLAVE_ACTIVO); } catch { /* sin sessionStorage: no se sabe */ }
  }
  return leerFuncionSabida(activoAnotado, Date.now());
}
export function anotarFuncionPagadores(activo: boolean) {
  activoAnotado = valorFuncionSabida(activo, Date.now());
  try { window.sessionStorage.setItem(CLAVE_ACTIVO, activoAnotado); } catch { /* nada */ }
}

/** Todo lo de «quién paga» de una factura (GET /api/invoices/[id]/pagadores). Sin respuesta: nada (la ficha de siempre). */
export function usePagadoresDeFactura(invoiceId: string | null | undefined, activo: boolean, clave: number | string = 0) {
  const [datos, setDatos] = useState<PagadoresDeFactura>(SIN_PAGADORES);
  const [carga, setCarga] = useState<CargaPagadores>("cargando");
  const [vuelta, setVuelta] = useState(0);
  // rev1 (hallazgo 6): al RECARGAR (misma factura) se conservan los datos de antes hasta que
  // llegue la respuesta; si la recarga falla, se quedan. Solo se vacía al cambiar de factura o cerrar.
  const deQuien = useRef<string | null>(null);
  const claveActual = activo && invoiceId ? invoiceId : null;
  useEffect(() => {
    if (deQuien.current !== claveActual) { setDatos(SIN_PAGADORES); setCarga("cargando"); deQuien.current = claveActual; }
    if (!activo || !invoiceId) return;
    const ctrl = new AbortController();
    // Una recarga con datos ya pintados no vuelve a «cargando» (el cobro no espera otra vez);
    // «Reintentar» tras un fallo, sí.
    setCarga(cargaAlPedir);
    const fallo = () => { if (!ctrl.signal.aborted) setCarga(cargaAlFallar); };
    const tope = setTimeout(fallo, ESPERA_MAXIMA_PAGADORES_MS);
    fetch(`/api/invoices/${encodeURIComponent(invoiceId)}/pagadores`, { cache: "no-store", signal: ctrl.signal })
      .then(async (r) => {
        const d = r.ok ? await r.json().catch(() => null) : null;
        if (ctrl.signal.aborted) return;
        const que = clasificarRespuestaPagadores(r.status, d);
        if (que === "fallo") { fallo(); return; }
        // 4xx (sin permiso, factura de otra clínica…): aquí no se elige quién paga; no es un fallo.
        if (que === "sin-datos") { setCarga("listo"); return; }
        if (typeof d.activo === "boolean") anotarFuncionPagadores(d.activo);
        setDatos({ ...SIN_PAGADORES, ...d });
        setCarga("listo");
      })
      .catch(fallo)
      .finally(() => clearTimeout(tope));
    return () => { clearTimeout(tope); ctrl.abort(); };
  }, [claveActual, invoiceId, activo, vuelta, clave]);
  // En el primer render tras abrir (antes de que corra el efecto) ya se cuenta como «cargando».
  const cargaEfectiva: CargaPagadores = deQuien.current !== claveActual ? "cargando" : carga;
  const sabida = funcionPagadoresSabida();
  const recargar = useCallback(() => setVuelta((n) => n + 1), []);
  return {
    ...(deQuien.current !== claveActual ? SIN_PAGADORES : datos),
    carga: cargaEfectiva,
    /** La función puede estar activa (null = aún no se sabe en esta pestaña). */
    funcionSabida: sabida,
    /** El botón de cobrar espera («Cargando…»): solo en la primera carga, como mucho ~5 s. */
    esperando: !!claveActual && cobroEsperaPagadores(cargaEfectiva, sabida),
    recargar,
    reintentar: recargar,
    /** Una persona recién dada de alta entra YA en la lista (antes de que vuelva el GET). */
    agregarLocal: useCallback((p: PersonaQuePaga) => setDatos((d) => (d.personas.some((x) => x.id === p.id) ? d : { ...d, personas: [...d.personas, p] })), []),
  };
}

export type DatosPagadoresDeFactura = ReturnType<typeof usePagadoresDeFactura>;

// ── Formulario ─────────────────────────────────────────────────────────────

interface Campos {
  nombre: string; parentesco: string; relacion: string; telefono: string; correo: string;
  conFactura: boolean; rfc: string; razonSocial: string; regimen: string; cp: string;
}

// rev1 (hallazgo 8): sin parentesco por defecto («Elige…», obligatorio): nunca «Madre» a una empresa.
const VACIO: Campos = { nombre: "", parentesco: "", relacion: "", telefono: "", correo: "", conFactura: false, rfc: "", razonSocial: "", regimen: "", cp: "" };

function camposDe(p: PersonaQuePaga | null | undefined): Campos {
  if (!p) return VACIO;
  return {
    nombre: p.nombre, parentesco: p.parentesco || "otro", relacion: p.relacion ?? "",
    telefono: p.telefono ?? "", correo: p.correo ?? "",
    conFactura: !!(p.fiscales?.rfc || p.fiscales?.nombre), rfc: p.fiscales?.rfc ?? "", razonSocial: p.fiscales?.nombre ?? "",
    regimen: p.fiscales?.regimen ?? "", cp: p.fiscales?.cp ?? "",
  };
}

export function FormularioPersonaQuePaga({ abierto, patientId, persona, alCerrar, alGuardar }: {
  abierto: boolean;
  patientId: string;
  /** Con persona = editar; sin ella = alta. */
  persona?: PersonaQuePaga | null;
  alCerrar: () => void;
  alGuardar: (p: PersonaQuePaga) => void;
}) {
  const t = useT();
  const id = useId();
  const [c, setC] = useState<Campos>(VACIO);
  const [error, setError] = useState<{ campo: string; texto: string } | null>(null);
  const [guardando, setGuardando] = useState(false);
  useEffect(() => { if (abierto) { setC(camposDe(persona)); setError(null); } }, [abierto, persona]);
  const soloLecturaContacto = persona?.tutorPrincipal === true;
  const poner = (k: keyof Campos) => (e: { target: { value: string } }) => setC((x) => ({ ...x, [k]: e.target.value }));

  async function guardar() {
    if (guardando) return;
    if (c.nombre.trim().length < 2) { setError({ campo: "nombre", texto: t("pagaOtraPersona.nombre") }); return; }
    if (!c.parentesco) { setError({ campo: "parentesco", texto: t("pagaOtraPersona.eligeParentesco") }); return; }
    setGuardando(true);
    setError(null);
    try {
      const cuerpo = {
        patientId,
        nombre: c.nombre, parentesco: c.parentesco, relacion: c.parentesco === "otro" ? c.relacion : "",
        // rev1 (MAYOR 1): del tutor principal no se mandan teléfono ni correo (no se cambian aquí).
        ...(soloLecturaContacto ? {} : { telefono: c.telefono, correo: c.correo }),
        rfc: c.conFactura ? c.rfc : "", razonSocial: c.conFactura ? c.razonSocial : "", regimen: c.conFactura ? c.regimen : "", cp: c.conFactura ? c.cp : "",
      };
      const res = await fetch(persona ? `/api/payments/pagadores/${encodeURIComponent(persona.id)}` : "/api/payments/pagadores", {
        method: persona ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cuerpo),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (out?.campo) setError({ campo: out.campo, texto: out.error });
        throw new Error(out?.error ?? t("pagaOtraPersona.errorGuardar"));
      }
      toast.success(t("pagaOtraPersona.guardado"));
      alGuardar(out.persona as PersonaQuePaga);
    } catch (e) {
      toast.error(mensajeDeError(e, t, { porDefecto: t("pagaOtraPersona.errorGuardar") }));
    } finally {
      setGuardando(false);
    }
  }

  const errorDe = (campo: string) => (error?.campo === campo ? <p className="text-[11px]" style={{ color: "var(--danger)" }} role="alert">{error.texto}</p> : null);

  return (
    <Dialog open={abierto} onOpenChange={(o) => { if (!o && !guardando) alCerrar(); }}>
      <DialogContent className="max-w-md bg-card text-foreground border border-border" data-paga-otra-persona-form>
        <DialogHeader>
          <DialogTitle className="text-foreground font-bold">{t(persona ? "pagaOtraPersona.tituloEditar" : "pagaOtraPersona.tituloNueva")}</DialogTitle>
        </DialogHeader>
        <div className="px-6 py-4 space-y-3 flex-1 overflow-y-auto min-h-0">
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-nombre`}>{t("pagaOtraPersona.nombre")}</Label>
            <Input id={`${id}-nombre`} value={c.nombre} onChange={poner("nombre")} autoFocus maxLength={120} autoComplete="off" />
            {errorDe("nombre")}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-par`}>{t("pagaOtraPersona.parentesco")}</Label>
              <select id={`${id}-par`} className="input-new" value={c.parentesco} onChange={poner("parentesco")} required aria-invalid={!c.parentesco}>
                <option value="" disabled>{t("pagaOtraPersona.eligeOpcion")}</option>
                {PARENTESCOS.map((p) => <option key={p} value={p}>{t(`pagaOtraPersona.par_${p}`)}</option>)}
              </select>
              {errorDe("parentesco")}
            </div>
            {c.parentesco === "otro" && (
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-rel`}>{t("pagaOtraPersona.relacion")}</Label>
                <Input id={`${id}-rel`} value={c.relacion} onChange={poner("relacion")} maxLength={60} />
              </div>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-tel`}>{t("pagaOtraPersona.telefono")}</Label>
              <Input id={`${id}-tel`} type="tel" inputMode="tel" value={c.telefono} onChange={poner("telefono")} placeholder={t("pagaOtraPersona.opcional")} readOnly={soloLecturaContacto} aria-readonly={soloLecturaContacto} style={soloLecturaContacto ? { opacity: 0.6, cursor: "not-allowed" } : undefined} />
              {errorDe("telefono")}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-correo`}>{t("pagaOtraPersona.correo")}</Label>
              <Input id={`${id}-correo`} type="email" inputMode="email" value={c.correo} onChange={poner("correo")} placeholder={t("pagaOtraPersona.opcional")} readOnly={soloLecturaContacto} aria-readonly={soloLecturaContacto} style={soloLecturaContacto ? { opacity: 0.6, cursor: "not-allowed" } : undefined} />
              {errorDe("correo")}
            </div>
          </div>
          {soloLecturaContacto && (
            <p className="text-[11px] m-0" style={{ color: "var(--text-3)" }} data-tutor-solo-lectura>{t(persona?.responsableOrtodoncia ? "pagaOtraPersona.tutorSoloLecturaOrto" : "pagaOtraPersona.tutorSoloLectura")}</p>
          )}
          <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer select-none">
            <input type="checkbox" checked={c.conFactura} onChange={(e) => setC((x) => ({ ...x, conFactura: e.target.checked }))} />
            {t("pagaOtraPersona.quiereFactura")}
          </label>
          {c.conFactura && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border p-3" style={BORDE}>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-rfc`}>{t("pagaOtraPersona.rfc")}</Label>
                <Input id={`${id}-rfc`} value={c.rfc} onChange={(e) => setC((x) => ({ ...x, rfc: e.target.value.toUpperCase() }))} maxLength={13} autoComplete="off" />
                {errorDe("rfc")}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-cp`}>{t("pagaOtraPersona.cp")}</Label>
                <Input id={`${id}-cp`} inputMode="numeric" value={c.cp} onChange={poner("cp")} maxLength={5} />
                {errorDe("cp")}
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor={`${id}-rs`}>{t("pagaOtraPersona.razonSocial")}</Label>
                <Input id={`${id}-rs`} value={c.razonSocial} onChange={poner("razonSocial")} maxLength={250} />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor={`${id}-reg`}>{t("pagaOtraPersona.regimen")}</Label>
                <select id={`${id}-reg`} className="input-new" value={c.regimen} onChange={poner("regimen")}>
                  <option value="">{t("pagaOtraPersona.elige")}</option>
                  {REGIMENES_FISCALES.map((r) => <option key={r.clave} value={r.clave}>{r.clave} · {r.descripcion}</option>)}
                </select>
                {errorDe("regimen")}
              </div>
            </div>
          )}
        </div>
        <DialogFooter>
          <ButtonNew variant="ghost" onClick={alCerrar} disabled={guardando}>{t("pagaOtraPersona.cancelar")}</ButtonNew>
          <ButtonNew variant="primary" onClick={guardar} disabled={guardando || c.nombre.trim().length < 2 || !c.parentesco}>
            {guardando ? t("pagaOtraPersona.guardando") : t("pagaOtraPersona.guardar")}
          </ButtonNew>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── La sección de la pestaña Facturación ──────────────────────────────────

export function SeccionPagaOtraPersona({ patientId, puedeEditar }: { patientId: string; puedeEditar: boolean }) {
  const t = useT();
  const confirmar = useConfirm();
  const datos = usePersonasQuePagan(patientId);
  const [editando, setEditando] = useState<PersonaQuePaga | null | "nueva">(null);

  async function quitar(p: PersonaQuePaga) {
    const ok = await confirmar({ title: t("pagaOtraPersona.quitar"), description: t("pagaOtraPersona.quitarConfirmar", { nombre: p.nombre }), confirmText: t("pagaOtraPersona.quitar"), variant: "danger" });
    if (!ok) return;
    const res = await fetch(`/api/payments/pagadores/${encodeURIComponent(p.id)}?patientId=${encodeURIComponent(patientId)}`, { method: "DELETE" });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) { toast.error(mensajeDeError(out, t, { porDefecto: t("pagaOtraPersona.errorGuardar") })); return; }
    toast.success(t("pagaOtraPersona.quitado"));
    datos.recargar();
  }

  return (
    <section
      data-paga-otra-persona
      className="rounded-xl border bg-card text-foreground px-4 py-3 mb-3"
      style={BORDE}
      aria-label={t("pagaOtraPersona.titulo")}
    >
      <div className="flex items-center gap-2 flex-wrap">
        <Users size={15} aria-hidden style={{ color: "var(--text-3)" }} />
        <h3 className="text-sm font-semibold m-0">{t("pagaOtraPersona.titulo")}</h3>
        <span className="flex-1" />
        {datos.activo && puedeEditar && (
          <ButtonNew variant="secondary" size="sm" icon={<Plus size={13} aria-hidden />} onClick={() => setEditando("nueva")} data-agregar-pagador>
            {t("pagaOtraPersona.agregar")}
          </ButtonNew>
        )}
      </div>
      {datos.cargando ? (
        <p className="text-xs mt-1 mb-0" style={{ color: "var(--text-3)" }}>{t("pagaOtraPersona.cargando")}</p>
      ) : !datos.activo ? (
        <p className="text-xs mt-1 mb-0" style={{ color: "var(--text-3)" }} data-pagadores-sin-sql>{t("pagaOtraPersona.faltaActivar")}</p>
      ) : datos.personas.length === 0 ? (
        <p className="text-xs mt-1 mb-0" style={{ color: "var(--text-3)" }}>{t("pagaOtraPersona.vacio")} {t("pagaOtraPersona.ayuda")}</p>
      ) : (
        <ul className="m-0 mt-2 p-0 list-none flex flex-col gap-1.5">
          {datos.personas.map((p) => (
            <li key={p.id} className="flex items-center gap-2 flex-wrap text-sm rounded-lg border px-3 py-1.5" style={BORDE} data-pagador={p.id}>
              <span className="font-medium">{p.nombre}</span>
              {p.parentescoTexto && <span className="text-xs" style={{ color: "var(--text-2)" }}>({p.parentescoTexto})</span>}
              {p.responsableOrtodoncia && (
                <span className="text-[11px] rounded-full px-2 py-0.5" style={{ background: "var(--bg-elev)", color: "var(--text-2)" }}>{t("pagaOtraPersona.responsableOrto")}</span>
              )}
              {p.tutorPrincipal && !p.responsableOrtodoncia && (
                <span className="text-[11px] rounded-full px-2 py-0.5" style={{ background: "var(--bg-elev)", color: "var(--text-2)" }} data-tutor-principal>{t("pagaOtraPersona.tutorPrincipal")}</span>
              )}
              {(p.telefono || p.correo) && (
                <span className="text-xs truncate" style={{ color: "var(--text-3)" }}>{[p.telefono, p.correo].filter(Boolean).join(" · ")}</span>
              )}
              {p.fiscales?.rfc && <span className="text-xs" style={{ color: "var(--text-3)", fontVariantNumeric: "tabular-nums" }}>{t("pagaOtraPersona.conFactura", { rfc: p.fiscales.rfc })}</span>}
              <span className="flex-1" />
              {puedeEditar && (
                <span className="flex items-center gap-1">
                  <button type="button" className="inline-flex items-center gap-1 text-xs rounded-md px-2 py-1 hover:bg-muted/50" style={{ color: "var(--text-2)" }} onClick={() => setEditando(p)} aria-label={`${t("pagaOtraPersona.editar")} ${p.nombre}`}>
                    <Pencil size={12} aria-hidden /> {t("pagaOtraPersona.editar")}
                  </button>
                  {/* rev1 (MAYOR 1): al tutor principal / responsable legal no se le ofrece «Quitar». */}
                  {p.delPaciente && !p.tutorPrincipal && (
                    <button type="button" className="inline-flex items-center gap-1 text-xs rounded-md px-2 py-1 hover:bg-muted/50" style={{ color: "var(--danger)" }} onClick={() => quitar(p)} aria-label={`${t("pagaOtraPersona.quitar")} ${p.nombre}`}>
                      <Trash2 size={12} aria-hidden /> {t("pagaOtraPersona.quitar")}
                    </button>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <FormularioPersonaQuePaga
        abierto={editando !== null}
        patientId={patientId}
        persona={editando === "nueva" ? null : editando}
        alCerrar={() => setEditando(null)}
        alGuardar={() => { setEditando(null); datos.recargar(); }}
      />
    </section>
  );
}

// ── El selector del cobro ─────────────────────────────────────────────────

const AGREGAR = "__agregar__";

/**
 * «¿Quién paga?» compacto. Por defecto «El paciente». Sin el SQL (o sin
 * paciente) no pinta nada: el cobro es el de siempre.
 */
export function SelectorQuienPaga({ datos, valor, alCambiar, bloqueado, puedeAgregar = true, alAgregar }: {
  datos: PagadoresDeFactura & {
    recargar: () => void;
    agregarLocal?: (p: PersonaQuePaga) => void;
    /** Sin estos tres (llamadas viejas) el selector se pinta como antes: solo con datos. */
    carga?: CargaPagadores;
    funcionSabida?: boolean | null;
    reintentar?: () => void;
  };
  valor: string;
  alCambiar: (guardianId: string) => void;
  bloqueado?: boolean;
  puedeAgregar?: boolean;
  /** Se dio de alta a alguien desde aquí (ya elegido). */
  alAgregar?: (p: PersonaQuePaga) => void;
}) {
  const t = useT();
  const id = useId();
  const [formAbierto, setFormAbierto] = useState(false);
  // rev1 (hallazgo 6): el valor elegido SIEMPRE es uno que se ve. Si la persona ya no está en
  // la lista (o el selector no se pinta), se vuelve a «El paciente»: nunca se cobra a nombre
  // de alguien que la pantalla no enseña.
  const visible = datos.activo && !!datos.patientId;
  const enLista = !valor || (visible && datos.personas.some((p) => p.id === valor));
  useEffect(() => { if (!enLista) alCambiar(""); }, [enLista, alCambiar]);
  // Selector del cobro (pedido del QA en vivo): mientras carga la lista la fila ya ocupa su sitio
  // (mismo tamaño: un select deshabilitado con «Cargando…»); si falla o tarda > 5 s, se queda en
  // «El paciente» con aviso y «Reintentar». Con la función apagada no se pinta nada, como antes.
  const estado = estadoDelSelector({ carga: datos.carga, funcionSabida: datos.funcionSabida, activo: datos.activo, patientId: datos.patientId });
  if (estado === "cargando" || estado === "fallo") {
    const cargando = estado === "cargando";
    return (
      <div className="flex flex-col gap-1" data-quien-paga data-quien-paga-estado={cargando ? "cargando" : "fallo"} aria-busy={cargando || undefined}>
        <div className="flex items-center gap-2">
          <label htmlFor={`${id}-quien`} className="text-xs whitespace-nowrap" style={{ color: "var(--text-2)" }}>{t("pagaOtraPersona.quienPaga")}</label>
          <select
            id={`${id}-quien`}
            className="rounded-md border bg-background text-foreground px-2 py-1 text-xs min-w-0 flex-1 max-w-[260px]"
            style={{ ...BORDE, opacity: cargando ? 0.7 : 1 }}
            value=""
            disabled
            onChange={() => {}}
          >
            <option value="">{cargando ? t("pagaOtraPersona.cargandoQuienPaga") : t("pagaOtraPersona.elPaciente")}</option>
          </select>
        </div>
        {!cargando && (
          <p className="text-[11px] m-0 flex flex-wrap items-center gap-x-2" style={{ color: "var(--text-2)" }} role="status" data-quien-paga-fallo>
            <span>{t("pagaOtraPersona.noSeCargoQuienPaga")}</span>
            {datos.reintentar && (
              <button type="button" className="underline font-medium" style={{ color: "var(--text-1)" }} onClick={datos.reintentar} disabled={bloqueado} data-quien-paga-reintentar>
                {t("pagaOtraPersona.reintentar")}
              </button>
            )}
          </p>
        )}
      </div>
    );
  }
  if (!visible) return null;
  const elegida = datos.personas.find((p) => p.id === valor) ?? null;
  const aviso = avisoReceptorYaTimbrado({ receptorTimbrado: datos.receptorTimbrado, pagador: elegida });
  return (
    <div className="flex flex-col gap-1" data-quien-paga>
      <div className="flex items-center gap-2">
        <label htmlFor={`${id}-quien`} className="text-xs whitespace-nowrap" style={{ color: "var(--text-2)" }}>{t("pagaOtraPersona.quienPaga")}</label>
        <select
          id={`${id}-quien`}
          className="rounded-md border bg-background text-foreground px-2 py-1 text-xs min-w-0 flex-1 max-w-[260px]"
          style={BORDE}
          value={valor}
          disabled={bloqueado}
          onChange={(e) => {
            if (e.target.value === AGREGAR) { setFormAbierto(true); return; }
            alCambiar(e.target.value);
          }}
        >
          <option value="">{t("pagaOtraPersona.elPaciente")}</option>
          {datos.personas.map((p) => <option key={p.id} value={p.id}>{nombreYParentesco(p.nombre, p.parentescoTexto)}</option>)}
          {puedeAgregar && <option value={AGREGAR}>{t("pagaOtraPersona.agregarPersona")}</option>}
        </select>
      </div>
      {aviso && <p className="text-[11px] m-0" style={{ color: "var(--text-3)" }} data-aviso-receptor-timbrado>{aviso}</p>}
      <FormularioPersonaQuePaga
        abierto={formAbierto}
        patientId={datos.patientId}
        alCerrar={() => setFormAbierto(false)}
        alGuardar={(p) => { setFormAbierto(false); datos.agregarLocal?.(p); alCambiar(p.id); datos.recargar(); alAgregar?.(p); }}
      />
    </div>
  );
}

/** «Pagó: María Pérez (madre)» bajo un pago de la lista (nada si pagó el paciente). */
export function LineaPagoDe({ pagador }: { pagador: PagadorDePago | null | undefined }) {
  const t = useT();
  if (!pagador?.nombre) return null;
  return (
    <div className="text-[10px]" style={{ color: "var(--text-2)" }} data-pago-de>
      {t("pagaOtraPersona.pago", { quien: nombreYParentesco(pagador.nombre, pagador.parentesco) })}
    </div>
  );
}
