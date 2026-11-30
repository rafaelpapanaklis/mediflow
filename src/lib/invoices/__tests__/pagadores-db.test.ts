/**
 * «Paga otra persona» (ws1-t10) — DE PUNTA A PUNTA contra un Postgres DE VERDAD.
 *
 * Conduce las rutas REALES (registrar pago, abonar, alta/edición/baja de personas,
 * pagadores de la factura) y el comprobante PDF real, con Prisma real. Solo se
 * doblan la sesión, la visibilidad, la bitácora, la caché de Next y tres efectos de
 * fuera (links de Mercado Pago, anticipos del panel, freno del cobro automático).
 *
 * ⛔ NUNCA contra producción: solo corre con PAGADORES_PG_URL apuntando a 127.0.0.1
 * (la prueba se niega con cualquier otro host). Sin la variable, se salta entera.
 *
 *   # base con el esquema de la rama (prisma migrate diff) SIN sql/paga-otra-persona.sql:
 *   PAGADORES_PG_URL=postgresql://postgres:…@127.0.0.1:55610/t10sin PAGADORES_CON_SQL=0 \
 *     npx tsx --tsconfig tsconfig.test.json --test src/lib/invoices/__tests__/pagadores-db.test.ts
 *   # la misma base CON el SQL pegado (dos veces, es idempotente):
 *   PAGADORES_PG_URL=…/t10con PAGADORES_CON_SQL=1 npx tsx … (igual)
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import Module from "node:module";

const URL_PG = process.env.PAGADORES_PG_URL ?? "";
const CON_SQL = process.env.PAGADORES_CON_SQL === "1";
const SALTAR = !URL_PG ? "sin PAGADORES_PG_URL (Postgres local de prueba)" : false;
if (URL_PG && !/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(URL_PG)) {
  throw new Error("pagadores-db.test: solo contra un Postgres LOCAL (127.0.0.1/localhost).");
}
if (URL_PG) process.env.DATABASE_URL = URL_PG;

// ── Dobles por ruta resuelta (Module._load) ────────────────────────────────
const RAIZ = path.resolve(__dirname, "../../../..");
const src = (p: string) => path.join(RAIZ, "src", p);
let sesion: Record<string, unknown> | null = null;
/** El selector «¿Quién paga?» (ws1-t10 selector): el GET pide en paralelo; un paciente oculto sigue sin dar nada. */
let ocultarPaciente = false;
const movimientos: Array<{ texto?: string; entityType: string; action: string; categoria?: string; patientId?: string | null; after?: any }> = [];
const DOBLES = new Map<string, unknown>([
  [src("lib/auth-context.ts"), {
    getAuthContext: async () => sesion,
    requireAdmin: (ctx: any) => (ctx && ["ADMIN", "SUPER_ADMIN"].includes(ctx.role) ? null : new Response(JSON.stringify({ error: "Solo administradores" }), { status: 403 })),
  }],
  [src("lib/patient-visibility.ts"), {
    assertPatientVisible: async () => (ocultarPaciente ? new Response(JSON.stringify({ error: "Paciente no visible" }), { status: 403 }) : null), relatedPatientVisibilityAnd: () => [], patientVisibilityAnd: () => [], canSeePatient: () => true,
  }],
  [src("lib/audit.ts"), { logMutation: async (o: any) => { movimientos.push(o); }, logAudit: async () => {} }],
  [src("lib/cache/revalidate.ts"), { revalidateAfter: () => {} }],
  [src("lib/factura-mp/servicio.server.ts"), { cerrarLinksDeFactura: async () => {} }],
  [src("lib/anticipos/panel.server.ts"), { cerrarAnticiposDePanel: async () => {} }],
  [src("lib/cobro-automatico/servicio.server.ts"), { frenoCobroDoble: async () => ({ bloquear: false }), CODIGO_YA_COBRADO: "COBRO_AUTOMATICO_YA_COBRADO" }],
]);
const M = Module as unknown as { _load: (r: string, p: unknown, m: boolean) => unknown; _resolveFilename: (r: string, p: unknown, m: boolean) => string };
const cargaOriginal = M._load;
M._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === "server-only" || request === "client-only") return {};
  if (request === "next/cache") return { revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f };
  try {
    const r = M._resolveFilename(request, parent, isMain);
    if (DOBLES.has(r)) return DOBLES.get(r);
  } catch { /* lo resuelve el cargador de siempre */ }
  return cargaOriginal.call(this, request, parent, isMain);
};

// ── Lo que se prueba (import dinámico: después del parche) ───────────────
type Rutas = {
  cobrar: typeof import("@/app/api/invoices/[id]/route")["POST"];
  abonar: typeof import("@/app/api/invoices/[id]/abonar/route")["POST"];
  personasGet: typeof import("@/app/api/payments/pagadores/route")["GET"];
  personasPost: typeof import("@/app/api/payments/pagadores/route")["POST"];
  personaPatch: typeof import("@/app/api/payments/pagadores/[guardianId]/route")["PATCH"];
  personaDelete: typeof import("@/app/api/payments/pagadores/[guardianId]/route")["DELETE"];
  facturaGet: typeof import("@/app/api/invoices/[id]/pagadores/route")["GET"];
  facturaPut: typeof import("@/app/api/invoices/[id]/pagadores/route")["PUT"];
};
let R: Rutas;
let prisma: typeof import("@/lib/prisma")["prisma"];
let db: typeof import("../pagadores-db");
let pdf: typeof import("../print-pdf");
let textoPdf: typeof import("@/lib/pdf/__tests__/_texto-del-pdf")["textoVisiblePorPagina"];
let NextRequest: typeof import("next/server")["NextRequest"];

const sufijo = Date.now().toString(36);
// Ids con forma de cuid, como los de la app y los importados (la ruta valida uuid|cuid).
const cid = (etiqueta: string) => `c${etiqueta}${sufijo}`.padEnd(25, "0").slice(0, 25);
const A = { clinic: cid("cla"), patient: cid("paa"), hermano: cid("pah"), user: cid("usa") };
const B = { clinic: cid("clb"), patient: cid("pab"), user: cid("usb") };
let factura1 = "";
let factura2 = "";

const sesionDe = (c: { clinic: string; user: string }, role = "ADMIN") => ({ clinicId: c.clinic, userId: c.user, role, permissionsOverride: [], clinic: { timezone: "America/Mexico_City" } });
const pedir = (url: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}) });
const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
const json = async (r: Response) => ({ status: r.status, body: await r.json() });

