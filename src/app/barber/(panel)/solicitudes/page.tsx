import { redirect } from "next/navigation";
import { getAccessibleBranchIds, getBarberContext } from "@/lib/barber-auth";
import { requireBarberPaidAccess } from "@/lib/barber/paid-access";
import { hasBarberPermission } from "@/lib/barber/permissions";
import { getBarberPlan } from "@/lib/barber/plans";
import { listBookingRequests, resolveBookingPolicy } from "@/lib/barber/booking";
import { listRescheduleRequests } from "@/lib/barber/reagendar";
import { getBarberT } from "@/i18n/dictionaries/barber";
import { SolicitudesClient } from "./solicitudes-client";

/* ═══════════════════════════════════════════════════════════════════════
   /barber/solicitudes — la bandeja de la reserva pública.

   Tres puertas, en este orden: sesión de barbería, feature del plan
   (publicBooking) y permiso del rol (requests.manage). El sidebar ya oculta
   el item cuando falta alguna, pero entrar por la URL directa tiene que
   toparse con lo mismo.

   Multisucursal: las sedes salen de getAccessibleBranchIds(ctx) — punto
   único del vertical. Nunca de la query.
   ═══════════════════════════════════════════════════════════════════════ */

export const dynamic = "force-dynamic";

export default async function SolicitudesPage() {
  const ctx = await getBarberContext();
  if (!ctx) redirect("/barber/entrar");
  await requireBarberPaidAccess(ctx);

  const t = getBarberT(ctx.barbershop.locale);
  const plan = await getBarberPlan(ctx.barbershop.plan);

  if (plan.features.publicBooking !== true) {
    return <Aviso texto={t("barber.reserva.cerrado.body")} />;
  }
  if (!hasBarberPermission(
    { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride },
    "requests.manage",
  )) {
    return <Aviso texto={t("barber.reserva.solicitudes.sinPermiso")} />;
  }

  const barbershopIds = await getAccessibleBranchIds(ctx);
  const [pendientes, resueltas, policy, cambios] = await Promise.all([
    listBookingRequests({ barbershopIds, scope: "pendientes" }),
    listBookingRequests({ barbershopIds, scope: "resueltas", limit: 40 }),
    resolveBookingPolicy(ctx.barbershopId),
    // Cambios de horario desde «Mi cuenta» (ws6-t4). Sin su SQL, vacío.
    listRescheduleRequests({ barbershopIds }).catch(() => ({ ready: false, pending: [], recent: [] })),
  ]);

  return (
    <SolicitudesClient
      locale={ctx.barbershop.locale}
      timezone={ctx.barbershop.timezone}
      policy={policy}
      bookingPath={`/b/${ctx.barbershop.slug}/reservar`}
      showBranch={barbershopIds.length > 1}
      pendientes={pendientes}
      resueltas={resueltas}
      cambiosPendientes={cambios.pending}
      cambiosRecientes={cambios.recent}
      // Lista de espera (ws6-t4): vive aquí al lado, sin entrada propia en el menú.
      showWaitlist={hasBarberPermission(
        { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride },
        "waitlist.manage",
      )}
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
