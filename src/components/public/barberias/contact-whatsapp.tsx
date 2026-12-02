import type { TFunction } from "@/i18n/t";
import { WhatsAppGlyph } from "@/components/ui/whatsapp-glyph";
import { BARBER_REGISTER_PATH, dalecontrolWhatsappDisplay, dalecontrolWhatsappUrl } from "@/lib/barber/marketing";
import { BarberBarraMovil } from "./barra-movil";
import { BarberWhatsappWidget, type BarberWhatsappWidgetCopy } from "./whatsapp-widget";
import { EnlaceWhatsappMedido } from "./enlace-whatsapp-medido";

/* ═══════════════════════════════════════════════════════════════════════
   Contacto con DaleControl por WhatsApp desde la landing de barberías: los
   equivalentes de la portada dental (botón flotante, banda de contacto,
   enlace bajo cada plan y la columna «Contacto» del pie).

   🔴 Ningún número aquí: toda liga sale de dalecontrolWhatsappUrl() y el
   texto visible de dalecontrolWhatsappDisplay() (src/lib/barber/marketing.ts,
   DALECONTROL_WHATSAPP_E164). Los mensajes prellenados dicen que es BARBER
   y viven en el diccionario (barber.landing.contact.messages.*).

   Esto es contacto visitante → DaleControl. El WhatsApp de cada barbería con
   SUS clientes (/b/<slug>) no pasa por aquí.

   MEDICIÓN (ws6-t2): cada botón de aquí es un EnlaceWhatsappMedido con su
   origen (hero, precio, banda, pie): al tocarlo sale Lead (píxel de Meta) y
   generate_lead (GA4) marcados como Barber. El flotante y la barra de
   celular miden dentro de sus propios componentes.
   ═══════════════════════════════════════════════════════════════════════ */

/** Textos del botón flotante, resueltos en el servidor (la landing es estática). */
export function barberWhatsappWidgetCopy(t: TFunction): BarberWhatsappWidgetCopy {
  return {
    open: t("contact.widget.open"),
    close: t("contact.widget.close"),
    closeShort: t("contact.widget.closeShort"),
    title: t("contact.widget.title"),
    sub: t("contact.widget.sub"),
    start: t("contact.widget.start"),
    or: t("contact.widget.or"),
    legend: t("contact.widget.legend"),
    name: t("contact.widget.name"),
    numberMx: t("contact.widget.numberMx"),
    numberIntl: t("contact.widget.numberIntl"),
    otherCountry: t("contact.widget.otherCountry"),
    useMx: t("contact.widget.useMx"),
    send: t("contact.widget.send"),
    sending: t("contact.widget.sending"),
    done: t("contact.widget.done"),
    fine: t("contact.widget.fine"),
    privacy: t("contact.widget.privacy"),
    honeypot: t("contact.widget.honeypot"),
    errorGeneric: t("contact.widget.errorGeneric"),
    errorNetwork: t("contact.widget.errorNetwork"),
  };
}

/** wa.me de «Iniciar conversación» (y del pie): «Hola, me interesa DaleControl Barber». */
export function barberStartWhatsappHref(t: TFunction): string {
  return dalecontrolWhatsappUrl(t("contact.messages.start"));
}

/**
 * El botón flotante. Se monta FUERA de `.dcbl` (container-type atraparía el
 * position: fixed). `className` = la variable de la fuente de la página.
 */
export function BarberWhatsappFloat({ t, className }: { t: TFunction; className?: string }) {
  return (
    <BarberWhatsappWidget copy={barberWhatsappWidgetCopy(t)} startHref={barberStartWhatsappHref(t)} className={className} />
  );
}

/**
 * Secundario de la portada (sustituye a «Ver precios», igual que el dental):
 * vidrio sobre el negro cálido con el glifo en el verde de marca —sobre fondo
 * oscuro el ícono sí contrasta; el texto sigue claro—. Mensaje de la banda.
 */
export function BarberHeroWhatsapp({ t }: { t: TFunction }) {
  return (
    <EnlaceWhatsappMedido
      origen="hero"
      className="dcbl-btn dcbl-btn--ghost dcbl-hero__wa"
      href={dalecontrolWhatsappUrl(t("contact.messages.band"))}
    >
      <WhatsAppGlyph size={20} />
      {t("contact.heroButton")}
    </EnlaceWhatsappMedido>
  );
}

/**
 * Barra fija de celular (la del dental): «Empezar» → Registro (el destino del
 * principal de la portada) y «WhatsApp», que abre la tarjeta del flotante; si
 * el flotante no estuviera, su enlace va a wa.me con el mensaje de la barra.
 * Se monta FUERA de `.dcbl` y DESPUÉS de ella (su espaciador cierra la página).
 */
export function BarberBarraMovilContacto({ t, className }: { t: TFunction; className?: string }) {
  return (
    <BarberBarraMovil
      empezarHref={BARBER_REGISTER_PATH}
      whatsappHref={dalecontrolWhatsappUrl(t("contact.messages.bar"))}
      empezar={t("contact.barStart")}
      whatsapp={t("contact.barWhatsapp")}
      label={t("contact.barLabel")}
      className={className}
    />
  );
}

/** Enlace verde bajo el botón de contratar de cada plan (como el dental). */
export function BarberPriceWhatsapp({ t, plan }: { t: TFunction; plan: string }) {
  return (
    <EnlaceWhatsappMedido
      origen="precio"
      className="dcbl-plan__wa"
      href={dalecontrolWhatsappUrl(t("contact.messages.price", { plan }))}
    >
      <WhatsAppGlyph size={15} />
      {t("contact.priceLink")}
    </EnlaceWhatsappMedido>
  );
}

/**
 * Banda de contacto entre Precios y Preguntas: quien acaba de ver los planes
 * y le queda una duda no tiene que buscar el chat (la misma posición que la
 * banda del dental, whatsapp-cta.tsx). Sección EN el flujo, no flotante.
 */
export function BarberContactBand({ t }: { t: TFunction }) {
  return (
    <section className="dcbl-section dcbl-contact" aria-labelledby="dcbl-contact-title">
      <div className="dcbl-wrap">
        <div className="dcbl-contact__card" data-reveal="">
          <div className="dcbl-contact__lead">
            <span className="dcbl-contact__icon" aria-hidden="true">
              <WhatsAppGlyph size={26} />
            </span>
            <div style={{ minWidth: 0 }}>
              <span className="dcbl-contact__eyebrow">{t("contact.eyebrow")}</span>
              <h2 id="dcbl-contact-title" className="dcbl-contact__title">
                {t("contact.title")}
              </h2>
              <p className="dcbl-contact__body">{t("contact.body")}</p>
            </div>
          </div>
          <EnlaceWhatsappMedido
            origen="banda"
            className="dcbl-btn dcbl-btn--wa dcbl-contact__btn"
            href={dalecontrolWhatsappUrl(t("contact.messages.band"))}
          >
            <WhatsAppGlyph size={19} />
            {t("contact.button")}
          </EnlaceWhatsappMedido>
        </div>
      </div>
    </section>
  );
}

/** «WhatsApp +52 …» de la columna Contacto del pie. */
export function BarberFooterWhatsapp({ t }: { t: TFunction }) {
  return (
    <EnlaceWhatsappMedido origen="pie" href={barberStartWhatsappHref(t)} className="dcbl-footer__wa">
      <WhatsAppGlyph size={15} />
      {t("contact.footerWhatsapp", { number: dalecontrolWhatsappDisplay() })}
    </EnlaceWhatsappMedido>
  );
}