async function nuevaFactura(clinicId: string, patientId: string, folio: string, total: number) {
  const f = await prisma.invoice.create({
    data: { clinicId, patientId, invoiceNumber: folio, items: [{ description: "Ortodoncia — mensualidad", quantity: 1, unitPrice: total, total }], subtotal: total, total, balance: total, status: "PENDING" as any },
    select: { id: true },
  });
  return f.id;
}

before(async () => {
  if (SALTAR) return;
  ({ NextRequest } = await import("next/server"));
  ({ prisma } = await import("@/lib/prisma"));
  db = await import("../pagadores-db");
  pdf = await import("../print-pdf");
  ({ textoVisiblePorPagina: textoPdf } = await import("@/lib/pdf/__tests__/_texto-del-pdf"));
  R = {
    cobrar: (await import("@/app/api/invoices/[id]/route")).POST,
    abonar: (await import("@/app/api/invoices/[id]/abonar/route")).POST,
    personasGet: (await import("@/app/api/payments/pagadores/route")).GET,
    personasPost: (await import("@/app/api/payments/pagadores/route")).POST,
    personaPatch: (await import("@/app/api/payments/pagadores/[guardianId]/route")).PATCH,
    personaDelete: (await import("@/app/api/payments/pagadores/[guardianId]/route")).DELETE,
    facturaGet: (await import("@/app/api/invoices/[id]/pagadores/route")).GET,
    facturaPut: (await import("@/app/api/invoices/[id]/pagadores/route")).PUT,
  };
  for (const c of [A, B]) {
    await prisma.clinic.create({ data: { id: c.clinic, name: `Clínica ${c.clinic}`, slug: c.clinic, specialty: "dental", trialEndsAt: new Date(Date.now() + 864e5) } as any });
    await prisma.user.create({ data: { id: c.user, supabaseId: c.user, clinicId: c.clinic, email: `${c.user}@prueba.local`, firstName: "Dra", lastName: "Prueba" } as any });
  }
  await prisma.patient.create({ data: { id: A.patient, clinicId: A.clinic, patientNumber: "P-1", firstName: "Luis", lastName: "Pérez", rfcPaciente: "PELU100101XY1", razonSocialPac: "LUIS PEREZ", regimenFiscalPac: "605", cpPaciente: "01000" } as any });
  await prisma.patient.create({ data: { id: A.hermano, clinicId: A.clinic, patientNumber: "P-2", firstName: "Sofía", lastName: "Pérez" } as any });
  await prisma.patient.create({ data: { id: B.patient, clinicId: B.clinic, patientNumber: "P-1", firstName: "Otra", lastName: "Clínica" } as any });
  factura1 = await nuevaFactura(A.clinic, A.patient, `F-${sufijo}-1`, 3000);
  factura2 = await nuevaFactura(A.clinic, A.patient, `F-${sufijo}-2`, 1000);
  db._olvidarSondaPagadores();
});

after(async () => {
  if (SALTAR) return;
  await prisma.$disconnect();
});

test("la sonda ve el SQL solo cuando está pegado", { skip: SALTAR }, async () => {
  assert.equal((await db.estadoPagadores()).activo, CON_SQL);
});

test("pagador por defecto = paciente: el cobro de siempre, sin pagador", { skip: SALTAR }, async () => {
  sesion = sesionDe(A);
  const r = await json(await R.cobrar(pedir(`/api/invoices/${factura1}`, "POST", { amount: 500, method: "cash" }), params({ id: factura1 })));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const pagos = await prisma.payment.findMany({ where: { invoiceId: factura1 }, select: { id: true } });
  assert.equal(pagos.length, 1);
  assert.equal((await db.pagadoresDePagos(A.clinic, pagos.map((p) => p.id))).size, 0);
  const mov = movimientos.at(-1)!;
  assert.match(mov.texto ?? "", /^Registró un pago de \$500(\.00)? en la factura F-/);
  assert.ok(!/pagó/.test(mov.texto ?? ""), "sin «(pagó …)»");
});

if (!CON_SQL) {
  test("SIN el SQL: la sección dice que falta, el alta se niega y elegir a alguien NO rompe el cobro", { skip: SALTAR }, async () => {
    sesion = sesionDe(A);
    const lista = await json(await R.personasGet(pedir(`/api/payments/pagadores?patientId=${A.patient}`, "GET")));
    assert.deepEqual(lista, { status: 200, body: { activo: false, personas: [] } });
    const alta = await R.personasPost(pedir("/api/payments/pagadores", "POST", { patientId: A.patient, nombre: "María Pérez", parentesco: "madre" }));
    assert.equal(alta.status, 409);
    // Un tutor que ya existía (pediatría) y alguien lo manda como pagador desde una pestaña vieja:
    const g = await prisma.guardian.create({ data: { clinicId: A.clinic, patientId: A.patient, fullName: "Tutor viejo", parentesco: "padre" as any, phone: "5511111111", createdBy: A.user } });
    const r = await json(await R.cobrar(pedir(`/api/invoices/${factura1}`, "POST", { amount: 100, method: "cash", pagadorId: g.id }), params({ id: factura1 })));
    assert.equal(r.status, 200, "el cobro sale como hoy");
    const f = await json(await R.facturaGet(pedir(`/api/invoices/${factura1}/pagadores`, "GET"), params({ id: factura1 })));
    assert.equal(f.body.activo, false);
    assert.deepEqual(f.body.porPago, {});
    const out = await pdf.buildInvoicePrintPdf(factura1, A.clinic);
    const texto = textoPdf(out!.buffer).join("\n");
    assert.ok(!/Recibimos de/.test(texto), "el comprobante sale como siempre");
  });
}

