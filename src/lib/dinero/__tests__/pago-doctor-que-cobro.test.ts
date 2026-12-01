/**
 * «Doctor que cobró» en cada pago (ws1-t11, White Smile) — reglas puras, el permiso de Equipo y la REGLA 5.
 *
 * Run: npm run test:pago-doctor-que-cobro   (con DOCTOR_COBRO_PG_URL corre además la de punta a punta)
 *
 * Lo que se fija aquí, sin base:
 *  · el defecto: factura → cita de hoy (un solo doctor) → «Sin asignar»; nunca se propone a quien no está en
 *    la lista;
 *  · el cuerpo: ausente = defecto, null/"" = «Sin asignar», id con forma de la base (uuid, cuid, importado),
 *    lo demás = error;
 *  · lo que se ve y se cuenta: el guardado manda; NULL cae a la cita/factura (cifras viejas iguales); "" = nadie;
 *  · quién cambia: ADMIN y SUPER_ADMIN siempre (aunque su override no lo traiga); el resto solo con
 *    «Cambiar el doctor de un pago» de Equipo → Permisos (apagado por defecto, READONLY no lo hereda);
 *  · REGLA 5 — el paciente nunca lo ve: la columna NO está en schema.prisma (ningún include la trae) y SOLO los
 *    archivos internos de la lista blanca la nombran; ninguno es del portal, PDF, WhatsApp, correo ni CFDI.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import Module from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "@/i18n/i18n-provider";
import es from "@/i18n/dictionaries/es.json";
import {
  cuerpoDelCobro,
  doctorEfectivoDelPago,
  editorDeCambio,
  notaDelSelectorDeAbono,
  elegirDoctorPorDefecto,
  hayQueGuardarElDefecto,
  leerDoctorCobroDelCuerpo,
  llevaDoctor,
  motivoParaNoCambiar,
  PERMISO_CAMBIAR_DOCTOR_DE_PAGO,
  puedeCambiarDoctorDePago,
  textoCambioDeDoctor,
  textoDoctorEnMovimiento,
  valorParaGuardar,
} from "@/lib/dinero/doctor-que-cobro";
import { ALL_PERMISSIONS, PERMISSION_GROUPS, ROLE_DEFAULT_PERMISSIONS } from "@/lib/auth/permissions";
import { gruposVisibles } from "@/lib/team/permisos-modal";
import { textosDinero } from "@/lib/dinero/textos";

const RAIZ = join(__dirname, "..", "..", "..", "..");
const leer = (rel: string) => readFileSync(join(RAIZ, rel), "utf8");

// ── El defecto ─────────────────────────────────────────────────────────────

const validos = new Set(["dra-ana", "dr-bruno", "prueba-doctor-03"]);

test("defecto: la factura manda; si no, la cita de hoy; si no, «Sin asignar»", () => {
  assert.deepEqual(elegirDoctorPorDefecto({ facturaDoctorId: "dra-ana", doctoresDeHoy: ["dr-bruno"], validos }), { doctorId: "dra-ana", origen: "factura" });
  assert.deepEqual(elegirDoctorPorDefecto({ facturaDoctorId: null, doctoresDeHoy: ["dr-bruno"], validos }), { doctorId: "dr-bruno", origen: "cita_de_hoy" });
  assert.deepEqual(elegirDoctorPorDefecto({ facturaDoctorId: null, doctoresDeHoy: [], validos }), { doctorId: null, origen: null });
  // Dos citas hoy con el MISMO doctor cuentan como una.
  assert.deepEqual(elegirDoctorPorDefecto({ doctoresDeHoy: ["dr-bruno", "dr-bruno", null], validos }), { doctorId: "dr-bruno", origen: "cita_de_hoy" });
});

test("arreglos 1 (m1): la regla es la de Caja — la CITA de la factura manda, luego la factura, luego la cita de hoy", () => {
  assert.deepEqual(elegirDoctorPorDefecto({ citaDoctorId: "dr-bruno", facturaDoctorId: "dra-ana", doctoresDeHoy: ["prueba-doctor-03"], validos }), { doctorId: "dr-bruno", origen: "cita" });
  // La cita de la factura es de alguien que ya no recibe citas: la factura.
  assert.deepEqual(elegirDoctorPorDefecto({ citaDoctorId: "dr-baja", facturaDoctorId: "dra-ana", validos }), { doctorId: "dra-ana", origen: "factura" });
  assert.deepEqual(elegirDoctorPorDefecto({ citaDoctorId: null, facturaDoctorId: null, doctoresDeHoy: ["dr-bruno"], validos }), { doctorId: "dr-bruno", origen: "cita_de_hoy" });
});

test("arreglos 1 (m1): sin doctor en el cuerpo, el defecto se ESCRIBE solo si Caja no lo calcularía sola", () => {
  // Coincide con cita → factura (lo que Caja hace con un NULL): no se escribe, no se congela.
  assert.equal(hayQueGuardarElDefecto({ sugeridoId: "dr-bruno", citaDoctorId: "dr-bruno", facturaDoctorId: "dra-ana" }), false);
  assert.equal(hayQueGuardarElDefecto({ sugeridoId: "dra-ana", citaDoctorId: null, facturaDoctorId: "dra-ana" }), false);
  // Salió de la cita de hoy, o la cita/factura tienen a alguien fuera de la lista: se escribe.
  assert.equal(hayQueGuardarElDefecto({ sugeridoId: "dr-bruno", citaDoctorId: null, facturaDoctorId: null }), true);
  assert.equal(hayQueGuardarElDefecto({ sugeridoId: "dra-ana", citaDoctorId: "dr-baja", facturaDoctorId: "dra-ana" }), true);
  assert.equal(hayQueGuardarElDefecto({ sugeridoId: null, citaDoctorId: "dr-baja" }), false);
});

test("defecto: hoy lo vieron DOS doctores → no se adivina; quien no está en la lista nunca se propone", () => {
  assert.deepEqual(elegirDoctorPorDefecto({ doctoresDeHoy: ["dra-ana", "dr-bruno"], validos }), { doctorId: null, origen: null });
  // La factura es de alguien que ya no recibe citas (o de otra clínica): cae a la cita de hoy.
  assert.deepEqual(elegirDoctorPorDefecto({ facturaDoctorId: "dr-baja", doctoresDeHoy: ["dr-bruno"], validos }), { doctorId: "dr-bruno", origen: "cita_de_hoy" });
  assert.deepEqual(elegirDoctorPorDefecto({ facturaDoctorId: "dr-baja", doctoresDeHoy: ["otro-baja"], validos }), { doctorId: null, origen: null });
});

// ── El cuerpo ──────────────────────────────────────────────────────────────

test("cuerpo: ausente = defecto; null/'' = «Sin asignar»; uuid, cuid e ids importados valen; basura = error", () => {
  assert.equal(leerDoctorCobroDelCuerpo(undefined).omitido, true);
  for (const v of [null, ""]) assert.deepEqual(leerDoctorCobroDelCuerpo(v), { omitido: false, doctorId: null, error: null });
  for (const id of ["0b8f6c2e-1f7a-4c1b-9e7d-2a3b4c5d6e7f", "cm3k9x2ab0001qz8f4h7j2k1m", "prueba-doctor-03", "dentalink_1234"]) {
    assert.deepEqual(leerDoctorCobroDelCuerpo(id), { omitido: false, doctorId: id, error: null }, id);
  }
  for (const malo of ["a b", "x'; DROP TABLE payments;--", "../x", "a".repeat(65), 42, {}, ["id"], true]) {
    assert.ok(leerDoctorCobroDelCuerpo(malo).error, JSON.stringify(malo));
  }
});

// ── Lo que se ve y se cuenta ───────────────────────────────────────────────

test("efectivo: el guardado manda; NULL cae a la cita y luego a la factura; '' = «Sin asignar» elegido", () => {
  assert.deepEqual(doctorEfectivoDelPago({ pagoDoctorId: "dr-bruno", citaDoctorId: "dra-ana", facturaDoctorId: "dra-ana" }), { doctorId: "dr-bruno", guardado: true });
  assert.deepEqual(doctorEfectivoDelPago({ pagoDoctorId: null, citaDoctorId: "dr-cita", facturaDoctorId: "dra-ana" }), { doctorId: "dr-cita", guardado: false });
  assert.deepEqual(doctorEfectivoDelPago({ pagoDoctorId: null, facturaDoctorId: "dra-ana" }), { doctorId: "dra-ana", guardado: false });
  assert.deepEqual(doctorEfectivoDelPago({ pagoDoctorId: "", facturaDoctorId: "dra-ana" }), { doctorId: null, guardado: true });
  assert.equal(valorParaGuardar(null), "");
  assert.equal(valorParaGuardar("dr-bruno"), "dr-bruno");
});

test("cambiar: no en factura cancelada ni en un reembolso; pagada o caja cerrada, sí", () => {
  assert.ok(motivoParaNoCambiar({ estadoFactura: "CANCELLED", metodo: "cash" }));
  assert.ok(motivoParaNoCambiar({ estadoFactura: "PAID", metodo: "refund" }));
  // Arreglos 1 (m2): el saldo a favor APLICADO («anticipo») no es un cobro: ni doctor, ni «Cobró», ni «Cambiar».
  assert.match(motivoParaNoCambiar({ estadoFactura: "PAID", metodo: "anticipo" }) ?? "", /saldo a favor/);
  assert.equal(llevaDoctor("anticipo"), false);
  assert.equal(llevaDoctor("refund"), false);
  for (const m of ["cash", "debit", "credit", "transfer", "check", "other"]) assert.equal(llevaDoctor(m), true, m);
  for (const estado of ["PAID", "PARTIAL", "PENDING", "OVERDUE"]) assert.equal(motivoParaNoCambiar({ estadoFactura: estado, metodo: "cash" }), null, estado);
});

test("textos de Movimientos: «· cobró X» al registrar y «A → B» al cambiar", () => {
  assert.equal(textoDoctorEnMovimiento("Bruno Díaz"), " · cobró Bruno Díaz");
  assert.equal(textoDoctorEnMovimiento(null), "");
  assert.equal(
    textoCambioDeDoctor({ monto: "$500.00", fecha: "3 nov 2026 10:00", antes: "Ana Ríos", despues: null }),
    "Cambió el doctor del pago de $500.00 del 3 nov 2026 10:00: Ana Ríos → Sin asignar",
  );
  // es/en con las mismas llaves (el tipo lo exige; aquí, que los textos de origen existan en los dos).
  for (const loc of ["es", "en"]) {
    const t = textosDinero(loc).doctorQueCobro;
    assert.ok(t.origen.factura && t.origen.cita_de_hoy && t.soloInterno && t.cobro("X").includes("X"), loc);
  }
});

// ── El permiso de Equipo ───────────────────────────────────────────────────

const u = (role: string, permissionsOverride: string[] = []) => ({ role, permissionsOverride });

test("permiso: ADMIN y SUPER_ADMIN siempre (aunque su override no lo traiga); el resto, solo si se lo dan", () => {
  assert.equal(PERMISO_CAMBIAR_DOCTOR_DE_PAGO, "billing.paymentDoctor");
  assert.ok(PERMISO_CAMBIAR_DOCTOR_DE_PAGO in ALL_PERMISSIONS);
  assert.equal(ALL_PERMISSIONS["billing.paymentDoctor"], "Cambiar el doctor de un pago");
  assert.ok(puedeCambiarDoctorDePago(u("SUPER_ADMIN")));
  assert.ok(puedeCambiarDoctorDePago(u("ADMIN")));
  assert.ok(puedeCambiarDoctorDePago(u("ADMIN", ["billing.view"])), "ADMIN con override sin la llave: igual puede");
  for (const role of ["DOCTOR", "RECEPTIONIST", "READONLY"]) {
    assert.equal(puedeCambiarDoctorDePago(u(role)), false, `${role} de fábrica`);
    assert.equal(ROLE_DEFAULT_PERMISSIONS[role as keyof typeof ROLE_DEFAULT_PERMISSIONS].includes("billing.paymentDoctor"), false, role);
  }
  assert.ok(puedeCambiarDoctorDePago(u("RECEPTIONIST", ["billing.view", "billing.paymentDoctor"])), "con el permiso de Equipo");
  assert.ok(puedeCambiarDoctorDePago(u("DOCTOR", ["billing.paymentDoctor"])));
  assert.equal(puedeCambiarDoctorDePago(null), false);
});

test("permiso: sale en Equipo → Permisos, en Facturación (no es una llave oculta)", () => {
  const fact = PERMISSION_GROUPS.find((g) => g.title === "Facturación")!;
  assert.ok(fact.keys.includes("billing.paymentDoctor"));
  const visibles = gruposVisibles(PERMISSION_GROUPS).flatMap((g) => g.keys);
  assert.ok(visibles.includes("billing.paymentDoctor"));
});

// ── REGLA 5: el paciente nunca lo ve ───────────────────────────────────────

/**
 * Los ÚNICOS archivos de src que pueden leer o escribir el doctor de un pago (rutas internas del panel,
 * Caja y las pantallas de cobro). La prueba de la regla 5 recorre src y falla si otro archivo lo nombra:
 * así ni el portal, ni los PDF, ni WhatsApp, ni el correo, ni el CFDI pueden empezar a leerlo sin que salte.
 */
