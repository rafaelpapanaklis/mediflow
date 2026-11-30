"use client";

import { useEffect, useState } from "react";
import { WhatsAppGlyph } from "@/components/ui/whatsapp-glyph";
import { barraVisible } from "@/components/public/landing/sales/v2/barra-movil-logica";
import { abrirTarjetaWhatsapp } from "@/components/public/landing/sales/v2/whatsapp-widget-eventos";
import { medirLeadWhatsappBarber } from "@/lib/barber/medicion-navegador";
import "./barra-movil.css";

/**
 * Barra fija al pie en celular de /barberias: la MISMA del dental
 * (src/components/public/landing/sales/v2/barra-movil.tsx) con la piel del
 * vertical. «Empezar» (→ Registro, el mismo destino que el principal de la
 * portada) y «WhatsApp». Solo bajo 760 px (barra-movil.css); en escritorio ni
 * se pinta ni ocupa sitio.
 *
 * Aparece cuando la portada (.dcbl-hero) sale de pantalla —mientras se ve, ya
 * tiene sus botones— con la regla del dental (barraVisible), importada tal cual.
 *
 * UN SOLO WHATSAPP A LA VISTA, como en el dental: con la barra visible pone
 * `data-dcbw-barra` en <body>; whatsapp-widget.css esconde entonces el botón
 * flotante y asienta su tarjeta encima de la barra, y «WhatsApp» de la barra
 * ABRE esa tarjeta (el evento del dental, whatsapp-widget-eventos.ts). Si el
 * flotante no está montado nadie atiende el evento y el enlace sigue a wa.me.
 *
 * 🔴 Sin números ni rutas aquí: `empezarHref` y `whatsappHref` los arma el
 * servidor (contact-whatsapp.tsx, con dalecontrolWhatsappUrl). Va FUERA de
 * `.dcbl`: su container-type atraparía el position: fixed.
 */
export function BarberBarraMovil({
  empezarHref,
  whatsappHref,
  empezar,
  whatsapp,
  label,
  className,
}: {
  empezarHref: string;
  whatsappHref: string;
  empezar: string;
  whatsapp: string;
  label: string;
  /** La variable de la fuente (next/font) que aplica la página. */
  className?: string;
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const hero = document.querySelector(".dcbl-hero");
    if (!hero || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setVisible(barraVisible(e.isIntersecting)), { threshold: 0 });
    io.observe(hero);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (visible) document.body.setAttribute("data-dcbw-barra", "");
    else document.body.removeAttribute("data-dcbw-barra");
    return () => document.body.removeAttribute("data-dcbw-barra");
  }, [visible]);

  return (
    <>
      <div
        className={["dcbw-barra", className].filter(Boolean).join(" ")}
        data-visible={visible ? "" : undefined}
        role="region"
        aria-label={label}
        // Oculta (fuera de pantalla): sin toques (pointer-events en el CSS) ni Tab.
        aria-hidden={visible ? undefined : true}
      >
        <a href={empezarHref} className="dcbw-barra__btn dcbw-barra__btn--start" tabIndex={visible ? undefined : -1}>
          {empezar}
        </a>
        <a
          href={whatsappHref}
          target="_blank"
          rel="noopener noreferrer"
          className="dcbw-barra__btn dcbw-barra__btn--wa"
          tabIndex={visible ? undefined : -1}
          onClick={(e) => {
            // e.detail === 0: activado con teclado → la tarjeta enfoca «Nombre».
            if (abrirTarjetaWhatsapp(e.detail === 0)) {
              // Abrió la tarjeta del flotante: el Lead lo cuenta ella (origen barra_movil).
              e.preventDefault();
              return;
            }
            // Sin flotante el enlace va directo a wa.me: aquí sí es contacto (ws6-t2).
            medirLeadWhatsappBarber("barra_movil");
          }}
        >
          <WhatsAppGlyph size={19} />
          {whatsapp}
        </a>
      </div>
      {/* Espaciador en flujo: el pie no queda debajo de la barra. */}
      <div aria-hidden="true" className="dcbw-barra__hueco" />
    </>
  );
}