if (CON_SQL) {
  let mama = "";
  let papa = "";
  let respOrto = "";

  test("alta, edición y lista: el responsable de ortodoncia (capturado en un hermano) también sale", { skip: SALTAR }, async () => {
    sesion = sesionDe(A);
    const alta = await json(await R.personasPost(pedir("/api/payments/pagadores", "POST", {
      patientId: A.patient, nombre: "María Pérez", parentesco: "madre", telefono: "55 1234 5678", correo: "maria@ejemplo.mx",
      rfc: "PEMM800101AB1", razonSocial: "MARIA PEREZ MARTINEZ", regimen: "612", cp: "06600",
    })));
    assert.equal(alta.status, 200, JSON.stringify(alta.body));
    mama = alta.body.persona.id;
    const g = await prisma.guardian.findUnique({ where: { id: mama } });
    assert.equal(g?.esResponsableLegal, false, "no pasa a recibir recordatorios");
    assert.equal(g?.principal, false);
    const p2 = await json(await R.personasPost(pedir("/api/payments/pagadores", "POST", { patientId: A.patient, nombre: "Juan Pérez", parentesco: "padre" })));
    papa = p2.body.persona.id;
    const mal = await json(await R.personasPost(pedir("/api/payments/pagadores", "POST", { patientId: A.patient, nombre: "X", rfc: "PEMM800101AB1", regimen: "601" })));
    assert.equal(mal.status, 400);

    // El responsable de pago del caso de ortodoncia, dado de alta en el HERMANO (alta del caso).
    const resp = await prisma.guardian.create({ data: { clinicId: A.clinic, patientId: A.hermano, fullName: "Rosa Gómez", parentesco: "abuela" as any, phone: "5599999999", createdBy: A.user } });
    respOrto = resp.id;
    const diag = `dx_${sufijo}`;
    await prisma.$executeRaw`INSERT INTO "orthodontic_diagnoses" ("id","patientId","clinicId","diagnosedById","angleClassRight","angleClassLeft","overbiteMm","overbitePercentage","overjetMm","dentalPhase","clinicalSummary","updatedAt")
      VALUES (${diag}, ${A.patient}, ${A.clinic}, ${A.user}, 'ASYMMETRIC', 'ASYMMETRIC', 1, 10, 1, 'DECIDUOUS', 'x', now())`;
    await prisma.$executeRaw`INSERT INTO "orthodontic_treatment_plans" ("id","diagnosisId","patientId","clinicId","technique","estimatedDurationMonths","totalCostMxn","anchorageType","treatmentObjectives","retentionPlanText","updatedAt","status","responsibleGuardianId")
      VALUES (${`pl_${sufijo}`}, ${diag}, ${A.patient}, ${A.clinic}, 'CERAMIC_BRACKETS', 12, 30000, 'COMPOUND', 'AESTHETIC_AND_FUNCTIONAL', 'x', now(), 'IN_PROGRESS', ${resp.id})`;

    const lista = await json(await R.personasGet(pedir(`/api/payments/pagadores?patientId=${A.patient}`, "GET")));
    assert.equal(lista.body.activo, true);
    const ids = lista.body.personas.map((p: any) => p.id);
    assert.equal(ids[0], respOrto, "el responsable de ortodoncia, primero");
    assert.ok(ids.includes(mama) && ids.includes(papa));
    const rosa = lista.body.personas[0];
    assert.equal(rosa.responsableOrtodoncia, true);
    assert.equal(rosa.delPaciente, false, "es del hermano: no se da de baja desde aquí");
    const m = lista.body.personas.find((p: any) => p.id === mama);
    assert.deepEqual(m.fiscales, { rfc: "PEMM800101AB1", nombre: "MARIA PEREZ MARTINEZ", regimen: "612", cp: "06600" });
    assert.equal(m.telefono, "5512345678");

    const ed = await json(await R.personaPatch(pedir(`/api/payments/pagadores/${papa}`, "PATCH", { patientId: A.patient, nombre: "Juan Pérez L.", parentesco: "otro", relacion: "Pareja de la mamá" }), params({ guardianId: papa })));
    assert.equal(ed.status, 200, JSON.stringify(ed.body));
    assert.equal(ed.body.persona.parentescoTexto, "Pareja de la mamá");
    assert.ok(movimientos.some((x) => x.entityType === "ped-guardian" && x.action === "create" && x.categoria === "dinero" && /Agregó a María Pérez \(madre\)/.test(x.texto ?? "")));
    assert.ok(movimientos.some((x) => x.action === "update" && /Actualizó a Juan Pérez L\. \(Pareja de la mamá\)/.test(x.texto ?? "")));
  });

  test("otra clínica no ve ni usa a la persona", { skip: SALTAR }, async () => {
    sesion = sesionDe(B);
    // Con el paciente de A desde la sesión de B: el paciente no existe para B.
    assert.equal((await R.personasGet(pedir(`/api/payments/pagadores?patientId=${A.patient}`, "GET"))).status, 404);
    assert.equal((await R.personaPatch(pedir(`/api/payments/pagadores/${mama}`, "PATCH", { patientId: A.patient, nombre: "Hackeo" }), params({ guardianId: mama }))).status, 404);
    // Con su propio paciente y la persona de A: no está en su lista.
    assert.equal((await R.personaPatch(pedir(`/api/payments/pagadores/${mama}`, "PATCH", { patientId: B.patient, nombre: "Hackeo" }), params({ guardianId: mama }))).status, 404);
    assert.equal((await R.personaDelete(pedir(`/api/payments/pagadores/${mama}?patientId=${B.patient}`, "DELETE"), params({ guardianId: mama }))).status, 404);
    const fB = await nuevaFactura(B.clinic, B.patient, `FB-${sufijo}`, 500);
    const r = await json(await R.cobrar(pedir(`/api/invoices/${fB}`, "POST", { amount: 100, method: "cash", pagadorId: mama }), params({ id: fB })));
    assert.equal(r.status, 400, "no se cobra a nombre de una persona de otra clínica");
    assert.equal(await prisma.payment.count({ where: { invoiceId: fB } }), 0, "y no se registró nada");
    // Y desde A, con la persona de A pero en una factura de B: la factura no existe para A.
    sesion = sesionDe(A);
    assert.equal((await R.cobrar(pedir(`/api/invoices/${fB}`, "POST", { amount: 100, method: "cash", pagadorId: mama }), params({ id: fB }))).status, 404);
    const g = await prisma.guardian.findUnique({ where: { id: mama } });
    assert.equal(g?.fullName, "María Pérez", "nadie la editó");
  });

  test("pago de otra persona: queda ligado (id + copia del nombre), Movimientos, recibo PDF y lista de pagos", { skip: SALTAR }, async () => {
    sesion = sesionDe(A, "RECEPTIONIST");
    const r = await json(await R.cobrar(pedir(`/api/invoices/${factura1}`, "POST", { amount: 1500, method: "transfer", reference: "SPEI-1", pagadorId: mama }), params({ id: factura1 })));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const ultimo = await prisma.payment.findFirst({ where: { invoiceId: factura1 }, orderBy: { paidAt: "desc" }, select: { id: true } });
    const fila = await prisma.$queryRaw<any[]>`SELECT * FROM "payment_payers" WHERE "paymentId" = ${ultimo!.id}`;
    assert.equal(fila.length, 1);
    assert.equal(fila[0].clinicId, A.clinic);
    assert.equal(fila[0].guardianId, mama);
    assert.equal(fila[0].nombre, "María Pérez");
    assert.equal(fila[0].parentesco, "madre");
    assert.match(movimientos.at(-1)!.texto ?? "", /\(pagó María Pérez, madre\)$/);
    assert.equal(movimientos.at(-1)!.after.payment.pagadorId, mama);

    // Un segundo abono, de papá: por pago.
    await R.cobrar(pedir(`/api/invoices/${factura1}`, "POST", { amount: 200, method: "cash", pagadorId: papa }), params({ id: factura1 }));

    const f = await json(await R.facturaGet(pedir(`/api/invoices/${factura1}/pagadores`, "GET"), params({ id: factura1 })));
    assert.equal(Object.keys(f.body.porPago).length, 2);
    assert.equal(f.body.deLaFactura.tipo, "varios", "paciente + mamá + papá");

    // El comprobante: la factura sigue siendo del paciente; «Recibimos de …» y quién pagó cada abono.
    const out = await pdf.buildInvoicePrintPdf(factura1, A.clinic);
    const texto = textoPdf(out!.buffer).join("\n").replace(/\s+/g, " ");
    assert.match(texto, /PACIENTE ?Luis Pérez/i);
    // rev1: «pagos» (lo cobrado, no un neto) y el detalle libre tal como se tecleó.
    assert.match(texto, /Recibimos pagos de María Pérez \(madre\) por \$1,500\.00 y de Juan Pérez L\. \(Pareja de la mamá\) por \$200\.00, por el tratamiento de Luis Pérez\./);
    assert.match(texto, /Recibimos de María Pérez \(madre\)/);
    // Caja lee el mismo mapa: solo los cobros que no pagó el paciente, y solo de SU clínica.
    const todos = await prisma.payment.findMany({ where: { invoiceId: factura1 }, select: { id: true } });
    const caja = await db.pagadoresDePagosObjeto(A.clinic, todos.map((p) => p.id));
    assert.equal(Object.keys(caja).length, 2);
    assert.deepEqual(await db.pagadoresDePagosObjeto(B.clinic, todos.map((p) => p.id)), {}, "otra clínica no ve quién pagó");
    // Totales intactos.
    const inv = await prisma.invoice.findUnique({ where: { id: factura1 }, select: { paid: true, balance: true } });
    assert.equal(inv?.paid, 2200);
    assert.equal(inv?.balance, 800);
  });

  test("abonar con excedente: cada Payment de dinero real lleva a la persona; el traspaso a favor, no", { skip: SALTAR }, async () => {
    sesion = sesionDe(A);
    const r = await json(await R.abonar(pedir(`/api/invoices/${factura2}/abonar`, "POST", { amount: 2500, method: "cash", destino: factura1, pagadorId: mama }), params({ id: factura2 })));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const pagos = await prisma.payment.findMany({ where: { invoiceId: { in: [factura1, factura2] } }, select: { id: true, method: true, notes: true } });
    const por = await db.pagadoresDePagos(A.clinic, pagos.map((p) => p.id));
    const delCobro = pagos.filter((p) => (p.notes ?? "").includes(`#${r.body.cobro}`));
    assert.ok(delCobro.length >= 2);
    const dinero = delCobro.filter((p) => p.method !== "refund");
    const traspaso = pagos.filter((p) => p.method === "refund");
    assert.equal(dinero.length, 3, "factura cobrada + factura abonada + excedente a favor");
    assert.ok(traspaso.length >= 1, "hubo traspaso a saldo a favor");
    for (const p of dinero) assert.equal(por.get(p.id)?.guardianId, mama, `${p.method} ${p.notes}`);
    for (const p of traspaso) assert.equal(por.has(p.id), false, "el traspaso no es un pago de nadie");
  });

  test("CFDI: se precarga con los fiscales de quien pagó; guardar tras timbrar va a ELLA y el paciente queda intacto", { skip: SALTAR }, async () => {
    sesion = sesionDe(A);
    const solo = await nuevaFactura(A.clinic, A.patient, `F-${sufijo}-3`, 800);
    await R.cobrar(pedir(`/api/invoices/${solo}`, "POST", { amount: 800, method: "transfer", reference: "SPEI-2", pagadorId: mama }), params({ id: solo }));
    const f = await json(await R.facturaGet(pedir(`/api/invoices/${solo}/pagadores`, "GET"), params({ id: solo })));
    assert.equal(f.body.deLaFactura.tipo, "persona");
    const { receptorInicial } = await import("@/lib/orthodontics/receptor-responsable");
    const { responsableDesdePagador } = await import("../pagadores");
    const pre = receptorInicial({ rfc: "PELU100101XY1", nombre: "LUIS PEREZ", regimen: "605", cp: "01000" }, responsableDesdePagador(f.body.deLaFactura.pagador, f.body.personas));
    assert.deepEqual(pre.datos, { rfc: "PEMM800101AB1", nombre: "MARIA PEREZ MARTINEZ", regimen: "612", cp: "06600" });
    // Tras timbrar: el formulario manda los fiscales a la persona (PUT), no al paciente.
    const put = await R.facturaPut(pedir(`/api/invoices/${solo}/pagadores`, "PUT", { guardianId: mama, rfc: "PEMM800101AB1", nombre: "MARIA PEREZ M", regimen: "612", cp: "06601" }), params({ id: solo }));
    assert.equal(put.status, 200);
    const pac = await prisma.patient.findUnique({ where: { id: A.patient }, select: { rfcPaciente: true, razonSocialPac: true, regimenFiscalPac: true, cpPaciente: true } });
    assert.deepEqual(pac, { rfcPaciente: "PELU100101XY1", razonSocialPac: "LUIS PEREZ", regimenFiscalPac: "605", cpPaciente: "01000" });
    assert.deepEqual(await db.fiscalesDePersona(A.clinic, mama), { rfc: "PEMM800101AB1", nombre: "MARIA PEREZ M", regimen: "612", cp: "06601" }, "corrigió su razón social y CP");
    // Recepción no puede guardar fiscales (como timbrar).
    sesion = sesionDe(A, "RECEPTIONIST");
    assert.equal((await R.facturaPut(pedir(`/api/invoices/${solo}/pagadores`, "PUT", { guardianId: mama, rfc: "X" }), params({ id: solo }))).status, 403);
  });

  test("factura ya timbrada a X + abono de Y: el receptor timbrado no cambia y se avisa", { skip: SALTAR }, async () => {
    sesion = sesionDe(A);
    const timbrada = await nuevaFactura(A.clinic, A.patient, `F-${sufijo}-4`, 1000);
    await prisma.cfdiRecord.create({ data: { clinicId: A.clinic, invoiceId: timbrada, facturapiId: `fp_${sufijo}`, uuid: `uuid-${sufijo}`, receptor: { rfc: "PELU100101XY1", nombre: "LUIS PEREZ" }, conceptos: [], total: 1000 } });
    const r = await R.cobrar(pedir(`/api/invoices/${timbrada}`, "POST", { amount: 300, method: "cash", pagadorId: papa }), params({ id: timbrada }));
    assert.equal(r.status, 200, "no rompe el cobro");
    const f = await json(await R.facturaGet(pedir(`/api/invoices/${timbrada}/pagadores`, "GET"), params({ id: timbrada })));
    assert.deepEqual(f.body.receptorTimbrado, { nombre: "LUIS PEREZ", rfc: "PELU100101XY1" });
    const rec = await prisma.cfdiRecord.findFirst({ where: { invoiceId: timbrada }, select: { receptor: true } });
    assert.deepEqual(rec?.receptor, { rfc: "PELU100101XY1", nombre: "LUIS PEREZ" }, "el CFDI no se tocó");
    const { avisoReceptorYaTimbrado } = await import("../pagadores");
    assert.ok(avisoReceptorYaTimbrado({ receptorTimbrado: f.body.receptorTimbrado, pagador: { nombre: "Juan Pérez L." } }));
  });

  test("el recibo y el CFDI se le ofrecen a quien pagó (contacto de hoy)", { skip: SALTAR }, async () => {
    const c = await db.contactoDelPagador(A.clinic, { invoiceId: factura1 });
    // El último cobro con dinero de factura1 fue el abono que llegó desde factura2 (mamá).
    assert.equal(c?.nombre, "María Pérez");
    assert.equal(c?.telefono, "5512345678");
    assert.equal(c?.correo, "maria@ejemplo.mx");
  });

  // ═══════════════════════════════ rev1 (ws1-t11) ═══════════════════════════════

  test("rev1 MAYOR 1: el tutor principal no se quita ni se le cambia teléfono/correo; nombre y fiscales sí", { skip: SALTAR }, async () => {
    sesion = sesionDe(A, "RECEPTIONIST");
    const ana = await prisma.guardian.create({ data: { clinicId: A.clinic, patientId: A.patient, fullName: "Ana Ruiz", parentesco: "tutor_legal" as any, phone: "55 4444 3333", email: "ana@x.mx", principal: true, esResponsableLegal: true, createdBy: A.user } });
    const lista = await json(await R.personasGet(pedir(`/api/payments/pagadores?patientId=${A.patient}`, "GET")));
    assert.equal(lista.body.personas.find((p: any) => p.id === ana.id)?.tutorPrincipal, true);
    assert.equal(lista.body.personas.find((p: any) => p.id === mama)?.tutorPrincipal, false, "las de «Paga otra persona» no lo son");
    // Baja: 409.
    const baja = await json(await R.personaDelete(pedir(`/api/payments/pagadores/${ana.id}?patientId=${A.patient}`, "DELETE"), params({ guardianId: ana.id })));
    assert.equal(baja.status, 409);
    // rev2 B: el texto no promete una ficha que no existe.
    assert.equal(baja.body.error, "A este contacto le llegan los avisos de saldo; su teléfono y correo no se cambian aquí.");
    // Cambiar el teléfono (o el correo): 409 y no se toca nada.
    const tel = await R.personaPatch(pedir(`/api/payments/pagadores/${ana.id}`, "PATCH", { patientId: A.patient, nombre: "Ana Ruiz", parentesco: "tutor_legal", telefono: "5599999999", correo: "ana@x.mx" }), params({ guardianId: ana.id }));
    assert.equal(tel.status, 409);
    const correo = await R.personaPatch(pedir(`/api/payments/pagadores/${ana.id}`, "PATCH", { patientId: A.patient, nombre: "Ana Ruiz", parentesco: "tutor_legal", telefono: "5544443333", correo: "otra@x.mx" }), params({ guardianId: ana.id }));
    assert.equal(correo.status, 409);
    // Nombre y fiscales (el formulario del tutor no manda teléfono ni correo): 200, y su contacto queda TAL CUAL.
    const ok = await json(await R.personaPatch(pedir(`/api/payments/pagadores/${ana.id}`, "PATCH", { patientId: A.patient, nombre: "Ana Ruiz Gómez", parentesco: "tutor_legal", rfc: "RUGA800101AB1", razonSocial: "ANA RUIZ GOMEZ", regimen: "605", cp: "06600" }), params({ guardianId: ana.id })));
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const g = await prisma.guardian.findUnique({ where: { id: ana.id } });
    assert.equal(g?.fullName, "Ana Ruiz Gómez");
    assert.equal(g?.phone, "55 4444 3333", "ni el formato se reescribe");
    assert.equal(g?.email, "ana@x.mx");
    assert.equal(g?.principal, true);
    assert.equal(g?.esResponsableLegal, true);
    assert.equal(g?.deletedAt, null);
    assert.equal((await db.fiscalesDePersona(A.clinic, ana.id)).rfc, "RUGA800101AB1");
    // Mandar el MISMO teléfono con otro formato no es cambiarlo.
    const igual = await R.personaPatch(pedir(`/api/payments/pagadores/${ana.id}`, "PATCH", { patientId: A.patient, nombre: "Ana Ruiz Gómez", parentesco: "tutor_legal", telefono: "5544443333", correo: "ANA@x.mx" }), params({ guardianId: ana.id }));
    assert.equal(igual.status, 200);
    // Una persona de «Paga otra persona» (no tutora) sí cambia su teléfono.
    const papaTel = await R.personaPatch(pedir(`/api/payments/pagadores/${papa}`, "PATCH", { patientId: A.patient, nombre: "Juan Pérez L.", parentesco: "otro", relacion: "Pareja de la mamá", telefono: "", correo: "" }), params({ guardianId: papa }));
    assert.equal(papaTel.status, 200);
  });

  test("rev1 #2: quien pagó SIN teléfono no tapa al responsable de ortodoncia", { skip: SALTAR }, async () => {
    sesion = sesionDe(A);
    const sinTel = await nuevaFactura(A.clinic, A.patient, `F-${sufijo}-5`, 400);
    await R.cobrar(pedir(`/api/invoices/${sinTel}`, "POST", { amount: 400, method: "cash", pagadorId: papa }), params({ id: sinTel }));
    const pag = await db.contactoDelPagador(A.clinic, { invoiceId: sinTel });
    assert.equal(pag?.nombre, "Juan Pérez L.");
    assert.equal(pag?.telefono, null);
    const { contactoDelResponsableDeLaFactura } = await import("@/lib/orthodontics/responsable-telefono-db");
    const { contactoConCanal } = await import("../pagadores");
    const orto = await contactoDelResponsableDeLaFactura(A.clinic, sinTel);
    const elegido = contactoConCanal(pag, orto, "telefono");
    assert.equal(elegido?.nombre, "Rosa Gómez", "el WhatsApp va al responsable de ortodoncia, como hoy");
    assert.equal(elegido?.telefono, "5599999999");
  });

  test("rev1 #3: guardar fiscales con el RFC del paciente → 409 y la persona queda igual", { skip: SALTAR }, async () => {
    sesion = sesionDe(A);
    const antes = await db.fiscalesDePersona(A.clinic, mama);
    const r = await json(await R.facturaPut(pedir(`/api/invoices/${factura1}/pagadores`, "PUT", { guardianId: mama, rfc: "pelu100101xy1", nombre: "LUIS PEREZ", regimen: "605", cp: "01000" }), params({ id: factura1 })));
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "RECEPTOR_NO_ES_DE_LA_PERSONA");
    assert.deepEqual(await db.fiscalesDePersona(A.clinic, mama), antes);
    const generico = await R.facturaPut(pedir(`/api/invoices/${factura1}/pagadores`, "PUT", { guardianId: mama, rfc: "XAXX010101000", nombre: "PUBLICO EN GENERAL", regimen: "616", cp: "01000" }), params({ id: factura1 }));
    assert.equal(generico.status, 409);
  });

  test("rev2 A: el PUT guarda solo si lo timbrado sigue siendo de la persona; B: el responsable de ortodoncia se cambia en el caso", { skip: SALTAR }, async () => {
    sesion = sesionDe(A);
    // Juan (sin RFC guardado): un tercero tecleado encima → 409 y nada cambia.
    const antes = await db.fiscalesDePersona(A.clinic, papa);
    const tercero = await json(await R.facturaPut(pedir(`/api/invoices/${factura1}/pagadores`, "PUT", { guardianId: papa, rfc: "GOMR700101AB1", nombre: "ROSA GOMEZ", regimen: "605", cp: "01000" }), params({ id: factura1 })));
    assert.equal(tercero.status, 409);
    assert.equal(tercero.body.code, "RECEPTOR_NO_ES_DE_LA_PERSONA");
    assert.deepEqual(await db.fiscalesDePersona(A.clinic, papa), antes);
    // Con SU nombre (sin RFC guardado): sí.
    const suyo = await R.facturaPut(pedir(`/api/invoices/${factura1}/pagadores`, "PUT", { guardianId: papa, rfc: "PELJ800101AB1", nombre: "juan pérez l.", regimen: "605", cp: "01000" }), params({ id: factura1 }));
    assert.equal(suyo.status, 200);
    assert.equal((await db.fiscalesDePersona(A.clinic, papa)).rfc, "PELJ800101AB1");
    // Desde ahora su RFC es ése: otro RFC con su mismo nombre ya no entra.
    const otroRfc = await R.facturaPut(pedir(`/api/invoices/${factura1}/pagadores`, "PUT", { guardianId: papa, rfc: "PELJ800101AB9", nombre: "JUAN PEREZ L.", regimen: "605", cp: "01000" }), params({ id: factura1 }));
    assert.equal(otroRfc.status, 409);
    // B: al responsable de ortodoncia (Rosa) el 409 le dice dónde sí se cambia.
    const rosa = await json(await R.personaPatch(pedir(`/api/payments/pagadores/${respOrto}`, "PATCH", { patientId: A.patient, nombre: "Rosa Gómez", parentesco: "abuela", telefono: "5500000000", correo: "" }), params({ guardianId: respOrto })));
    assert.equal(rosa.status, 409);
    assert.equal(rosa.body.error, "A este contacto le llegan los avisos de saldo; su teléfono y correo se cambian en el caso de ortodoncia.");
  });

  test("rev1 #4: un reembolso NO se resta de la frase, que dice «pagos» (lo cobrado)", { skip: SALTAR }, async () => {
    const f = await nuevaFactura(A.clinic, A.patient, `F-${sufijo}-6`, 1500);
    sesion = sesionDe(A);
    await R.cobrar(pedir(`/api/invoices/${f}`, "POST", { amount: 1500, method: "transfer", reference: "SPEI-9", pagadorId: mama }), params({ id: f }));
    await prisma.payment.create({ data: { invoiceId: f, amount: 1000, method: "refund", refundMethod: "transfer", notes: "Reembolso" } });
    const out = await pdf.buildInvoicePrintPdf(f, A.clinic);
    const texto = textoPdf(out!.buffer).join("\n").replace(/\s+/g, " ");
    assert.match(texto, /Recibimos pagos de María Pérez \(madre\) por \$1,500\.00, por el tratamiento de Luis Pérez\./);
    assert.match(texto, /Reembolso \(por transferencia\)/, "el reembolso sale en su propio renglón");
  });

  test("rev1 #7: pagadoPor/pagadorId en el after del adelanto de ortodoncia y en las líneas «Abonó…»", { skip: SALTAR }, async () => {
    sesion = sesionDe(A);
    // «Abonó …» de la factura destino al abonar (el cobro con abono de arriba lo hizo María).
    const abono = movimientos.find((x) => /^Abonó .* a la factura .*parte del cobro/.test(x.texto ?? ""));
    assert.ok(abono, "hay línea «Abonó …»");
    assert.match(abono!.texto ?? "", /\(pagó María Pérez, madre\)$/);
    assert.equal(abono!.after.payment.pagadorId, mama);
    // Adelanto de ortodoncia: la factura principal del caso.
    const principal = await nuevaFactura(A.clinic, A.patient, `F-${sufijo}-7`, 1000);
    await prisma.$executeRaw`UPDATE "orthodontic_treatment_plans" SET "invoiceId" = ${principal} WHERE "id" = ${`pl_${sufijo}`}`;
    const saldoOrto = (await import("@/app/api/invoices/[id]/saldo-orto/route")).POST;
    const r = await json(await saldoOrto(pedir(`/api/invoices/${principal}/saldo-orto`, "POST", { accion: "adelanto", amount: 600, method: "cash", pagadorId: mama }), params({ id: principal })));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const mov = movimientos.filter((x) => x.entityType === "invoice" && /Registró un pago de \$600/.test(x.texto ?? "")).at(-1);
    assert.ok(mov, "hay movimiento del adelanto");
    assert.match(mov!.texto ?? "", /\(pagó María Pérez, madre\)$/);
    assert.equal(mov!.after.payment.pagadoPor, "María Pérez");
    assert.equal(mov!.after.payment.pagadorId, mama);
    const pago = await prisma.payment.findFirst({ where: { invoiceId: principal }, select: { id: true } });
    assert.equal((await db.pagadoresDePagos(A.clinic, [pago!.id])).get(pago!.id)?.guardianId, mama);
  });

  test("baja lógica: no se borra; recibos viejos siguen con su nombre; ya no se puede elegir", { skip: SALTAR }, async () => {
    sesion = sesionDe(A);
    // El responsable de ortodoncia (de un hermano) no se da de baja desde aquí.
    assert.equal((await R.personaDelete(pedir(`/api/payments/pagadores/${respOrto}?patientId=${A.patient}`, "DELETE"), params({ guardianId: respOrto }))).status, 409, "está en la lista de A, pero se capturó en el hermano");
    const baja = await R.personaDelete(pedir(`/api/payments/pagadores/${mama}?patientId=${A.patient}`, "DELETE"), params({ guardianId: mama }));
    assert.equal(baja.status, 200);
    const g = await prisma.guardian.findUnique({ where: { id: mama } });
    assert.ok(g && g.deletedAt, "la fila sigue, con deletedAt");
    const lista = await json(await R.personasGet(pedir(`/api/payments/pagadores?patientId=${A.patient}`, "GET")));
    assert.ok(!lista.body.personas.some((p: any) => p.id === mama));
    const out = await pdf.buildInvoicePrintPdf(factura1, A.clinic);
    assert.match(textoPdf(out!.buffer).join("\n").replace(/\s+/g, " "), /Recibimos de María Pérez \(madre\)/, "el recibo viejo no cambia");
    const r = await R.cobrar(pedir(`/api/invoices/${factura1}`, "POST", { amount: 10, method: "cash", pagadorId: mama }), params({ id: factura1 }));
    assert.equal(r.status, 400, "ya no se cobra a su nombre");
    assert.equal(await db.contactoDelPagador(A.clinic, { invoiceId: factura1 }), null, "ni se le ofrece el recibo");
  });
}

