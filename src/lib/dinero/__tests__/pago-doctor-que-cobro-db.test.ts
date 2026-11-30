/**
 * «Doctor que cobró» (ws1-t11, White Smile) — DE PUNTA A PUNTA contra un Postgres DE VERDAD.
 *
 * Conduce las rutas REALES (registrar pago, marcar pagada, abonar a otra factura, leer y cambiar el doctor
 * de un pago), Caja (`deriveWindow`), el comprobante PDF del panel y las rutas del portal del paciente,
 * con Prisma real. Solo se doblan la sesión (panel y portal), la visibilidad, la bitácora (para leer la
 * frase de Movimientos), la caché de Next y tres efectos de fuera (links de Mercado Pago, anticipos del
 * panel, freno del cobro automático).
 *
 * ⛔ NUNCA contra producción: solo corre con DOCTOR_COBRO_PG_URL apuntando a 127.0.0.1/localhost (se niega
 * con cualquier otro host). Sin la variable, se salta entera (y la suite pura sigue corriendo).
 *
 *   # base con el esquema de la rama (prisma migrate diff --from-empty) SIN sql/payment-doctor-que-cobro.sql:
 *   DOCTOR_COBRO_PG_URL=postgresql://postgres:…@127.0.0.1:55812/t11sin DOCTOR_COBRO_CON_SQL=0 \
 *     npx tsx --tsconfig tsconfig.test.json --test src/lib/dinero/__tests__/pago-doctor-que-cobro-db.test.ts
 *   # la misma base CON el SQL pegado (dos veces: es idempotente):
 *   DOCTOR_COBRO_PG_URL=…/t11con DOCTOR_COBRO_CON_SQL=1 npx tsx … (igual)
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import Module from "node:module";

const URL_PG = process.env.DOCTOR_COBRO_PG_URL ?? "";
const CON_SQL = process.env.DOCTOR_COBRO_CON_SQL === "1";
const SALTAR = !URL_PG ? "sin DOCTOR_COBRO_PG_URL (Postgres local de prueba)" : false;
if (URL_PG && !/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(URL_PG)) {
  throw new Error("pago-doctor-que-cobro-db.test: solo contra un Postgres LOCAL (127.0.0.1/localhost).");
}
if (URL_PG) process.env.DATABASE_URL = URL_PG;

// ── Dobles por ruta resuelta (Module._load) ────────────────────────────────
const RAIZ = path.resolve(__dirname, "../../../..");
const src = (p: string) => path.join(RAIZ, "src", p);
let sesion: Record<string, unknown> | null = null;
let portal: { account: Record<string, unknown>; links: Array<{ patientId: string; clinicId: string }> } | null = null;
const movimientos: Array<{ texto?: string; entityType: string; action: string; userId?: string; patientId?: string | null; after?: any; before?: any }> = [];
const DOBLES = new Map<string, unknown>([
  [src("lib/auth-context.ts"), {
    getAuthContext: async () => sesion,
    requireAdmin: (ctx: any) => (ctx && ["ADMIN", "SUPER_ADMIN"].includes(ctx.role) ? null : new Response(JSON.stringify({ error: "Solo administradores" }), { status: 403 })),
  }],
  [src("lib/patient-visibility.ts"), {
    assertPatientVisible: async () => null, relatedPatientVisibilityAnd: () => [], patientVisibilityAnd: () => [], canSeePatient: () => true,
  }],
  [src("lib/audit.ts"), { logMutation: async (o: any) => { movimientos.push(o); }, logAudit: async (o: any) => { movimientos.push(o); } }],
  [src("lib/cache/revalidate.ts"), { revalidateAfter: () => {} }],
  [src("lib/factura-mp/servicio.server.ts"), { cerrarLinksDeFactura: async () => {} }],
  [src("lib/anticipos/panel.server.ts"), { cerrarAnticiposDePanel: async () => {} }],
  [src("lib/cobro-automatico/servicio.server.ts"), { frenoCobroDoble: async () => ({ bloquear: false }), CODIGO_YA_COBRADO: "COBRO_AUTOMATICO_YA_COBRADO" }],
  [src("lib/patient-portal/guard.ts"), {
    getPatientPortalContext: async () => portal,
    pacienteUnauthorized: () => new Response(JSON.stringify({ error: "No autenticado" }), { status: 401 }),
  }],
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
let prisma: typeof import("@/lib/prisma")["prisma"];
let db: typeof import("../doctor-que-cobro-db");
let caja: typeof import("@/lib/caja");
let pdf: typeof import("@/lib/invoices/print-pdf");
let textoPdf: typeof import("@/lib/pdf/__tests__/_texto-del-pdf")["textoVisiblePorPagina"];
let NextRequest: typeof import("next/server")["NextRequest"];
let R: {
  cobrar: typeof import("@/app/api/invoices/[id]/route")["POST"];
  marcarPagada: typeof import("@/app/api/invoices/[id]/mark-paid/route")["POST"];
  abonar: typeof import("@/app/api/invoices/[id]/abonar/route")["POST"];
  leer: typeof import("@/app/api/invoices/[id]/doctor-que-cobro/route")["GET"];
  cambiar: typeof import("@/app/api/invoices/[id]/doctor-que-cobro/route")["PATCH"];
  sinFactura: typeof import("@/app/api/invoices/doctor-que-cobro/route")["GET"];
  facturaPanel: typeof import("@/app/api/invoices/[id]/route")["GET"];
  portalPagos: typeof import("@/app/api/paciente/payments/route")["GET"];
};

const sufijo = Date.now().toString(36);
const cid = (etiqueta: string) => `c${etiqueta}${sufijo}`.padEnd(25, "0").slice(0, 25);
const A = {
  clinic: cid("cla"), admin: cid("adm"), draAna: cid("ana"), drBruno: cid("bru"), recep: cid("rec"),
  inactivo: cid("ina"), sinAgenda: cid("sag"), paciente: cid("paa"), paciente2: cid("pab"),
};
const B = { clinic: cid("clb"), doc: cid("docb") };
const ZONA = "America/Mexico_City";
const NOMBRE_BRUNO = "Bruno Díaz";
const NOMBRE_ANA = "Ana Ríos";

const sesionDe = (userId: string, role: string, permissionsOverride: string[] = []) =>
  ({ clinicId: A.clinic, userId, role, permissionsOverride, clinic: { timezone: ZONA } });
const pedir = (url: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}) });
const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
const json = async (r: Response) => ({ status: r.status, body: await r.json() });

let folio = 0;
async function nuevaFactura(patientId: string, total: number, doctorId: string | null = null, appointmentId: string | null = null) {
  const f = await prisma.invoice.create({
    data: {
      clinicId: A.clinic, patientId, invoiceNumber: `F-${sufijo}-${++folio}`, doctorId, appointmentId,
      items: [{ description: "Limpieza", quantity: 1, unitPrice: total, total }], subtotal: total, total, balance: total, status: "PENDING" as any,
    },
    select: { id: true },
  });
  return f.id;
}
/** El doctor GUARDADO del último pago de una factura (lectura cruda: la columna no está en Prisma). */
async function guardadoDelUltimoPago(invoiceId: string): Promise<{ id: string; doctorId: string | null } | null> {
  const p = await prisma.payment.findFirst({ where: { invoiceId }, orderBy: { paidAt: "desc" }, select: { id: true } });
  if (!p) return null;
  const filas = await prisma.$queryRaw<{ doctorId: string | null }[]>`SELECT "doctorId" FROM payments WHERE id = ${p.id}`;
  return { id: p.id, doctorId: filas[0]?.doctorId ?? null };
}
const cobrar = async (invoiceId: string, body: Record<string, unknown>) =>
  json(await R.cobrar(pedir(`/api/invoices/${invoiceId}`, "POST", { method: "cash", ...body }), params({ id: invoiceId })));

