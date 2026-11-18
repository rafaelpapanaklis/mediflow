import "server-only";
// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — SALDO IA: el cron (ws6-t8). Lo llama
// /api/barber/saldo-ia/cron (CRON_SECRET), como el cron ai-wallet del dental:
//
//   1. auto-recargas que se quedaron a medias (Stripe no contestó);
//   2. auto-recarga de los monederos que quedaron bajo su umbral;
//   3. AVISO DE SALDO BAJO por correo a los Dueños de la raíz — una vez por
//      cada vez que el saldo cruza el umbral (se rearma al volver a subir), y
//      solo a quien de verdad usa la IA (algún consumo en 30 días): una
//      barbería que nunca encendió el bot no recibe correos por sus $5;
//   4. barre las reservas vencidas.
//
// El reclamo del aviso es un UPDATE condicionado ("lowBalanceNotifiedAt" IS
// NULL): dos corridas a la vez no mandan dos correos.
// ═══════════════════════════════════════════════════════════════════════
import { sendEmail } from "@/lib/email";
import { baseSaldoIa, saldoIaListo } from "@/lib/barber/saldo-ia";
import { dispararAutoRecargaSiToca, reconciliarAutoRecargas } from "@/lib/barber/saldo-ia-recarga";
import { AUTO_RECARGA_FALLOS_MAX } from "@/lib/barber/saldo-ia-core";

const POR_CORRIDA = 200;

