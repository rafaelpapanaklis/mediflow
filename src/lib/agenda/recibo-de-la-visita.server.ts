// «Ver recibo» de una cita terminada (ws1-t11, arreglo 6) — lo que lee la base. La regla está en
// `recibo-de-la-visita.ts` (pura).
//
// `clinicId` de la sesión de quien llama; sin él (o sin paciente) se corta ANTES de consultar: `clinicId: undefined`
// no filtra nada en Prisma. Solo lectura.

import { prisma } from "@/lib/prisma";
import { loQueAunNoSeDebe } from "@/lib/dinero/lo-que-se-debe.server";
import { inicioDelDiaEnZona } from "@/lib/inventory/fecha-calendario";
import { diaISOEnZona } from "@/lib/agenda/ocupacion-del-periodo";
import { tablaDeFilasExiste } from "@/lib/treatments/items-db";
import { armarRecibo, diaSiguiente, type ReciboDeLaVisita } from "./recibo-de-la-visita";

const ZONA_POR_DEFECTO = "America/Mexico_City";

/** Lo mismo que GET /api/invoices/by-appointment: lo que `InvoiceDetailModal` necesita para abrir una nota. */
const INCLUDE_NOTA = {
  payments: { orderBy: { paidAt: "asc" as const } },
  patient: { select: { rfcPaciente: true, razonSocialPac: true, regimenFiscalPac: true, cpPaciente: true } },
  appointment: { select: { startsAt: true, status: true } },
};

export interface ReciboConNotas extends ReciboDeLaVisita {
  /** Las notas de la visita completas (con pagos), para abrirlas con `InvoiceDetailModal` sin otra vuelta. */
  facturas: unknown[];
}

export async function reciboDeLaVisita(
  clinicId: string,
  cita: { id: string; patientId: string | null; startsAt: Date },
  zona: string | null | undefined,
): Promise<ReciboConNotas> {
  if (!clinicId) throw new Error("recibo: clinicId ausente — se corta antes de consultar");
  // Una zona que el entorno no conoce no tumba el recibo: México.
  let z = zona || ZONA_POR_DEFECTO;
  try { new Intl.DateTimeFormat("en-US", { timeZone: z }); } catch { z = ZONA_POR_DEFECTO; }
  const dia = diaISOEnZona(cita.startsAt, z);
  const inicio = inicioDelDiaEnZona(dia, z);
  const fin = inicioDelDiaEnZona(diaSiguiente(dia), z);
  if (!inicio || !fin) throw new Error(`recibo: no se pudo calcular el día ${dia} en ${z}`);

  // Las notas de plan con procedimientos marcados hechos EN ESTA cita: lo que se debe de ellas es de esta visita
  // aunque hoy no se haya abonado nada. Si no se puede leer, lanza (la ruta da 500 y el panel deja «Cobrar»).
  const delPlanEnLaCita = (await tablaDeFilasExiste())
    ? (await prisma.$queryRaw<Array<{ invoiceId: string }>>`
        SELECT DISTINCT "invoiceId" FROM "treatment_plan_items"
         WHERE "clinicId" = ${clinicId} AND "citaId" = ${cita.id} AND "estado" = 'hecho' AND "invoiceId" IS NOT NULL`
      ).map((r) => r.invoiceId)
    : [];

  const notas = await prisma.invoice.findMany({
    where: {
      clinicId,
      status: { not: "CANCELLED" },
      OR: [
        { appointmentId: cita.id },
        ...(delPlanEnLaCita.length ? [{ id: { in: delPlanEnLaCita } }] : []),
        ...(cita.patientId
          ? [
              { patientId: cita.patientId, createdAt: { gte: inicio, lt: fin } },
              { patientId: cita.patientId, payments: { some: { paidAt: { gte: inicio, lt: fin } } } },
            ]
          : []),
      ],
    },
    include: INCLUDE_NOTA,
    orderBy: { createdAt: "asc" },
    take: 50,
  });

  const paraArmar = notas.map((n) => ({
    ...n,
    status: String(n.status),
    citaDeLaNota: n.appointmentId && n.appointmentId !== cita.id ? n.appointment : null,
  }));
  // Lo que aún no se debe de las notas por cobrar (la nota del plan: lo que todavía no se hace). Igual que «Debe hoy».
  const porCobrar = paraArmar.filter((n) => n.status !== "DRAFT" && (Number(n.balance) || 0) > 0).map((n) => n.id);
  const aunNo = porCobrar.length ? (await loQueAunNoSeDebe(clinicId, { ids: porCobrar, timezone: z })).porFactura : {};

  const recibo = armarRecibo({ notas: paraArmar, citaId: cita.id, dia, inicio, fin, aunNoSeDebe: aunNo, delPlanEnLaCita: new Set(delPlanEnLaCita) });
  const ids = new Set(recibo.notas.map((n) => n.id));
  const facturas = notas.filter((n) => ids.has(n.id)).map(({ appointment: _a, ...n }) => n);
  return { ...recibo, facturas };
}