const ARCHIVOS_QUE_LEEN_EL_DOCTOR_DEL_PAGO: readonly string[] = [
  "src/lib/dinero/doctor-que-cobro.ts",
  "src/lib/dinero/doctor-que-cobro-db.ts",
  "src/lib/caja.ts",
  "src/app/api/invoices/[id]/route.ts",
  "src/app/api/invoices/[id]/mark-paid/route.ts",
  "src/app/api/invoices/[id]/abonar/route.ts",
  "src/app/api/invoices/[id]/saldo-orto/route.ts",
  "src/app/api/invoices/[id]/anticipo/registrar/route.ts",
  "src/app/api/invoices/[id]/doctor-que-cobro/route.ts",
  "src/app/api/invoices/doctor-que-cobro/route.ts",
  "src/app/api/quotes/[id]/cargos/route.ts",
  "src/components/dashboard/billing/doctor-que-cobro.tsx",
  "src/components/dashboard/billing/payment-modal.tsx",
  "src/components/dashboard/billing/dialogo-abonar.tsx",
  "src/components/dashboard/billing/modal-registrar-anticipo.tsx",
  "src/components/dashboard/billing/invoice-detail-modal.tsx",
  "src/components/dashboard/factura-un-popup/use-cobro.ts",
  "src/components/dashboard/plan-de-pagos/saldo-orto-cobro.tsx",
  "src/components/dashboard/cobrar-hoy/cobrar-hoy.tsx",
  "src/components/dashboard/cobrar-hoy/abono-al-plan.tsx",
  "src/components/dashboard/presupuesto-nuevo/aceptacion-y-cobro.tsx",
  // Arreglos 1 (m5): la tarjeta de Sabina dice a quién se apunta el cobro (solo panel, sesión del equipo).
  "src/lib/sabina/dinero/cobrar-factura.ts",
];