function pesos(cents: number): string {
  return (cents / 100).toLocaleString("es-MX", { style: "currency", currency: "MXN" });
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

/** El correo del aviso. Puro: lo prueban las pruebas. */
export function correoSaldoBajo(a: { barberia: string; saldoCents: number; tarjetaFallo: boolean; url: string }): {
  subject: string;
  html: string;
  text: string;
} {
  const saldo = pesos(a.saldoCents);
  const subject = a.tarjetaFallo
    ? `No pudimos recargar el Saldo IA de ${a.barberia}`
    : `El Saldo IA de ${a.barberia} está bajo (${saldo})`;
  const cuerpo = a.tarjetaFallo
    ? `No pudimos cobrar la recarga automática con tu tarjeta guardada. Tu saldo es de ${saldo}.`
    : `Tu Saldo IA es de ${saldo}.`;
  const sigue =
    "Cuando se acabe, tu bot de WhatsApp sigue agendando y contestando las preguntas frecuentes, pero lo demás lo pasa a una persona del equipo.";
  const text = `${cuerpo}\n\n${sigue}\n\nRecarga en tu panel, en «Saldo IA»: ${a.url}`;
  const html = `<p>${esc(cuerpo)}</p><p>${esc(sigue)}</p><p><a href="${esc(a.url)}">Recargar mi Saldo IA</a></p>`;
  return { subject, html, text };
}

export interface ResultadoCronSaldoIa {
  listo: boolean;
  reconciliadas: { revisadas: number; abonadas: number; fallidas: number };
  autoRecargas: { intentadas: number; abonadas: number; fallidas: number };
  avisos: { enviados: number; sinCorreo: number; rearmados: number };
  reservasBorradas: number;
}

export async function correrCronSaldoIa(baseUrl: string): Promise<ResultadoCronSaldoIa> {
  const out: ResultadoCronSaldoIa = {
    listo: false,
    reconciliadas: { revisadas: 0, abonadas: 0, fallidas: 0 },
    autoRecargas: { intentadas: 0, abonadas: 0, fallidas: 0 },
    avisos: { enviados: 0, sinCorreo: 0, rearmados: 0 },
    reservasBorradas: 0,
  };
  if (!(await saldoIaListo())) return out;
  out.listo = true;
  const db = baseSaldoIa();

  // 1. Las que se quedaron a medias.
  out.reconciliadas = await reconciliarAutoRecargas();

  // 2. Auto-recarga de quien quedó bajo el umbral.
  const bajos = await db.$queryRaw<Array<{ barbershopId: string }>>`
    SELECT "barbershopId" FROM "barber_ia_wallets"
     WHERE "status" = 'ACTIVE' AND "autoRecharge" = true AND "stripePaymentMethodId" IS NOT NULL
       AND "balanceCents" < "autoRechargeThresholdCents" AND "autoRechargeFailures" < ${AUTO_RECARGA_FALLOS_MAX}
     LIMIT ${POR_CORRIDA}`;
  for (const b of bajos) {
    out.autoRecargas.intentadas++;
    const r = await dispararAutoRecargaSiToca(b.barbershopId);
    if (r === "abonada") out.autoRecargas.abonadas++;
    if (r === "fallida") out.autoRecargas.fallidas++;
  }

  // 3a. Rearmar el aviso de quien ya volvió a subir.
  out.avisos.rearmados = Number(
    await db.$executeRaw`
      UPDATE "barber_ia_wallets" SET "lowBalanceNotifiedAt" = NULL, "updatedAt" = now()
       WHERE "lowBalanceNotifiedAt" IS NOT NULL AND "balanceCents" >= "lowBalanceCents"`,
  );

  // 3b. Avisar a quien está bajo, una vez, si usa la IA.
  const avisar = await db.$queryRaw<Array<{ barbershopId: string; balanceCents: number; tarjetaFallo: boolean }>>`
    SELECT w."barbershopId", w."balanceCents",
           (w."autoRecharge" AND w."autoRechargeFailures" > 0) AS "tarjetaFallo"
      FROM "barber_ia_wallets" w
     WHERE w."lowBalanceCents" > 0 AND w."balanceCents" < w."lowBalanceCents"
       AND w."lowBalanceNotifiedAt" IS NULL AND w."status" = 'ACTIVE'
       AND EXISTS (SELECT 1 FROM "barber_ia_wallet_tx" t
                    WHERE t."barbershopId" = w."barbershopId" AND t."type" = 'CHARGE'
                      AND t."createdAt" > now() - interval '30 days')
     LIMIT ${POR_CORRIDA}`;
  for (const a of avisar) {
    const reclamado = await db.$queryRaw<Array<{ barbershopId: string }>>`
      UPDATE "barber_ia_wallets" SET "lowBalanceNotifiedAt" = now(), "updatedAt" = now()
       WHERE "barbershopId" = ${a.barbershopId} AND "lowBalanceNotifiedAt" IS NULL
      RETURNING "barbershopId"`;
    if (reclamado.length === 0) continue;
    try {
      const shops = await db.$queryRaw<Array<{ name: string; email: string | null }>>`
        SELECT "name", "email" FROM "barber_shops" WHERE "id" = ${a.barbershopId}`;
      const duenos = await db.$queryRaw<Array<{ email: string }>>`
        SELECT "email" FROM "barber_users"
         WHERE "barbershopId" = ${a.barbershopId} AND "role"::text = 'OWNER' AND "isActive" = true
         ORDER BY "email" LIMIT 5`;
      const shop = shops[0] ?? null;
      const to = [...new Set([...duenos.map((d) => d.email), ...(duenos.length ? [] : [shop?.email ?? ""])].filter(Boolean))];
      if (to.length === 0) {
        out.avisos.sinCorreo++;
        continue;
      }
      const mail = correoSaldoBajo({
        barberia: shop?.name ?? "tu barbería",
        saldoCents: Number(a.balanceCents) || 0,
        tarjetaFallo: a.tarjetaFallo === true,
        url: `${baseUrl}/barber/saldo-ia`,
      });
      for (const addr of to) {
        try {
          await sendEmail({ to: addr, subject: mail.subject, html: mail.html, text: mail.text });
        } catch (e) {
          console.warn("[barber/saldo-ia] correo de saldo bajo falló:", (e as Error)?.message);
        }
      }
      out.avisos.enviados++;
    } catch (e) {
      console.error("[barber/saldo-ia] aviso de saldo bajo:", (e as Error)?.message, { barbershopId: a.barbershopId });
    }
  }

  // 4. Reservas vencidas.
  out.reservasBorradas = Number(await db.$executeRaw`DELETE FROM "barber_ia_holds" WHERE "expiresAt" < now() - interval '1 hour'`);
  return out;
}