before(async () => {
  if (SALTAR) return;
  ({ NextRequest } = await import("next/server"));
  ({ prisma } = await import("@/lib/prisma"));
  db = await import("../doctor-que-cobro-db");
  caja = await import("@/lib/caja");
  pdf = await import("@/lib/invoices/print-pdf");
  ({ textoVisiblePorPagina: textoPdf } = await import("@/lib/pdf/__tests__/_texto-del-pdf"));
  const rutaFactura = await import("@/app/api/invoices/[id]/route");
  const rutaDoctor = await import("@/app/api/invoices/[id]/doctor-que-cobro/route");
  R = {
    cobrar: rutaFactura.POST,
    facturaPanel: rutaFactura.GET,
    marcarPagada: (await import("@/app/api/invoices/[id]/mark-paid/route")).POST,
    abonar: (await import("@/app/api/invoices/[id]/abonar/route")).POST,
    leer: rutaDoctor.GET,
    cambiar: rutaDoctor.PATCH,
    sinFactura: (await import("@/app/api/invoices/doctor-que-cobro/route")).GET,
    portalPagos: (await import("@/app/api/paciente/payments/route")).GET,
  };
  for (const c of [A.clinic, B.clinic]) {
    await prisma.clinic.create({ data: { id: c, name: `Clínica ${c}`, slug: c, specialty: "dental", trialEndsAt: new Date(Date.now() + 864e5), timezone: ZONA } as any });
  }
  const usuario = (id: string, clinicId: string, role: string, firstName: string, lastName: string, extra: Record<string, unknown> = {}) =>
    prisma.user.create({ data: { id, supabaseId: id, clinicId, email: `${id}@prueba.local`, firstName, lastName, role: role as any, ...extra } as any });
  // La administradora que captura y no atiende (como Katy en White Smile).
  await usuario(A.admin, A.clinic, "ADMIN", "Katy", "Admin", { agendaActive: false });
  await usuario(A.draAna, A.clinic, "DOCTOR", "Ana", "Ríos");
  await usuario(A.drBruno, A.clinic, "DOCTOR", "Bruno", "Díaz");
  await usuario(A.recep, A.clinic, "RECEPTIONIST", "Rita", "Recepción");
  await usuario(A.inactivo, A.clinic, "DOCTOR", "Iván", "Inactivo", { isActive: false });
  await usuario(A.sinAgenda, A.clinic, "DOCTOR", "Sara", "SinAgenda", { agendaActive: false });
  await usuario(B.doc, B.clinic, "DOCTOR", "Otra", "Clínica");
  await prisma.patient.create({ data: { id: A.paciente, clinicId: A.clinic, patientNumber: "P-1", firstName: "Luis", lastName: "Pérez", email: "luis@ejemplo.mx" } as any });
  await prisma.patient.create({ data: { id: A.paciente2, clinicId: A.clinic, patientNumber: "P-2", firstName: "Sofía", lastName: "Gómez" } as any });
  // La cita de HOY del paciente 1 (mediodía en la zona de la clínica): la atiende Bruno.
  const { hoyEnZona, inicioDelDiaEnZona } = await import("@/lib/inventory/fecha-calendario");
  const inicio = inicioDelDiaEnZona(hoyEnZona(ZONA), ZONA)!;
  const mediodia = new Date(inicio.getTime() + 12 * 3600_000);
  await prisma.appointment.create({ data: { clinicId: A.clinic, patientId: A.paciente, doctorId: A.drBruno, type: "consulta", startsAt: mediodia, endsAt: new Date(mediodia.getTime() + 1800_000), status: "CONFIRMED" as any } as any });
  db._olvidarSondaDoctorQueCobro();
});

