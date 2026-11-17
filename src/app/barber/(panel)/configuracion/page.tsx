export const dynamic = "force-dynamic";

import { redirect } from "next/navigation";
import { getBarberContext, hasBarberPermission } from "@/lib/barber-auth";
import { requireBarberPaidAccess } from "@/lib/barber/paid-access";
import { getBarberPlan } from "@/lib/barber/plans";
import { getBarberDict, resolveBarberLocale } from "@/i18n/dictionaries/barber";
import type { Dictionary } from "@/i18n/t";
import { getBarberSettings } from "@/lib/barber/settings";
import { ConfiguracionScreen } from "@/components/barber/configuracion/configuracion-screen";
import { MiCuentaScreen } from "@/components/barber/configuracion/mi-contrasena-card";
import { estadoCuentaMp } from "@/lib/barber/mercadopago";
import { matrizDelDueno } from "@/lib/barber/mercadopago-core";
import { estadoGoogleBarber, plataformaGoogleLista } from "@/lib/barber/google-calendar";

/**
 * /barber/configuracion — datos de la barbería, dirección pública,
 * fidelidad, inactividad, campañas, política de reserva y —solo para el
 * DUEÑO de la cadena— «Pagos en línea» (Mercado Pago, ws6-t5).
 *
 * El guard de pantalla es cortesía; el candado real es del servidor: cada
 * endpoint de /api/barber/settings exige settings.edit y escribe SOLO en el
 * barbershopId de la sesión.
 *
 * i18n (convención B): sub-árbol `barber.ajustes` ya recortado, llaves
 * cortas en los componentes.
 */
export default async function Page() {
  const ctx = await getBarberContext();
  if (!ctx) redirect("/barber/entrar");
  await requireBarberPaidAccess(ctx);

  const locale = resolveBarberLocale(ctx.barbershop.locale);
  const dict = ((getBarberDict(locale).barber as Dictionary).ajustes ?? {}) as Dictionary;

  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };

  // «Tu Google Calendar» (ws6-t1, idea 14): solo para quien ES barbero (ficha
  // ligada y activa) con google.own, y solo con BARBER_GOOGLE_* puestas. Sin
  // credenciales no se consulta nada y la tarjeta no aparece.
  const googleBarberId =
    plataformaGoogleLista() && hasBarberPermission(permUser, "google.own") && ctx.barber?.isActive
      ? ctx.barber.id
      : null;
  const google = googleBarberId
    ? await estadoGoogleBarber(googleBarberId)
        .then((initial) => ({ initial, locale, timeZone: ctx.barbershop.timezone || "America/Mexico_City" }))
        .catch(() => null)
    : null;

  if (!hasBarberPermission(permUser, "settings.edit")) {
    // Sin permiso para la barbería, pero SÍ para lo suyo: cambiar su propia
    // contraseña (auditoría 14-nov, M5). Antes aquí solo había «sin acceso».
    return <MiCuentaScreen dict={dict} google={google} />;
  }

  // Pagos en línea: solo el dueño de la cadena la ve; nunca truena (sin
  // tabla o sin llave de cifrado, la tarjeta lo explica).
  const mpRoot = matrizDelDueno(ctx);
  const [settings, plan, mp] = await Promise.all([
    getBarberSettings(ctx),
    getBarberPlan(ctx.barbershop.plan),
    mpRoot ? estadoCuentaMp(mpRoot).catch(() => null) : Promise.resolve(null),
  ]);

  return (
    <ConfiguracionScreen
      dict={dict}
      starsDict={((getBarberDict(locale).barber as Dictionary).estrellas ?? {}) as Dictionary}
      initial={settings}
      publicBookingInPlan={plan.features.publicBooking === true}
      payments={mp ? { initial: mp, locale, timeZone: ctx.barbershop.timezone || "America/Mexico_City" } : null}
      google={google}
    />
  );
}
