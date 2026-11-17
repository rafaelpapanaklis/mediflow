import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  getPublicContact,
  isBookingGateOk,
  resolveBookingGate,
  toPublicShop,
} from "@/lib/barber/booking";
import { loadWaitlistLink } from "@/lib/barber/lista-espera";
import { getBarberT } from "@/i18n/dictionaries/barber";
import { WaitlistLink } from "@/components/barber/booking/waitlist-link";
import "@/app/barber/barber-theme.css";
import "@/components/barber/booking/barber-public.css";

/* ═══════════════════════════════════════════════════════════════════════
   /b/[slug]/espera/[token] — la liga que le llega por WhatsApp a quien está
   en la LISTA DE ESPERA (ws6-t4, 17-nov-2026).

   Enseña los horarios que le sirven AHORA (mismo motor que la reserva) y
   deja apartar uno. Si el hueco que se le avisó ya lo apartó otro de la
   lista: «ya lo tomaron». Sin sesión: el token (secreto, de 24 caracteres)
   es la llave, y solo sirve en la barbería del slug.

   Al navegador solo viaja: el día, el nombre de pila, el barbero, los
   servicios y las horas libres. Nada de teléfonos ni ids.
   ═══════════════════════════════════════════════════════════════════════ */

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ slug: string; token: string }>;
}

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const params = await props.params;
  const gate = await resolveBookingGate(params.slug);
  const t = getBarberT(isBookingGateOk(gate) ? gate.shop.locale : "es");
  return {
    title: t("barber.espera.liga.metaTitle", { shop: isBookingGateOk(gate) ? gate.shop.name : "" }),
    // Una liga personal: nunca en Google.
    robots: { index: false, follow: false },
  };
}

export default async function WaitlistLinkPage(props: PageProps) {
  const params = await props.params;
  const gate = await resolveBookingGate(params.slug);
  if (!isBookingGateOk(gate)) {
    const t = getBarberT("es");
    return (
      <Shell>
        <div className="dcb-card" style={{ marginTop: 32, textAlign: "center" }}>
          <h1 className="dcb-title" style={{ marginTop: 0 }}>{t("barber.reserva.cerrado.title")}</h1>
          <p className="dcb-sub" style={{ marginBottom: 0 }}>{t("barber.reserva.cerrado.body")}</p>
        </div>
      </Shell>
    );
  }
  const shop = toPublicShop(gate.shop);
  const [view, contact] = await Promise.all([
    loadWaitlistLink({ shop: { id: shop.id, timezone: shop.timezone }, token: params.token }),
    getPublicContact({ id: shop.id, phone: shop.phone }),
  ]);
  if (!view) notFound();

  return (
    <Shell>
      <header className="dcb-head">
        {shop.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="dcb-head__logo" src={shop.logoUrl} alt="" />
        ) : (
          <span className="dcb-head__logo dcb-head__logo--fallback" aria-hidden="true">
            {shop.name.charAt(0).toUpperCase()}
          </span>
        )}
        <div>
          <h2 className="dcb-head__name">{shop.name}</h2>
          {shop.branchName || shop.city ? (
            <p className="dcb-head__meta">{[shop.branchName, shop.city].filter(Boolean).join(" · ")}</p>
          ) : null}
        </div>
      </header>
      <WaitlistLink slug={shop.slug} token={params.token} shop={shop} view={view} contact={contact} />
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="barber-shell">
      <div className="dcb-public">
        <div className="dcb-shell">{children}</div>
      </div>
    </div>
  );
}
