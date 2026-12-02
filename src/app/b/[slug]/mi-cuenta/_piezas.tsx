import { getBarberT } from "@/i18n/dictionaries/barber";
import type { PortalShopDTO } from "@/lib/barber/client-portal";

/* Las piezas que comparten «Mi cuenta» y la pantalla de la liga (entrar/). */

export function SinPortal({ slug, locale }: { slug: string; locale: string | null | undefined }) {
  const t = getBarberT(locale ?? "es");
  return (
    <div className="dcb-card" style={{ marginTop: 16, textAlign: "center" }}>
      <h1 className="dcb-title" style={{ marginTop: 0 }}>{t("barber.reserva.portal.sinPortal.title")}</h1>
      <p className="dcb-sub">{t("barber.reserva.portal.sinPortal.sub")}</p>
      <a className="dcb-btn dcb-btn--primary" href={`/b/${slug}/reservar`}>
        {t("barber.reserva.portal.sinPortal.reservar")}
      </a>
    </div>
  );
}

export function Head({ shop }: { shop: PortalShopDTO }) {
  return (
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
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="barber-shell">
      <div className="dcb-public">
        <div className="dcb-shell">{children}</div>
      </div>
    </div>
  );
}
