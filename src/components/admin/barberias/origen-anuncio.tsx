/**
 * «Origen» de la barbería en su ficha de /admin (ws6-t5): de qué anuncio llegó
 * — «Meta · campaña · anuncio», «Google Ads», «Otro · fuente», «Orgánico» o
 * «Sin dato» (dada de alta antes de medirlo) — con los UTM de la primera
 * visita. Solo PRESENTACIÓN: recibe el DTO ya calculado
 * (@/lib/barber/origen-core) y no llama a nada.
 */
import { BadgeNew } from "@/components/ui/design-system/badge-new";
import type { OrigenAnuncioBarberDTO } from "@/lib/barber/origen-core";
import { fullDate, shortDate } from "./shared";

const TONO: Record<OrigenAnuncioBarberDTO["canal"], "info" | "brand" | "neutral"> = {
  meta: "info",
  google: "brand",
  otro: "neutral",
  organico: "neutral",
  "sin-dato": "neutral",
};

const FUENTE: Record<string, string> = {
  navegador: "primera visita guardada en su navegador",
  cookies: "cookies de anuncio de su navegador",
  ninguna: "llegó sin anuncio ni UTM",
};

export function OrigenAnuncioBarberia({ origen }: { origen: OrigenAnuncioBarberDTO | null }) {
  const o = origen ?? { canal: "sin-dato" as const, etiqueta: "Sin dato", detalle: null };
  const d = o.detalle;
  const utm = d
    ? [
        d.utmSource && `fuente ${d.utmSource}`,
        d.utmMedium && `medio ${d.utmMedium}`,
        d.utmCampaign && `campaña ${d.utmCampaign}`,
        d.utmContent && `anuncio ${d.utmContent}`,
      ].filter(Boolean).join(" · ")
    : "";
  return (
    <div data-testid="origen-anuncio-barberia">
      <BadgeNew tone={TONO[o.canal]}>{o.etiqueta}</BadgeNew>
      {!d ? (
        <div className="dcba-note">se dio de alta antes de medir el origen (o falta sql/barber_origen.sql)</div>
      ) : (
        <>
          {utm ? <div className="dcba-note">{utm}</div> : null}
          {d.conFbclid || d.conGclid ? (
            <div className="dcba-note">
              {[d.conFbclid && "clic de Meta (fbclid)", d.conGclid && "clic de Google Ads (gclid)"].filter(Boolean).join(" · ")}
            </div>
          ) : null}
          {d.primeraVisita || d.landingPath ? (
            <div className="dcba-note">
              primera visita
              {d.primeraVisita ? <span title={fullDate(d.primeraVisita)}> {shortDate(d.primeraVisita)}</span> : null}
              {d.landingPath ? <> en <span className="mono">{d.landingPath}</span></> : null}
            </div>
          ) : null}
          {d.fuente ? <div className="dcba-note">dato: {FUENTE[d.fuente] ?? d.fuente}</div> : null}
        </>
      )}
    </div>
  );
}
