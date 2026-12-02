"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { WhatsAppGlyph } from "@/components/ui/whatsapp-glyph";
import {
  normalizarNombre,
  normalizarNumeroWhatsapp,
  type ModoNumero,
} from "@/lib/landing/whatsapp-widget";
import { EVENTO_ABRIR_WHATSAPP } from "@/components/public/landing/sales/v2/whatsapp-widget-eventos";
import { medirLeadWhatsappBarber } from "@/lib/barber/medicion-navegador";
import "./whatsapp-widget.css";

/**
 * Botón flotante de WhatsApp de /barberias: el MISMO
 * que la portada dental (src/components/public/landing/sales/v2/whatsapp-widget.tsx)
 * con los colores del vertical. Abre una tarjeta con dos caminos:
 *  · «Iniciar conversación» → wa.me al WhatsApp OFICIAL de DaleControl con
 *    el mensaje de Barber ya escrito.
 *  · «Te escribimos nosotros» → nombre + número; POST a la MISMA ruta del
 *    dental (/api/public/whatsapp-lead, sin tocarla), que avisa al equipo por
 *    correo con la página de origen (/barberias…).
 *
 * 🔴 Aquí NO hay número: `startHref` lo arma el servidor con
 * dalecontrolWhatsappUrl() de src/lib/barber/marketing.ts (una prueba lo fija).
 * La validación del nombre y del número es la del dental, importada tal cual.
 *
 * Con la barra fija de celular a la vista (barra-movil.tsx pone
 * `data-dcbw-barra` en <body>) el botón se esconde y la tarjeta se asienta
 * encima de la barra; su «WhatsApp» la abre con el evento del dental
 * (EVENTO_ABRIR_WHATSAPP). Un solo WhatsApp a la vista, como en el dental.
 *
 * Va FUERA de `.dcbl`: ese contenedor lleva container-type y atraparía el
 * position: fixed. Sin medición de embudo a propósito: registrarPaso es el
 * embudo del dental y contaría a las barberías como conversiones suyas.
 *
 * MEDICIÓN (ws6-t2): Lead (píxel) + generate_lead (GA4) de Barber, UNA vez por
 * apertura de la tarjeta, al tocar «Iniciar conversación» o al enviar bien
 * «Te escribimos» (abrir la tarjeta todavía no es contacto, como en el dental).
 * Origen «barra_movil» si la abrió la barra de celular; si no, «flotante».
 */

export interface BarberWhatsappWidgetCopy {
  open: string;
  close: string;
  closeShort: string;
  title: string;
  sub: string;
  start: string;
  or: string;
  legend: string;
  name: string;
  numberMx: string;
  numberIntl: string;
  otherCountry: string;
  useMx: string;
  send: string;
  sending: string;
  done: string;
  fine: string;
  privacy: string;
  honeypot: string;
  errorGeneric: string;
  errorNetwork: string;
}

type Estado = "idle" | "enviando" | "listo";

