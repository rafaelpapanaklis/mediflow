// «Montos iguales en toda pantalla» (ws1-t11, 28-nov-2026) — siembra una base LOCAL para la prueba.
//
// Un paciente como «PRUEBA Orto – Diego Hernández» de panel.108: ortodoncia «Precio total a plazos» de
// $35,000, enganche de $10,000 pagado y 10 mensualidades de $2,500 — 2 vencidas y 8 por vencer. Lo que se
// debe hoy = $5,000; lo que aún no se debe = $20,000. Fechas relativas a hoy, para que no caduque.
// Más un paciente sencillo (una factura de $1,200 sin plan) y una cita de hoy (para la agenda).
//
// ⛔ Solo contra 127.0.0.1/localhost (se niega con cualquier otro host).
//   MONTOS_PG_URL=postgresql://…@127.0.0.1:<puerto>/<base> node scripts/montos-iguales/sembrar.mjs
// La base necesita el esquema (prisma migrate diff --from-empty …) y sql/factura-condiciones-pago.sql.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(process.cwd() + "/package.json");

export const QA = {
  clinic: "qa-montos-clinic",
  user: "qa-montos-user",
  supabaseId: "00000000-0000-4000-8000-00000000a0a1",
  pac: "qa-montos-pac-01",
  inv: "qa-montos-inv-01",
  pay: "qa-montos-pay-01",
  dx: "qa-montos-dx-01",
  plan: "qa-montos-plan-01",
  cita: "qa-montos-cita-01",
  pac2: "qa-montos-pac-02",
  inv2: "qa-montos-inv-02",
  /** Lo que se debe hoy del paciente con plan (2 cuotas vencidas de $2,500). */
  debeHoy: 5000,
  /** El enlace de su portal viejo (`/portal/<token>`, arreglos1 m2). */
  portalToken: "qa-montos-portal-01",
  /** Su saldo entero (lo que pintaba la ficha mientras cargaba). */
  saldoEntero: 25000,
};

export function urlLocal(url) {
  if (!/^postgres(ql)?:\/\/[^@]+@(127\.0\.0\.1|localhost)(:\d+)?\//.test(url ?? "")) {
    throw new Error("montos-iguales: MONTOS_PG_URL debe apuntar a un Postgres LOCAL (127.0.0.1/localhost).");
  }
  return url;
}

export function clientePrisma() {
  const url = urlLocal(process.env.MONTOS_PG_URL);
  const { PrismaClient } = require("@prisma/client");
  return new PrismaClient({ datasources: { db: { url } } });
}

/** Enciende o apaga el rediseño (menú de dos niveles) de la clínica de QA. Solo base local. */
export async function ponerRediseno(p, encendido) {
  await p.clinicFeatureFlag.upsert({
    where: { clinicId_flag: { clinicId: QA.clinic, flag: "menu-dos-niveles" } },
    create: { clinicId: QA.clinic, flag: "menu-dos-niveles", enabled: encendido },
    update: { enabled: encendido },
  });
}

/** El módulo de Ortodoncia activo en la clínica de QA (sin él la pestaña ni se pinta). Solo base local. */
export async function activarOrtodoncia(p) {
  const modulo = await p.module.upsert({
    where: { key: "orthodontics" },
    create: { key: "orthodontics", name: "Ortodoncia", category: "specialty", description: "QA local", iconKey: "smile", iconBg: "#eee", iconColor: "#333", features: [], priceMxnMonthly: 0 },
    update: {},
  });
  const hoy = new Date();
  await p.clinicModule.upsert({
    where: { clinicId_moduleId: { clinicId: QA.clinic, moduleId: modulo.id } },
    create: { clinicId: QA.clinic, moduleId: modulo.id, status: "active", billingCycle: "monthly", currentPeriodStart: hoy, currentPeriodEnd: new Date(hoy.getTime() + 365 * 864e5), paymentMethod: "qa-local", pricePaidMxn: 0 },
    update: { status: "active", currentPeriodEnd: new Date(hoy.getTime() + 365 * 864e5) },
  });
}

export async function sembrar(p) {
  await sembrarPacientes(p);
  await activarOrtodoncia(p);
}

