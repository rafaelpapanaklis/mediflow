import Link from "next/link";
import type { TFunction } from "@/i18n/t";
import { BARBER_BLOG_PATH } from "@/lib/barber/blog/tipos";
import {
  BARBER_LANDING_ANCHORS,
  BARBER_LOGIN_PATH,
  BARBER_REGISTER_PATH,
} from "@/lib/barber/marketing";
import { BrandName } from "./nav";
import { BarberFooterWhatsapp } from "./contact-whatsapp";

/** `base`: igual que en la barra — "/barberias" fuera de la landing. */
export function BarberFooter({ t, year, base = "" }: { t: TFunction; year: number; base?: string }) {
  const a = BARBER_LANDING_ANCHORS;
  return (
    <footer className="dcbl-footer">
      <div className="dcbl-wrap">
        <div className="dcbl-footer__grid">
          <div>
            <div className="dcbl-brand">
              <span className="dcbl-mark" aria-hidden="true" />
              <span className="dcbl-brand__text">
                <span className="dcbl-brand__name">
                  <BrandName brand={t("nav.brand")} />
                </span>
                <span className="dcbl-brand__tag">{t("nav.vertical")}</span>
              </span>
            </div>
            <p className="dcbl-footer__tagline">{t("footer.tagline")}</p>
          </div>
          <div className="dcbl-footer__col">
            <h3>{t("footer.product")}</h3>
            <ul>
              <li>
                <a href={`${base}#${a.features}`}>{t("nav.features")}</a>
              </li>
              <li>
                <a href={`${base}#${a.pricing}`}>{t("nav.pricing")}</a>
              </li>
              <li>
                <a href={`${base}#${a.faq}`}>{t("nav.faq")}</a>
              </li>
              <li>
                <Link href={BARBER_BLOG_PATH}>{t("footer.blog")}</Link>
              </li>
              <li>
                <Link href={BARBER_REGISTER_PATH}>{t("footer.register")}</Link>
              </li>
              <li>
                <Link href={BARBER_LOGIN_PATH}>{t("footer.login")}</Link>
              </li>
            </ul>
          </div>
          <div className="dcbl-footer__col">
            <h3>{t("footer.legal")}</h3>
            <ul>
              <li>
                <Link href="/terminos">{t("footer.terms")}</Link>
              </li>
              <li>
                <Link href="/privacidad">{t("footer.privacy")}</Link>
              </li>
            </ul>
          </div>
          <div className="dcbl-footer__col">
            <h3>{t("contact.footerTitle")}</h3>
            <ul>
              <li>
                <BarberFooterWhatsapp t={t} />
              </li>
            </ul>
          </div>
        </div>
        <div className="dcbl-footer__bottom">
          <span>{t("footer.rights", { year })}</span>
          <Link href="/">{t("footer.dental")}</Link>
        </div>
      </div>
    </footer>
  );
}
