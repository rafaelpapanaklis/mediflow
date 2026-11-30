import { Check } from "lucide-react";
import type { TFunction } from "@/i18n/t";
import { WhatsAppGlyph } from "@/components/ui/whatsapp-glyph";
import { dalecontrolWhatsappUrl } from "@/lib/barber/marketing";
import {
  PUNTOS_ANUNCIO,
  letraChicaAnuncio,
  mensajeWhatsappAnuncio,
  tituloAnuncio,
  urlAnuncio,
  type MockupAnuncio,
  type PosicionAnuncio,
  type VarianteAnuncio,
} from "@/lib/barber/blog/anuncios";
import { BarberPole } from "../pole";
import { EnlaceWhatsappMedido } from "../enlace-whatsapp-medido";

/* ═══════════════════════════════════════════════════════════════════════
   Los 2 anuncios del artículo (los coloca cuerpo.tsx, no el texto):
     · FRANJA  — tira clara y discreta antes de la 2.ª sección.
     · GRANDE  — tarjeta oscura con la ilustración, a media lectura.
   Las ilustraciones son los mismos mockups HTML+CSS de la portada
   (.dcbl-card, .dcbl-thread, .dcbl-agenda, .dcbl-receipt, el poste CSS):
   cero imágenes y cero JS. Sus textos de la portada salen del diccionario
   (hero.mock.*); los nombres y montos son de EJEMPLO, ningún precio de
   plan vive aquí — el «desde $X» llega en `from` desde getBarberPlans().
   ═══════════════════════════════════════════════════════════════════════ */

export interface AnuncioBlogProps {
  t: TFunction;
  slug: string;
  tituloArticulo: string;
  /** El precio del plan más barato, ya formateado ("$X"); "" sin planes. */
  from: string;
  /** Nombre del primer plan con bot de WhatsApp, si no es el más barato. */
  planDelBot: string | null;
  posicion: PosicionAnuncio;
  variante: VarianteAnuncio;
}

/** Ejemplos de las ilustraciones que la portada no trae. */
const BOT = {
  titulo: "WhatsApp · La Navaja",
  pide: "¿Tienes lugar hoy como a las 6?",
  responde: "Sí, Memo tiene libre a las 6:00. ¿Te la aparto para corte?",
  confirma: "Sí, porfa",
  estado: "Cita apartada. Ya está en la agenda.",
};
const COMISIONES = {
  titulo: "Comisiones · semana",
  filas: [
    ["Chuy · 25 servicios", "$2,890"],
    ["Memo · 19 servicios", "$2,170"],
    ["Total de comisiones", "$5,060"],
  ],
  nota: "Las propinas van aparte, íntegras para cada barbero.",
};

function Mockup({ id, t }: { id: MockupAnuncio; t: TFunction }) {
  switch (id) {
    case "agenda":
      return (
        <div className="dcbl-card">
          <div className="dcbl-card__head">{t("hero.mock.agendaTitle")}</div>
          <div className="dcbl-agenda">
            <div className="dcbl-agenda__col">
              <span className="dcbl-agenda__chair">{t("hero.mock.chairA")}</span>
              <span className="dcbl-slot">{t("hero.mock.slotA1")}</span>
              <span className="dcbl-slot dcbl-slot--hot">{t("hero.mock.slotA2")}</span>
            </div>
            <div className="dcbl-agenda__col">
              <span className="dcbl-agenda__chair">{t("hero.mock.chairB")}</span>
              <span className="dcbl-slot">{t("hero.mock.slotB1")}</span>
              <span className="dcbl-slot dcbl-slot--free">{t("hero.mock.slotB2")}</span>
            </div>
          </div>
        </div>
      );
    case "bot":
      return (
        <div className="dcbl-card">
          <div className="dcbl-card__head">
            <span className="dcbl-card__dot" />
            <span>{BOT.titulo}</span>
          </div>
          <div className="dcbl-thread">
            <p className="dcbl-bubble dcbl-bubble--in">{BOT.pide}</p>
            <p className="dcbl-bubble dcbl-bubble--out">{BOT.responde}</p>
            <p className="dcbl-bubble dcbl-bubble--in">{BOT.confirma}</p>
            <p className="dcbl-thread__status">
              <Check size={14} />
              <span>{BOT.estado}</span>
            </p>
          </div>
        </div>
      );
    case "recordatorio":
      return (
        <div className="dcbl-card">
          <div className="dcbl-card__head">
            <span className="dcbl-card__dot" />
            <span>{t("hero.mock.waTitle")}</span>
          </div>
          <div className="dcbl-thread">
            <p className="dcbl-bubble dcbl-bubble--in">{t("hero.mock.waMsg")}</p>
            <p className="dcbl-bubble dcbl-bubble--out">{t("hero.mock.waReply")}</p>
            <p className="dcbl-thread__status">
              <Check size={14} />
              <span>{t("hero.mock.waStatus")}</span>
            </p>
          </div>
        </div>
      );
    case "caja":
      return (
        <div className="dcbl-card dcbl-receipt">
          <div className="dcbl-card__head">{t("hero.mock.ticketTitle")}</div>
          <div className="dcbl-ticket">
            <div className="dcbl-ticket__row">
              <span>{t("hero.mock.ticketService")}</span>
              <span>{t("hero.mock.ticketServiceAmount")}</span>
            </div>
            <div className="dcbl-ticket__row">
              <span>{t("hero.mock.ticketTip")}</span>
              <span>{t("hero.mock.ticketTipAmount")}</span>
            </div>
            <div className="dcbl-ticket__row dcbl-ticket__row--total">
              <span>{t("hero.mock.ticketCommission")}</span>
              <span>{t("hero.mock.ticketCommissionAmount")}</span>
            </div>
            <p className="dcbl-ticket__note">{t("hero.mock.ticketNote")}</p>
          </div>
        </div>
      );
    case "comisiones":
      return (
        <div className="dcbl-card dcbl-receipt">
          <div className="dcbl-card__head">{COMISIONES.titulo}</div>
          <div className="dcbl-ticket">
            {COMISIONES.filas.map(([a, b], i) => (
              <div
                key={a}
                className={`dcbl-ticket__row${i === COMISIONES.filas.length - 1 ? " dcbl-ticket__row--total" : ""}`}
              >
                <span>{a}</span>
                <span>{b}</span>
              </div>
            ))}
            <p className="dcbl-ticket__note">{COMISIONES.nota}</p>
          </div>
        </div>
      );
    case "poste":
      return (
        <div className="dcbb-ad__poste">
          <div className="dcbb-ad__poste-host">
            <BarberPole />
          </div>
          <div className="dcbl-card dcbb-ad__poste-card">
            <div className="dcbl-card__head">Hoy en tu barbería</div>
            <ul className="dcbb-ad__poste-list">
              <li>
                <span>Citas</span>
                <b>14</b>
              </li>
              <li>
                <span>Confirmadas por WhatsApp</span>
                <b>12</b>
              </li>
              <li>
                <span>Barberos en turno</span>
                <b>3</b>
              </li>
            </ul>
          </div>
        </div>
      );
  }
}