// ── fix-ids (ws1-t11): ids escritos a mano, como los de los datos de prueba de producción ──
// panel.108 dio «Paciente inválido» con `prueba-orto-pac-02`: la validación solo aceptaba
// uuid/cuid. Si la base local ya tiene el id de una corrida anterior, se le pone sufijo (sigue
// siendo un id con guiones, que es lo que se prueba).
test("ids escritos a mano (prueba-orto-pac-02…): alta de persona, elegirla en un pago y recibo", { skip: SALTAR }, async () => {
  sesion = sesionDe(A);
  const libre = async (base: string, existe: (id: string) => Promise<unknown>) => ((await existe(base)) ? `${base}-${sufijo}` : base);
  const pac = await libre("prueba-orto-pac-02", (id) => prisma.patient.findUnique({ where: { id } }));
  const inv = await libre("prueba-orto-inv-02", (id) => prisma.invoice.findUnique({ where: { id } }));
  const pay = await libre("prueba-orto-pay-02-01", (id) => prisma.payment.findUnique({ where: { id } }));
  const tut = await libre("prueba-orto-guardian-08", (id) => prisma.guardian.findUnique({ where: { id } }));
  await prisma.patient.create({ data: { id: pac, clinicId: A.clinic, patientNumber: "P-PRUEBA-02", firstName: "Diego", lastName: "Hernández" } as any });
  await prisma.invoice.create({
    data: { id: inv, clinicId: A.clinic, patientId: pac, invoiceNumber: `F-${sufijo}-PO2`, items: [{ description: "Ortodoncia — mensualidad", quantity: 1, unitPrice: 2000, total: 2000 }], subtotal: 2000, total: 2000, balance: 1900, paid: 100, status: "PARTIAL" as any },
  });
  await prisma.payment.create({ data: { id: pay, invoiceId: inv, amount: 100, method: "cash" } });
  await prisma.guardian.create({ data: { id: tut, clinicId: A.clinic, patientId: pac, fullName: "Laura Hernández", parentesco: "madre" as any, phone: "5522223333", createdBy: A.user } });

  const lista = await json(await R.personasGet(pedir(`/api/payments/pagadores?patientId=${pac}`, "GET")));
  assert.equal(lista.status, 200, `antes: 400 «Paciente inválido» — ${JSON.stringify(lista.body)}`);
  assert.equal(lista.body.activo, CON_SQL);
  const f0 = await json(await R.facturaGet(pedir(`/api/invoices/${inv}/pagadores`, "GET"), params({ id: inv })));
  assert.equal(f0.status, 200, JSON.stringify(f0.body));

  const alta = await json(await R.personasPost(pedir("/api/payments/pagadores", "POST", { patientId: pac, nombre: "Pedro Hernández", parentesco: "padre", telefono: "5544445555" })));
  if (!CON_SQL) {
    assert.equal(alta.status, 409, "sin el SQL el alta se niega como siempre (no 400)");
    const r = await json(await R.cobrar(pedir(`/api/invoices/${inv}`, "POST", { amount: 100, method: "cash", pagadorId: tut }), params({ id: inv })));
    assert.equal(r.status, 200, `el cobro sale como hoy — ${JSON.stringify(r.body)}`);
    return;
  }
  assert.equal(alta.status, 200, JSON.stringify(alta.body));
  const pedro = alta.body.persona.id as string;
  assert.ok(lista.body.personas.some((p: any) => p.id === tut), "el tutor con id escrito a mano sale en la lista");

  // Editar al tutor con id escrito a mano (no es principal ni responsable: edición completa).
  const ed = await json(await R.personaPatch(pedir(`/api/payments/pagadores/${tut}`, "PATCH", { patientId: pac, nombre: "Laura Hernández R.", parentesco: "madre", telefono: "5522223333", correo: "" }), params({ guardianId: tut })));
  assert.equal(ed.status, 200, JSON.stringify(ed.body));

  // Elegir a cada uno en un pago (rutas de cobrar y abonar).
  const c1 = await json(await R.cobrar(pedir(`/api/invoices/${inv}`, "POST", { amount: 500, method: "cash", pagadorId: pedro }), params({ id: inv })));
  assert.equal(c1.status, 200, JSON.stringify(c1.body));
  const c2 = await json(await R.abonar(pedir(`/api/invoices/${inv}/abonar`, "POST", { amount: 300, method: "transfer", reference: "SPEI-PO2", pagadorId: tut }), params({ id: inv })));
  assert.equal(c2.status, 200, JSON.stringify(c2.body));
  const pagos = await prisma.payment.findMany({ where: { invoiceId: inv }, select: { id: true } });
  const quien = await db.pagadoresDePagosObjeto(A.clinic, pagos.map((p) => p.id));
  assert.deepEqual(Object.values(quien).map((x: any) => x.guardianId).sort(), [pedro, tut].sort());

  const f = await json(await R.facturaGet(pedir(`/api/invoices/${inv}/pagadores`, "GET"), params({ id: inv })));
  assert.equal(Object.keys(f.body.porPago).length, 2);
  // Guardar fiscales tras timbrar, con el id escrito a mano (no 400; su nombre → se guarda).
  const put = await R.facturaPut(pedir(`/api/invoices/${inv}/pagadores`, "PUT", { guardianId: tut, rfc: "HERL800101AB1", nombre: "LAURA HERNÁNDEZ R.", regimen: "605", cp: "01000" }), params({ id: inv }));
  assert.equal(put.status, 200);

  const out = await pdf.buildInvoicePrintPdf(inv, A.clinic);
  const texto = textoPdf(out!.buffer).join("\n").replace(/\s+/g, " ");
  assert.match(texto, /Recibimos pagos de .*Pedro Hernández \(padre\) por \$500\.00.*Laura Hernández R\. \(madre\) por \$300\.00|Recibimos pagos de .*Laura Hernández R\. \(madre\) por \$300\.00.*Pedro Hernández \(padre\) por \$500\.00/);
  assert.match(texto, /Recibimos de Pedro Hernández \(padre\)/);

  // Lo malo sigue fuera.
  for (const malo of ["a b", "x'--", "a/b", "x".repeat(65)]) {
    assert.equal((await R.personasGet(pedir(`/api/payments/pagadores?patientId=${encodeURIComponent(malo)}`, "GET"))).status, 400, malo);
    assert.equal((await R.cobrar(pedir(`/api/invoices/${inv}`, "POST", { amount: 1, method: "cash", pagadorId: malo }), params({ id: inv }))).status, 400, malo);
  }
});

