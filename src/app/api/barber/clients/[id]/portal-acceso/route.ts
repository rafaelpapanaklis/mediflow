import { NextResponse } from "next/server";
import { persistentRateLimitKey } from "@/lib/failban";
import { findBarberClient } from "@/lib/barber/clients";
import { portalAbierto } from "@/lib/barber/client-portal";
import {
  issuePortalLink,
  portalPasswordReady,
  readPortalPasswordById,
} from "@/lib/barber/portal-password";
import {
  PORTAL_STAFF_ISSUE_RL,
  portalLinkState,
  portalLinkUrl,
} from "@/lib/barber/portal-password-core";
import {
  barberPublicOrigin,
  barberPuedeMandarLigaPortal,
  ligaPortalSinEntregar,
  sendBarberPortalLink,
} from "@/lib/barber/whatsapp";
import { origenPublicoDe } from "@/lib/url-publica";
import { respuestaSiVerComo } from "@/lib/barber/ver-como";
import { gateBarberClients, serverError } from "../../_helpers";

export const dynamic = "force-dynamic";

/**
 * /api/barber/clients/[id]/portal-acceso — «Crear cuenta en Mi cuenta» y
 * «Restablecer contraseña» desde la ficha (ws6-t2).
 *
 * Los mismos candados que editar la ficha: sesión de la barbería, plan con
 * clientes y permiso `clients.edit` (gateBarberClients), más el recorte del
 * rol Barbero (findBarberClient: un cliente ajeno «no existe»). El
 * barbershopId sale SOLO de la sesión.
 *
 * GET  → ¿se puede (SQL pegado y portal abierto)? ¿ya tiene contraseña, una
 *        liga pendiente o una vencida? ¿Meta la aceptó y luego no la entregó?
 *        Con `?revisar=1` (al abrir el diálogo) además: ¿se sabe ya que el
 *        WhatsApp no va a salir? (En «ver como barbería» se lee, pero el POST
 *        se bloquea.)
 * POST → emite una LIGA de un solo uso (7 días, solo en esta barbería) para
 *        que el cliente ponga su contraseña y la manda por WhatsApp (1-dic:
 *        Meta no deja mandar una clave). Guarda SOLO el hash de su secreto, lo
 *        que saca a sus sesiones abiertas y apaga la contraseña de antes. Si
 *        no salió, devuelve la liga UNA vez, para que la barbería la copie y
 *        se la mande. El token no se guarda en claro en ningún lado: ni base,
 *        ni log, ni barber_messages (aunque se la mande a mano: liga-tapada.ts).
 *        `{ modo: "copiar" }` → la emite y la devuelve sin WhatsApp (no le
 *        llegó, o se sabe que no va a salir). Sin `modo`, si ya se sabe que no
 *        va a salir contesta 409 NO_SALE SIN tocar nada: su contraseña de ahora
 *        sigue sirviendo hasta que la barbería decida.
 */

const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;

export async function GET(req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const gate = await gateBarberClients("clients.edit");
  if ("response" in gate) return gate.response;
  try {
    const client = await findBarberClient(gate.ctx, params.id);
    if (!client) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    const ready = portalAbierto() && (await portalPasswordReady());
    if (!ready) {
      return NextResponse.json({ disponible: false, tieneContrasena: false, debeCambiarla: false, ligaPendiente: false, ligaVencida: false, sinEntregar: null, bloqueado: !!client.blockedAt });
    }
    const row = await readPortalPasswordById(gate.ctx.barbershopId, client.id);
    // Una liga sin abrir no es una contraseña, y una vencida ya no sirve.
    const liga = portalLinkState(row);
    const tieneContrasena = !!row?.hash && liga === "none";
    const sinEntregar =
      row && liga === "pending"
        ? await ligaPortalSinEntregar({ barbershopId: gate.ctx.barbershopId, phone: row.phone, sinceMs: row.setAtMs })
        : null;
    const revisar = new URL(req.url).searchParams.get("revisar") === "1";
    const salida =
      revisar && row
        ? await barberPuedeMandarLigaPortal({ barbershopId: gate.ctx.barbershopId, phone: row.phone, live: true })
        : null;
    return NextResponse.json({
      disponible: true,
      tieneContrasena,
      debeCambiarla: tieneContrasena && !!row?.mustChange,
      ligaPendiente: liga === "pending",
      ligaVencida: liga === "expired",
      sinEntregar,
      bloqueado: !!client.blockedAt,
      ...(salida ? { noSale: salida.ok ? null : salida.motivo } : {}),
    });
  } catch (e) {
    return serverError("portal-acceso", e);
  }
}

