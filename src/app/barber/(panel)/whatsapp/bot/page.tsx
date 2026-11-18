import { redirect } from "next/navigation";
import { getBarberContext, hasBarberPermission } from "@/lib/barber-auth";
import { requireBarberPaidAccess } from "@/lib/barber/paid-access";
import { getBarberPlan } from "@/lib/barber/plans";
import { barberPlanHasFeature } from "@/lib/barber/plan-shared";
import { getBarberDict, getBarberT, resolveBarberLocale } from "@/i18n/dictionaries/barber";
import { getBarberWaConnection } from "@/lib/barber/whatsapp";
import { isBarberWaLinked } from "@/lib/barber/whatsapp-core";
import { getBarberBotPanelState } from "@/lib/barber/bot";
import { asegurarMonederoIa, resolverRaizIa, saldoIaListo } from "@/lib/barber/saldo-ia";
import { BarberBotScreen } from "@/components/barber/bot/bot-screen";

/**
 * /barber/whatsapp/bot — el bot que agenda.
 *
 * El servidor resuelve TODO lo que decide qué se ve: la sesión (y con ella
 * el barbershopId), el plan y los permisos del rol. El componente cliente
 * solo pinta y pide: no puede ampliar su propio alcance.
 *
 * El bot es del plan PROFESIONAL. Este candado está también en
 * /api/barber/bot (servidor): esta pantalla es la cortesía, aquel es el
 * candado de verdad.
 */
export const dynamic = "force-dynamic";

export default async function Page() {
  const ctx = await getBarberContext();
  if (!ctx) redirect("/barber/entrar");
  await requireBarberPaidAccess(ctx);

  const locale = resolveBarberLocale(ctx.barbershop.locale);
  const t = getBarberT(locale);
  const dict = getBarberDict(locale);

  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
  if (!hasBarberPermission(permUser, "whatsapp.view")) {
    return <Notice text={t("barber.bot.errors.noPermission")} />;
  }

  const plan = await getBarberPlan(ctx.barbershop.plan);
  if (!barberPlanHasFeature(plan, "whatsappBot")) {
    return <Notice text={t("barber.bot.errors.planLocked")} />;
  }

  // El enlace a «Saldo IA» con el saldo, SOLO para quien puede abrir esa
  // pantalla (Dueño con billing.manage; el plan con bot ya se comprobó
  // arriba). Los demás ven la tarjeta de gasto como hoy.
  const veSaldoIa = ctx.role === "OWNER" && hasBarberPermission(permUser, "billing.manage");

  const [state, connection, saldoIa] = await Promise.all([
    getBarberBotPanelState(ctx.barbershopId, ctx.barbershop.timezone),
    getBarberWaConnection(ctx.barbershopId),
    veSaldoIa ? saldoIaDelBot(ctx.barbershopId) : Promise.resolve(null),
  ]);

  return (
    <BarberBotScreen
      dict={dict}
      locale={locale}
      timezone={ctx.barbershop.timezone}
      initial={state}
      connected={isBarberWaLinked(connection.state)}
      canEdit={hasBarberPermission(permUser, "settings.edit")}
      canAttend={hasBarberPermission(permUser, "whatsapp.send")}
      saldoIa={saldoIa}
    />
  );
}

/**
 * El saldo del monedero (de la RAÍZ: las sedes gastan del mismo), resuelto
 * desde la sede de la sesión. Como /barber/saldo-ia, abrirlo crea el monedero
 * (y da el regalo si toca). Sin sql/barber_saldo_ia.sql, o si la base falla,
 * no hay enlace: la tarjeta queda como hoy.
 */
async function saldoIaDelBot(sedeId: string): Promise<{ cents: number } | null> {
  try {
    if (!(await saldoIaListo())) return null;
    const raiz = await resolverRaizIa(sedeId);
    if (!raiz) return null;
    const w = await asegurarMonederoIa(raiz);
    return w ? { cents: w.balanceCents } : null;
  } catch (err) {
    console.error("[barber/bot] no se pudo leer el Saldo IA para la pantalla:", (err as Error)?.message ?? err);
    return null;
  }
}

function Notice({ text }: { text: string }) {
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
      {text}
    </div>
  );
}