async function sembrarPacientes(p) {
  if (await p.clinic.findUnique({ where: { id: QA.clinic } })) {
    // Bases sembradas antes de arreglos1: la clínica no era DENTAL (sin Ortodoncia) y el portal no tenía enlace.
    await p.clinic.update({ where: { id: QA.clinic }, data: { category: "DENTAL" } });
    await p.patient.updateMany({ where: { id: QA.pac, portalToken: null }, data: { portalToken: QA.portalToken, portalTokenExpiry: new Date(Date.now() + 365 * 864e5) } });
    return false;
  }
  const hoy = new Date();
  const primerPago = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth() - 2, hoy.getUTCDate() - 5, 12));
  await p.clinic.create({ data: { id: QA.clinic, name: "Clínica QA Montos", slug: "qa-montos", specialty: "dental", category: "DENTAL", timezone: "America/Mexico_City", trialEndsAt: new Date(Date.now() + 30 * 864e5) } });
  await p.user.create({ data: { id: QA.user, supabaseId: QA.supabaseId, clinicId: QA.clinic, email: "qa-montos@example.com", firstName: "Dra", lastName: "QA", role: "ADMIN", canAccessCaja: true } });
  await p.patient.create({ data: { id: QA.pac, clinicId: QA.clinic, patientNumber: "QA-01", firstName: "QA Orto – Diego", lastName: "Montos", gender: "M", dob: new Date("1995-05-05"), portalToken: QA.portalToken, portalTokenExpiry: new Date(Date.now() + 365 * 864e5) } });
  await p.invoice.create({ data: {
    id: QA.inv, clinicId: QA.clinic, patientId: QA.pac, invoiceNumber: "QA-ORTO-0001",
    items: [{ description: "Tratamiento de ortodoncia — brackets metálicos", quantity: 1, unitPrice: 35000, total: 35000 }],
    subtotal: 35000, total: 35000, paid: 10000, balance: 25000, status: "PARTIAL", createdAt: primerPago,
  } });
  await p.payment.create({ data: { id: QA.pay, invoiceId: QA.inv, amount: 10000, method: "cash", paidAt: primerPago, notes: "Enganche" } });
  await p.$executeRaw`INSERT INTO "invoice_payment_terms" ("invoiceId","modo","metodo","enganche","numPagos","frecuencia","primerPago","difiereConSuBanco","createdAt","updatedAt")
    VALUES (${QA.inv}, 'plazos', 'cash', 10000, 10, 'MONTHLY', ${primerPago}, false, ${primerPago}, now())`;
  await p.$executeRaw`INSERT INTO "orthodontic_diagnoses" ("id","patientId","clinicId","diagnosedById","angleClassRight","angleClassLeft","overbiteMm","overbitePercentage","overjetMm","dentalPhase","clinicalSummary","updatedAt")
    VALUES (${QA.dx}, ${QA.pac}, ${QA.clinic}, ${QA.user}, 'CLASS_I', 'CLASS_I', 2, 20, 2, 'PERMANENT', 'QA', now())`;
  await p.$executeRaw`INSERT INTO "orthodontic_treatment_plans" ("id","diagnosisId","patientId","clinicId","technique","estimatedDurationMonths","totalCostMxn","anchorageType","treatmentObjectives","retentionPlanText","updatedAt","status","invoiceId","startDate")
    VALUES (${QA.plan}, ${QA.dx}, ${QA.pac}, ${QA.clinic}, 'METAL_BRACKETS', 24, 35000, 'MODERATE', 'AESTHETIC_AND_FUNCTIONAL', 'QA', now(), 'PLANNED', ${QA.inv}, ${primerPago})`;
  // Una cita de hoy a media tarde (hora de México) para la agenda y «Hoy».
  const inicio = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate(), 22, 0));
  await p.appointment.create({ data: { id: QA.cita, clinicId: QA.clinic, patientId: QA.pac, doctorId: QA.user, type: "Control de ortodoncia", startsAt: inicio, endsAt: new Date(inicio.getTime() + 30 * 60000), status: "CONFIRMED" } });
  await p.patient.create({ data: { id: QA.pac2, clinicId: QA.clinic, patientNumber: "QA-02", firstName: "QA Sencillo", lastName: "Montos", gender: "F", dob: new Date("1990-01-01") } });
  await p.invoice.create({ data: {
    id: QA.inv2, clinicId: QA.clinic, patientId: QA.pac2, invoiceNumber: "QA-0002",
    items: [{ description: "Limpieza", quantity: 1, unitPrice: 1200, total: 1200 }],
    subtotal: 1200, total: 1200, paid: 0, balance: 1200, status: "PENDING",
  } });
  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const p = clientePrisma();
  await sembrar(p);
  console.log("sembrada (o ya estaba)");
  await p.$disconnect();
}
