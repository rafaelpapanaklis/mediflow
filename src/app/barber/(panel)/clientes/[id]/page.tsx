import "@/components/barber/cash/money.css";
// El diálogo «Vender membresía» de Membresías se abre también desde la ficha.
import "@/components/barber/memberships/membresias.css";
import { listTags, tagsForClients, tagsReady } from "@/lib/barber/etiquetas";
import { notFound, redirect } from "next/navigation";
import { getBarberContext, hasBarberPermission } from "@/lib/barber-auth";
import { requireBarberPaidAccess } from "@/lib/barber/paid-access";
import { getBarberPlan } from "@/lib/barber/plans";
import { getBarberDict, getBarberT, resolveBarberLocale } from "@/i18n/dictionaries/barber";
import type { Dictionary } from "@/i18n/t";
import { getBarberClientDetail } from "@/lib/barber/loyalty";
import { getStaffStarsView } from "@/lib/barber/stars";
import { listClientSales } from "@/lib/barber/client-sales";
import { barberCanSeeClient, barberClientScopeWhere } from "@/lib/barber/clients";
import { clientsViewScope, scopeUserFromCtx } from "@/lib/barber/own-visits";
import { listClientMembershipPeriods } from "@/lib/barber/ficha";
import { listMembershipPlans } from "@/lib/barber/memberships";
import { isBarberStripeConfigured } from "@/lib/barber/payments";
import { BarberClientDetailScreen } from "@/components/barber/clients/client-detail";

export const dynamic = "force-dynamic";

/**
 * /barber/clientes/[id] — la ficha.
 *
 * getBarberClientDetail filtra por el barbershopId de la SESIÓN, así que un
 * id de otra barbería no devuelve nada y esto cae en notFound(). Desde
 * fuera, "ajeno" y "no existe" se ven exactamente igual: la URL no revela
 * ni siquiera que la ficha exista.
 */
