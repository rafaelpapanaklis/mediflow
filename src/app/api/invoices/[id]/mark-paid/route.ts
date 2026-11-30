import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-context";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { logMutation } from "@/lib/audit";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { revalidateAfter } from "@/lib/cache/revalidate";
import { round2 } from "@/lib/invoice-totals";
import { CASH_METHOD } from "@/lib/caja";
import { esMetodoPago, METODOS_PAGO } from "@/lib/quotes/condiciones-pago";
import { METODO_MERCADO_PAGO } from "@/lib/factura-mp/core";
import { cerrarLinksDeFactura } from "@/lib/factura-mp/servicio.server";
import { cerrarAnticiposDePanel } from "@/lib/anticipos/panel.server";
import { METODO_ANTICIPO } from "@/lib/patient-credit-core";
import { montoParaTexto } from "@/lib/movimientos-paciente/textos";
import { DEFAULT_INVOICE_TZ } from "@/lib/invoices/due-date";
import { guardarDoctorDePagos, resolverDoctorDelCobro } from "@/lib/dinero/doctor-que-cobro-db";
import { textoDoctorEnMovimiento } from "@/lib/dinero/doctor-que-cobro";

// Contexto vía el helper CENTRAL: misma resolución cookie→clínica que la
// copia local que había aquí, pero aplicando el gate de plan vencido
// (isPlanExpired) que las copias locales se saltaban.
async function getCtx() {
  const ctx = await getAuthContext();
  if (!ctx) return null;
  return {
    clinicId: ctx.clinicId, userId: ctx.userId, role: ctx.role, permissionsOverride: ctx.permissionsOverride,
    timezone: (ctx.clinic?.timezone as string | null | undefined) || DEFAULT_INVOICE_TZ,
  };
}

/**
 * Aviso cuando este atajo cobra EFECTIVO sin un turno de caja abierto. Gemelo
 * del de POST /api/invoices/[id] — mismo criterio y mismo texto: no se bloquea
 * el cobro (dejaría sin cobrar a una clínica que no usa Caja), se marca el
 * Payment para que el dinero sea rastreable cuando ningún corte lo recoja.
 * Aquí el pago es siempre `now`, así que no hay fecha que comparar.
 */
async function cashOutsideRegisterWarning(clinicId: string, method: unknown): Promise<string | null> {
  if (method !== CASH_METHOD) return null;
  const open = await prisma.cashRegister.findFirst({
    where:   { clinicId, status: "OPEN" },
    orderBy: { openedAt: "desc" },
    select:  { id: true },
  });
  return open ? null : "Efectivo cobrado sin caja abierta — no entra en ningún corte";
}

