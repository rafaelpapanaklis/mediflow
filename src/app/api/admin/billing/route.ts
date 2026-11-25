import { NextRequest, NextResponse } from "next/server";
import { sincronizarSedesIncluidas } from "@/lib/billing/sedes-incluidas";
import { prisma } from "@/lib/prisma";
import { refundPayment } from "@/lib/stripe-subscriptions";
import { isStripeConfigured, stripeUnavailableResponse } from "@/lib/stripe";
import { getResolvedPlan } from "@/lib/plans";
import { CLINIC_OVERRIDE_SELECT, applyClinicOverrides, clearOverridesData, planToLimits } from "@/lib/billing/plan-overrides";
import { getAdminMrr } from "@/lib/admin/mrr";
import { isAdminAuthed, getAdminSession } from "@/lib/admin-auth";
import { logAdminClinicMutation } from "@/lib/admin-audit";
import { manualPeriodFields } from "@/lib/billing/proration";
import { METODOS_DE_PAGO_MANUAL_DEL_PLAN, METODO_ACTIVACION_ADMIN, clinicaEstabaSuspendida, esPagoManualDelPlan, finDeLoPagado, inicioDeNuevoPeriodo, mesesDeUnPeriodo } from "@/lib/billing/cobro-rechazado";
import { sinActivacionManual } from "@/lib/billing/pagos-reales";
import { CFDI_OVERAGE_METHOD } from "@/lib/cfdi-overage";
import { marcarFacturasDeLaClinica } from "@/lib/billing/factura-fuera-de-stripe.server";
import { getPlanStatus, isInTrial } from "@/lib/plan-status";
import { enviarCompraMetaManual, montoSinIvaDePagoManual, prepararCompraMetaManual } from "@/lib/analytics/meta-capi.server";