export default async function Page(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getBarberContext();
  if (!ctx) redirect("/barber/entrar");
  await requireBarberPaidAccess(ctx);

  const locale = resolveBarberLocale(ctx.barbershop.locale);
  const t = getBarberT(locale);
  const dict = ((getBarberDict(locale).barber as Dictionary).clientes ?? {}) as Dictionary;

  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
  const plan = await getBarberPlan(ctx.barbershop.plan);

  // Rol Barbero: solo la ficha de SUS clientes (G1). La de otro → «Sin acceso».
  const noAccess =
    plan.features.clients !== true || !hasBarberPermission(permUser, "clients.view")
      ? t("barber.clientes.errors.noPermission")
      : clientsViewScope(scopeUserFromCtx(ctx)).kind === "none"
        ? t("barber.clientes.errors.notLinked")
        : barberClientScopeWhere(ctx) && !(await barberCanSeeClient(ctx, params.id))
          ? t("barber.clientes.errors.notYourClient")
          : null;
  if (noAccess) {
    return (
      <div
        style={{
          maxWidth: 520,
          margin: "12vh auto 0",
          padding: "clamp(20px, 4vw, 32px)",
          borderRadius: 16,
          background: "var(--bg-elev)",
          border: "1px solid var(--border-soft)",
          textAlign: "center",
          fontSize: 14,
          lineHeight: 1.6,
          color: "var(--text-2)",
        }}
      >
        {noAccess}
      </div>
    );
  }

  // La ficha en DOS tandas, no en seis lecturas una tras otra. Medido el
  // 28-nov (ws6-t6, t1-m13) con Postgres local y 190 ms por viaje (lo que hay
  // de panel.108 a la base): antes 15 viajes en serie (~2.9 s); así 10 (~1.95 s)
  // con 8 consultas a la vez como máximo (el detalle solo ya lanza 6; una sola
  // tanda bajaba a 1.2 s pero con 13 a la vez, demasiado para el pooler).
  // Cada pieza filtra por la sede de la sesión. Si la ficha no existe (o es de
  // otra barbería) la segunda tanda ni corre y sale notFound(), igual que antes.
  const canSellMembership = plan.features.memberships === true && hasBarberPermission(permUser, "memberships.sell");
  const [detail, sales, tagsInfo] = await Promise.all([
    getBarberClientDetail(ctx, params.id),
    // Cobros del cliente (sus tickets de Caja). Sin permiso, la sección no sale.
    listClientSales(ctx, params.id).catch((e) => {
      console.warn("[barber/clientes] no se pudieron leer los cobros:", (e as Error).message);
      return null;
    }),
    // Etiquetas (idea 18): las de la sede y las del cliente. Sin el SQL, null (no se pinta nada).
    (async () =>
      (await tagsReady())
        ? await Promise.all([listTags(ctx), tagsForClients(ctx.barbershopId, [params.id])])
            .then(([all, mine]) => ({ all, mine: mine.get(params.id) ?? [] }))
            .catch((e) => {
              console.warn("[barber/clientes] no se pudieron leer las etiquetas:", (e as Error).message);
              return null;
            })
        : null)(),
  ]);
  if (!detail) notFound();
  const [stars, membershipPeriods, membershipPlans] = await Promise.all([
    // Tarjeta de estrellas (si fallara la lectura, la ficha cae a la de sellos).
    getStaffStarsView(ctx, params.id).catch((e) => {
      console.warn("[barber/clientes] no se pudo leer la tarjeta de estrellas:", (e as Error).message);
      return null;
    }),
    // Pestaña Membresía: sus periodos (lectura) y, con plan + memberships.sell,
    // el mismo diálogo de venta de Membresías (mismas rutas, mismo permiso).
    plan.features.memberships === true
      ? listClientMembershipPeriods(ctx, params.id).catch((e) => {
          console.warn("[barber/clientes] no se pudieron leer las membresías:", (e as Error).message);
          return [];
        })
      : Promise.resolve([]),
    canSellMembership ? listMembershipPlans(ctx.barbershopId).catch(() => []) : Promise.resolve([]),
  ]);
  const starsDict = ((getBarberDict(locale).barber as Dictionary).estrellas ?? {}) as Dictionary;
  const cobrosDict = ((getBarberDict(locale).barber as Dictionary).cobros ?? {}) as Dictionary;

  return (
    <BarberClientDetailScreen
      tagsInfo={tagsInfo}
      dict={dict}
      locale={locale}
      detail={detail}
      canEdit={hasBarberPermission(permUser, "clients.edit")}
      canPublish={hasBarberPermission(permUser, "portal.manage")}
      stars={stars}
      starsDict={starsDict}
      canHandleStars={hasBarberPermission(permUser, "cash.manage")}
      timezone={ctx.barbershop.timezone || "America/Mexico_City"}
      sales={sales?.allowed ? sales : null}
      cobrosDict={cobrosDict}
      canPrintSales={hasBarberPermission(permUser, "cash.view")}
      canCharge={plan.features.cash === true && hasBarberPermission(permUser, "cash.manage")}
      canBook={plan.features.agenda === true && hasBarberPermission(permUser, "agenda.edit")}
      canOpenAgenda={plan.features.agenda === true && hasBarberPermission(permUser, "agenda.view")}
      canMessage={plan.features.whatsappInbox === true && hasBarberPermission(permUser, "whatsapp.view")}
      cajaDict={((getBarberDict(locale).barber as Dictionary).caja ?? {}) as Dictionary}
      shopName={ctx.barbershop.name}
      nowISO={new Date().toISOString()}
      membershipPeriods={membershipPeriods}
      canSellMembership={canSellMembership}
      membershipPlans={membershipPlans}
      membershipStripeReady={canSellMembership ? isBarberStripeConfigured() : false}
      membresiasDict={
        canSellMembership || membershipPeriods.length > 0
          ? (((getBarberDict(locale).barber as Dictionary).membresias ?? {}) as Dictionary)
          : undefined
      }
    />
  );
}