function archivos(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "node_modules" || name === ".next" || name === "__tests__") continue;
      archivos(p, out);
    } else if (/\.(ts|tsx|js|mjs)$/.test(name)) out.push(p);
  }
  return out;
}
const fuentes = archivos(join(RAIZ, "src")).map((f) => ({ rel: relative(RAIZ, f).split(sep).join("/"), texto: readFileSync(f, "utf8") }));

/** Lo que delata a quien lee o escribe el doctor que cobró. */
const HUELLAS = [/doctor-que-cobro/, /doctorCobroId/, /SELECT[^;`]*"doctorId"[^;`]*FROM\s+payments\b/i, /payments\s+(AS\s+p\s+)?SET\s+"doctorId"/i, /useDoctorQueCobro|LineaCobro|SelectorDoctorQueCobro/];

test("REGLA 5: la columna NO está en schema.prisma → ningún include/select de Prisma (portal, recibos, PDF) la trae", () => {
  const schema = leer("prisma/schema.prisma");
  const payment = /model Payment \{([\s\S]*?)\n\}/.exec(schema)?.[1] ?? "";
  assert.ok(payment.includes("invoiceId"), "encontré el modelo Payment");
  assert.ok(!/\bdoctorId\b/.test(payment), "payments.doctorId no se declara en Prisma");
});

