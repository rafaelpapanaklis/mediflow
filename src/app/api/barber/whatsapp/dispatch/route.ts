// ═══════════════════════════════════════════════════════════════════════
// GET  /api/barber/whatsapp/dispatch → LO LLAMA EL CRON (todas las barberías)
// POST /api/barber/whatsapp/dispatch → botón "enviar pendientes" del panel
//                                      (SOLO la barbería de la sesión)
//
// Una pasada hace dos cosas:
//   1. PROGRAMA los recordatorios que falten (una fila OUTBOUND/PENDING por
//      visita), leyendo la cita en ese momento;
//   2. DRENA la cola: manda lo PENDING y lo pasa a SENT o a FAILED con el
//      motivo REAL de Meta.
//
// El cron SÍ está dado de alta: vercel.json llama este GET cada 5 min
// ("*/5 * * * *"). El botón del panel hace exactamente lo mismo, pero
// solo para la barbería de la sesión.
//
// EL GET AGUANTA SER LLAMADO CADA POCOS MINUTOS, incluso encimado consigo
// mismo (una pasada lenta + la siguiente): programar es idempotente
// (candado por barbería), cada fila de la cola se reclama antes de mandarse
// (dos pasadas nunca mandan la misma) y la pasada se corta sola a los 240 s
// —`partial: true`— muy por debajo de los 300 s de maxDuration. Probado
// contra Postgres en __tests__/whatsapp-integration.test.ts.
//
// 0. ANTES de todo, el GET corta las suscripciones VENCIDAS (decisión #10 de
//    Rafael: sin días de gracia). Una barbería cuyo último periodo pagado
//    terminó antes de hoy (día de México) pasa a past_due con sus sucursales,
//    y así la reserva, la fila, el bot y los recordatorios de ESTA misma
//    pasada ya la ven cerrada. Se aprovecha este cron porque ya corre cada
//    5 min: vercel.json no se toca. Si el corte falla, el despacho sigue.
// 0b. Luego, las SOLICITUDES sin contestar (ws6-t6, 28-nov, decisión de
//    Rafael): aviso al dueño a los 15 min y 2 h antes, y a las que vencieron
//    sin respuesta, el «elige otra hora» al cliente (solicitudes-avisos.ts).
//    Va antes de drenar la cola: ese mensaje sale en esta misma pasada.
//    Con tope propio (REQUEST_NOTICES_BUDGET_MS, 45 s; revisión r1, m7), y
//    lo que se lleve se le descuenta al despacho: entre los dos no pasan de
//    los 240 s de siempre, lejos de maxDuration.
//
// Fallos (ws6-t5 · m1): el corte de vencidas que truena, una barbería que no
// se despacha o el despacho entero que falla ya no se quedan solo en el log:
// van en la respuesta (fallosCorte, tiendasConError) y salen en UN correo a
// DaleControl: cada tipo de fallo una vez por hora y cada barbería una vez al
// día (cron-avisos.ts).
// ═══════════════════════════════════════════════════════════════════════
import { NextResponse } from "next/server";
import { DISPATCH_BUDGET_MS, runBarberWaDispatch } from "@/lib/barber/whatsapp";
import { vencerSuscripcionesBarber } from "@/lib/barber/cobros";
import { avisarFalloCron, avisoDeDispatch, mensajeDeError } from "@/lib/barber/cron-avisos";
import { runRequestNotices } from "@/lib/barber/solicitudes-avisos";
import { asString, cronAuthorized, jsonError, openWaGate, readJson } from "../_server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;


export async function GET(req: Request) {
  const denied = cronAuthorized(req);
  if (denied) return denied;

  const started = Date.now();
  let suspendidas = 0;
  let corteFallo: string | null = null;
  try {
    suspendidas = (await vencerSuscripcionesBarber()).suspendidas.length;
  } catch (err) {
    console.error("[GET barber/whatsapp/dispatch] corte de vencidas", err);
    corteFallo = mensajeDeError(err);
  }

  // Nunca lanza; sin sql/barber_solicitudes_avisos.sql no hace nada.
  const solicitudes = await runRequestNotices();

  try {
    // El despacho conserva sus 240 s menos lo que ya se fue (mínimo 60 s).
    const budgetMs = Math.max(60_000, DISPATCH_BUDGET_MS - (Date.now() - started));
    const result = await runBarberWaDispatch(undefined, { budgetMs });
    await avisarFalloCron(avisoDeDispatch({ corteFallo, tiendasConError: result.tiendasConError, despachoFallo: null }));
    return NextResponse.json({
      ok: corteFallo === null && result.tiendasConError.length === 0,
      suspendidas,
      fallosCorte: corteFallo ? 1 : 0,
      solicitudes: {
        ran: solicitudes.ran,
        reason: solicitudes.reason ?? null,
        avisos: solicitudes.outcomes.length,
        partial: solicitudes.partial === true,
      },
      ...result,
    });
  } catch (err) {
    console.error("[GET barber/whatsapp/dispatch]", err);
    await avisarFalloCron(avisoDeDispatch({ corteFallo, tiendasConError: [], despachoFallo: mensajeDeError(err) }));
    return jsonError("El despacho falló.", 500);
  }
}

export async function POST(req: Request) {
  const body = await readJson(req);
  const gate = await openWaGate({
    permission: "whatsapp.send",
    branchId: asString(body?.branchId),
  });
  if (gate.response) return gate.response;

  try {
    // `only` acota a la sede de la sesión: el botón del panel jamás despacha
    // los mensajes de otra barbería.
    const result = await runBarberWaDispatch(gate.gate.shopId);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[POST barber/whatsapp/dispatch]", err);
    return jsonError("No se pudieron enviar los pendientes.", 500);
  }
}
