"use client";

import type { ReactNode } from "react";
import { medirLeadWhatsappBarber } from "@/lib/barber/medicion-navegador";
import type { OrigenLeadBarber } from "@/lib/barber/medicion-core";

/**
 * Enlace a WhatsApp de DaleControl desde /barberias que, al tocarlo, manda Lead
 * (píxel de Meta) y generate_lead (GA4) con su origen (ws6-t2). Es "use client"
 * solo por el onClick: el marcado sigue viajando en el HTML del servidor y el
 * `href` lo arma el servidor (dalecontrolWhatsappUrl), aquí no hay número.
 *
 * Nunca bloquea la navegación: el enlace sigue a wa.me aunque el píxel o gtag
 * no hayan cargado (bloqueador de anuncios).
 */
export function EnlaceWhatsappMedido({
  origen,
  href,
  className,
  children,
}: {
  origen: OrigenLeadBarber;
  href: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      className={className}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      data-medir-wa={origen}
      onClick={() => {
        medirLeadWhatsappBarber(origen);
      }}
    >
      {children}
    </a>
  );
}