test("selector: GET de la factura en paralelo — paciente oculto → 403 sin datos; otra clínica → 404; visible → 200", { skip: SALTAR }, async () => {
  sesion = sesionDe(A);
  ocultarPaciente = true;
  try {
    const oculto = await json(await R.facturaGet(pedir(`/api/invoices/${factura1}/pagadores`, "GET"), params({ id: factura1 })));
    assert.equal(oculto.status, 403);
    assert.equal(oculto.body.personas, undefined, "nada de la lista con el paciente oculto");
    assert.equal(oculto.body.porPago, undefined);
  } finally { ocultarPaciente = false; }
  sesion = sesionDe(B);
  assert.equal((await R.facturaGet(pedir(`/api/invoices/${factura1}/pagadores`, "GET"), params({ id: factura1 }))).status, 404);
  sesion = sesionDe(A);
  const ok = await json(await R.facturaGet(pedir(`/api/invoices/${factura1}/pagadores`, "GET"), params({ id: factura1 })));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.activo, CON_SQL);
  assert.equal(ok.body.patientId, A.patient);
  assert.ok(Array.isArray(ok.body.personas));
  if (!CON_SQL) assert.deepEqual(ok.body.personas, []);
});


// ── ws1-t12 (m3): /abonar con un pagadorId que no es del paciente (caso de la revisión de t12) ──
test("rev-selector: /abonar rechaza pagadorId de otra clínica, de otro paciente, de la clínica o del paciente; acepta el del paciente", { skip: SALTAR || (!CON_SQL && "solo con el SQL") }, async () => {
  sesion = sesionDe(B);
  const pB = await json(await R.personasPost(pedir("/api/payments/pagadores", "POST", { patientId: B.patient, nombre: "Persona de B", parentesco: "madre" })));
  assert.equal(pB.status, 200, JSON.stringify(pB.body));
  sesion = sesionDe(A);
  const pH = await json(await R.personasPost(pedir("/api/payments/pagadores", "POST", { patientId: A.hermano, nombre: "Tía de Sofía", parentesco: "otro", relacion: "Tía" })));
  assert.equal(pH.status, 200, JSON.stringify(pH.body));
  const pA = await json(await R.personasPost(pedir("/api/payments/pagadores", "POST", { patientId: A.patient, nombre: "Abuelo de Luis", parentesco: "abuelo" })));
  assert.equal(pA.status, 200, JSON.stringify(pA.body));
  const f3 = await nuevaFactura(A.clinic, A.patient, `F-${sufijo}-r1`, 800);
  const f4 = await nuevaFactura(A.clinic, A.patient, `F-${sufijo}-r2`, 800);
  const casos: Array<[string, string]> = [
    ["persona de otra clínica", pB.body.persona.id],
    ["persona de otro paciente (el hermano)", pH.body.persona.id],
    ["id de la clínica", A.clinic],
    ["id del paciente", A.patient],
    ["id del hermano", A.hermano],
    ["id inventado", cid("zzz")],
    ["basura", "x' or 1=1 --"],
  ];
  for (const [quien, id] of casos) {
    const r = await json(await R.abonar(pedir(`/api/invoices/${f3}/abonar`, "POST", { amount: 1000, method: "cash", destino: f4, pagadorId: id }), params({ id: f3 })));
    assert.equal(r.status, 400, `${quien}: ${r.status} ${JSON.stringify(r.body)}`);
  }
  // Lo mismo desde «Abonar a otra factura» con «Pago que recibe ahora» (cobro de f4, destino f3).
  const r2 = await json(await R.abonar(pedir(`/api/invoices/${f4}/abonar`, "POST", { amount: 100, method: "cash", destino: f3, pagadorId: pH.body.persona.id }), params({ id: f4 })));
  assert.equal(r2.status, 400);
  assert.equal(await prisma.payment.count({ where: { invoiceId: { in: [f3, f4] } } }), 0, "no se registró ningún pago");
  // La persona del paciente sí: los dos Payment (esta factura y la de destino) quedan a su nombre.
  const ok = await json(await R.abonar(pedir(`/api/invoices/${f3}/abonar`, "POST", { amount: 1000, method: "cash", destino: f4, pagadorId: pA.body.persona.id }), params({ id: f3 })));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const pagos = await prisma.payment.findMany({ where: { invoiceId: { in: [f3, f4] } }, select: { id: true } });
  assert.equal(pagos.length, 2);
  const quien = await db.pagadoresDePagos(A.clinic, pagos.map((p) => p.id));
  assert.equal(quien.size, 2);
  for (const v of quien.values()) assert.equal(v.guardianId, pA.body.persona.id);
});
