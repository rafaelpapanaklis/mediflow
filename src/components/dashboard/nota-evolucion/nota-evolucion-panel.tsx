"use client";

// Nota de evolución (documento) en la ficha del paciente: la LISTA de las notas
// que ya tiene y, desde ahí mismo, la creación de una nueva. Rafael: «una vez
// creada una nota van a quedar en listado en su página, ahí mismo donde se
// crean más». Una sola pantalla con tres vistas, no tres pantallas.
//
// «Nueva nota» abre LA HOJA EN BLANCO, no un selector: se escribe y se firma sin
// tocar ninguna plantilla (ticket del 19-sep-2026: «me envía a Plantillas»). La
// plantilla es un botón dentro del editor, y una clínica sin plantillas escribe
// igual. Aquí no hay ningún enlace a Administración → Plantillas a propósito:
// ése era el callejón.
//
// Es un camino nuevo AL LADO de la nota de siempre (pestaña «Nueva consulta»,
// sobre medical_records). No la sustituye ni la lee.
//
// EL DOCTOR DE LA NOTA ES EL QUE ATENDIÓ (28-nov-2026, caso White Smile): la
// hoja trae el doctor de la cita (la de la dirección o la de hoy) y un selector
// compacto en la cabecera para cambiarlo. Si quien escribe no es ese doctor, la
// nota se guarda PENDIENTE de su firma: solo él la firma (lo ve en «Pendientes
// de mi firma»). Una nota firmada se aclara con una nota aclaratoria aparte.

import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { ArrowLeft, Bold, FileText, Heading2, Italic, List, ListOrdered, Loader2, MessageSquarePlus, PenLine, Plus, Underline } from "lucide-react";
import { useT } from "@/i18n/i18n-provider";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { CardNew } from "@/components/ui/design-system/card-new";
import { BadgeNew } from "@/components/ui/design-system/badge-new";
import { ButtonNew } from "@/components/ui/design-system/button-new";
import { AvisoDatosFaltantes } from "@/components/dashboard/documentos-paciente/aviso-datos-faltantes";
import { MenuPlantillas } from "@/components/dashboard/documentos-paciente/menu-plantillas";
import {
  DocumentoHoja, DocumentoMesa, DocumentoRaiz, clasesDocumento,
} from "@/components/dashboard/documentos-paciente/documento-hoja";
import { DictationMic } from "@/components/clinical/shared/dictation-mic";
import { textoParaInsertar } from "./dictado";
import { combinarConPlantilla } from "@/lib/patient-documents/combinar-plantilla";
import { NotaVisor } from "./nota-documento";
import estilos from "./editor.module.css";
import type {
  DoctoresDeLaNota, EncabezadoNota, FuenteDelDoctor, NotaCompleta, NotaResumen, PlantillaNota, PreviewNota,
} from "./tipos";
import { mensajeDeError } from "@/lib/errores/mensaje-de-error";

type Vista =
  | { tipo: "lista" }
  | {
      tipo: "editar";
      hoja: PreviewNota;
      notaId: string | null;
      /** El doctor de la nota (el que atendió). `null` = falta elegirlo. */
      doctorId: string | null;
      fuente: FuenteDelDoctor;
      /** Borrador guardado: quién lo capturó (si no fue su doctor). */
      capturoNombre: string | null;
      capturoId: string | null;
    }
  | { tipo: "leer"; nota: NotaCompleta };

interface Props {
  patientId: string;
  currentUserId: string;
  /** El rol de la sesión: el dueño (SUPER_ADMIN) cambia el doctor de una nota pendiente. */
  currentUserRole?: string;
  /** Permiso "medicalRecord.edit", resuelto en el server. La API lo revalida. */
  canWrite: boolean;
  /** La cita de la dirección (?appointment=): la nota es de SU doctor. */
  appointmentId?: string | null;
  /** «Abrir» desde «Pendientes de mi firma»: la nota que se abre al entrar. */
  notaInicialId?: string | null;
}

/** El 403 se distingue para decirlo con palabras y no con la clave del permiso. */
class SinPermiso extends Error {}

async function pedir<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const json = await res.json().catch(() => null);
  if (res.status === 403 && !(json && json.code)) throw new SinPermiso();
  if (!res.ok) throw new Error((json && json.error) || `HTTP ${res.status}`);
  return json as T;
}

const conJson = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});