function Botones({ href, waHref, compacto }: { href: string; waHref: string; compacto?: boolean }) {
  return (
    <div className="dcbb-ad__ctas">
      <a href={href} className={`dcbl-btn dcbl-btn--primary${compacto ? " dcbl-btn--sm" : ""}`}>
        Ver planes
      </a>
      {/* Medición (ws6-t2): Lead + generate_lead con origen «blog». */}
      <EnlaceWhatsappMedido
        origen="blog"
        href={waHref}
        className={`dcbl-btn dcbb-ad__wa${compacto ? " dcbl-btn--sm" : ""}`}
      >
        <WhatsAppGlyph size={compacto ? 16 : 18} />
        Escríbenos
      </EnlaceWhatsappMedido>
    </div>
  );
}

export function AnuncioBlog({ t, slug, tituloArticulo, from, planDelBot, posicion, variante }: AnuncioBlogProps) {
  const href = urlAnuncio(slug, posicion, variante.id);
  const waHref = dalecontrolWhatsappUrl(mensajeWhatsappAnuncio(tituloArticulo));
  const titulo = tituloAnuncio(from);
  const chica = letraChicaAnuncio(from, planDelBot);

  if (posicion === "franja") {
    return (
      <aside
        className="dcbb-ad dcbb-ad--franja"
        aria-label="Anuncio de DaleControl Barber"
        data-anuncio="franja"
        data-variante={variante.id}
      >
        <span className="dcbl-mark dcbb-ad__mark" aria-hidden="true" />
        <div className="dcbb-ad__copy">
          <span className="dcbb-ad__tag">{variante.etiqueta}</span>
          <p className="dcbb-ad__title">{titulo}</p>
          <p className="dcbb-ad__text">{variante.texto}</p>
          <p className="dcbb-ad__fine">{chica}</p>
        </div>
        <Botones href={href} waHref={waHref} compacto />
      </aside>
    );
  }

  return (
    <aside
      className="dcbb-ad dcbb-ad--grande"
      aria-label="Anuncio de DaleControl Barber"
      data-anuncio="grande"
      data-variante={variante.id}
    >
      <div className="dcbb-ad__in">
        <div className="dcbb-ad__copy">
          <span className="dcbb-ad__tag">{variante.etiqueta}</span>
          <p className="dcbb-ad__title">{titulo}</p>
          <p className="dcbb-ad__text">{variante.texto}</p>
          <ul className="dcbb-ad__list">
            {PUNTOS_ANUNCIO.map((p) => (
              <li key={p}>
                <Check size={16} aria-hidden="true" />
                {p}
              </li>
            ))}
          </ul>
          <Botones href={href} waHref={waHref} />
          <p className="dcbb-ad__fine">{chica}</p>
        </div>
        <div className="dcbb-ad__art" aria-hidden="true">
          <Mockup id={variante.id} t={t} />
        </div>
      </div>
    </aside>
  );
}
