import type { ReactNode } from "react";
import { WhatsAppGlyph } from "@/components/ui/whatsapp-glyph";

/**
 * Botón «Escríbenos por WhatsApp» a DaleControl dentro del panel de Barber
 * (Soporte, avisos de Suscripción). Es un <a> de verdad —se puede abrir en
 * otra pestaña o copiar—, con el glifo oficial que también usa el dental.
 *
 * 🔴 No recibe número: `href` lo arma el servidor con dalecontrolWhatsappUrl()
 * de src/lib/barber/marketing.ts (DALECONTROL_WHATSAPP_E164), con el mensaje
 * de la barbería ya escrito. Este componente no importa marketing.ts a
 * propósito: lo montan componentes de cliente y ese módulo trae código de
 * servidor.
 *
 * Estilo: `.barber-btn-wa` en src/app/barber/barber-theme.css (clase global,
 * no CSS Module: las pantallas que lo montan se pintan en node en sus pruebas).
 *
 * Solo para hablar CON DaleControl. El WhatsApp de la barbería con sus
 * clientes no pasa por aquí.
 */
export function DaleControlWhatsappLink({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <a
      className={["barber-btn-wa", className].filter(Boolean).join(" ")}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      data-contacto="dalecontrol-whatsapp"
    >
      <WhatsAppGlyph size={16} />
      {children}
    </a>
  );
}