// GET — Dashboard metrics
export async function GET(req: NextRequest) {
  if (!(await isAdminAuthed())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const now = new Date();
  const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const firstOfPrevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const lastOfPrevMonth = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);

  // Parallel queries (max 7). El estado de plan de TODAS las clínicas se
  // clasifica con la MISMA regla que el gate (src/lib/plan-status.ts). Antes
  // eran tres `where` de Prisma escritos a ojo (`trialEndsAt < now` +
  // `not: "active"`) que no coincidían con isPlanExpired: "trialing"/"paid"
  // salían como vencidas y una cancelada con periodo por delante también.
  const [totalClinics, activeClinics, planRows, thisMonthRevenue, prevMonthRevenue, recentPayments] = await Promise.all([
    prisma.clinic.count(),
    prisma.clinic.count({ where: { subscriptionStatus: "active" } }),
    prisma.clinic.findMany({
      select: { id: true, name: true, plan: true, email: true, trialEndsAt: true, subscriptionStatus: true, createdAt: true },
    }),
    prisma.subscriptionInvoice.aggregate({ where: sinActivacionManual({ status: "paid", paidAt: { gte: firstOfMonth } }), _sum: { amount: true }, _count: true }),
    prisma.subscriptionInvoice.aggregate({ where: sinActivacionManual({ status: "paid", paidAt: { gte: firstOfPrevMonth, lte: lastOfPrevMonth } }), _sum: { amount: true }, _count: true }),
    prisma.subscriptionInvoice.findMany({ orderBy: { createdAt: "desc" }, take: 50, include: { clinic: { select: { id: true, name: true, plan: true } } } }),
  ]);

  // Revenue by method
  const byMethod = await prisma.subscriptionInvoice.groupBy({
    by: ["method"],
    where: sinActivacionManual({ status: "paid", paidAt: { gte: firstOfMonth } }),
    _sum: { amount: true },
    _count: true,
  });

  // Monthly revenue for chart (last 6 months)
  const monthlyRevenue: { month: string; revenue: number; count: number }[] = [];
  for (let i = 5; i >= 0; i--) {
    const start = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const end = new Date(now.getFullYear(), now.getMonth() - i + 1, 0, 23, 59, 59);
    const data = await prisma.subscriptionInvoice.aggregate({
      where: sinActivacionManual({ status: "paid", paidAt: { gte: start, lte: end } }),
      _sum: { amount: true },
      _count: true,
    });
    monthlyRevenue.push({
      month: start.toLocaleDateString("es-MX", { month: "short", year: "numeric" }),
      revenue: data._sum.amount ?? 0,
      count: data._count ?? 0,
    });
  }

  // Pending transfers to verify
  const pendingTransfers = await prisma.subscriptionInvoice.findMany({
    where: { status: "pending", method: { in: ["transfer", "deposit", "oxxo", "paypal"] } },
    include: { clinic: { select: { id: true, name: true, plan: true, email: true } } },
    orderBy: { createdAt: "desc" },
  });

  // Trial/cortesía vigente y VENCIDAS de verdad (las que el gate bloquea hoy),
  // con la fuente única de plan-status; la vencida más reciente arriba.
  const trialClinics = planRows.filter((c) => isInTrial(c, now)).length;
  const expiredRows = planRows.filter((c) => getPlanStatus(c, now).expired);
  const expiredClinics = expiredRows.length;
  const overdueClinics = expiredRows
    .slice()
    .sort((a, b) => b.trialEndsAt.getTime() - a.trialEndsAt.getTime())
    .slice(0, 30);

  // MISMA función que /admin y /admin/payments. Sumar Clinic.monthlyPrice daba
  // $0: esa columna sólo la escriben verify_payment y activate_clinic (más
  // abajo en este archivo), nunca Stripe Checkout.
  const currentMRR = activeClinics > 0 ? (await getAdminMrr()).total : 0;

  return NextResponse.json({
    metrics: {
      totalClinics, activeClinics, trialClinics, expiredClinics,
      currentMRR,
      thisMonthRevenue: thisMonthRevenue._sum.amount ?? 0,
      thisMonthPayments: thisMonthRevenue._count ?? 0,
      prevMonthRevenue: prevMonthRevenue._sum.amount ?? 0,
      revenueChange: (prevMonthRevenue._sum.amount ?? 0) > 0
        ? Math.round(((thisMonthRevenue._sum.amount ?? 0) - (prevMonthRevenue._sum.amount ?? 0)) / (prevMonthRevenue._sum.amount ?? 1) * 100)
        : 0,
    },
    byMethod,
    monthlyRevenue,
    recentPayments,
    pendingTransfers,
    overdueClinics,
  });
}