// POST /api/invoices/[id]/mark-paid — body { method?: string, doctorCobroId?: string | null }
// Atajo: cobra el saldo restante en una sola operación. Crea Payment y
// marca status=PAID. Default method="cash". El usuario lo usa cuando
// cobra en efectivo y no necesita capturar referencia.
export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Cobrar el saldo en bloque requiere billing.charge.
  const denied = denyIfMissingPermission(ctx, "billing.charge");
  if (denied) return denied;
  const { clinicId } = ctx;

  const { method, doctorCobroId } = await req.json().catch(() => ({ method: undefined, doctorCobroId: undefined }));
  const payMethod = (method ?? "cash") as string;
  // «anticipo» solo lo escribe la aplicación del saldo a favor (patient-credit-aplicar.ts).
  if (payMethod === METODO_ANTICIPO) return NextResponse.json({ error: "El anticipo se aplica solo al emitir la factura; cobra con el método real" }, { status: 400 });
  // Mercado Pago lo registra el webhook, no este atajo (ver POST /api/invoices/[id]).
  // Va ANTES de la lista blanca para que el mensaje diga qué hacer, y no solo
  // que el método no vale: `esMetodoPago` sí lo acepta.
  if (payMethod === METODO_MERCADO_PAGO) {
    return NextResponse.json({ error: "Los pagos de Mercado Pago se registran solos al acreditarse. Comparte el link de pago de la factura." }, { status: 400 });
  }
  // Mismo filtro que el cobro normal (POST /api/invoices/[id]): un "refund" aquí
  // saldaría la factura con un Payment que todo lo demás lee como reembolso.
  if (!esMetodoPago(payMethod)) {
    return NextResponse.json({ error: `Método de pago inválido. Usa uno de: ${METODOS_PAGO.join(", ")}` }, { status: 400 });
  }

  // Visibilidad por paciente (barrido Ola 3): cobrar la factura de un paciente
  // restringido exige poder verlo (el GET de facturas ya filtra la lista).
  // Pre-check FUERA de la tx: dentro solo va el flujo con lock FOR UPDATE.
  const invoicePeek = await prisma.invoice.findFirst({
    where: { id: params.id, clinicId },
    select: { patientId: true, doctorId: true },
  });
  if (!invoicePeek) return NextResponse.json({ error: "Factura no encontrada" }, { status: 404 });
  if (invoicePeek.patientId) {
    const visDenied = await assertPatientVisible(invoicePeek.patientId, {
      userId: ctx.userId,
      role: ctx.role,
      clinicId,
    });
    if (visDenied) return visDenied;
  }

  // ws1-t11 «Doctor que cobró»: sin mandarlo, el de la factura → el de la cita de hoy → nadie; uno que no es
  // de la lista → 400. Sin el SQL pegado, nada.
  const doctorR = await resolverDoctorDelCobro({ clinicId, pedido: doctorCobroId, facturaDoctorId: invoicePeek.doctorId ?? null, patientId: invoicePeek.patientId ?? null, timezone: ctx.timezone });
  if ("error" in doctorR) return NextResponse.json({ error: doctorR.error }, { status: doctorR.status });
  const doctorCobro = doctorR.doctor;

  const now = new Date();
  // Fuera de la transacción: es una lectura y no tiene por qué alargar el lock.
  const cashWarning = await cashOutsideRegisterWarning(clinicId, payMethod);

  // Lectura + escritura con lock de fila (FOR UPDATE): serializa contra el
  // webhook de pago en línea del portal del paciente (online-payment.ts) y
  // contra dobles clicks — sin lost updates de paid/balance.
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${params.id} FOR UPDATE`;
    const invoice = await tx.invoice.findFirst({ where: { id: params.id, clinicId } });
    if (!invoice) return { error: "Factura no encontrada", status: 404 };
    if (invoice.status === "DRAFT")     return { error: "Confirma la factura antes de marcarla pagada", status: 400 };
    if (invoice.status === "CANCELLED") return { error: "La factura está cancelada", status: 400 };
    if (invoice.status === "PAID")      return { error: "La factura ya está pagada", status: 400 };

    // El saldo a cobrar sale del invariante total − paid, NO de la columna
    // `balance`: esa arrastra el ruido de los abonos anteriores y con ella este
    // atajo creaba un Payment de $0.0000000000001 (y lo sumaba al corte).
    const amount = round2(invoice.total - invoice.paid);

    // Sin saldo y sin pagos no hay nada que saldar (factura en $0): se conserva
    // el 400 de siempre.
    if (amount <= 0 && invoice.paid <= 0) return { error: "No hay saldo pendiente", status: 400 };

    // Saldo fantasma: la factura ya está cubierta al centavo pero se quedó en
    // PARTIAL por ese ruido. Se salda SIN crear un Payment: no hay dinero nuevo
    // que registrar, y bloquearla dejaría la factura imposible de cerrar.
    if (amount <= 0) {
      await tx.invoice.updateMany({
        where: { id: params.id, clinicId },
        data:  { paid: round2(invoice.paid), balance: 0, status: "PAID", paidAt: now },
      });
      return { invoice, amount: 0 };
    }

    const pago = await tx.payment.create({
      data: {
        invoiceId: params.id, amount, method: payMethod, paidAt: now,
        ...(cashWarning ? { notes: `⚠️ ${cashWarning}` } : {}),
      },
      select: { id: true },
    });
    // ws1-t11: qué doctor cobró, en la MISMA transacción.
    await guardarDoctorDePagos(tx, { clinicId, paymentIds: [pago?.id], doctor: doctorCobro });
    await tx.invoice.updateMany({
      where: { id: params.id, clinicId },
      data:  { paid: round2(invoice.paid + amount), balance: 0, status: "PAID", paidAt: now, paymentMethod: payMethod },
    });
    return { invoice, amount };
  });
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  const { invoice, amount } = result;

  if (cashWarning && amount > 0) {
    console.error(`[invoices] ${cashWarning}`, { invoiceId: params.id, clinicId, amount });
  }

  await logMutation({
      patientId: invoice.patientId,
      texto: `Marcó como pagada la factura ${invoice.invoiceNumber} (${montoParaTexto(amount)})${amount > 0 ? textoDoctorEnMovimiento(doctorCobro?.nombre) : ""}`,
    req, clinicId, userId: ctx.userId,
    entityType: "invoice", entityId: params.id, action: "update",
    before: { paid: invoice.paid, balance: invoice.balance, status: invoice.status },
    after:  {
      paid: round2(invoice.paid + amount), balance: 0, status: "PAID",
      payment: { amount, method: payMethod, shortcut: "mark-paid", ...(doctorCobro && amount > 0 ? { doctorCobro: doctorCobro.nombre ?? "Sin asignar", doctorCobroId: doctorCobro.doctorId } : {}) },
      ...(cashWarning && amount > 0 ? { cashWarning } : {}),
    },
  });

  // Mercado Pago (ws1-t1): el saldo cambió por aquí; los links pendientes piden
  // un monto viejo y se cierran. Nunca lanza.
  await cerrarLinksDeFactura({ clinicId, invoiceId: params.id });
  await cerrarAnticiposDePanel({ clinicId, invoiceId: params.id });
  revalidateAfter("invoices");
  revalidatePath(`/dashboard/patients/${invoice.patientId}`);
  return NextResponse.json({ success: true, ...(cashWarning && amount > 0 ? { warning: cashWarning } : {}) });
}