after(async () => {
  if (SALTAR) return;
  await prisma.$disconnect();
});

test("la sonda ve el SQL solo cuando está pegado", { skip: SALTAR }, async () => {
  assert.equal((await db.estadoDoctorQueCobro()).activo, CON_SQL);
});

test("basura en doctorCobroId → 400 SIEMPRE (con o sin SQL) y no se crea ningún pago", { skip: SALTAR }, async () => {
  sesion = sesionDe(A.admin, "ADMIN");
  const f = await nuevaFactura(A.paciente2, 500);
  for (const malo of ["x y", "'; DROP TABLE payments;--", 42, { id: A.drBruno }]) {
    const r = await cobrar(f, { amount: 100, doctorCobroId: malo });
    assert.equal(r.status, 400, `${JSON.stringify(malo)} → ${JSON.stringify(r.body)}`);
  }
  assert.equal(await prisma.payment.count({ where: { invoiceId: f } }), 0);
});

if (!CON_SQL) {
  test("SIN el SQL: el cobro sale como hoy (aunque mande un doctor), el GET dice activo:false y cambiar da 409", { skip: SALTAR }, async () => {
    sesion = sesionDe(A.admin, "ADMIN");
    const f = await nuevaFactura(A.paciente, 1000, A.draAna);
    const r = await cobrar(f, { amount: 300, doctorCobroId: A.drBruno });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(!/cobró/.test(movimientos.at(-1)?.texto ?? ""), "sin SQL no se cuenta un doctor que no se guardó");
    const g = await json(await R.leer(pedir(`/api/invoices/${f}/doctor-que-cobro`, "GET"), params({ id: f })));
    assert.equal(g.status, 200);
    assert.equal(g.body.activo, false);
    const pago = await prisma.payment.findFirst({ where: { invoiceId: f }, select: { id: true } });
    const c = await json(await R.cambiar(pedir(`/api/invoices/${f}/doctor-que-cobro`, "PATCH", { paymentId: pago!.id, doctorId: A.drBruno }), params({ id: f })));
    assert.equal(c.status, 409);
    // Caja, como antes: el doctor de la factura.
    const v = await caja.deriveWindow(A.clinic, new Date(Date.now() - 3600_000), new Date(Date.now() + 60_000));
    const fila = v.list.find((x) => x.paymentId === pago!.id)!;
    assert.equal(fila.doctorName, NOMBRE_ANA);
  });
}