// POST — Verify/confirm a pending payment
export async function POST(req: NextRequest) {
  // getAdminSession (no isAdminAuthed) para tener la identidad del admin y dejar
  // la atribución real en la bitácora. La decisión de auth es idéntica.
  const admin = await getAdminSession();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
  const body = await req.json();
  const { action } = body;

  if (!action) return NextResponse.json({ error: "action is required" }, { status: 400 });

  if (action === "verify_payment") {
    const { invoiceId } = body;
    const invoice = await prisma.subscriptionInvoice.findUnique({ where: { id: invoiceId } });
    if (!invoice) return NextResponse.json({ error: "Invoice not found" }, { status: 404 });

    // Solo se verifica lo que sigue pendiente (o rechazado): un doble clic no reescribe `paidAt` (movería el corte del
    // reintento) ni vuelve a activar nada (B7).
    const verificada = await prisma.subscriptionInvoice.updateMany({
      where: { id: invoiceId, status: { in: ["pending", "failed"] } },
      data: { status: "paid", paidAt: new Date() },
    });
    if (verificada.count === 0) {
      return NextResponse.json({ error: "Este pago ya estaba verificado." }, { status: 409 });
    }

    // El adeudo de excedente de CFDI NO es un pago del plan: se registra como pagado y nada más. No activa la clínica,
    // no toca su precio mensual ni su acceso, y no marca la factura de tarjeta del plan como pagada.
    if (invoice.method === CFDI_OVERAGE_METHOD) {
      await logAdminClinicMutation({
        req, admin: admin.user, clinicId: invoice.clinicId,
        entityType: "admin-billing", entityId: invoice.clinicId, action: "update",
        after: { op: "verify_payment", invoiceId, amount: invoice.amount, method: invoice.method, activada: false },
      });
      return NextResponse.json({ success: true, facturaTarjeta: null });
    }

    // Purchase de Meta (medición, no cobro): ¿es la PRIMERA contratación? Se lee ANTES de escribir el periodo, porque
    // después la clínica ya tiene nextBillingDate y no se distinguiría de una renovación. Solo un pago real del plan
    // (método manual y monto > 0; «stripe» ya lo cuenta el webhook y la activación de $0 es cortesía). Nunca lanza.
    const compraMeta = esPagoManualDelPlan(invoice.method) && invoice.amount > 0 ? await prepararCompraMetaManual(invoice.clinicId) : null;

    // Activate the clinic's subscription. trialEndsAt (el "acceso hasta" del
    // gate) se mueve JUNTO con nextBillingDate: antes se quedaba como estaba y
    // /admin pintaba "vencida" a una clínica recién verificada. Nunca acorta
    // una cortesía anterior (ver manualPeriodFields).
    // El acceso cubre la DURACIÓN del periodo de la fila (1 mes, 3, 12…) contada desde la verificación —el día y hora en que
    // se confirma el pago— y sobre lo que la clínica ya tuviera pagado si estaba al corriente (M1, V5). Si la fila trae un
    // periodo ya pasado (se verifica tarde), cuenta igual su duración, nunca una fecha vencida.
    let estabaSuspendida = false;
    try {
      const ahora = new Date();
      const current = await prisma.clinic.findUnique({
        where: { id: invoice.clinicId },
        select: { trialEndsAt: true, nextBillingDate: true, subscriptionStatus: true },
      });
      // Estado de ANTES de activarla: si estaba suspendida, los meses sin servicio no se deben (octava vuelta).
      estabaSuspendida = clinicaEstabaSuspendida(current, ahora);
      const base = inicioDeNuevoPeriodo({ ahora, estadoAntes: current?.subscriptionStatus, trialEndsAt: current?.trialEndsAt, nextBillingDate: current?.nextBillingDate });
      const nextBilling = finDeLoPagado(base, mesesDeUnPeriodo(invoice.periodStart, invoice.periodEnd));
      // La fila guarda el periodo REAL pagado (de él sale el fin de lo pagado del reintento automático).
      await prisma.subscriptionInvoice.update({ where: { id: invoiceId }, data: { periodStart: base, periodEnd: nextBilling } });
      await prisma.clinic.update({
        where: { id: invoice.clinicId },
        data: {
          subscriptionStatus: "active",
          ...manualPeriodFields(current, nextBilling),
          monthlyPrice: invoice.amount,
        },
      });
      await sincronizarSedesIncluidas(invoice.clinicId);
    } catch (err) {
      // Si la activación falla, la fila vuelve a como estaba: reintentar «Verificar» no debe dar 409 por una fila ya pagada (Y16).
      await prisma.subscriptionInvoice.updateMany({ where: { id: invoiceId, status: "paid" }, data: { status: invoice.status, paidAt: invoice.paidAt ?? null } }).catch(() => {});
      throw err;
    }

    // Pago manual CONFIRMADO: la factura de tarjeta del plan (si la hay, abierta o incobrable) queda pagada fuera de
    // Stripe para que no la reintente. Si falla, la activación NO se deshace: aviso al admin + bitácora.
    // Solo si lo verificado es un pago MANUAL DEL PLAN (método nulo o de la lista); nunca un cobro de Stripe.
    const facturaTarjeta = esPagoManualDelPlan(invoice.method) ? await marcarFacturasDeLaClinica(invoice.clinicId, { estabaSuspendida }) : null;

    await logAdminClinicMutation({
      req, admin: admin.user, clinicId: invoice.clinicId,
      entityType: "admin-billing", entityId: invoice.clinicId, action: "update",
      after: { op: "verify_payment", invoiceId, amount: invoice.amount, subscriptionStatus: "active", facturaTarjeta },
    });

    // Con la activación ya hecha y registrada: el aviso a Meta (event_id manual.<id del pago>). `amount` es el precio
    // del plan SIN IVA (de él sale monthlyPrice, arriba). Un doble clic ya devolvió 409 antes; este es el único envío.
    await enviarCompraMetaManual(compraMeta, { id: invoice.id, montoSinIva: montoSinIvaDePagoManual(invoice.amount) });

    return NextResponse.json({ success: true, facturaTarjeta });
  }

  if (action === "reject_payment") {
    const { invoiceId, reason } = body;
    const updated = await prisma.subscriptionInvoice.update({
      where: { id: invoiceId },
      data: { status: "failed", notes: reason ?? "Pago rechazado por admin" },
    });
    await logAdminClinicMutation({
      req, admin: admin.user, clinicId: updated.clinicId,
      entityType: "admin-billing", entityId: updated.clinicId, action: "update",
      after: { op: "reject_payment", invoiceId, status: "failed", reason: reason ?? null },
    });
    return NextResponse.json({ success: true });
  }

  if (action === "activate_clinic") {
    const { clinicId, plan, months, method } = body;
    // Z15: sin `clinicId` válido no se consulta nada (un filtro con `undefined` no filtra y miraría la activación de OTRA clínica).
    if (!clinicId || typeof clinicId !== "string") {
      return NextResponse.json({ error: "clinicId es obligatorio" }, { status: 400 });
    }
    // Idempotente (Y5): una activación hace menos de 2 minutos (doble clic, otra pestaña, otro admin, la API) no suma OTRO
    // periodo —serían meses sin ningún cobro registrado—. Una activación a propósito, pasados los 2 minutos, sí suma.
    const reciente = await prisma.subscriptionInvoice.findFirst({
      where: { clinicId, method: METODO_ACTIVACION_ADMIN, paidAt: { gte: new Date(Date.now() - 120_000) } },
      select: { id: true },
    });
    if (reciente) {
      return NextResponse.json({ error: "Esta clínica se activó hace un momento; no se suma otro periodo por un doble clic." }, { status: 409 });
    }
    // Misma regla que verify_payment: las dos fechas se mueven juntas, y el periodo se cuenta desde el pago (hoy) sobre lo
    // que la clínica ya tuviera pagado si estaba al corriente (M1).
    const ahora = new Date();
    const current = await prisma.clinic.findUnique({
      where: { id: clinicId },
      select: { trialEndsAt: true, nextBillingDate: true, subscriptionStatus: true, ...CLINIC_OVERRIDE_SELECT },
    });
    // Estado de ANTES de activarla: si estaba suspendida, los meses sin servicio no se deben (octava vuelta).
    const estabaSuspendida = clinicaEstabaSuspendida(current, ahora);
    // Z5: «Activar» es para una clínica SUSPENDIDA o vencida. Si ya está al corriente sumaría un periodo sin ningún cobro
    // registrado (p. ej. después de «Registrar pago», o desde otra pestaña): se rechaza con un texto claro. Para sumar un
    // pago a una clínica al corriente está «Registrar pago»; `sumarAlCorriente: true` es solo para la API.
    if (!estabaSuspendida && body.sumarAlCorriente !== true) {
      const hasta = current?.trialEndsAt ? new Date(current.trialEndsAt).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Mexico_City" }) : null;
      // AA12: dentro de las 24 h de gracia no está «al corriente»: tiene un cobro rechazado y acceso por unas horas.
      // AB7: sin fecha de acceso no se afirma nada de las 24 h de gracia.
      const enGracia = (current?.subscriptionStatus === "past_due" || current?.subscriptionStatus === "unpaid") && !!current?.trialEndsAt;
      return NextResponse.json(
        {
          error: enGracia
            ? `Esta clínica tiene un cobro rechazado y todavía está dentro de sus 24 horas de gracia (acceso hasta el ${hasta}). «Activar» es solo para clínicas suspendidas o vencidas; para registrar su pago usa «Registrar pago».`
            : `Esta clínica ${current?.subscriptionStatus === "past_due" || current?.subscriptionStatus === "unpaid" ? "tiene un cobro rechazado pero todavía tiene acceso" : "ya está al corriente"}${hasta ? ` hasta el ${hasta}` : ""}. «Activar» es solo para clínicas suspendidas o vencidas; para registrar un pago usa «Registrar pago».`,
          code: "YA_AL_CORRIENTE",
        },
        { status: 409 },
      );
    }
    const base = inicioDeNuevoPeriodo({ ahora, estadoAntes: current?.subscriptionStatus, trialEndsAt: current?.trialEndsAt, nextBillingDate: current?.nextBillingDate });
    const nextBilling = finDeLoPagado(base, Number(months ?? 1));

    // Precio mensual desde plan_configs (fallback plan-shared) — misma fuente
    // que el checkout; un plan inválido coacciona a PRO. Si se activa el MISMO
    // plan que la clínica ya tiene, va con el precio que conserva (Clínica de
    // antes de los planes nuevos: $1,719); con otro plan, el vigente de ese plan.
    const { monthlyPrice } = planToLimits(applyClinicOverrides(await getResolvedPlan(plan), current));
    // RASTRO PARA EL WEBHOOK DE STRIPE (revisión t4, #1): esta activación no dejaba ninguna fila, y si se hacía
    // durante la gracia de un cobro rechazado el siguiente reintento fallido de Stripe la volvía a suspender. Deja
    // una fila de pago manual que el webhook lee (`pagoManualCubre`): pagada, de $0 (no se inventa un ingreso: aquí
    // no se captura ningún cobro) y SIEMPRE con `method = "admin"` —así los conteos y KPIs la reconocen y la
    // excluyen (`pagos-reales`) sea cual sea el método—; el método de pago que indique el admin (transfer, deposit,
    // oxxo, paypal, cash) va solo en las notas. Misma transacción que la activación: o quedan las dos cosas o ninguna.
    const metodoIndicado =
      typeof method === "string" && (METODOS_DE_PAGO_MANUAL_DEL_PLAN as readonly string[]).includes(method) && method !== METODO_ACTIVACION_ADMIN
        ? method
        : null;
    await prisma.$transaction([
      prisma.clinic.update({
        where: { id: clinicId },
        data: {
          subscriptionStatus: "active",
          plan: plan as any,
          // Otro plan = condiciones vigentes de ese plan; el mismo, conserva lo suyo.
          ...(current && plan !== current.plan ? clearOverridesData() : {}),
          ...manualPeriodFields(current, nextBilling),
          monthlyPrice,
        },
      }),
      prisma.subscriptionInvoice.create({
        data: {
          clinicId,
          amount: 0,
          currency: "MXN",
          status: "paid",
          method: METODO_ACTIVACION_ADMIN,
          periodStart: base,
          periodEnd: nextBilling,
          paidAt: ahora,
          notes: `Activación manual desde /admin (sin cobro registrado)${metodoIndicado ? ` · Pago indicado: ${metodoIndicado}` : ""}`,
        },
      }),
    ]);
    await sincronizarSedesIncluidas(clinicId);

    // Misma regla que «verificar pago»: la factura de tarjeta del plan queda pagada fuera de Stripe (nunca se cancela
    // la suscripción: el mes siguiente Stripe cobra la tarjeta normal). Si falla, la activación sigue en pie.
    const facturaTarjeta = await marcarFacturasDeLaClinica(clinicId, { estabaSuspendida });

    await logAdminClinicMutation({
      req, admin: admin.user, clinicId,
      entityType: "admin-billing", entityId: clinicId, action: "update",
      after: { op: "activate_clinic", plan, months: months ?? 1, subscriptionStatus: "active", monthlyPrice, facturaTarjeta },
    });

    return NextResponse.json({ success: true, facturaTarjeta });
  }

  // Reintento del aviso «No pudimos marcar la factura de tarjeta como pagada»: vuelve a marcar las facturas abiertas
  // o incobrables del plan (idempotente: sin facturas abiertas no hace nada). No toca el estado de la clínica.
  if (action === "marcar_factura_fuera_de_stripe") {
    const { clinicId } = body;
    if (!clinicId || typeof clinicId !== "string") return NextResponse.json({ error: "clinicId es obligatorio" }, { status: 400 });
    // Solo las facturas que YA existían cuando se registró el último pago manual: la renovación del mes siguiente no se perdona.
    const facturaTarjeta = await marcarFacturasDeLaClinica(clinicId, { soloLasQueYaExistian: true });
    await logAdminClinicMutation({
      req, admin: admin.user, clinicId,
      entityType: "admin-billing", entityId: clinicId, action: "update",
      after: { op: "marcar_factura_fuera_de_stripe", facturaTarjeta },
    });
    return NextResponse.json({ success: facturaTarjeta.tipo !== "fallo", facturaTarjeta });
  }

  if (action === "suspend_clinic") {
    const { clinicId } = body;
    await prisma.clinic.update({
      where: { id: clinicId },
      data: { subscriptionStatus: "cancelled" },
    });
    // A1 (ws1-t5): suspender a la madre apaga también a sus sedes incluidas.
    await sincronizarSedesIncluidas(clinicId);
    await logAdminClinicMutation({
      req, admin: admin.user, clinicId,
      entityType: "admin-billing", entityId: clinicId, action: "update",
      after: { op: "suspend_clinic", subscriptionStatus: "cancelled" },
    });
    return NextResponse.json({ success: true });
  }

  if (action === "refund_payment") {
    if (!isStripeConfigured()) return NextResponse.json(stripeUnavailableResponse(), { status: 503 });
    const { invoiceId, amountMxn, reason } = body;
    const invoice = await prisma.subscriptionInvoice.findUnique({ where: { id: invoiceId } });
    if (!invoice) return NextResponse.json({ error: "Cobro no encontrado" }, { status: 404 });
    if (invoice.status !== "paid") {
      return NextResponse.json({ error: "Solo se puede reembolsar un cobro pagado" }, { status: 400 });
    }
    const ref = invoice.reference ?? "";
    const isStripeRef = /^(pi_|ch_|in_|py_)/.test(ref);
    if (invoice.method !== "stripe" || !isStripeRef) {
      return NextResponse.json(
        { error: "Este cobro no es de Stripe (o no tiene referencia de Stripe). Reembólsalo por el canal original." },
        { status: 400 },
      );
    }
    const amt = amountMxn ? Number(amountMxn) : undefined;
    await refundPayment(ref, amt, reason);
    const marca = `[REEMBOLSADO${amt ? " $" + amt : ""}]${reason ? " " + String(reason).slice(0, 180) : ""}`;
    await prisma.subscriptionInvoice.update({ where: { id: invoiceId }, data: { notes: marca } });
    console.log("[ADMIN] refund_payment", { invoiceId, clinicId: invoice.clinicId, amount: amt ?? "full", ref });
    await logAdminClinicMutation({
      req, admin: admin.user, clinicId: invoice.clinicId,
      entityType: "admin-billing", entityId: invoice.clinicId, action: "update",
      after: { op: "refund_payment", invoiceId, amount: amt ?? "full", reference: ref, reason: reason ?? null },
    });
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err: any) {
    console.error("Admin billing error:", err);
    return NextResponse.json({ error: err.message ?? "Internal error" }, { status: 500 });
  }
}
