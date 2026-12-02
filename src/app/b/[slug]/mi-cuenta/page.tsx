import type { Metadata } from "next";
import {
  PORTAL_CODE_TTL_MIN,
  getPortalSessionState,
  loadPortalData,
  portalAbierto,
  resolvePortalShop,
} from "@/lib/barber/client-portal";
import { portalPasswordReady, readPortalPasswordById } from "@/lib/barber/portal-password";
import { PORTAL_PASSWORD_MIN } from "@/lib/barber/portal-password-core";
import { PortalCambiarContrasena } from "@/components/barber/portal/portal-cambiar-contrasena";
import { getBarberT } from "@/i18n/dictionaries/barber";
import { PortalClient } from "@/components/barber/portal/portal-client";
import { PortalLogin } from "@/components/barber/portal/portal-login";
import { barberCaptchaSiteKey } from "@/lib/barber/captcha";
import { barberiaPuedeMandarCodigoPortal } from "@/lib/barber/whatsapp";
import "@/app/barber/barber-theme.css";
import "@/components/barber/booking/barber-public.css";

/* ═══════════════════════════════════════════════════════════════════════
   /b/[slug]/mi-cuenta — el portal del cliente final.

   Sesión PROPIA y aislada: cookie httpOnly firmada, sin nada que ver con
   la sesión Supabase del panel ni con la del dental. Un cliente del portal
   no tiene sesión de barbería, así que getBarberContext() le devuelve null
   y el layout de /barber/** lo manda a /login — no hay puerta al panel.

   La página decide en el servidor: con sesión válida pinta el portal ya
   cargado (nada de un parpadeo de "cargando"); sin ella, la entrada por
   teléfono + contraseña (ws6-t2) o, sin el SQL de la contraseña, por
   teléfono + código como antes. Quien entró con la contraseña TEMPORAL de
   la barbería no ve nada hasta poner la suya.

   noindex SIEMPRE: aquí vive información personal del cliente.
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
    description: shop ? t("barber.reserva.portal.meta.description", { shop: shop.name }) : undefined,
    // Datos personales: fuera de los buscadores, siempre.
    robots: { index: false, follow: false },
  };
}

export default async function BarberPortalPage(props: PageProps) {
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

  // La sesión se valida contra ESTA barbería: una cookie de otra no entra.
  // Y deja de valer si se abrió antes del último cambio de contraseña.
  const state = await getPortalSessionState(shop.id);
  // ¿Hay contraseñas? Hace falta la llave del portal (sin ella, cerrado como
  // hoy) y el SQL de las columnas (sin él, solo el código, como hoy).
  const passwordOn = portalAbierto() && (await portalPasswordReady());

  if (state?.mustChange) {
    return (
      <Shell>
        <Head shop={shop} />
        <PortalCambiarContrasena slug={shop.slug} shop={shop} mode="temporal" passwordMin={PORTAL_PASSWORD_MIN} />
      </Shell>
    );
  }

  const data = state
    ? await loadPortalData({ barbershopId: shop.id, clientId: state.session.clientId })
    : null;
  // ¿Ya tiene contraseña? (para pedirle la actual al cambiarla).
  const hasPassword =
    data && state && passwordOn
      ? Boolean((await readPortalPasswordById(shop.id, state.session.clientId).catch(() => null))?.hash)
      : false;
  // m6 (ws6-t1): el código de entrada SOLO sale por WhatsApp. Si no puede
  // salir y tampoco hay contraseñas, en vez de «te lo mandamos» se dice que
  // no hay portal todavía y se manda a reservar. Quien ya tiene sesión,
  // entra. La regla es la del envío del código (barberiaPuedeMandarCodigoPortal,
  // r1 de ws6-t4). Con contraseñas se entra aunque no haya WhatsApp.
  const puedeMandarCodigo = data ? true : await barberiaPuedeMandarCodigoPortal(shop.id);
  const puedeEntrar = data ? true : passwordOn || puedeMandarCodigo;

  return (
    <Shell>
      {data ? (
        <PortalClient
          slug={shop.slug}
          shop={shop}
          initial={data}
          password={passwordOn ? { has: hasPassword, min: PORTAL_PASSWORD_MIN } : null}
        />
      ) : !puedeEntrar ? (
        <>
          <Head shop={shop} />
          <SinPortal slug={shop.slug} locale={shop.locale} />
        </>
      ) : (
        <>
          <Head shop={shop} />
          <PortalLogin
            slug={shop.slug}
            shop={shop}
            codeTtlMin={PORTAL_CODE_TTL_MIN}
            captchaSiteKey={barberCaptchaSiteKey()}
            passwordEnabled={passwordOn}
            codeEnabled={puedeMandarCodigo}
            passwordMin={PORTAL_PASSWORD_MIN}
          />
        </>
      )}
    </Shell>
  );
}

function SinPortal({ slug, locale }: { slug: string; locale: string | null | undefined }) {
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

function Head({ shop }: { shop: NonNullable<Awaited<ReturnType<typeof resolvePortalShop>>> }) {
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

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="barber-shell">
      <div className="dcb-public">
        <div className="dcb-shell">{children}</div>
      </div>
    </div>
  );
}
