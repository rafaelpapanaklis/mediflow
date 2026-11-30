import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-context";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { logMutation } from "@/lib/audit";
import { revalidateAfter } from "@/lib/cache/revalidate";
import { sumInvoiceItems, computeInvoiceTotal, round2 } from "@/lib/invoice-totals";
import { findInvalidLineDiscount, LINE_DISCOUNT_ERROR } from "@/lib/validations";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { stripNestedPatientSecrets } from "@/lib/patient-secrets";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { CASH_METHOD } from "@/lib/caja";
import { cfdiVigenteResponse } from "@/lib/invoices/cfdi-vigente";
// ws1-t4, vuelta 2 (F-14): en Live, un CFDI de PRUEBAS ya no bloquea la factura.
import { denyIfCfdiVigenteEnAmbiente } from "@/lib/invoices/cfdi-ambiente.server";
import { esMetodoPago, METODOS_PAGO } from "@/lib/quotes/condiciones-pago";
import { METODO_MERCADO_PAGO } from "@/lib/factura-mp/core";
import { cerrarLinksDeFactura } from "@/lib/factura-mp/servicio.server";
import { CODIGO_YA_COBRADO, frenoCobroDoble } from "@/lib/cobro-automatico/servicio.server";
import { cerrarAnticiposDePanel } from "@/lib/anticipos/panel.server";
import { METODO_ANTICIPO } from "@/lib/patient-credit-core";
import { montoParaTexto } from "@/lib/movimientos-paciente/textos";
import { permisoParaAnular } from "@/lib/invoices/anular-factura";
import { decidirEdicion, motivoParaNoEditar } from "@/lib/invoices/editar-factura-core";
import { notasParaGuardar } from "@/lib/invoices/marcas-internas";
import { leerCondicionesDeFacturas } from "@/lib/invoices/condiciones-pago-db";
import { DEFAULT_INVOICE_TZ, parseInvoiceDueDate } from "@/lib/invoices/due-date";
import { leerPagadorDelCuerpo, textoPagadorEnMovimiento } from "@/lib/invoices/pagadores";
import { guardarPagadorDePagos, pagadorParaCobro } from "@/lib/invoices/pagadores-db";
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
    // C-31: el vencimiento que llega como "AAAA-MM-DD" se ancla al día de la clínica.
    timezone: (ctx.clinic?.timezone as string | null | undefined) || DEFAULT_INVOICE_TZ,
  };
}

/**
 * Aviso cuando un cobro en EFECTIVO cae fuera de un turno de caja abierto.
 *
 * NO bloquea: una clínica que no usa Caja —o que ya hizo su corte y cobra una
 * urgencia a las 20:30— se quedaría sin poder cobrar, y eso es peor que el
 * descuadre. Se registra y se MARCA, que es lo que hace rastreable el dinero:
 * el arqueo se deriva de los Payment (lib/caja.ts) y la sugerencia de apertura
 * solo mira desde las 00:00 de HOY, así que el efectivo cobrado después del
 * corte no entra ni en el corte de hoy ni en la sugerencia de mañana.
 * Solo aplica a efectivo: lo demás no vive en el cajón.
 *
 * Se mira SOLO si hay caja abierta, no si el `paidAt` cae dentro de su ventana:
 * el modal de cobro manda la fecha como `new Date("AAAA-MM-DD")`, o sea
 * medianoche UTC = 18:00 del día ANTERIOR en México, así que comparar contra
 * `openedAt` marcaría prácticamente todos los cobros del día y el aviso dejaría
 * de significar nada. Ese desfase es un problema real —y aparte— del payload
 * del modal; va en el reporte, no parcheado aquí a ciegas.
 *
 * Mismo criterio de "caja abierta" que getOpenRegister (lib/caja.ts): la más
 * reciente, por si quedaran dos filas OPEN de una doble apertura.
 */