test("REGLA 5: SOLO los archivos internos de la lista blanca nombran el doctor del pago", () => {
  const nombran = fuentes.filter((f) => HUELLAS.some((h) => h.test(f.texto))).map((f) => f.rel).sort();
  const permitidos = new Set(ARCHIVOS_QUE_LEEN_EL_DOCTOR_DEL_PAGO);
  const fuera = nombran.filter((f) => !permitidos.has(f));
  assert.deepEqual(fuera, [], `archivos que leen el doctor del pago y no están en la lista blanca: ${fuera.join(", ")}`);
  // Y la lista no tiene muertos (cada archivo existe y de verdad lo usa).
  for (const f of ARCHIVOS_QUE_LEEN_EL_DOCTOR_DEL_PAGO) assert.ok(nombran.includes(f), `${f} está en la lista pero no lo usa`);
});

test("REGLA 5: ningún archivo de la lista blanca es del portal, PDF, recibo, WhatsApp, correo, CFDI ni API pública", () => {
  const prohibido = /(^|\/)(portal|paciente|pdf|recibo|receipt|whatsapp|email|correo|cfdi|facturapi|public|reservar|descubre|webhooks?|cron)(\/|[.-]|$)/i;
  for (const f of ARCHIVOS_QUE_LEEN_EL_DOCTOR_DEL_PAGO) {
    assert.ok(!prohibido.test(f), `${f} parece de cara al paciente`);
    assert.ok(f.startsWith("src/lib/") || f.startsWith("src/app/api/invoices/") || f.startsWith("src/app/api/quotes/") || f.startsWith("src/components/dashboard/"), f);
  }
  // Las rutas nuevas exigen la sesión del equipo (getAuthContext), nunca la del portal.
  for (const ruta of ["src/app/api/invoices/[id]/doctor-que-cobro/route.ts", "src/app/api/invoices/doctor-que-cobro/route.ts"]) {
    const t = leer(ruta);
    assert.ok(t.includes("getAuthContext") && !t.includes("getPatientPortalContext"), ruta);
    assert.ok(/denyIfMissingPermission\(ctx, "billing\.view"\)/.test(t), `${ruta} pide billing.view`);
  }
});