export function BarberWhatsappWidget({
  copy,
  startHref,
  className,
}: {
  copy: BarberWhatsappWidgetCopy;
  /** wa.me de DaleControl con el mensaje de Barber (dalecontrolWhatsappUrl). */
  startHref: string;
  /** La variable de la fuente (next/font) que aplica la página. */
  className?: string;
}) {
  const [abierto, setAbierto] = useState(false);
  const [estado, setEstado] = useState<Estado>("idle");
  const [nombre, setNombre] = useState("");
  const [numero, setNumero] = useState("");
  const [modo, setModo] = useState<ModoNumero>("mx");
  const [honeypot, setHoneypot] = useState("");
  const [errores, setErrores] = useState<{ nombre?: string; numero?: string; general?: string }>({});
  const id = useId();
  const lanzador = useRef<HTMLButtonElement>(null);
  const tarjeta = useRef<HTMLDivElement>(null);
  const campoNombre = useRef<HTMLInputElement>(null);
  const campoNumero = useRef<HTMLInputElement>(null);
  /** En táctil NO se enfoca Nombre al abrir: el teclado taparía «Iniciar conversación». */
  const enfocarNombre = useRef(true);
  /** Quien tenía el foco al abrir (el botón verde, o «WhatsApp» de la barra): ahí vuelve al cerrar. */
  const focoPrevio = useRef<HTMLElement | null>(null);
  /** Medición (ws6-t2): desde dónde se abrió, y si ya se contó el Lead de esta apertura. */
  const origenApertura = useRef<"flotante" | "barra_movil">("flotante");
  const leadContado = useRef(false);

  function contarLead() {
    if (leadContado.current) return;
    leadContado.current = true;
    medirLeadWhatsappBarber(origenApertura.current);
  }

  function abrir(conTeclado: boolean, origen: "flotante" | "barra_movil" = "flotante") {
    origenApertura.current = origen;
    leadContado.current = false;
    // Safari no enfoca un enlace al tocarlo: activeElement es <body>, que no sirve para volver.
    const activo = document.activeElement;
    focoPrevio.current =
      activo instanceof HTMLElement && activo !== document.body && activo !== document.documentElement ? activo : null;
    const tactil = window.matchMedia?.("(pointer: coarse)").matches ?? false;
    enfocarNombre.current = !tactil || conTeclado;
    setAbierto(true);
  }

  function cerrar() {
    setAbierto(false);
    // Con la barra a la vista el botón verde está escondido: el foco vuelve a quien abrió.
    const previo = focoPrevio.current;
    const visible = (el: HTMLElement | null) => !!el && el.isConnected && el.getClientRects().length > 0;
    (visible(previo) ? previo : visible(lanzador.current) ? lanzador.current : null)?.focus();
  }

  // «WhatsApp» de la barra fija de celular abre esta tarjeta (el widget hace preventDefault).
  useEffect(() => {
    const alAbrir = (e: Event) => {
      e.preventDefault();
      const detalle = (e as CustomEvent<{ conTeclado?: boolean; origen?: string }>).detail;
      abrir(!!detalle?.conTeclado, detalle?.origen === "barra_movil" ? "barra_movil" : "flotante");
    };
    window.addEventListener(EVENTO_ABRIR_WHATSAPP, alAbrir);
    return () => window.removeEventListener(EVENTO_ABRIR_WHATSAPP, alAbrir);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!abierto) return;
    (enfocarNombre.current ? campoNombre.current : tarjeta.current)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cerrar();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [abierto]);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (estado === "enviando") return;
    const n = normalizarNombre(nombre);
    const t = normalizarNumeroWhatsapp(numero, modo);
    setErrores({ nombre: "error" in n ? n.error : undefined, numero: "error" in t ? t.error : undefined });
    if ("error" in n || "error" in t) {
      ("error" in n ? campoNombre : campoNumero).current?.focus();
      return;
    }
    setEstado("enviando");
    try {
      const r = await fetch("/api/public/whatsapp-lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nombre: (n as { nombre: string }).nombre,
          numero,
          modo,
          empresa_web: honeypot,
          // La ruta pone la página en el correo: así el equipo sabe que es de Barber.
          pagina: window.location.pathname,
        }),
      });
      const j = (await r.json().catch(() => ({}))) as { error?: string; campo?: "nombre" | "numero" };
      if (!r.ok) {
        setEstado("idle");
        if (j.campo) (j.campo === "nombre" ? campoNombre : campoNumero).current?.focus();
        setErrores(j.campo ? { [j.campo]: j.error } : { general: j.error ?? copy.errorGeneric });
        return;
      }
      setEstado("listo");
      // Un bot que llenó el honeypot recibe 200 igual: no cuenta como Lead.
      if (!honeypot.trim()) contarLead();
    } catch {
      setEstado("idle");
      setErrores({ general: copy.errorNetwork });
    }
  }

  return (
    // El botón va primero en el DOM (Tab entra a la tarjeta al abrirla); el CSS
    // (column-reverse) lo pinta debajo de ella.
    <div className={["dcbw", className].filter(Boolean).join(" ")} data-abierto={abierto ? "" : undefined}>
      <button
        ref={lanzador}
        type="button"
        className="dcbw__fab"
        aria-expanded={abierto}
        aria-label={abierto ? copy.close : copy.open}
        onClick={(e) => (abierto ? cerrar() : abrir(e.detail === 0))}
      >
        <WhatsAppGlyph size={28} />
      </button>

      {abierto && (
        <div ref={tarjeta} tabIndex={-1} role="dialog" aria-labelledby={`${id}-t`} className="dcbw__card">
          <div className="dcbw__head">
            <span aria-hidden="true" className="dcbw__avatar">
              <WhatsAppGlyph size={22} />
            </span>
            <div style={{ minWidth: 0 }}>
              <p id={`${id}-t`} className="dcbw__title">{copy.title}</p>
              <p className="dcbw__sub">{copy.sub}</p>
            </div>
            <button type="button" className="dcbw__close" aria-label={copy.closeShort} onClick={cerrar}>
              ×
            </button>
          </div>

          <div className="dcbw__body">
            <a href={startHref} target="_blank" rel="noopener noreferrer" className="dcbw__start" onClick={contarLead}>
              <WhatsAppGlyph size={19} />
              {copy.start}
            </a>

            <p className="dcbw__or"><span>{copy.or}</span></p>

            {estado === "listo" ? (
              <p role="status" className="dcbw__ok">{copy.done}</p>
            ) : (
              <form onSubmit={enviar} noValidate>
                <p className="dcbw__legend">{copy.legend}</p>
                <label className="dcbw__label" htmlFor={`${id}-n`}>{copy.name}</label>
                <input
                  ref={campoNombre}
                  id={`${id}-n`}
                  className="dcbw__input"
                  type="text"
                  autoComplete="name"
                  maxLength={80}
                  value={nombre}
                  onChange={(e) => setNombre(e.target.value)}
                  aria-invalid={errores.nombre ? true : undefined}
                  aria-describedby={errores.nombre ? `${id}-ne` : undefined}
                />
                {errores.nombre && <p id={`${id}-ne`} className="dcbw__err">{errores.nombre}</p>}

                <label className="dcbw__label" htmlFor={`${id}-w`}>
                  {modo === "mx" ? copy.numberMx : copy.numberIntl}
                </label>
                <div className="dcbw__tel">
                  {modo === "mx" && <span className="dcbw__prefijo" aria-hidden="true">+52</span>}
                  <input
                    ref={campoNumero}
                    id={`${id}-w`}
                    className="dcbw__input"
                    type="tel"
                    inputMode={modo === "mx" ? "numeric" : "tel"}
                    autoComplete="tel"
                    placeholder={modo === "mx" ? "999 123 4567" : "+57 300 123 4567"}
                    maxLength={24}
                    value={numero}
                    onChange={(e) => setNumero(e.target.value)}
                    aria-invalid={errores.numero ? true : undefined}
                    aria-describedby={errores.numero ? `${id}-we` : undefined}
                  />
                </div>
                <button
                  type="button"
                  className="dcbw__otro"
                  onClick={() => {
                    setModo((m) => (m === "mx" ? "intl" : "mx"));
                    setNumero("");
                    setErrores((x) => ({ ...x, numero: undefined }));
                    campoNumero.current?.focus();
                  }}
                >
                  {modo === "mx" ? copy.otherCountry : copy.useMx}
                </button>
                {errores.numero && <p id={`${id}-we`} className="dcbw__err">{errores.numero}</p>}

                {/* Honeypot: una persona no lo ve ni llega con el teclado. */}
                <div aria-hidden="true" className="dcbw__hp">
                  <label>
                    {copy.honeypot}
                    <input
                      type="text"
                      name="empresa_web"
                      tabIndex={-1}
                      autoComplete="off"
                      value={honeypot}
                      onChange={(e) => setHoneypot(e.target.value)}
                    />
                  </label>
                </div>

                {errores.general && <p role="alert" className="dcbw__err">{errores.general}</p>}

                <button type="submit" className="dcbw__send" disabled={estado === "enviando"}>
                  {estado === "enviando" ? copy.sending : copy.send}
                </button>
                <p className="dcbw__fine">
                  {copy.fine} <a href="/privacidad">{copy.privacy}</a>
                </p>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