async function cashOutsideRegisterWarning(
  clinicId: string,
  method: unknown,
): Promise<string | null> {
  if (method !== CASH_METHOD) return null;
  const open = await prisma.cashRegister.findFirst({
    where:   { clinicId, status: "OPEN" },
    orderBy: { openedAt: "desc" },
    select:  { id: true },
  });
  return open ? null : "Efectivo cobrado sin caja abierta — no entra en ningún corte";
}

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // LECTURA de una factura (incluye al paciente completo): exige "billing.view"
  // además del clinicId de sesión y de la visibilidad por paciente de abajo.
  const deniedPerm = denyIfMissingPermission(ctx, "billing.view");
  if (deniedPerm) return deniedPerm;
  const { clinicId } = ctx;
  const invoice = await prisma.invoice.findFirst({ where: { id: params.id, clinicId }, include: { patient: true, payments: true } });
  if (!invoice) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Visibilidad por paciente: la factura incluye el paciente COMPLETO (PII). No
  // exponerla a quien no puede ver a ese paciente (solo si está ligada a uno).
  if (invoice.patientId) {
    const denied = await assertPatientVisible(invoice.patientId, { userId: ctx.userId, role: ctx.role, clinicId });
    if (denied) return denied;
  }
  // P1-N1: `include: { patient: true }` trae la fila completa, `portalToken`
  // incluido — el bearer permanente del portal del paciente.
  return NextResponse.json(stripNestedPatientSecrets(invoice));
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Registrar pagos exige "billing.charge" — el mismo permiso que ya pide
  // mark-paid: cobrar es acción financiera, no basta con poder ver la factura.
  const deniedPerm = denyIfMissingPermission(ctx, "billing.charge");
  if (deniedPerm) return deniedPerm;
  const { clinicId } = ctx;
  // Visibilidad por paciente: no registrar pagos sobre la factura de un paciente
  // que este usuario no puede ver. Pre-check antes de la transacción para no
  // mutar-y-luego-denegar.
  const pre = await prisma.invoice.findFirst({ where: { id: params.id, clinicId }, select: { patientId: true, doctorId: true } });
  if (pre?.patientId) {
    const denied = await assertPatientVisible(pre.patientId, { userId: ctx.userId, role: ctx.role, clinicId });
    if (denied) return denied;
  }
  const { amount: rawAmount, method, reference, notes, paidAt, confirmarCobroAutomatico, pagadorId, doctorCobroId } = await req.json();
  // «Paga otra persona» (ws1-t10): quién paga ESTE cobro. Sin elegir (o sin el SQL
  // pegado) = el paciente, como siempre. Una persona que no es de este paciente no se cobra.
  const quien = leerPagadorDelCuerpo(pagadorId);
  if ("error" in quien) return NextResponse.json({ error: quien.error }, { status: 400 });
  // Factura de otra clínica (o inexistente): el mismo 404 de siempre, antes de mirar a la persona.
  if (!pre) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const pagadorR = await pagadorParaCobro({ clinicId, patientId: pre?.patientId ?? null, guardianId: quien.guardianId });
  if ("error" in pagadorR) return NextResponse.json({ error: pagadorR.error }, { status: pagadorR.status });
  const pagador = pagadorR.pagador;
  // ws1-t11 «Doctor que cobró»: sin mandarlo, el de la factura → el de la cita de hoy → nadie. Uno que no
  // es de la lista (otra clínica, inactivo, no recibe citas, basura) → 400. Sin el SQL pegado, nada.
  const doctorR = await resolverDoctorDelCobro({ clinicId, pedido: doctorCobroId, facturaDoctorId: pre.doctorId ?? null, patientId: pre.patientId ?? null, timezone: ctx.timezone });
  if ("error" in doctorR) return NextResponse.json({ error: doctorR.error }, { status: doctorR.status });
  const doctorCobro = doctorR.doctor;
  // Un pago de Mercado Pago lo registra SOLO el webhook, con la referencia del
  // pago de MP (lib/factura-mp): tecleado a mano aquí, el webhook lo sumaría otra
  // vez al acreditarse. Mismo candado en mark-paid.
  if (method === METODO_MERCADO_PAGO) {
    return NextResponse.json({ error: "Los pagos de Mercado Pago se registran solos al acreditarse. Comparte el link de pago de la factura." }, { status: 400 });
  }
  // El dinero se redondea a centavos EN LA PUERTA, igual que el pago en línea
  // del portal (online-payment.ts): un monto con más decimales arrastra el ruido
  // a paid, de paid a balance y de ahí al saldo fantasma.
  const amount = round2(Number(rawAmount));
  if (!isFinite(amount) || amount <= 0) return NextResponse.json({ error: "El monto debe ser mayor a 0" }, { status: 400 });
  // «anticipo» solo lo escribe la aplicación del saldo a favor, junto con su
  // fila en patient_credits. Tecleado a mano sería un abono sin dinero detrás.
  if (method === METODO_ANTICIPO) return NextResponse.json({ error: "El anticipo se aplica solo al emitir la factura; registra el pago con su método real" }, { status: 400 });
  // El método sale del selector de cobro (los seis de METODOS_PAGO) y de ningún
  // otro sitio. Sin esta puerta cualquier texto se guardaba tal cual: un
  // `method: "refund"` sumaba a `paid` mientras Caja, Finanzas, la cobranza y el
  // CFDI lo leían como un REEMBOLSO (dinero que sale), y valores como "CARD" o
  // "CASH" en mayúsculas no entran al arqueo de efectivo ni a la forma de pago SAT.
  if (!esMetodoPago(method)) {
    return NextResponse.json({ error: `Método de pago inválido. Usa uno de: ${METODOS_PAGO.join(", ")}` }, { status: 400 });
  }
  // paidAt es opcional. Permite back-date para registrar pagos pasados; si
  // viene inválido, ignoramos y usamos default(now()).
  const paidAtDate = paidAt ? new Date(paidAt) : null;
  const validPaidAt = paidAtDate && !isNaN(paidAtDate.getTime()) ? paidAtDate : undefined;
  // ...pero NUNCA a futuro: el pago se registra cuando OCURRE. Un paidAt futuro
  // encabeza el feed de actividad reciente (se lee como si ya hubiera pasado) y
  // adelanta el ingreso a un periodo que aún no cierra. El margen absorbe el
  // desfase de reloj entre el navegador y el servidor.
  if (validPaidAt && validPaidAt.getTime() > Date.now() + 60_000) {
    return NextResponse.json({ error: "La fecha de pago no puede ser futura" }, { status: 400 });
  }
  // ws1-t6 (F1, cobro doble): si Mercado Pago YA cobró con tarjeta la mensualidad
  // de este ciclo y el plan va al corriente, cobrar a mano sería cobrarla dos
  // veces: no se registra sin confirmar que es un adelanto. Nunca lanza.
  const frenoMp = await frenoCobroDoble({ clinicId, invoiceId: params.id, monto: amount, confirmado: confirmarCobroAutomatico === true });
  if (frenoMp.bloquear) return NextResponse.json({ error: frenoMp.texto, code: CODIGO_YA_COBRADO }, { status: 409 });
  // Efectivo fuera del turno de caja: se calcula ANTES de la transacción (es una
  // lectura, no tiene por qué alargar el lock) y viaja a la nota del Payment.
  const cashWarning = await cashOutsideRegisterWarning(clinicId, method);

  // Lectura + escritura en la MISMA transacción con lock de fila (FOR UPDATE):
  // serializa contra el webhook de pago en línea del portal del paciente
  // (online-payment.ts) y contra dobles registros simultáneos — sin lost
  // updates de paid/balance.
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${params.id} FOR UPDATE`;
    const invoice = await tx.invoice.findFirst({ where: { id: params.id, clinicId } });
    if (!invoice) return { error: "Not found", status: 404 };
    if (invoice.status === "DRAFT") return { error: "Confirma la factura antes de registrar pagos", status: 400 };
    if (invoice.status === "CANCELLED") return { error: "Esta factura está cancelada", status: 400 };
    // Saldo REAL por el invariante total − paid, no por la columna `balance`:
    // esa arrastra el ruido de los abonos anteriores (41.62999999999988 donde la
    // pantalla dice $41.63) y con ella el servidor rechazaba el ÚLTIMO abono de
    // 1 de cada 6 planes de pago. La tolerancia de 1¢ es la misma que usa la
    // guarda de integridad del timbrado (/api/cfdi) y cubre de sobra el
    // `balance + 0.001` que ya tolera el modal de cobro.
    // La tolerancia solo aplica cuando QUEDA saldo: sobre una factura ya
    // cubierta, un centavo tampoco entra.
    const pending = round2(invoice.total - invoice.paid);
    if (pending <= 0 || amount > pending + 0.01) return { error: "El monto excede el saldo pendiente", status: 400 };
    // round2 en los DOS: sin él, $1,000.01 en 6 abonos dejaba paid en
    // 1000.0099999999999 y balance en 1.1e-13 → factura PARTIAL con saldo
    // fantasma e imposible de cerrar. Los otros escritores ya redondeaban.
    const newPaid = round2(invoice.paid + amount);
    const newBalance = round2(invoice.total - newPaid);
    const newStatus = newBalance <= 0 ? "PAID" : "PARTIAL";
    const pago = await tx.payment.create({ data: { invoiceId: params.id, amount, method, reference, notes: cashWarning ? `${notes ? notes + " · " : ""}⚠️ ${cashWarning}` : notes, ...(validPaidAt ? { paidAt: validPaidAt } : {}) }, select: { id: true } });
    // ws1-t10: quién pagó, en la MISMA transacción (sin pagador no escribe nada).
    await guardarPagadorDePagos(tx, { clinicId, paymentIds: [pago?.id], pagador, userId: ctx.userId });
    // ws1-t11: qué doctor cobró, en la MISMA transacción.
    await guardarDoctorDePagos(tx, { clinicId, paymentIds: [pago?.id], doctor: doctorCobro });
    await tx.invoice.updateMany({ where: { id: params.id, clinicId }, data: { paid: newPaid, balance: Math.max(0, newBalance), status: newStatus as any, paidAt: newStatus === "PAID" ? (validPaidAt ?? new Date()) : undefined, paymentMethod: method } });
    return { invoice, newPaid, newBalance, newStatus };
  });
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  const { invoice, newPaid, newBalance, newStatus } = result;

  if (cashWarning) {
    console.error(`[invoices] ${cashWarning}`, { invoiceId: params.id, clinicId, amount });
  }

  await logMutation({
    patientId: invoice.patientId,
    texto: `Registró un pago de ${montoParaTexto(amount)} en la factura ${invoice.invoiceNumber}${textoPagadorEnMovimiento(pagador)}${textoDoctorEnMovimiento(doctorCobro?.nombre)}`,
    req,
    clinicId,
    userId: ctx.userId,
    entityType: "invoice",
    entityId: params.id,
    action: "update",
    before: { paid: invoice.paid, balance: invoice.balance, status: invoice.status },
    after: { paid: newPaid, balance: Math.max(0, newBalance), status: newStatus, payment: { amount, method, ...(pagador ? { pagadoPor: pagador.nombre, pagadorId: pagador.guardianId } : {}), ...(doctorCobro ? { doctorCobro: doctorCobro.nombre ?? "Sin asignar", doctorCobroId: doctorCobro.doctorId } : {}) }, ...(cashWarning ? { cashWarning } : {}) },
  });

  // Mercado Pago (ws1-t1): el saldo cambió por aquí; los links pendientes piden
  // un monto viejo y se cierran. Nunca lanza.
  await cerrarLinksDeFactura({ clinicId, invoiceId: params.id });
  // ws1-t3 fase 1: el saldo cambió por aquí también; un anticipo pendiente
  // pedido desde el panel pedía un monto viejo. Nunca lanza.
  await cerrarAnticiposDePanel({ clinicId, invoiceId: params.id });
  revalidateAfter("invoices");
  revalidatePath(`/dashboard/patients/${invoice.patientId}`);
  return NextResponse.json({ success: true, ...(cashWarning ? { warning: cashWarning } : {}) });
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Editar la factura (status/notas/conceptos) exige "billing.edit" — el mismo
  // permiso que ya pide edit-price.
  const deniedPerm = denyIfMissingPermission(ctx, "billing.edit");
  if (deniedPerm) return deniedPerm;
  const { clinicId } = ctx;
  const body = await req.json();
  const invoice = await prisma.invoice.findFirst({ where: { id: params.id, clinicId } });
  if (!invoice) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (invoice.patientId) {
    const denied = await assertPatientVisible(invoice.patientId, { userId: ctx.userId, role: ctx.role, clinicId });
    if (denied) return denied;
  }

  // ws1-t4 (decisión de Rafael, 29-sep-2026): los conceptos se editan también
  // con pagos. Nunca timbrada ni cancelada (a); el total nunca por debajo de lo
  // pagado (b); con plan a plazos, el cambio de total se avisa (c). La regla
  // vive en editar-factura-core.ts y se repite en el WHERE del UPDATE de abajo.
  if (body.items) {
    const no = motivoParaNoEditar(invoice);
    if (no) return NextResponse.json({ error: no }, { status: 400 });
  }

  // El ESTADO no se fija desde aquí. Este endpoint pide "billing.edit" —que
  // RECEPTIONIST tiene por default— mientras que /cancel exige "billing.refund"
  // y además rechaza las facturas con status PAID o con paid > 0. Escribir
  // `status` a pelo puenteaba las dos guardas: un PATCH {status:"CANCELLED"}
  // sobre una factura cobrada de $5,000 la borraba de la caja y de todos los
  // reportes dejando `paid` en 5,000; un {status:"PENDING"} sobre una cancelada
  // la volvía timbrable (CFDI de una factura anulada ante el SAT); y un
  // {status:"PAID"} dejaba la píldora PAGADA junto a un saldo de $5,000.
  // Cada transición tiene su endpoint dedicado, con su permiso y sus reglas.
  // Reenviar el MISMO status que ya tiene no es una transición: se ignora.
  if (body.status !== undefined && body.status !== invoice.status) {
    return NextResponse.json({
      error: "El estado de la factura no se cambia desde aquí: usa /confirm (borrador → pendiente), /mark-paid, /refund o /cancel.",
    }, { status: 400 });
  }

  const updateData: any = {};
  // ws1-t4 (fallo 5): la marca interna de ortodoncia (`[control-hoja:…]`) no se
  // enseña en «Editar»; al guardar lo editado se le vuelve a poner delante, o la
  // factura dejaría de contar como el control de su hoja (y se podría duplicar).
  if (body.notes !== undefined) updateData.notes = notasParaGuardar(invoice.notes, body.notes);
  // Auditoría de uso C-31: el vencimiento se pone, cambia o quita después de crear la
  // factura ("" o null lo quitan). Una cancelada no vence: no se toca.
  if (body.dueDate !== undefined) {
    if (invoice.status === "CANCELLED") {
      return NextResponse.json({ error: "Una factura cancelada no tiene vencimiento." }, { status: 400 });
    }
    const vence = body.dueDate === null || body.dueDate === "" ? null : parseInvoiceDueDate(body.dueDate, ctx.timezone);
    if (vence === null && body.dueDate !== null && body.dueDate !== "") {
      return NextResponse.json({ error: "Fecha de vencimiento inválida." }, { status: 400 });
    }
    updateData.dueDate = vence ?? null;
  }
  if (body.items) {
    // Sin esta validación, un body.items no-arreglo se guardaría tal cual en el
    // JSON (sumInvoiceItems devuelve 0 para no-arreglos) dejando la factura con
    // conceptos basura y total 0.
    if (!Array.isArray(body.items) || body.items.length === 0) {
      return NextResponse.json({ error: "items debe ser una lista con al menos un concepto" }, { status: 400 });
    }
    const items = body.items;
    // Mismo clamp de línea que el schema del POST (findInvalidLineDiscount es la
    // ÚNICA regla, aquí no hay zod que la aplique): un descuento mayor al importe
    // deja `itemLineTotal` NEGATIVO y ese concepto en rojo encoge el subtotal, el
    // total y el balance de la factura. El editor lo acota en el cliente, pero un
    // PATCH fabricado a mano no pasa por el editor.
    const badLine = findInvalidLineDiscount(items);
    if (badLine >= 0) {
      return NextResponse.json({ error: `${LINE_DISCOUNT_ERROR} (concepto ${badLine + 1})` }, { status: 400 });
    }
    // Misma aritmética que el timbrado (qty × unitPrice − desc. de línea) para
    // que total = Σ(conceptos) − descuento se sostenga también con IVA agregado.
    const subtotal = sumInvoiceItems(items);
    // El piso en 0 espeja al POST: sin él, un descuento NEGATIVO se persistía tal
    // cual mientras computeInvoiceTotal lo trataba como 0, y la factura quedaba
    // con total ≠ Σconceptos − descuento (la guarda de integridad del timbrado
    // culpaba luego a los conceptos).
    const discount = round2(Math.max(0, Number(body.discount ?? invoice.discount ?? 0)));
    if (discount > subtotal) {
      return NextResponse.json({ error: "El descuento excede el subtotal" }, { status: 400 });
    }
    // Los CONCEPTOS, no el subtotal (hallazgo 19): el IVA agregado se redondea
    // por concepto, igual que el timbrado.
    const { total } = computeInvoiceTotal(items, discount, invoice.taxRate ?? 16, invoice.taxIncluded !== false);
    // (b)/(c): total ≥ lo pagado (saldo a favor incluido) y, con plan a
    // plazos, el aviso de que las mensualidades se recalculan. Las condiciones
    // se leen tolerando que falte la tabla (sin ella no hay plan).
    const { porFactura } = await leerCondicionesDeFacturas(prisma, { clinicId, invoiceIds: [invoice.id] });
    const decision = decidirEdicion({
      factura: invoice,
      totalNuevo: total,
      condiciones: porFactura.get(invoice.id) ?? null,
      planAvisado: body.planAvisado === true,
    });
    if ("error" in decision) {
      return NextResponse.json({ error: decision.error, code: decision.codigo }, { status: decision.httpStatus });
    }
    updateData.items = items;
    updateData.subtotal = subtotal;
    updateData.discount = discount;
    updateData.total = total;
    // Piso en 0 como en TODOS los demás escritores de balance (POST de pago,
    // edit-price, mark-paid, portal) — `decidirEdicion` ya lo aplica.
    updateData.balance = decision.balance;
    if (decision.status !== invoice.status) updateData.status = decision.status;
    // Queda saldada con el total nuevo: pagada hoy. Se reabre: ya no lo está.
    if (decision.liquida) updateData.paidAt = new Date();
    if (decision.reabre) updateData.paidAt = null;
  }

  // Conceptos: la regla OTRA VEZ en el mismo UPDATE, contra lo que se leyó: sin
  // CFDI, no cancelada, el mismo status y lo pagado igual (si entró un cobro,
  // un reembolso o el saldo a favor entre la lectura y aquí, no se guarda sobre
  // cifras viejas) y nunca por encima del total nuevo.
  const { count } = await prisma.invoice.updateMany({
    where: {
      id: params.id,
      clinicId,
      ...(body.items
        ? {
            cfdiUuid: null,
            status: invoice.status,
            NOT: { status: "CANCELLED" as const },
            paid: { equals: invoice.paid, lte: updateData.total },
          }
        : {}),
    },
    data: updateData,
  });
  if (count === 0) {
    return NextResponse.json({ error: "La factura cambió mientras la editabas (se cobró, se timbró o se canceló). Vuelve a abrirla." }, { status: 409 });
  }
  const updated = await prisma.invoice.findFirst({ where: { id: params.id, clinicId } });

  await logMutation({
    patientId: invoice.patientId,
    texto: body.items && Math.abs((updateData.total ?? invoice.total) - invoice.total) >= 0.005
      ? `Editó la factura ${invoice.invoiceNumber} (total ${montoParaTexto(invoice.total)} → ${montoParaTexto(updateData.total)})`
      : !body.items && "dueDate" in updateData
      ? (updateData.dueDate ? `Cambió el vencimiento de la factura ${invoice.invoiceNumber}` : `Quitó el vencimiento de la factura ${invoice.invoiceNumber}`)
      : `Editó la factura ${invoice.invoiceNumber}`,
    req,
    clinicId,
    userId: ctx.userId,
    entityType: "invoice",
    entityId: params.id,
    action: "update",
    // ws1-t4 (d): el antes/después completo (conceptos incluidos) para el rastro.
    before: {
      status: invoice.status, total: invoice.total, notes: invoice.notes,
      ...("dueDate" in updateData ? { dueDate: invoice.dueDate } : {}),
      ...(body.items ? { items: invoice.items, subtotal: invoice.subtotal, discount: invoice.discount, balance: invoice.balance, paid: invoice.paid } : {}),
    },
    after: updateData,
  });

  // El saldo cambió: los links de Mercado Pago y los anticipos pedidos desde
  // el panel piden un monto viejo y se cierran (igual que «Editar precio»).
  if (body.items) {
    await cerrarLinksDeFactura({ clinicId, invoiceId: params.id });
    await cerrarAnticiposDePanel({ clinicId, invoiceId: params.id });
  }
  revalidateAfter("invoices");
  revalidatePath(`/dashboard/patients/${invoice.patientId}`);
  return NextResponse.json(updated);
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Borrar borradores / cancelar sin pagos es edición del documento: mismo
  // "billing.edit" que el PATCH y que edit-price.
  const deniedPerm = denyIfMissingPermission(ctx, "billing.edit");
  if (deniedPerm) return deniedPerm;
  const { clinicId } = ctx;
  const invoice = await prisma.invoice.findFirst({ where: { id: params.id, clinicId } });
  if (!invoice) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (invoice.patientId) {
    const denied = await assertPatientVisible(invoice.patientId, { userId: ctx.userId, role: ctx.role, clinicId });
    if (denied) return denied;
  }
  // ws1-t2 (auditoría de dinero F6): anular una factura EMITIDA borra una deuda
  // de «Por cobrar»; pide lo mismo que cancelarla (billing.refund), no solo
  // billing.edit, que doctor y recepción tienen de fábrica. El borrador sigue
  // con billing.edit.
  const deniedAnular = denyIfMissingPermission(ctx, permisoParaAnular(invoice.status));
  if (deniedAnular) return deniedAnular;
  // Con CFDI, anular aquí lo dejaría vigente ante el SAT (N3).
  const cfdiDenied = await denyIfCfdiVigenteEnAmbiente(prisma, { clinicId, cfdiUuid: invoice.cfdiUuid, accion: "anular" });
  if (cfdiDenied) return cfdiDenied;
  if (invoice.status !== "DRAFT" && invoice.paid === 0) {
    // Non-draft without payments — mark cancelled instead of delete
    // `cfdiUuid` igual al leído: si alguien la timbró desde la lectura, no se anula.
    // `paid ≤ 0` igual al leído: si desde la lectura entró un cobro o se le
    // aplicó el saldo a favor (anticipo), no se anula con dinero dentro.
    const { count } = await prisma.invoice.updateMany({ where: { id: params.id, clinicId, cfdiUuid: invoice.cfdiUuid, paid: { lte: 0 } }, data: { status: "CANCELLED" } });
    if (count === 0) {
      const ahora = await prisma.invoice.findFirst({ where: { id: params.id, clinicId }, select: { cfdiUuid: true } });
      if (ahora?.cfdiUuid) return cfdiVigenteResponse(null, "anular");
      return NextResponse.json({ error: "La factura cambió mientras la anulabas (entró un pago). Vuelve a abrirla." }, { status: 409 });
    }
    await logMutation({
      patientId: invoice.patientId,
      texto: `Anuló la factura ${invoice.invoiceNumber} (dejó de cobrarse un saldo de ${montoParaTexto(invoice.balance)})`,
      req, clinicId, userId: ctx.userId,
      entityType: "invoice", entityId: params.id, action: "delete",
      before: { status: invoice.status, invoiceNumber: invoice.invoiceNumber, total: invoice.total, balance: invoice.balance },
      after: { status: "CANCELLED" },
    });
    // Mercado Pago (ws1-t1): el saldo cambió por aquí; los links pendientes piden
    // un monto viejo y se cierran. Nunca lanza.
    await cerrarLinksDeFactura({ clinicId, invoiceId: params.id });
  // ws1-t3 fase 1: el saldo cambió por aquí también; un anticipo pendiente
  // pedido desde el panel pedía un monto viejo. Nunca lanza.
  await cerrarAnticiposDePanel({ clinicId, invoiceId: params.id });
    revalidateAfter("invoices");
    revalidatePath(`/dashboard/patients/${invoice.patientId}`);
    return NextResponse.json({ success: true, cancelled: true });
  }
  if (invoice.paid > 0) {
    return NextResponse.json({ error: "No se puede eliminar una factura con pagos registrados" }, { status: 400 });
  }
  // Only drafts can be hard-deleted. `status: DRAFT` y `paid ≤ 0` en el mismo
  // DELETE: si mientras tanto alguien lo confirmó (y recibió el saldo a favor
  // del paciente) o le entró un pago, no se borra con ese dinero dentro.
  const borrados = await prisma.invoice.deleteMany({ where: { id: params.id, clinicId, status: "DRAFT", paid: { lte: 0 } } });
  if (borrados.count === 0) {
    return NextResponse.json({ error: "El borrador cambió mientras lo eliminabas (se confirmó o se cobró). Vuelve a abrirlo." }, { status: 409 });
  }
  await logMutation({
    patientId: invoice.patientId,
    texto: `Eliminó el borrador de la factura ${invoice.invoiceNumber}`,
    req, clinicId, userId: ctx.userId,
    entityType: "invoice", entityId: params.id, action: "delete",
    before: { status: invoice.status, invoiceNumber: invoice.invoiceNumber },
  });
  revalidateAfter("invoices");
  revalidatePath(`/dashboard/patients/${invoice.patientId}`);
  return NextResponse.json({ success: true });
}