/**
 * Arreglos 1 (m6): la fuga más probable no nombra la columna: un `SELECT p.*`/`SELECT *` o un `to_jsonb(p)`/
 * `row_to_json(p)` sobre payments la devolvería en cuanto se pegue el SQL. En archivos de cara al paciente,
 * eso tampoco.
 */
const HUELLAS_SIN_NOMBRE = [
  /SELECT\s+(DISTINCT\s+)?(\w+\.)?\*[\s\S]{0,300}\b(FROM|JOIN)\s+"?payments"?\b/i,
  /\b(to_jsonb|row_to_json|to_json)\s*\(\s*"?\w+"?\s*\)[\s\S]{0,300}\b(FROM|JOIN)\s+"?payments"?\b/i,
  /\b(FROM|JOIN)\s+"?payments"?\b[\s\S]{0,300}\b(to_jsonb|row_to_json|to_json)\s*\(/i,
];

test("REGLA 5 (m6): las huellas sin nombre muerden (control) y no aparecen en nada de cara al paciente", () => {
  // Control: cada huella reconoce su fuga.
  assert.ok(HUELLAS_SIN_NOMBRE[0].test("prisma.$queryRaw`SELECT p.* FROM payments p WHERE p.\"invoiceId\" = ${id}`"));
  assert.ok(HUELLAS_SIN_NOMBRE[0].test("SELECT * FROM \"payments\" WHERE id = 1"));
  assert.ok(HUELLAS_SIN_NOMBRE[1].test("SELECT to_jsonb(p) FROM payments p"));
  assert.ok(HUELLAS_SIN_NOMBRE[2].test("SELECT x FROM payments AS p JOIN y ON row_to_json(p)"));
  assert.ok(!HUELLAS_SIN_NOMBRE.some((h) => h.test("SELECT p.id, p.amount FROM payments p")), "columnas explícitas: no es fuga");
});

test("REGLA 5: las rutas y plantillas del paciente no leen ni devuelven el campo (portal, recibos, PDF, WhatsApp, correo, CFDI)", () => {
  const deCaraAlPaciente = fuentes.filter((f) =>
    /^src\/app\/(portal|api\/paciente|api\/portal|paciente)\//.test(f.rel) ||
    /^src\/lib\/(patient-portal|pdf|whatsapp|email|cfdi)/.test(f.rel) ||
    /^src\/lib\/(email|whatsapp|cfdi|facturapi)\.ts$/.test(f.rel) ||
    /^src\/lib\/invoices\/(print-pdf|recibo|comprobante)/.test(f.rel) ||
    /^src\/app\/api\/(cfdi|webhooks|public)\//.test(f.rel),
  );
  assert.ok(deCaraAlPaciente.length > 20, `revisé ${deCaraAlPaciente.length} archivos de cara al paciente`);
  for (const f of deCaraAlPaciente) {
    for (const h of HUELLAS) assert.ok(!h.test(f.texto), `${f.rel} nombra el doctor que cobró (${h})`);
    // m6: ni un SELECT * / to_jsonb sobre payments que la arrastre sin nombrarla.
    for (const h of HUELLAS_SIN_NOMBRE) assert.ok(!h.test(f.texto), `${f.rel} lee payments entero (${h}): devolvería el doctor que cobró`);
  }
});

test("el reembolso no lleva doctor: la escritura excluye 'refund' y la línea «Cobró» no se pinta en reembolsos", () => {
  assert.match(leer("src/lib/dinero/doctor-que-cobro-db.ts"), /p\.method NOT IN \(\$\{Prisma\.join\(\[\.\.\.METODOS_SIN_DOCTOR\]\)\}\)/);
  assert.match(leer("src/components/dashboard/billing/invoice-detail-modal.tsx"), /\{!isRefund && <LineaCobro /);
  // La ruta de reembolso y los cobros automáticos no escriben doctor (caen a la factura al leerse).
  for (const f of [
    "src/app/api/invoices/[id]/refund/route.ts",
    "src/lib/patient-portal/online-payment.ts",
    "src/lib/factura-mp/servicio.server.ts",
    "src/lib/cobro-automatico/factura.server.ts",
    "src/lib/anticipos/servicio.server.ts",
  ]) {
    assert.ok(!HUELLAS.some((h) => h.test(leer(f))), f);
  }
});

// ── Arreglos 1: lo que se ve = lo que se guarda (m3/m4) y «Cambiar» (m8) ───

test("m3/m4: con el selector PINTADO viaja SIEMPRE lo que enseña, se toque o no; sin pintar, nada", () => {
  assert.deepEqual(cuerpoDelCobro({ activo: true, pintado: true, valor: "dr-bruno" }), { doctorCobroId: "dr-bruno" }, "sin tocar: el sugerido que se ve");
  assert.deepEqual(cuerpoDelCobro({ activo: true, pintado: true, valor: "" }), { doctorCobroId: null }, "«Sin asignar» que se ve");
  assert.deepEqual(cuerpoDelCobro({ activo: true, pintado: false, valor: "dr-bruno" }), {}, "sin selector: el servidor pone la regla");
  assert.deepEqual(cuerpoDelCobro({ activo: false, pintado: true, valor: "dr-bruno" }), {}, "sin el SQL: nada");
  // El selector se registra al pintarse (y el hook ya no mira si se tocó).
  const comp = leer("src/components/dashboard/billing/doctor-que-cobro.tsx");
  assert.match(comp, /useEffect\(\(\) => \(activo \? registrarPintado\(\) : undefined\), \[activo, registrarPintado\]\)/);
  assert.doesNotMatch(comp, /!tocadoRef\.current\) return \{\}/);
});

test("m3: el abono al plan propone con la nota que RECIBE el dinero; con varias notas, sin selector", () => {
  assert.deepEqual(notaDelSelectorDeAbono([], "nota-vieja"), { invoiceId: "nota-vieja", variasNotas: false }, "sin monto: la primera abierta");
  assert.deepEqual(notaDelSelectorDeAbono([{ invoiceId: "nota-2" }], "nota-1"), { invoiceId: "nota-2", variasNotas: false }, "la del reparto, no notas[0]");
  assert.deepEqual(notaDelSelectorDeAbono([{ invoiceId: "a" }, { invoiceId: "b" }], "a").variasNotas, true);
  const abono = leer("src/components/dashboard/cobrar-hoy/abono-al-plan.tsx");
  assert.match(abono, /pagoHoy > 0 && !variasNotas && <SelectorDoctorQueCobro/);
  assert.match(abono, /variasNotas && doctorCobro\.datos\?\.activo && <p [^>]*>\{textosDinero\(locale\)\.doctorQueCobro\.cadaNota\}/);
  assert.doesNotMatch(abono, /planInicial\.notas\[0\]/, "ya no propone con notas[0]");
});

test("m8: «Cambiar» abre con el doctor actual aunque ya no reciba citas, y «Guardar» apagado hasta elegir otro", async () => {
  // El componente importa su CSS module (tamaños táctiles): en tsx, cada clase vale su propio nombre.
  (Module as any)._extensions[".css"] = (m: any) => {
    m.exports = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
  };
  const { EditorDeCambio } = await import("@/components/dashboard/billing/doctor-que-cobro");
  const doctores = [{ id: "dra-ana", nombre: "Ana Ríos" }, { id: "dr-bruno", nombre: "Bruno Díaz" }];
  assert.deepEqual(editorDeCambio({ actualId: "dr-baja", doctores, elegido: "dr-baja" }), { actualFueraDeLista: true, puedeGuardar: false });
  assert.deepEqual(editorDeCambio({ actualId: "dr-baja", doctores, elegido: "" }), { actualFueraDeLista: true, puedeGuardar: true }, "«Sin asignar» a propósito sí");
  assert.deepEqual(editorDeCambio({ actualId: "dra-ana", doctores, elegido: "dra-ana" }), { actualFueraDeLista: false, puedeGuardar: false });
  assert.deepEqual(editorDeCambio({ actualId: null, doctores, elegido: "" }), { actualFueraDeLista: false, puedeGuardar: false });

  const pintar = (elegido: string) => renderToStaticMarkup(createElement(
    I18nProvider,
    { locale: "es", dict: es as any } as any,
    createElement(EditorDeCambio, {
      paymentId: "pago-1", doctores, actual: "dr-baja", nombreActual: "Iván Baja", actualFueraDeLista: true,
      elegido, puedeGuardar: elegido !== "dr-baja", guardando: false, error: null,
      alElegir: () => {}, alGuardar: () => {}, alCancelar: () => {},
    }),
  ));
  const html = pintar("dr-baja");
  assert.match(html, /<option value="dr-baja" disabled="" selected="">Iván Baja \(ya no recibe citas\)<\/option>/, "abre con el actual, deshabilitado y elegido");
  assert.match(html, /<button[^>]*disabled=""[^>]*data-doctor-que-cobro-guardar/, "Guardar apagado");
  const otro = pintar("dra-ana");
  assert.match(otro, /<option value="dra-ana" selected="">Ana Ríos<\/option>/);
  assert.doesNotMatch(otro, /<button[^>]*disabled=""[^>]*data-doctor-que-cobro-guardar/, "Guardar encendido con otro doctor");
});