export async function POST(req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const gate = await gateBarberClients("clients.edit");
  if ("response" in gate) return gate.response;
  const { ctx } = gate;
  // «Ver como barbería» (soporte de DaleControl) no le da ni le ve la
  // contraseña a un cliente: eso lo hace la barbería, y el rastro (setBy)
  // quedaría a nombre del dueño.
  const bloqueo = respuestaSiVerComo(ctx);
  if (bloqueo) return bloqueo;
  try {
    const client = await findBarberClient(ctx, params.id);
    if (!client) return NextResponse.json({ error: "No encontrado" }, { status: 404, headers: NO_STORE });
    if (!portalAbierto()) {
      return NextResponse.json(
        { error: "«Mi cuenta» está cerrada por ahora.", code: "PORTAL_CLOSED" },
        { status: 503, headers: NO_STORE },
      );
    }
    if (!(await portalPasswordReady({ fresh: true }))) {
      return NextResponse.json(
        { error: "Falta activar las contraseñas de «Mi cuenta».", code: "NOT_READY" },
        { status: 409, headers: NO_STORE },
      );
    }
    if (client.blockedAt) {
      return NextResponse.json(
        { error: "El cliente está bloqueado: desbloquéalo antes de darle acceso.", code: "BLOCKED" },
        { status: 409, headers: NO_STORE },
      );
    }

    const body = (await req.json().catch(() => null)) as { modo?: unknown } | null;
    const aMano = body?.modo === "copiar";
    if (!aMano) {
      // ANTES de apagar nada: si ya se sabe que no va a salir, se pregunta.
      const salida = await barberPuedeMandarLigaPortal({
        barbershopId: ctx.barbershopId,
        phone: client.phone,
        live: true,
      });
      if (!salida.ok) {
        return NextResponse.json(
          { error: "La liga no va a salir por WhatsApp.", code: "NO_SALE", motivo: salida.motivo },
          { status: 409, headers: NO_STORE },
        );
      }
    }

    // Cada vez es un WhatsApp que paga la barbería (o una liga nueva).
    const allowed = await persistentRateLimitKey(
      `barber-portal-acceso:${ctx.barbershopId}:${client.id}`,
      PORTAL_STAFF_ISSUE_RL.limit,
      PORTAL_STAFF_ISSUE_RL.windowSec,
    );
    if (!allowed) {
      return NextResponse.json(
        { error: "Ya se le mandó varias veces. Espera un rato antes de volver a intentarlo.", code: "RATE" },
        { status: 429, headers: NO_STORE },
      );
    }

    const issued = await issuePortalLink({
      barbershopId: ctx.barbershopId,
      clientId: client.id,
      byUserId: ctx.barberUserId,
    });
    if (!issued.ok || !issued.token || !issued.phone) {
      if (issued.reason === "phone_changed") {
        return NextResponse.json(
          { error: "Cambió el teléfono del cliente mientras se preparaba la liga. Revísalo y vuelve a intentarlo.", code: "PHONE_CHANGED" },
          { status: 409, headers: NO_STORE },
        );
      }
      return issued.reason === "blocked"
        ? NextResponse.json({ error: "El cliente está bloqueado.", code: "BLOCKED" }, { status: 409, headers: NO_STORE })
        : NextResponse.json({ error: "No encontrado" }, { status: 404, headers: NO_STORE });
    }

    const origin = barberPublicOrigin() ?? origenPublicoDe(req, req.url);
    const url = portalLinkUrl(origin, ctx.barbershop.slug, issued.token);
    const accion = issued.hadPassword ? "restablecida" : "creada";

    const sent = aMano
      ? null
      : await sendBarberPortalLink({
          barbershopId: ctx.barbershopId,
          phone: issued.phone,
          clientName: issued.name ?? client.name,
          shopName: ctx.barbershop.name,
          url,
          token: issued.token,
        });

    // Rastro de la acción (barber no tiene bitácora): quién, a quién, qué y
    // si salió. NUNCA la liga.
    console.info(
      `[barber/portal-acceso] liga de cuenta ${accion} · barbería ${ctx.barbershopId} · cliente ${client.id} · por ${ctx.barberUserId} · whatsapp ${!sent ? "no (para copiar)" : sent.ok ? "enviado" : `no (${sent.motivo})`}`,
    );

    if (sent?.ok) {
      return NextResponse.json({ ok: true, accion, enviado: true }, { headers: NO_STORE });
    }
    return NextResponse.json(
      {
        ok: true,
        accion,
        enviado: false,
        motivo: sent?.motivo ?? null,
        // UNA vez: no se vuelve a poder ver. La ficha la enseña con «Copiar».
        liga: url,
      },
      { headers: NO_STORE },
    );
  } catch (e) {
    return serverError("portal-acceso", e);
  }
}