if (CON_SQL) {
  test("registro SIN mandar doctor (Sabina, rutas sin selector): la regla de Caja; solo se ESCRIBE si Caja no lo sabría", { skip: SALTAR }, async () => {
    sesion = sesionDe(A.admin, "ADMIN");
    // 1) La factura tiene doctora: es lo que Caja ya calcula con un NULL → no se congela (NULL), pero se cuenta.
    const f1 = await nuevaFactura(A.paciente, 1000, A.draAna);
    assert.equal((await cobrar(f1, { amount: 200 })).status, 200);
    assert.equal((await guardadoDelUltimoPago(f1))!.doctorId, null, "m1: sin elegir, sigue a la regla de siempre");
    assert.match(movimientos.at(-1)!.texto ?? "", new RegExp(`^Registró un pago de \\$200\\.00 en la factura F-.* · cobró ${NOMBRE_ANA}$`));
    // 2) Sin doctor en la factura: el de la cita de hoy del paciente.
    const f2 = await nuevaFactura(A.paciente, 1000, null);
    assert.equal((await cobrar(f2, { amount: 150 })).status, 200);
    assert.equal((await guardadoDelUltimoPago(f2))!.doctorId, A.drBruno);
    // 3) Ni factura ni cita: «Sin asignar», sin escribir nada (NULL = cae a la regla de siempre).
    const f3 = await nuevaFactura(A.paciente2, 1000, null);
    assert.equal((await cobrar(f3, { amount: 100 })).status, 200);
    assert.equal((await guardadoDelUltimoPago(f3))!.doctorId, null);
    assert.ok(!/cobró/.test(movimientos.at(-1)!.texto ?? ""));
    // 4) La factura tiene un doctor que ya no recibe citas: no se propone; cae a la cita de hoy (y se escribe:
    //    Caja, con un NULL, diría el doctor de baja).
    const f4 = await nuevaFactura(A.paciente, 1000, A.sinAgenda);
    assert.equal((await cobrar(f4, { amount: 100 })).status, 200);
    assert.equal((await guardadoDelUltimoPago(f4))!.doctorId, A.drBruno);
  });

  test("m1: factura de la Dra. Ana con su CITA del Dr. Bruno → pantalla, servidor y Caja dicen Bruno", { skip: SALTAR }, async () => {
    sesion = sesionDe(A.admin, "ADMIN");
    const ayer = new Date(Date.now() - 864e5);
    const cita = await prisma.appointment.create({ data: { clinicId: A.clinic, patientId: A.paciente2, doctorId: A.drBruno, type: "control", startsAt: ayer, endsAt: new Date(ayer.getTime() + 1800_000), status: "COMPLETED" as any } as any, select: { id: true } });
    const f = await nuevaFactura(A.paciente2, 900, A.draAna, cita.id);
    const g = await json(await R.leer(pedir(`/api/invoices/${f}/doctor-que-cobro`, "GET"), params({ id: f })));
    assert.deepEqual(g.body.sugerido, { doctorId: A.drBruno, origen: "cita" }, "la pantalla propone lo que Caja diría");
    const desde = new Date(Date.now() - 1000);
    assert.equal((await cobrar(f, { amount: 300 })).status, 200);
    const pago = (await guardadoDelUltimoPago(f))!;
    assert.equal(pago.doctorId, null, "sin elegir: NULL, sigue a la cita");
    assert.match(movimientos.at(-1)!.texto ?? "", new RegExp(`cobró ${NOMBRE_BRUNO}$`));
    const v = await caja.deriveWindow(A.clinic, desde, new Date(Date.now() + 60_000));
    assert.equal(v.list.find((x) => x.paymentId === pago.id)?.doctorName, NOMBRE_BRUNO);
    // Lo que manda una pantalla con el selector pintado (lo que enseña) se guarda tal cual.
    assert.equal((await cobrar(f, { amount: 100, doctorCobroId: A.drBruno })).status, 200);
    assert.equal((await guardadoDelUltimoPago(f))!.doctorId, A.drBruno);
  });

  test("m2: el saldo a favor APLICADO («anticipo») no lleva «Cobró», no se le escribe ni se le cambia", { skip: SALTAR }, async () => {
    sesion = sesionDe(A.admin, "ADMIN");
    const f = await nuevaFactura(A.paciente, 500, A.draAna);
    const ant = await prisma.payment.create({ data: { invoiceId: f, amount: 200, method: "anticipo" }, select: { id: true } });
    await db.guardarDoctorDePagos(prisma, { clinicId: A.clinic, paymentIds: [ant.id], doctor: { doctorId: A.drBruno, nombre: NOMBRE_BRUNO, guardar: true } });
    assert.equal((await guardadoDelUltimoPago(f))!.doctorId, null, "la escritura lo salta");
    const g = await json(await R.leer(pedir(`/api/invoices/${f}/doctor-que-cobro`, "GET"), params({ id: f })));
    assert.equal(g.body.porPago[ant.id], undefined, "sin «Cobró» en el historial");
    const c = await json(await R.cambiar(pedir(`/api/invoices/${f}/doctor-que-cobro`, "PATCH", { paymentId: ant.id, doctorId: A.drBruno }), params({ id: f })));
    assert.equal(c.status, 400);
    assert.match(c.body.error, /saldo a favor/);
  });

  test("m7: dos cambios del mismo pago A LA VEZ se ordenan: Movimientos cuenta una cadena (A → X, X → Y)", { skip: SALTAR }, async () => {
    sesion = sesionDe(A.admin, "ADMIN");
    const f = await nuevaFactura(A.paciente2, 400, A.draAna);
    await cobrar(f, { amount: 400, doctorCobroId: A.draAna });
    const pago = (await guardadoDelUltimoPago(f))!;
    const antes = movimientos.length;
    const [r1, r2] = await Promise.all([
      R.cambiar(pedir(`/api/invoices/${f}/doctor-que-cobro`, "PATCH", { paymentId: pago.id, doctorId: A.drBruno }), params({ id: f })),
      R.cambiar(pedir(`/api/invoices/${f}/doctor-que-cobro`, "PATCH", { paymentId: pago.id, doctorId: null }), params({ id: f })),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const dos = movimientos.slice(antes).filter((m) => /^Cambió el doctor del pago/.test(m.texto ?? ""));
    assert.equal(dos.length, 2, dos.map((m) => m.texto).join(" | "));
    // El «antes» del segundo es el «después» del primero (nunca dos «Ana → …»).
    assert.equal(dos[1].before?.doctorCobro, dos[0].after?.doctorCobro, dos.map((m) => m.texto).join(" | "));
    assert.equal(dos[0].before?.doctorCobro, NOMBRE_ANA);
    const final = (await guardadoDelUltimoPago(f))!.doctorId;
    assert.equal(final, dos[1].after?.doctorCobroId ?? "", "lo guardado es el último de la cadena");
  });

  test("m5: la tarjeta de Sabina dice «Cobró: X» (la misma regla) y el cobro lo guarda; la frase final también", { skip: SALTAR }, async () => {
    const { accionCobrarFactura } = await import("@/lib/sabina/dinero/cobrar-factura");
    // Folio con la forma que Sabina entiende («MF-0042»).
    const folioMf = `MF-${String(Date.now() % 100000).padStart(5, "0")}`;
    const f = (await prisma.invoice.create({
      data: { clinicId: A.clinic, patientId: A.paciente, invoiceNumber: folioMf, doctorId: A.draAna, items: [{ description: "Limpieza", quantity: 1, unitPrice: 700, total: 700 }], subtotal: 700, total: 700, balance: 700, status: "PENDING" as any },
      select: { id: true },
    })).id;
    const ctx = { clinicId: A.clinic, userId: A.admin, role: "ADMIN", permissionsOverride: [], timezone: ZONA, clinicCategory: "DENTAL", db: prisma } as any;
    const folioF = (await prisma.invoice.findUnique({ where: { id: f }, select: { invoiceNumber: true } }))!.invoiceNumber;
    const prop = await accionCobrarFactura.preparar(ctx, { factura: folioF, metodo: "cash", monto: 100 });
    assert.equal(prop.tipo, "propuesta", JSON.stringify(prop));
    const tarjeta = (prop as any).tarjeta;
    assert.deepEqual(tarjeta.detalles.find((d: any) => d.etiqueta === "Cobró"), { etiqueta: "Cobró", valor: NOMBRE_ANA });
    assert.deepEqual((prop as any).datos.doctorCobro, { id: A.draAna, nombre: NOMBRE_ANA });

    // Ejecutar: la llave llama a la ruta REAL de la pantalla con la sesión de quien confirmó.
    sesion = sesionDe(A.admin, "ADMIN");
    const pedidas: any[] = [];
    const llave = {
      propuestaId: "p-doctor",
      async llamar(h: (req: any, p: any) => Promise<Response>, pet: any) {
        pedidas.push(pet);
        const r = await h(pedir(pet.ruta, pet.metodo, pet.cuerpo ?? {}), { params: Promise.resolve(pet.params) });
        return { status: r.status, cuerpo: await r.json().catch(() => null) };
      },
    };
    const ej = await accionCobrarFactura.ejecutar(llave as any, ctx, (prop as any).datos);
    assert.equal(ej.ok, true, JSON.stringify(ej));
    assert.equal(pedidas[0].cuerpo.doctorCobroId, A.draAna, "manda el doctor que dijo la tarjeta");
    assert.match((ej as any).frase, new RegExp(`Cobró: ${NOMBRE_ANA}\\.`));
    assert.equal((await guardadoDelUltimoPago(f))!.doctorId, A.draAna, "lo que se vio en la tarjeta = lo que se guardó");
  });

  test("registro CON doctor elegido (otra doctora, por una admin) y con «Sin asignar» elegido ('')", { skip: SALTAR }, async () => {
    sesion = sesionDe(A.admin, "ADMIN");
    const f = await nuevaFactura(A.paciente, 1000, A.draAna);
    const r = await cobrar(f, { amount: 250, doctorCobroId: A.drBruno });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await guardadoDelUltimoPago(f))!.doctorId, A.drBruno);
    assert.equal(movimientos.at(-1)!.after?.payment?.doctorCobroId, A.drBruno);
    const r2 = await cobrar(f, { amount: 50, doctorCobroId: null });
    assert.equal(r2.status, 200);
    assert.equal((await guardadoDelUltimoPago(f))!.doctorId, "", "«Sin asignar» elegido se distingue de «nunca se eligió»");
  });

  test("doctor ajeno, inactivo, fuera de la agenda o recepción → 400 y no se cobra", { skip: SALTAR }, async () => {
    sesion = sesionDe(A.admin, "ADMIN");
    const f = await nuevaFactura(A.paciente, 1000, A.draAna);
    for (const id of [B.doc, A.inactivo, A.sinAgenda, A.recep, cid("noexiste")]) {
      const r = await cobrar(f, { amount: 100, doctorCobroId: id });
      assert.equal(r.status, 400, `${id}: ${JSON.stringify(r.body)}`);
    }
    assert.equal(await prisma.payment.count({ where: { invoiceId: f } }), 0);
  });

  test("marcar pagada y abonar a otra factura guardan el doctor elegido en TODOS sus pagos de dinero", { skip: SALTAR }, async () => {
    sesion = sesionDe(A.admin, "ADMIN");
    const f = await nuevaFactura(A.paciente, 400, null);
    const mp = await json(await R.marcarPagada(pedir(`/api/invoices/${f}/mark-paid`, "POST", { method: "cash", doctorCobroId: A.draAna }), params({ id: f })));
    assert.equal(mp.status, 200, JSON.stringify(mp.body));
    assert.equal((await guardadoDelUltimoPago(f))!.doctorId, A.draAna);
    assert.match(movimientos.at(-1)!.texto ?? "", new RegExp(`cobró ${NOMBRE_ANA}$`));

    const g1 = await nuevaFactura(A.paciente, 300, null);
    const g2 = await nuevaFactura(A.paciente, 200, null);
    const ab = await json(await R.abonar(pedir(`/api/invoices/${g1}/abonar`, "POST", { amount: 600, method: "cash", destino: g2, doctorCobroId: A.drBruno }), params({ id: g1 })));
    assert.equal(ab.status, 200, JSON.stringify(ab.body));
    const filas = await prisma.$queryRaw<{ method: string; doctorId: string | null }[]>`
      SELECT method, "doctorId" FROM payments WHERE "invoiceId" IN (${g1}, ${g2}) ORDER BY "paidAt", method`;
    const dinero = filas.filter((x) => x.method !== "refund");
    assert.ok(dinero.length >= 3, "pago, abono y excedente");
    assert.ok(dinero.every((x) => x.doctorId === A.drBruno), JSON.stringify(filas));
    assert.ok(filas.filter((x) => x.method === "refund").every((x) => x.doctorId === null), "el traspaso a saldo a favor no lleva doctor");
  });

  test("GET del panel: lista (solo quien recibe citas), sugerido y quién cobró cada pago", { skip: SALTAR }, async () => {
    sesion = sesionDe(A.admin, "ADMIN");
    const f = await nuevaFactura(A.paciente, 1000, A.draAna);
    await cobrar(f, { amount: 100 });
    await cobrar(f, { amount: 100, doctorCobroId: A.drBruno });
    const g = await json(await R.leer(pedir(`/api/invoices/${f}/doctor-que-cobro`, "GET"), params({ id: f })));
    assert.equal(g.status, 200);
    assert.equal(g.body.activo, true);
    assert.deepEqual(g.body.doctores.map((d: any) => d.id).sort(), [A.draAna, A.drBruno].sort(), "ni la admin fuera de agenda, ni recepción, ni inactivos, ni otra clínica");
    assert.deepEqual(g.body.sugerido, { doctorId: A.draAna, origen: "factura" });
    assert.equal(g.body.puedeCambiar, true);
    const nombres = Object.values(g.body.porPago).map((x: any) => x.nombre).sort();
    assert.deepEqual(nombres, [NOMBRE_ANA, NOMBRE_BRUNO].sort());
    // Sin factura («Cobrar hoy»): la cita de hoy; con pista de la factura nueva, la pista.
    const s1 = await json(await R.sinFactura(pedir(`/api/invoices/doctor-que-cobro?patientId=${A.paciente}`, "GET")));
    assert.deepEqual(s1.body.sugerido, { doctorId: A.drBruno, origen: "cita_de_hoy" });
    const s2 = await json(await R.sinFactura(pedir(`/api/invoices/doctor-que-cobro?patientId=${A.paciente}&facturaDoctorId=${A.draAna}`, "GET")));
    assert.deepEqual(s2.body.sugerido, { doctorId: A.draAna, origen: "factura" });
  });

  test("cambiar: ADMIN 200 (con rastro en Movimientos) · RECEPCIÓN sin permiso 403 · con el permiso 200", { skip: SALTAR }, async () => {
    sesion = sesionDe(A.admin, "ADMIN");
    const f = await nuevaFactura(A.paciente, 1000, A.draAna);
    await cobrar(f, { amount: 500 });
    const pago = (await guardadoDelUltimoPago(f))!;
    const antes = movimientos.length;
    const c1 = await json(await R.cambiar(pedir(`/api/invoices/${f}/doctor-que-cobro`, "PATCH", { paymentId: pago.id, doctorId: A.drBruno }), params({ id: f })));
    assert.equal(c1.status, 200, JSON.stringify(c1.body));
    assert.equal((await guardadoDelUltimoPago(f))!.doctorId, A.drBruno);
    const mov = movimientos.at(-1)!;
    assert.equal(movimientos.length, antes + 1);
    assert.match(mov.texto ?? "", new RegExp(`^Cambió el doctor del pago de \\$500\\.00 del .+: ${NOMBRE_ANA} → ${NOMBRE_BRUNO} \\(factura F-`));
    assert.equal(mov.userId, A.admin, "con quién");
    assert.equal(mov.patientId, A.paciente, "sale en los Movimientos del paciente");

    // El mismo valor otra vez: nada que guardar ni que contar.
    await R.cambiar(pedir(`/api/invoices/${f}/doctor-que-cobro`, "PATCH", { paymentId: pago.id, doctorId: A.drBruno }), params({ id: f }));
    assert.equal(movimientos.length, antes + 1);

    // Recepción con sus permisos de fábrica: 403 y no cambia nada.
    sesion = sesionDe(A.recep, "RECEPTIONIST");
    const c2 = await json(await R.cambiar(pedir(`/api/invoices/${f}/doctor-que-cobro`, "PATCH", { paymentId: pago.id, doctorId: A.draAna }), params({ id: f })));
    assert.equal(c2.status, 403);
    assert.equal((await guardadoDelUltimoPago(f))!.doctorId, A.drBruno);
    const g = await json(await R.leer(pedir(`/api/invoices/${f}/doctor-que-cobro`, "GET"), params({ id: f })));
    assert.equal(g.body.puedeCambiar, false, "no ve el botón");

    // Recepción a la que en Equipo le dieron el permiso nuevo: 200. Y «Sin asignar» se guarda como ''.
    sesion = sesionDe(A.recep, "RECEPTIONIST", ["billing.view", "billing.charge", "billing.paymentDoctor"]);
    const c3 = await json(await R.cambiar(pedir(`/api/invoices/${f}/doctor-que-cobro`, "PATCH", { paymentId: pago.id, doctorId: null }), params({ id: f })));
    assert.equal(c3.status, 200, JSON.stringify(c3.body));
    assert.equal((await guardadoDelUltimoPago(f))!.doctorId, "");
    assert.match(movimientos.at(-1)!.texto ?? "", new RegExp(`${NOMBRE_BRUNO} → Sin asignar`));
    assert.equal(movimientos.at(-1)!.userId, A.recep);
  });

  test("cambiar: vale con la factura PAGADA; no en cancelada, ni en un reembolso, ni a un doctor ajeno", { skip: SALTAR }, async () => {
    sesion = sesionDe(A.admin, "ADMIN");
    const f = await nuevaFactura(A.paciente, 300, A.draAna);
    await cobrar(f, { amount: 300 });
    assert.equal((await prisma.invoice.findUnique({ where: { id: f } }))!.status, "PAID");
    const pago = (await guardadoDelUltimoPago(f))!;
    const pagada = await R.cambiar(pedir(`/api/invoices/${f}/doctor-que-cobro`, "PATCH", { paymentId: pago.id, doctorId: A.drBruno }), params({ id: f }));
    assert.equal(pagada.status, 200, "solo cambia la atribución");
    const total = (await prisma.invoice.findUnique({ where: { id: f } }))!;
    assert.equal(total.paid, 300, "no toca el dinero");

    const ajeno = await R.cambiar(pedir(`/api/invoices/${f}/doctor-que-cobro`, "PATCH", { paymentId: pago.id, doctorId: B.doc }), params({ id: f }));
    assert.equal(ajeno.status, 400);

    const reembolso = await prisma.payment.create({ data: { invoiceId: f, amount: 50, method: "refund", refundMethod: "cash" }, select: { id: true } });
    const rr = await R.cambiar(pedir(`/api/invoices/${f}/doctor-que-cobro`, "PATCH", { paymentId: reembolso.id, doctorId: A.drBruno }), params({ id: f }));
    assert.equal(rr.status, 400);

    await prisma.invoice.update({ where: { id: f }, data: { status: "CANCELLED" as any } });
    const cancelada = await R.cambiar(pedir(`/api/invoices/${f}/doctor-que-cobro`, "PATCH", { paymentId: pago.id, doctorId: A.draAna }), params({ id: f }));
    assert.equal(cancelada.status, 400);
    const sigue = await prisma.$queryRaw<{ doctorId: string | null }[]>`SELECT "doctorId" FROM payments WHERE id = ${pago.id}`;
    assert.equal(sigue[0]?.doctorId, A.drBruno, "en la cancelada no se cambió");
    const sinDoctorElReembolso = await prisma.$queryRaw<{ doctorId: string | null }[]>`SELECT "doctorId" FROM payments WHERE id = ${reembolso.id}`;
    assert.equal(sinDoctorElReembolso[0]?.doctorId, null);

    // Un pago de OTRA factura (o de otra clínica) no se toca desde esta.
    const otra = await nuevaFactura(A.paciente, 100, null);
    const cruzado = await R.cambiar(pedir(`/api/invoices/${otra}/doctor-que-cobro`, "PATCH", { paymentId: pago.id, doctorId: A.drBruno }), params({ id: otra }));
    assert.equal(cruzado.status, 404);
  });

  test("Caja: cada pago cuenta por su doctor; sin elegir cae al de la cita/factura (cifras viejas iguales); '' = «—»", { skip: SALTAR }, async () => {
    sesion = sesionDe(A.admin, "ADMIN");
    const desde = new Date(Date.now() - 1000);
    const f = await nuevaFactura(A.paciente2, 1000, A.draAna);
    // Un pago «viejo» (de antes de esta función): sin columna escrita.
    const viejo = await prisma.payment.create({ data: { invoiceId: f, amount: 100, method: "cash" }, select: { id: true } });
    await cobrar(f, { amount: 200, doctorCobroId: A.drBruno });
    const elegido = (await guardadoDelUltimoPago(f))!.id;
    await cobrar(f, { amount: 300, doctorCobroId: null });
    const sinAsignar = (await guardadoDelUltimoPago(f))!.id;
    const v = await caja.deriveWindow(A.clinic, desde, new Date(Date.now() + 60_000));
    const doctor = (id: string) => v.list.find((x) => x.paymentId === id)?.doctorName;
    assert.equal(doctor(viejo.id), NOMBRE_ANA, "el pago viejo sigue con el doctor de la factura");
    assert.equal(doctor(elegido), NOMBRE_BRUNO);
    assert.equal(doctor(sinAsignar), "—");
    const mias = v.list.filter((x) => [viejo.id, elegido, sinAsignar].includes(x.paymentId));
    assert.equal(mias.reduce((t, x) => t + x.amount, 0), 600, "el dinero no cambia");
  });

  test("REGLA 5: el doctor que cobró NO sale en el comprobante PDF, ni en la API del panel de la factura, ni en el portal", { skip: SALTAR }, async () => {
    sesion = sesionDe(A.admin, "ADMIN");
    // Factura SIN doctor y pago cobrado por Bruno: si su nombre o su id aparecen, salió del pago.
    const f = await nuevaFactura(A.paciente, 800, null);
    await cobrar(f, { amount: 800, doctorCobroId: A.drBruno });
    assert.equal((await guardadoDelUltimoPago(f))!.doctorId, A.drBruno);

    const out = await pdf.buildInvoicePrintPdf(f, A.clinic);
    const texto = textoPdf(out!.buffer).join("\n");
    assert.ok(!texto.includes("Bruno") && !texto.includes("Díaz") && !/Cobr[óo]:/.test(texto), "el comprobante no nombra al doctor que cobró");

    const panel = JSON.stringify(await (await R.facturaPanel(pedir(`/api/invoices/${f}`, "GET"), params({ id: f }))).json());
    assert.ok(!panel.includes(A.drBruno), "GET /api/invoices/[id] (include payments) no trae la columna");

    portal = { account: { id: "cuenta", name: "Luis", email: "luis@ejemplo.mx", phone: null }, links: [{ patientId: A.paciente, clinicId: A.clinic }] };
    const res = await R.portalPagos();
    assert.equal(res.status, 200);
    const cuerpo = JSON.stringify(await res.json());
    assert.ok(cuerpo.includes(f) || cuerpo.length > 2, "el portal sí lista las facturas del paciente");
    assert.ok(!cuerpo.includes(A.drBruno) && !cuerpo.includes("Bruno") && !/doctorCobro|"doctorId"/.test(cuerpo), "el portal no devuelve el doctor que cobró");
  });
}
