import { redirect } from "next/navigation";
import { getAccessibleBranchIds, getBarberContext } from "@/lib/barber-auth";
import { requireBarberPaidAccess } from "@/lib/barber/paid-access";
import { hasBarberPermission } from "@/lib/barber/permissions";
import { getBarberPlan } from "@/lib/barber/plans";
import { getPublicBarbers, getPublicServices } from "@/lib/barber/booking";
import { listWaitlist, readWaitlistSetting, waitlistScope } from "@/lib/barber/lista-espera";
import { barberiaTieneWhatsApp } from "@/lib/barber/wa-conectado";
import { getBarberT } from "@/i18n/dictionaries/barber";
import { EsperaClient } from "./espera-client";

/* ═══════════════════════════════════════════════════════════════════════
   /barber/solicitudes/espera — la LISTA DE ESPERA (ws6-t4, 17-nov-2026).

   Vive junto a Solicitudes (es lo mismo del mostrador: gente que quiere
   lugar) y no agrega entrada al menú. Puertas, en orden: sesión, feature
   del plan (publicBooking) y permiso waitlist.manage. Encender o apagar la
   lista pide settings.edit (Dueño / Encargado).

   Sedes de getAccessibleBranchIds; el alta y el interruptor son de la sede
   operada. El rol Barbero (si se lo dieron a mano) solo ve las suyas.
   ═══════════════════════════════════════════════════════════════════════ */

export const dynamic = "force-dynamic";

export default async function EsperaPage() {
  const ctx = await getBarberContext();
  if (!ctx) redirect("/barber/entrar");
  await requireBarberPaidAccess(ctx);

  const t = getBarberT(ctx.barbershop.locale);
  const plan = await getBarberPlan(ctx.barbershop.plan);
  if (plan.features.publicBooking !== true) return <Aviso texto={t("barber.reserva.cerrado.body")} />;

  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
  const scope = waitlistScope({
    role: ctx.role,
    canManage: hasBarberPermission(permUser, "waitlist.manage"),
    ownBarberId: ctx.barber?.id ?? null,
  });
  if (!scope) return <Aviso texto={t("barber.espera.panel.sinPermiso")} />;

  const barbershopIds = await getAccessibleBranchIds(ctx);
  const [list, setting, services, barbers, whatsappConnected] = await Promise.all([
    listWaitlist({ barbershopIds, scope, timezone: ctx.barbershop.timezone }),
    readWaitlistSetting(ctx.barbershopId),
    getPublicServices(ctx.barbershopId),
    getPublicBarbers(ctx.barbershopId),
    barberiaTieneWhatsApp(ctx.barbershopId),
  ]);

  return (
    <EsperaClient
      locale={ctx.barbershop.locale}
      timezone={ctx.barbershop.timezone}
      ready={list.ready}
      setting={setting}
      canToggle={hasBarberPermission(permUser, "settings.edit")}
      whatsappConnected={whatsappConnected}
      active={list.active}
      recent={list.recent}
      services={services.map((s) => ({ id: s.id, name: s.name, durationMin: s.durationMin }))}
      barbers={(scope === "all" ? barbers : barbers.filter((b) => b.id === scope.barberId)).map((b) => ({
        id: b.id,
        name: b.nickname || b.name,
      }))}
      onlyOwnBarber={scope !== "all"}
    />
  );
}

function Aviso({ texto }: { texto: string }) {
  return (
    <div style={{ minHeight: "50vh", display: "grid", placeItems: "center", padding: 24 }}>
      <p
        style={{
          maxWidth: 420,
          textAlign: "center",
          fontSize: 14,
          color: "var(--text-2)",
          background: "var(--bg-elev)",
          border: "1px solid var(--border-soft)",
          borderRadius: 14,
          padding: 24,
          margin: 0,
        }}
      >
        {texto}
      </p>
    </div>
  );
}
