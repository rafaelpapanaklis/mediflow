import type { Metadata } from "next";
import { portalAbierto, resolvePortalShop } from "@/lib/barber/client-portal";
import { portalPasswordReady } from "@/lib/barber/portal-password";
import { PORTAL_PASSWORD_MIN } from "@/lib/barber/portal-password-core";
import { getBarberT } from "@/i18n/dictionaries/barber";
import { PortalLiga } from "@/components/barber/portal/portal-liga";
import { PORTAL_LIGA_SCRIPT } from "@/components/barber/portal/portal-liga-token";
import { Head, Shell, SinPortal } from "../_piezas";
import "@/app/barber/barber-theme.css";
import "@/components/barber/booking/barber-public.css";

/* ═══════════════════════════════════════════════════════════════════════
   /b/[slug]/mi-cuenta/entrar#<token> — la liga de un solo uso que manda la
   barbería (ws6-t2, 1-dic): el cliente pone su contraseña y queda dentro.

   El token va después del «#»: el servidor no lo recibe al abrir la página
   (ni registros, ni Referer, ni la vista previa de WhatsApp lo tienen), y el
   script de abajo lo quita de la dirección ANTES de que corra nada más (las
   etiquetas de medición leen location). Lo comprueba y lo gasta el POST de
   /api/barber/portal/[slug]/liga.

   noindex y sin Referer: la liga es la llave.
   ═══════════════════════════════════════════════════════════════════════ */

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ slug: string }>;
}

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const params = await props.params;
  const shop = await resolvePortalShop(params.slug);
  const t = getBarberT(shop?.locale ?? "es");
  return {
    title: shop
      ? t("barber.reserva.portal.meta.title", { shop: shop.name })
      : t("barber.reserva.cerrado.noEncontrada"),
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

export default async function BarberPortalLinkPage(props: PageProps) {
  const params = await props.params;
  const shop = await resolvePortalShop(params.slug);
  if (!shop) {
    const t = getBarberT("es");
    return (
      <Shell>
        <div className="dcb-card" style={{ marginTop: 32, textAlign: "center" }}>
          <h1 className="dcb-title" style={{ marginTop: 0 }}>
            {t("barber.reserva.cerrado.noEncontrada")}
          </h1>
        </div>
      </Shell>
    );
  }
  const disponible = portalAbierto() && (await portalPasswordReady());
  return (
    <Shell>
      <script dangerouslySetInnerHTML={{ __html: PORTAL_LIGA_SCRIPT }} />
      <Head shop={shop} />
      {disponible ? (
        <PortalLiga slug={shop.slug} shop={shop} passwordMin={PORTAL_PASSWORD_MIN} />
      ) : (
        <SinPortal slug={shop.slug} locale={shop.locale} />
      )}
    </Shell>
  );
}