export function NotaEvolucionPanel({
  patientId, currentUserId, currentUserRole = "", canWrite, appointmentId = null, notaInicialId = null,
}: Props) {
  const t = useT();
  const [notas, setNotas] = useState<NotaResumen[] | null>(null);
  const [errorLista, setErrorLista] = useState<string | null>(null);
  const [sinPermiso, setSinPermiso] = useState(false);
  const [vista, setVista] = useState<Vista>({ tipo: "lista" });
  const [ocupado, setOcupado] = useState(false);

  const cargar = useCallback(async () => {
    setErrorLista(null);
    try {
      setNotas(await pedir<NotaResumen[]>(`/api/patient-documents?patientId=${encodeURIComponent(patientId)}`));
    } catch (err) {
      if (err instanceof SinPermiso) setSinPermiso(true);
      else setErrorLista(err instanceof Error ? err.message : String(err));
    }
  }, [patientId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const volver = useCallback(() => setVista({ tipo: "lista" }), []);

  const abrirPorId = useCallback(async (id: string) => {
    setOcupado(true);
    try {
      const nota = await pedir<NotaCompleta>(`/api/patient-documents/${encodeURIComponent(id)}`);
      // Un borrador se sigue escribiendo si quien lo abre es su doctor o quien lo
      // capturó (rev1, M6: el administrador ya no); el dueño lo abre para reasignarlo.
      const editable = nota.status === "DRAFT" && canWrite &&
        (nota.doctorId === currentUserId || nota.capturoId === currentUserId || currentUserRole === "SUPER_ADMIN");
      if (editable) {
        setVista({
          tipo: "editar",
          notaId: nota.id,
          doctorId: nota.doctorId,
          fuente: "elegido",
          capturoNombre: nota.capturoNombre,
          capturoId: nota.capturoId,
          hoja: {
            templateId: null, title: nota.title, tituloPorDefecto: nota.title,
            body: nota.body, encabezado: nota.encabezado, faltantes: nota.faltantes,
          },
        });
      } else {
        setVista({ tipo: "leer", nota });
      }
    } catch (err) {
      toast.error(mensajeDeError(err, t, { porDefecto: String(err) }));
    } finally {
      setOcupado(false);
    }
  }, [canWrite, currentUserId, currentUserRole, t]);

  // «Abrir» desde la bandeja: la nota de la dirección se abre una sola vez.
  const abiertaInicial = useRef(false);
  useEffect(() => {
    if (!notaInicialId || abiertaInicial.current || notas === null) return;
    abiertaInicial.current = true;
    void abrirPorId(notaInicialId);
  }, [notaInicialId, notas, abrirPorId]);

  // La hoja en blanco: la cabecera de hoy con el doctor de la cita. No pasa por ninguna plantilla.
  async function nueva() {
    setOcupado(true);
    try {
      const qs = new URLSearchParams({ patientId });
      if (appointmentId) qs.set("appointmentId", appointmentId);
      const hoja = await pedir<PreviewNota>(`/api/patient-documents/preview?${qs.toString()}`);
      setVista({
        tipo: "editar", hoja, notaId: null,
        doctorId: hoja.doctor?.doctorId ?? null,
        fuente: hoja.doctor?.fuente ?? "ninguno",
        capturoNombre: null,
        capturoId: null,
      });
    } catch (err) {
      toast.error(mensajeDeError(err, t, { porDefecto: String(err) }));
    } finally {
      setOcupado(false);
    }
  }

  async function guardar(notaId: string | null, { body, title, templateId }: Escrito, firmar: boolean, doctorId: string | null) {
    if (!doctorId) {
      toast.error(t("notaEvolucionDoc.editor.doctorRequired"));
      return;
    }
    setOcupado(true);
    try {
      const nota = notaId
        ? firmar
          ? await pedir<NotaCompleta>(`/api/patient-documents/${notaId}/sign`, conJson("POST", { body }))
          : await pedir<NotaCompleta>(`/api/patient-documents/${notaId}`, conJson("PATCH", { body }))
        : await pedir<NotaCompleta>(
            "/api/patient-documents",
            // `templateId` solo viaja si el doctor usó una plantilla; sin ella la nota es libre.
            conJson("POST", {
              patientId, ...(templateId ? { templateId } : {}), title, body, sign: firmar,
              doctorId, ...(appointmentId ? { appointmentId } : {}),
            }),
          );
      if (nota.pendiente) toast.success(t("notaEvolucionDoc.toast.savedPending", { doctor: nota.doctorNombre }));
      else toast.success(t(nota.status === "SIGNED" ? "notaEvolucionDoc.toast.signed" : "notaEvolucionDoc.toast.draftSaved"));
      await cargar();
      setVista(nota.status === "SIGNED" ? { tipo: "leer", nota } : { tipo: "lista" });
    } catch (err) {
      toast.error(mensajeDeError(err, t, { porDefecto: String(err) }));
    } finally {
      setOcupado(false);
    }
  }

  if (vista.tipo === "editar") {
    return (
      <Editor
        key={vista.notaId ?? "nueva"}
        hoja={vista.hoja}
        esNueva={vista.notaId === null}
        notaId={vista.notaId}
        patientId={patientId}
        appointmentId={appointmentId}
        doctorInicial={vista.doctorId}
        fuente={vista.fuente}
        capturoNombre={vista.capturoNombre}
        // Escriben el doctor y quien la capturó; el dueño que no es ninguno de los dos solo la reasigna.
        puedeEscribir={vista.notaId === null || vista.doctorId === currentUserId || vista.capturoId === currentUserId}
        currentUserId={currentUserId}
        currentUserRole={currentUserRole}
        ocupado={ocupado}
        onVolver={volver}
        onGuardar={(escrito, firmar, doctorId) => guardar(vista.notaId, escrito, firmar, doctorId)}
      />
    );
  }

  if (vista.tipo === "leer") {
    const aclaraciones = (notas ?? []).filter((n) => n.aclaraA === vista.nota.id);
    return (
      <div className="space-y-3">
        <NotaVisor nota={vista.nota} canWrite={canWrite} inicio={<Volver onClick={volver} />} />
        {aclaraciones.length > 0 ? (
          <CardNew title={t("notaEvolucionDoc.read.clarificationsOf")}>
            <ul>
              {aclaraciones.map((a, i) => (
                <FilaNota key={a.id} n={a} separador={i > 0} ocupado={ocupado} onAbrir={() => void abrirPorId(a.id)} />
              ))}
            </ul>
          </CardNew>
        ) : null}
        {canWrite && vista.nota.status === "SIGNED" && !vista.nota.aclaraA ? (
          <Aclaracion
            notaId={vista.nota.id}
            onGuardada={async () => {
              await cargar();
            }}
          />
        ) : null}
      </div>
    );
  }

  // Las aclaraciones se enseñan debajo de su nota, no como una nota suelta más.
  const principales = (notas ?? []).filter((n) => !n.aclaraA);
  const cuantasAclaran = (id: string) => (notas ?? []).filter((n) => n.aclaraA === id).length;

  return (
    <CardNew
      title={t("notaEvolucionDoc.title")}
      sub={t("notaEvolucionDoc.subtitle")}
      action={
        canWrite ? (
          <ButtonNew variant="primary" size="sm" disabled={ocupado} onClick={() => void nueva()}>
            {ocupado ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Plus size={14} aria-hidden />}{" "}
            {t("notaEvolucionDoc.new")}
          </ButtonNew>
        ) : undefined
      }
    >
      {sinPermiso ? (
        <p className="py-6 text-center text-sm" style={{ color: "var(--text-3)" }}>{t("notaEvolucionDoc.list.noPermission")}</p>
      ) : errorLista ? (
        <div className="space-y-2 text-sm">
          <p style={{ color: "var(--text-2)" }}>{t("notaEvolucionDoc.list.error")}</p>
          <p className="text-xs" style={{ color: "var(--text-3)" }}>{errorLista}</p>
          <ButtonNew size="sm" onClick={() => void cargar()}>{t("notaEvolucionDoc.list.retry")}</ButtonNew>
        </div>
      ) : notas === null ? (
        <Cargando />
      ) : principales.length === 0 ? (
        <p className="py-6 text-center text-sm" style={{ color: "var(--text-3)" }}>
          {t(canWrite ? "notaEvolucionDoc.list.empty" : "notaEvolucionDoc.list.emptyReadOnly")}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {principales.map((n) => (
            <FilaNota key={n.id} n={n} aclaraciones={cuantasAclaran(n.id)} ocupado={ocupado} onAbrir={() => void abrirPorId(n.id)} />
          ))}
        </ul>
      )}
    </CardNew>
  );
}

function FilaNota({
  n, ocupado, onAbrir, aclaraciones = 0, separador = false,
}: { n: NotaResumen; ocupado: boolean; onAbrir: () => void; aclaraciones?: number; separador?: boolean }) {
  const t = useT();
  const estado = n.status === "SIGNED" ? "signed" : n.pendiente ? "pending" : "draft";
  return (
    <li style={separador ? { borderTop: "1px solid var(--border-soft)" } : undefined}>
      <button
        type="button"
        disabled={ocupado}
        onClick={onAbrir}
        className="flex w-full items-center gap-3 py-3 text-left hover:opacity-80 disabled:opacity-60"
      >
        <FileText size={16} aria-hidden style={{ color: "var(--text-3)" }} className="flex-shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground">{n.title}</span>
          <span className="block truncate text-xs" style={{ color: "var(--text-3)" }}>
            {n.fecha}
            {n.doctorNombre ? ` · ${n.doctorNombre}` : ""}
            {n.capturoNombre ? ` · ${t("notaEvolucionDoc.read.capturedBy", { name: n.capturoNombre })}` : ""}
            {aclaraciones > 0 ? ` · ${t("notaEvolucionDoc.read.clarificationsOf")}: ${aclaraciones}` : ""}
          </span>
        </span>
        <BadgeNew tone={estado === "signed" ? "success" : "warning"}>
          {t(`notaEvolucionDoc.status.${estado}`)}
        </BadgeNew>
      </button>
    </li>
  );
}

/**
 * NOTA ACLARATORIA de una nota firmada: la original no se toca; la aclaración
 * se firma aparte, a nombre de quien la escribe y con la fecha de hoy.
 */
function Aclaracion({ notaId, onGuardada }: { notaId: string; onGuardada: () => Promise<void> }) {
  const t = useT();
  const [abierta, setAbierta] = useState(false);
  const [texto, setTexto] = useState("");
  const [guardando, setGuardando] = useState(false);

  if (!abierta) {
    return (
      <div>
        <ButtonNew size="sm" onClick={() => setAbierta(true)}>
          <MessageSquarePlus size={14} aria-hidden /> {t("notaEvolucionDoc.read.addClarification")}
        </ButtonNew>
      </div>
    );
  }
  const firmar = async () => {
    if (!texto.trim()) {
      toast.error(t("notaEvolucionDoc.editor.empty"));
      return;
    }
    setGuardando(true);
    try {
      // Texto plano → párrafos: el servidor sanea igual que el editor.
      const html = texto.trim().split(/\n{2,}/).map((p) => `<p>${escaparHtml(p).replace(/\n/g, "<br>")}</p>`).join("");
      const a = await pedir<NotaCompleta>(`/api/patient-documents/${encodeURIComponent(notaId)}/aclaracion`, conJson("POST", { body: html }));
      // Quien no atiende no la firma: queda pendiente del doctor de la nota (rev1, m5).
      if (a.pendiente) toast.success(t("notaEvolucionDoc.toast.savedPending", { doctor: a.doctorNombre }));
      else toast.success(t("notaEvolucionDoc.toast.clarificationSaved"));
      setTexto("");
      setAbierta(false);
      await onGuardada();
    } catch (err) {
      toast.error(mensajeDeError(err, t, { porDefecto: String(err) }));
    } finally {
      setGuardando(false);
    }
  };
  return (
    <DocumentoRaiz>
      <section className={estilos.aclaracion} aria-label={t("notaEvolucionDoc.read.clarificationTitle")}>
        <strong>{t("notaEvolucionDoc.read.clarificationTitle")}</strong>
        <p className={estilos.aclaracionPista}>{t("notaEvolucionDoc.read.clarificationHint")}</p>
        <textarea
          className={estilos.aclaracionTexto}
          value={texto}
          disabled={guardando}
          maxLength={20000}
          onChange={(e) => setTexto(e.target.value)}
          placeholder={t("notaEvolucionDoc.read.clarificationPlaceholder")}
          aria-label={t("notaEvolucionDoc.read.clarificationTitle")}
        />
        <div className={estilos.aclaracionPie}>
          <DictationMic
            // Lo dictado va AL FINAL, con el espacio que haga falta; nunca reescribe lo escrito.
            onText={(d) => setTexto((prev) => prev + textoParaInsertar(prev, d))}
            disabled={guardando}
          />
          <ButtonNew variant="ghost" size="sm" disabled={guardando} onClick={() => setAbierta(false)}>
            {t("notaEvolucionDoc.back")}
          </ButtonNew>
          <ButtonNew variant="primary" size="sm" disabled={guardando} onClick={() => void firmar()}>
            {guardando ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <PenLine size={13} aria-hidden />}{" "}
            {t("notaEvolucionDoc.read.clarificationSave")}
          </ButtonNew>
        </div>
      </section>
    </DocumentoRaiz>
  );
}

function escaparHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function Volver({ onClick }: { onClick: () => void }) {
  const t = useT();
  return (
    <ButtonNew variant="ghost" size="sm" onClick={onClick}>
      <ArrowLeft size={14} aria-hidden /> {t("notaEvolucionDoc.back")}
    </ButtonNew>
  );
}

function Cargando() {
  return (
    <div className="flex justify-center py-6" style={{ color: "var(--text-3)" }}>
      <Loader2 size={18} className="animate-spin" aria-hidden />
    </div>
  );
}

/** Lo que sale del editor al guardar. */
interface Escrito {
  body: string;
  title: string;
  /** La última plantilla que se usó, o `null` si la nota es libre. */
  templateId: string | null;
}

function Editor({
  hoja, esNueva, notaId, patientId, appointmentId, doctorInicial, fuente, capturoNombre, puedeEscribir,
  currentUserId, currentUserRole, ocupado, onVolver, onGuardar,
}: {
  hoja: PreviewNota;
  /** Una nota nueva se titula aquí; la de un borrador ya guardado es la que tiene. */
  esNueva: boolean;
  notaId: string | null;
  patientId: string;
  appointmentId: string | null;
  doctorInicial: string | null;
  fuente: FuenteDelDoctor;
  capturoNombre: string | null;
  /** `false` = el dueño abre la pendiente de otro solo para reasignarla: no escribe ni guarda. */
  puedeEscribir: boolean;
  currentUserId: string;
  currentUserRole: string;
  ocupado: boolean;
  onVolver: () => void;
  onGuardar: (escrito: Escrito, firmar: boolean, doctorId: string | null) => void;
}) {
  const t = useT();
  const confirm = useConfirm();
  const caja = useRef<HTMLDivElement>(null);
  const tocado = useRef(false);
  const [titulo, setTitulo] = useState(hoja.title);
  const plantillaUsada = useRef<string | null>(hoja.templateId);
  // `null` = todavía no se sabe. Si la lista falla se trata como vacía: la
  // plantilla es una comodidad y su fallo no puede impedir escribir.
  const [plantillas, setPlantillas] = useState<PlantillaNota[] | null>(null);
  const [trayendo, setTrayendo] = useState(false);
  // Por texto y no por `:empty`: al borrar todo, el navegador deja un <br> fantasma.
  const [vacio, setVacio] = useState(!hoja.body);
  const medirVacio = () => setVacio(!(caja.current?.textContent ?? "").trim());

  // EL DOCTOR (28-nov-2026): el de la cita, y se cambia en la cabecera.
  const [doctorId, setDoctorId] = useState<string | null>(doctorInicial);
  const [fuenteActual, setFuenteActual] = useState<FuenteDelDoctor>(fuente);
  const [encabezado, setEncabezado] = useState<EncabezadoNota>(hoja.encabezado);
  const [faltantes, setFaltantes] = useState(hoja.faltantes);
  const [doctores, setDoctores] = useState<DoctoresDeLaNota["doctores"] | null>(null);
  const [cambiandoDoctor, setCambiandoDoctor] = useState(false);
  const esElDoctor = Boolean(doctorId) && doctorId === currentUserId;
  // Una nota nueva elige doctor libremente; una guardada, solo el dueño (y nunca firmada: aquí solo hay borradores).
  const puedeCambiarDoctor = esNueva || currentUserRole === "SUPER_ADMIN";
  const nombreDelDoctor = (doctores ?? []).find((d) => d.id === doctorId)?.nombre || encabezado.doctorNombre;

  useEffect(() => {
    let vivo = true;
    const qs = new URLSearchParams({ patientId });
    if (appointmentId) qs.set("appointmentId", appointmentId);
    pedir<DoctoresDeLaNota>(`/api/patient-documents/doctores?${qs.toString()}`)
      .then((r) => vivo && setDoctores(r.doctores))
      .catch(() => vivo && setDoctores([]));
    return () => {
      vivo = false;
    };
  }, [patientId, appointmentId]);

  const cambiarDoctor = async (nuevo: string) => {
    if (!nuevo || nuevo === doctorId) return;
    setCambiandoDoctor(true);
    try {
      if (esNueva) {
        // La cabecera (nombre, cédula, especialidad) es la del doctor ELEGIDO: se vuelve a pedir.
        const qs = new URLSearchParams({ patientId, doctorId: nuevo });
        if (appointmentId) qs.set("appointmentId", appointmentId);
        const p = await pedir<PreviewNota>(`/api/patient-documents/preview?${qs.toString()}`);
        setEncabezado(p.encabezado);
        setFaltantes(p.faltantes);
      } else if (notaId) {
        const n = await pedir<NotaCompleta>(`/api/patient-documents/${notaId}`, conJson("PATCH", { doctorId: nuevo }));
        setEncabezado(n.encabezado);
        setFaltantes(n.faltantes);
        toast.success(t("notaEvolucionDoc.toast.doctorChanged"));
      }
      setDoctorId(nuevo);
      setFuenteActual("elegido");
    } catch (err) {
      toast.error(mensajeDeError(err, t, { porDefecto: String(err) }));
    } finally {
      setCambiandoDoctor(false);
    }
  };

  // Dónde estaba el cursor DENTRO de la hoja la última vez: pulsar el micrófono
  // (y los 60 s de grabación) lo sacan de ahí, y el dictado debe caer donde se
  // estaba escribiendo, no al principio ni en otra parte de la pantalla.
  const rangoGuardado = useRef<Range | null>(null);
  useEffect(() => {
    const guardar = () => {
      const sel = window.getSelection();
      const el = caja.current;
      if (!sel || sel.rangeCount === 0 || !el) return;
      if (el.contains(sel.anchorNode) && el.contains(sel.focusNode)) rangoGuardado.current = sel.getRangeAt(0).cloneRange();
    };
    document.addEventListener("selectionchange", guardar);
    return () => document.removeEventListener("selectionchange", guardar);
  }, []);

  useEffect(() => {
    let vivo = true;
    pedir<PlantillaNota[]>("/api/patient-documents/templates")
      .then((p) => vivo && setPlantillas(p))
      .catch(() => vivo && setPlantillas([]));
    return () => {
      vivo = false;
    };
  }, []);

  // Lo tecleado vive solo en el DOM: salir sin guardar lo pierde. Se pregunta.
  const salir = async () => {
    if (tocado.current) {
      const ok = await confirm({
        title: t("notaEvolucionDoc.editor.leaveTitle"),
        description: t("notaEvolucionDoc.editor.leaveBody"),
      });
      if (!ok) return;
    }
    onVolver();
  };

  // El HTML se siembra UNA vez (el `key` del padre remonta el editor si cambia
  // la hoja). No va por `dangerouslySetInnerHTML` porque React lo reescribiría
  // en cada render y se comería lo tecleado. `hoja.body` viene ya saneado del
  // servidor, y lo que salga de aquí se vuelve a sanear allí al guardar.
  useEffect(() => {
    if (!caja.current) return;
    caja.current.innerHTML = hoja.body;
    // Intro hace párrafos (<p>) y no <div>: es lo que espera la lista blanca.
    document.execCommand("defaultParagraphSeparator", false, "p");
    // La hoja en blanco se abre lista para teclear: tres líneas y a firmar.
    if (esNueva) caja.current.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const enviar = (firmar: boolean) => {
    const body = caja.current?.innerHTML ?? "";
    if (!(caja.current?.textContent ?? "").trim()) {
      toast.error(t("notaEvolucionDoc.editor.empty"));
      return;
    }
    if (!doctorId) {
      toast.error(t("notaEvolucionDoc.editor.doctorRequired"));
      return;
    }
    // Se manda EXACTAMENTE el título que la hoja está enseñando: lo que se firma
    // es lo que se vio. (Vacío, el servidor pondría el nombre de la plantilla.)
    onGuardar({ body, title: titulo.trim() || hoja.tituloPorDefecto, templateId: plantillaUsada.current }, firmar, doctorId);
  };

  // Lo ya escrito NO se pisa: con texto, la plantilla se añade debajo y se dice.
  const usarPlantilla = async (p: PlantillaNota) => {
    setTrayendo(true);
    try {
      const qs = new URLSearchParams({ patientId, templateId: p.id });
      if (doctorId) qs.set("doctorId", doctorId);
      const rellena = await pedir<PreviewNota>(`/api/patient-documents/preview?${qs.toString()}`);
      if (!caja.current) return;
      // `rellena.body` viene saneado del servidor, igual que `hoja.body`.
      const r = combinarConPlantilla(caja.current.innerHTML, caja.current.textContent ?? "", rellena.body);
      caja.current.innerHTML = r.html;
      medirVacio();
      // Reescribir la caja pierde el cursor: vuelve al FINAL, que es donde se sigue.
      const donde = caja.current;
      requestAnimationFrame(() => {
        donde.focus();
        const sel = window.getSelection();
        sel?.selectAllChildren(donde);
        sel?.collapseToEnd();
      });
      tocado.current = true;
      plantillaUsada.current = rellena.templateId;
      if (esNueva && !r.anadida && !titulo.trim()) setTitulo(rellena.title);
      toast.success(
        r.anadida
          ? t("notaEvolucionDoc.editor.templateAppended")
          : t("notaEvolucionDoc.editor.templateApplied", { name: p.name }),
      );
    } catch (err) {
      toast.error(mensajeDeError(err, t, { porDefecto: String(err) }));
    } finally {
      setTrayendo(false);
    }
  };
  const quieto = ocupado || trayendo || !puedeEscribir;

  // Lo dictado entra en el cursor (o al final) con `insertText`: respeta el
  // formato de alrededor (negritas, listas, títulos) y deja la hoja como la
  // saneará el servidor al firmar. Nunca reescribe lo que ya está escrito.
  const dictar = (dictado: string) => {
    const el = caja.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel) return;
    const guardado = rangoGuardado.current;
    if (guardado && el.contains(guardado.startContainer) && el.contains(guardado.endContainer)) {
      // Con algo seleccionado, el dictado va DESPUÉS de la selección: nunca la pisa.
      const donde = guardado.cloneRange();
      donde.collapse(false);
      sel.removeAllRanges();
      sel.addRange(donde);
    } else {
      sel.selectAllChildren(el);
      sel.collapseToEnd();
    }
    const antes = document.createRange();
    antes.selectNodeContents(el);
    antes.setEnd(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
    const texto = textoParaInsertar(antes.toString(), dictado);
    if (!texto) return;
    if (!document.execCommand("insertText", false, texto)) {
      // Respaldo (navegadores sin insertText): un nodo de texto en el cursor.
      const r = sel.getRangeAt(0);
      r.deleteContents();
      const nodo = document.createTextNode(texto);
      r.insertNode(nodo);
      r.setStartAfter(nodo);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    }
    tocado.current = true;
    medirVacio();
  };

  // Formato con los comandos del navegador: producen justo las etiquetas de la
  // lista blanca del saneado (b, i, u, listas, h2). Lo que no lo sea se cae allí.
  const formato = (comando: string, valor?: string) => {
    caja.current?.focus();
    document.execCommand(comando, false, valor);
    tocado.current = true;
  };
  const HERRAMIENTAS: { clave: string; icono: typeof Bold; comando: string; valor?: string }[] = [
    { clave: "bold", icono: Bold, comando: "bold" },
    { clave: "italic", icono: Italic, comando: "italic" },
    { clave: "underline", icono: Underline, comando: "underline" },
    { clave: "heading", icono: Heading2, comando: "formatBlock", valor: "h2" },
    { clave: "list", icono: List, comando: "insertUnorderedList" },
    { clave: "numbered", icono: ListOrdered, comando: "insertOrderedList" },
  ];

  // El selector compacto «Doctor» en el lugar del nombre de la cabecera.
  const opciones = doctores ?? [];
  const doctorEnLista = !doctorId || opciones.some((d) => d.id === doctorId);
  const selectorDoctor = (
    <div>
      <select
        className={`${estilos.selectorDoctor} ${doctorId ? "" : estilos.selectorDoctorVacio}`}
        value={doctorId ?? ""}
        disabled={ocupado || trayendo || cambiandoDoctor || !puedeCambiarDoctor || doctores === null}
        onChange={(e) => void cambiarDoctor(e.target.value)}
        aria-label={t("notaEvolucionDoc.editor.doctorLabel")}
        title={puedeCambiarDoctor ? undefined : t("notaEvolucionDoc.editor.onlyOwnerChanges")}
        data-selector-doctor=""
      >
        {!doctorId ? <option value="">{t("notaEvolucionDoc.editor.doctorPick")}</option> : null}
        {/* El doctor de una nota guardada puede ya no recibir citas: se enseña igual. */}
        {!doctorEnLista && doctorId ? <option value={doctorId}>{encabezado.doctorNombre || "—"}</option> : null}
        {opciones.map((d) => (
          <option key={d.id} value={d.id}>
            {d.nombre}
            {d.id === currentUserId ? ` (${t("notaEvolucionDoc.editor.doctorIsYou")})` : ""}
            {d.tieneCedula ? "" : ` · ${t("notaEvolucionDoc.editor.noLicense")}`}
          </option>
        ))}
      </select>
      {fuenteActual === "cita" || fuenteActual === "cita-de-hoy" ? (
        <p className={estilos.fuenteDoctor}>
          {t(fuenteActual === "cita" ? "notaEvolucionDoc.editor.doctorFromAppointment" : "notaEvolucionDoc.editor.doctorFromToday")}
        </p>
      ) : null}
    </div>
  );

  // La hoja que se ve: la cabecera del doctor ELEGIDO y, si la escribe otra persona, «Capturó».
  const capturoVisible = !esNueva ? capturoNombre : null;
  const encabezadoVisible: EncabezadoNota = {
    ...encabezado,
    capturoNombre: capturoVisible ?? encabezado.capturoNombre ?? null,
  };

  return (
    <DocumentoRaiz className="space-y-3">
      {/* El aviso va ARRIBA y fuera de la hoja: se lee antes de escribir, no al firmar. */}
      <AvisoDatosFaltantes faltantes={faltantes} patientId={patientId} documento="nota" />
      {!esNueva && encabezadoVisible.capturoNombre ? (
        <p className={estilos.avisoPendiente} role="status" data-aviso-pendiente="">
          {esElDoctor
            ? t("notaEvolucionDoc.editor.pendingYours", { capturo: encabezadoVisible.capturoNombre })
            : t("notaEvolucionDoc.editor.pendingBanner", { doctor: nombreDelDoctor || "—", capturo: encabezadoVisible.capturoNombre })}
        </p>
      ) : null}
      <DocumentoMesa>
        <div className={clasesDocumento.barra}>
          <Volver onClick={() => void salir()} />
          <div className={clasesDocumento.barraAcciones}>
            {!puedeEscribir ? null : esElDoctor ? (
              <>
                <ButtonNew size="sm" disabled={ocupado} onClick={() => enviar(false)}>
                  {t("notaEvolucionDoc.editor.saveDraft")}
                </ButtonNew>
                <ButtonNew variant="primary" size="sm" disabled={ocupado} onClick={() => enviar(true)} data-firmar="">
                  {ocupado ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <PenLine size={13} aria-hidden />}{" "}
                  {t(esNueva ? "notaEvolucionDoc.editor.sign" : "notaEvolucionDoc.editor.reviewAndSign")}
                </ButtonNew>
              </>
            ) : (
              // Quien no es el doctor GUARDA: la nota queda pendiente de la firma del doctor.
              <ButtonNew variant="primary" size="sm" disabled={ocupado || !doctorId} onClick={() => enviar(false)} data-guardar-pendiente="">
                {ocupado ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null}
                {t("notaEvolucionDoc.editor.savePending")}
              </ButtonNew>
            )}
          </div>
        </div>
        <DocumentoHoja
          encabezado={encabezadoVisible}
          titulo={titulo.trim() || hoja.tituloPorDefecto}
          tipo={t("notaEvolucionDoc.kind")}
          firmado={null}
          doctor={selectorDoctor}
        >
          {esNueva ? (
            <input
              type="text"
              value={titulo}
              maxLength={120}
              disabled={ocupado}
              onChange={(ev) => {
                setTitulo(ev.target.value);
                tocado.current = true;
              }}
              placeholder={t("notaEvolucionDoc.editor.titlePlaceholder")}
              aria-label={t("notaEvolucionDoc.editor.titleLabel")}
              className={clasesDocumento.tituloEditable}
            />
          ) : null}
          <div
            className={`${clasesDocumento.herramientas} ${esNueva ? clasesDocumento.trasTitulo : ""}`}
            role="toolbar"
            aria-label={t("notaEvolucionDoc.editor.toolbar")}
          >
            {HERRAMIENTAS.map((h) => (
              <button
                key={h.clave}
                type="button"
                className={clasesDocumento.herramienta}
                disabled={ocupado}
                title={t(`notaEvolucionDoc.editor.format.${h.clave}`)}
                aria-label={t(`notaEvolucionDoc.editor.format.${h.clave}`)}
                // mousedown y no click: un click le quita el foco (y la selección) al texto.
                onMouseDown={(ev) => {
                  ev.preventDefault();
                  formato(h.comando, h.valor);
                }}
              >
                <h.icono size={16} aria-hidden />
              </button>
            ))}
            <MenuPlantillas
              plantillas={plantillas ?? []}
              ocupado={quieto}
              etiqueta={t("notaEvolucionDoc.editor.useTemplate")}
              titulo={t("notaEvolucionDoc.pick.title")}
              onUsar={(p) => void usarPlantilla(p)}
            />
            <DictationMic onText={dictar} disabled={quieto} />
          </div>
          <div
            ref={caja}
            contentEditable={!quieto}
            suppressContentEditableWarning
            onInput={() => {
              tocado.current = true;
              medirVacio();
            }}
            role="textbox"
            aria-multiline="true"
            aria-label={t("notaEvolucionDoc.editor.label")}
            data-placeholder={t("notaEvolucionDoc.editor.placeholder")}
            className={`${clasesDocumento.cuerpo} ${clasesDocumento.cuerpoEditable} ${vacio ? estilos.lienzoVacio : ""}`}
          />
          {plantillas !== null && plantillas.length === 0 ? (
            <p className={clasesDocumento.pista}>{t("notaEvolucionDoc.pick.empty")}</p>
          ) : null}
          <p className={clasesDocumento.pista}>{t("notaEvolucionDoc.editor.headerHint")}</p>
          {!esElDoctor && doctorId ? (
            <p className={clasesDocumento.pista} data-pista-pendiente="">
              {t("notaEvolucionDoc.editor.pendingHint", { doctor: nombreDelDoctor || "—" })}
            </p>
          ) : !doctorId ? (
            <p className={clasesDocumento.pista}>{t("notaEvolucionDoc.editor.doctorRequired")}</p>
          ) : (
            <p className={clasesDocumento.pista}>{t("notaEvolucionDoc.editor.signHint")}</p>
          )}
        </DocumentoHoja>
      </DocumentoMesa>
    </DocumentoRaiz>
  );
}
