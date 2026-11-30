/**
 * Revisión t5 (A1–A4): todo lo que dice «saldo» o «deuda» —al paciente y en el panel— resta lo que aún
 * no se debe (por hacer de planes, por vencer de ortodoncia «Precio total») con EL MISMO ayudante
 * (`lib/dinero/lo-que-se-debe.server.ts`, que es `computeReceivables`). La aritmética está probada en
 * `plan-por-cobrar-api.test.ts` (PGlite) y `por-cobrar-vencido.test.ts`; esto es el candado de que
 * cada sitio sigue cableado a ella.
 *
 * Run: npm run test:plan-por-cobrar
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pendientesPrevios } from "@/lib/invoices/cobrar-hoy";
import { deudaDeNotaDelPlan, type FilaParaDeuda } from "@/lib/treatments/por-cobrar";
import { join } from "node:path";

const RAIZ = join(__dirname, "..", "..", "..", "..");
const leer = (rel: string) => readFileSync(join(RAIZ, rel), "utf8");

const SITIOS: Array<{ archivo: string; usa: RegExp; que: string }> = [
  { archivo: "src/lib/inbox/template-offer.ts", usa: /balance: Math\.max\(0, Math\.round\(\(saldo - \(noSeDebe\?\.total \?\? 0\)\)/, que: "A1 · «Aviso de saldo» del Inbox" },
  { archivo: "src/app/api/invoices/[id]/send-whatsapp/route.ts", usa: /balance: saldoDelAviso,/, que: "A1 · aviso de saldo de la nota" },
  { archivo: "src/app/api/paciente/payments/route.ts", usa: /pendingTotal \+= inv\.balance - \(inv\.aunNoSeDebe \?\? 0\)/, que: "A1 · portal → Pagos" },
  { archivo: "src/app/api/paciente/summary/route.ts", usa: /sum \+ exigible\(inv\)/, que: "A1 · portal → Inicio" },
  { archivo: "src/app/dashboard/reports/cargar-reportes.ts", usa: /withDebtAmount: Math\.max\(0, Math\.round\(\(Number\(debtAggregate\?\._sum\?\.balance \?\? 0\) - \(noSeDebe\?\.total \?\? 0\)\)/, que: "A3 · Reportes" },
  { archivo: "src/app/api/analytics/patients-value/route.ts", usa: /balance: saldoDe\(r\.id, r\.balance\)/, que: "A3 · valor de pacientes" },
  { archivo: "src/app/api/analytics/churn-risk/route.ts", usa: /noSeDebePorPaciente\.get\(r\.id\)/, que: "A3 · pacientes en riesgo" },
  { archivo: "src/app/api/patients/route.ts", usa: /\(inv\.balance \?\? 0\) - noSeDebe\(inv\.id\)/, que: "A4 · lista de Pacientes" },
  { archivo: "src/app/api/patients/[id]/lo-que-aun-no-se-debe/route.ts", usa: /loQueAunNoSeDebe\(ctx\.clinicId, \{ ids:/, que: "A2/A4 · cabecera y Estado de cuenta" },
];

for (const s of SITIOS) {
  test(`${s.que}: resta lo que aún no se debe con el ayudante único`, () => {
    const codigo = leer(s.archivo);
    assert.match(codigo, /from "@\/lib\/dinero\/lo-que-se-debe\.server"/, `${s.archivo} importa el ayudante`);
    assert.match(codigo, s.usa, `${s.archivo} lo usa en su cifra`);
  });
}

test("A2: «Estado de cuenta» (lateral, Resumen y Facturación) dice aparte cuánto aún no se debe", () => {
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  assert.match(ficha, /pendingBalance=\{saldoParaPintar\}/, "la cabecera: lo que se debe de verdad");
  // ws1-t11: mientras «lo que aún no se debe» no es el de las facturas de ahora, la cabecera no pinta cifra.
  assert.match(ficha, /const saldoParaPintar: number \| null = montosListos \? saldoQueSeDebe : null;/);
  assert.equal((ficha.match(/aunNoSeDebe(: porHacerCompleto)?\s*[,}]/g) ?? []).length >= 3, true, "los tres «Estado de cuenta» reciben la cifra");
  for (const f of [
    "src/components/dashboard/patient-detail/side-cards.tsx",
    "src/components/dashboard/pacientes-rediseno/resumen.tsx",
    "src/components/dashboard/patient-detail/billing-tab.tsx",
  ]) assert.match(leer(f), /patients\.sideCards\.aunNoSeDebe/, f);
});

test("v7 (QA de t12): «Estado de cuenta» (Resumen, lateral y Facturación) dice lo que se DEBE, no el saldo de la nota", () => {
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  assert.match(ficha, /saldo: saldoQueSeDebe,\n\s*aunNoSeDebe: porHacerCompleto,\n\s*pagadoDeLoPorHacer: pagadoPorAdelantado,\n\s*cuotasPorVencer,\n\s*credito: creditBalance,/, "Resumen");
  assert.match(ficha, /balance: saldoQueSeDebe,\n\s*aunNoSeDebe: porHacerCompleto,\n\s*pagadoDeLoPorHacer: pagadoPorAdelantado,\n\s*cuotasPorVencer,\n\s*credit: creditBalance,/, "lateral");
  assert.match(ficha, /summary=\{\{ total: totalPlan, paid: totalPaid, balance: saldoQueSeDebe, aunNoSeDebe: porHacerCompleto, pagadoDeLoPorHacer: pagadoPorAdelantado, cuotasPorVencer, cargando: montosCargando, fallo: montosFallo, onReintentar: reintentarMontos \}\}/, "Facturación");
  // ws1-t11: los otros dos «Estado de cuenta» también esperan la cifra («…» mientras carga).
  assert.equal((ficha.match(/credito?: creditBalance,\n\s*cargando: montosCargando, fallo: montosFallo, onReintentar: reintentarMontos,/g) ?? []).length, 2, "Resumen y lateral");
  // arreglos1 (M1 de t12): «cargando» es solo mientras llega; si falla, «fallo» + «Reintentar», no «…» eterno.
  assert.match(ficha, /const montosCargando = !montosListos && !montosFallo;/);
  assert.doesNotMatch(ficha, /saldo: totalBalance|balance: totalBalance/, "ningún «Estado de cuenta» con la suma de saldos");
  assert.doesNotMatch(ficha, /hasBalance=\{totalBalance > 0\}/, "la pestaña Facturación no se pinta «con deuda» por lo que aún no se debe");
  // v8 (t5, V1): saldo a favor = SOLO el libro; lo adelantado de un plan es «de lo por hacer, ya pagado».
  assert.doesNotMatch(ficha, /creditBalance \+ adelantoEnPlanes/);
  // v12 (t5, m1): sin las cuotas por vencer, que van aparte.
  assert.match(ficha, /const porHacerCompleto = Math\.round\(\(aunNoSeDebe - cuotasPorVencer \+ adelantoEnPlanes\) \* 100\) \/ 100;/);
  for (const f of [
    "src/components/dashboard/patient-detail/side-cards.tsx",
    "src/components/dashboard/pacientes-rediseno/resumen.tsx",
    "src/components/dashboard/patient-detail/billing-tab.tsx",
  ]) assert.match(leer(f), /textoPagadoPorAdelantado\(t, /, f); // v16: el texto sale del ayudante (con la clave de siempre)
  assert.match(leer("src/lib/dinero/pagado-por-adelantado-texto.ts"), /"patients\.sideCards\.pagadoDeLoPorHacer"/);
  assert.match(leer("src/lib/dinero/lo-que-se-debe.server.ts"), /Math\.min\(d\.saldoAFavor, d\.porHacer\)/);
  assert.match(leer("src/app/api/patients/[id]/lo-que-aun-no-se-debe/route.ts"), /adelantosEnNotasDePlan\(ctx\.clinicId,/);
  // «Cobrar hoy»: «Además tiene $X por cobrar en notas anteriores» sin lo por hacer del plan.
  assert.match(ficha, /pendientes=\{montosListos \? pendientesPrevios\(invoices, aunNoSeDebePorFactura\) : null\}/);
  // El «aún no se debe» ya no es «de esto» (el número grande ya lo descuenta).
  for (const f of [
    "src/components/dashboard/patient-detail/side-cards.tsx",
    "src/components/dashboard/pacientes-rediseno/resumen.tsx",
    "src/components/dashboard/patient-detail/billing-tab.tsx",
  ]) assert.doesNotMatch(leer(f), /Math\.min\((finanzas\.saldo|finance\.balance|summary\.balance), /, f);
  assert.doesNotMatch(leer("src/i18n/dictionaries/es.json"), /"aunNoSeDebe": "De esto/);
});

test("v7 (QA de t12): la Cuenta del plan se relee sola al aceptar un presupuesto y al cerrar el plan", () => {
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  const desde = ficha.indexOf("const cuentasDePlanes = useCuentasDelPaciente(");
  const llamada = ficha.slice(desde, ficha.indexOf(");", desde));
  assert.match(llamada, /\(invoices as any\[\]\)\.map/, "la clave lleva las notas del paciente (aceptar crea la nota sin tocar el plan)");
  assert.ok(desde > ficha.indexOf("const [invoices, setInvoices] = useState("), "se llama después de declarar `invoices`");
  assert.match(ficha, /onCuentaCambio=\{alCambiarDineroDePlanes\}/);
  assert.match(ficha, /onCambio=\{\(\) => alCambiarDineroDePlanes\(\)\}/);
  const presupuestos = leer("src/components/quotes/quotes-tab.tsx");
  assert.match(presupuestos, /onChanged=\{recargarYAvisar\}/);
  assert.match(presupuestos, /onRecargar=\{recargarYAvisar\}/);
  const tarjeta = leer("src/components/dashboard/expediente-rediseno/cuenta-del-plan.tsx");
  assert.match(tarjeta, /onCambio\?\.\(notas\);\n\s*setTimeout\(\(\) => router\.refresh\(\), 0\);/);
  assert.match(leer("src/components/dashboard/expediente-rediseno/plan-tratamiento.tsx"), /cuentas\?\.get\(p\.id\)\?\.estado === "ABANDONED"/);
});

test("v7 (QA de t12): «Completar consulta» guarda antes lo escrito en «Nueva consulta»", () => {
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  const desde = ficha.indexOf("const cerrarConsulta = useCallback(");
  const cuerpo = ficha.slice(desde, ficha.indexOf("/complete`", desde));
  assert.ok(cuerpo.indexOf("guardarConsultaAbiertaRef.current") > 0, "se guarda la consulta abierta…");
  assert.ok(cuerpo.indexOf("guardarConsultaAbiertaRef.current") < cuerpo.indexOf("const notaFirmada = notaFirmadaDeLaConsultaRef.current"), "…antes de decidir con qué nota se cierra");
  assert.match(cuerpo, /=== "fallo"\) return;/);
  assert.equal((ficha.match(/registrarGuardado=\{registrarGuardadoDeConsulta\}/g) ?? []).length, 2, "las dos «Nueva consulta» dentales");
  const form = leer("src/components/clinical/dental-form.tsx");
  assert.match(form, /onSaved\(record\);\n\s*return true;/);
  assert.match(form, /return \(await guardar\(\)\) \? "guardada" : "fallo";/);
  assert.match(form, /return \(\) => registrarGuardado\(null\);/);
});

test("v4 · N1: la cabecera se relee también cuando cambian las cuentas de los planes («marcar hecho»)", () => {
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  const desde = ficha.indexOf("porFactura: aunNoSeDebePorFactura, listo: montosListos, fallo: montosFallo, intentoFallido: montosIntentoFallido, reintentar: reintentarMontos } = useLoQueAunNoSeDebe(");
  assert.ok(desde >= 0, "la llamada a useLoQueAunNoSeDebe");
  const llamada = ficha.slice(desde, ficha.indexOf(");", desde));
  assert.match(llamada, /refrescoCuentas/);
  assert.match(llamada, /planesDelServidor/);
});

test("v4 · sospecha 2: un plan TERMINADO no enseña «Cerrar plan»", () => {
  assert.match(leer("src/components/dashboard/expediente-rediseno/cuenta-del-plan.tsx"), /cuenta\.estado !== "COMPLETED" && \(c\.porHacer > 0\.005/);
});

test("v4 · N2: el aviso de la nota de ortodoncia dice lo vencido y el total aparte; el bot, «Debes» = lo vencido", () => {
  const ruta = leer("src/app/api/invoices/[id]/send-whatsapp/route.ts");
  assert.match(ruta, /saldoTotalDelTratamiento,/);
  assert.match(ruta, /if \(aunNo > 0\)/, "ya no solo las notas de plan: también ortodoncia");
  assert.match(leer("src/lib/whatsapp/cobranza/datos.ts"), /vencido: redondea\(vencidoTotal\)/);
});

test("v4 · N3: el correo de la nota lleva la línea del portal y su link cobra solo lo debido", () => {
  assert.match(leer("src/app/api/invoices/[id]/send-email/route.ts"), /aunNoSeDebe,\n\s*\}\);/);
  // v5 (N4/N5): un solo cálculo del monto (`montoParaLink`) para el POST, el GET y Stripe.
  assert.match(leer("src/lib/factura-mp/servicio.server.ts"), /const cuanto = montoParaLink\(\{ sugerido, saldo: saldoPorCobrar\(inv\), noSeDebe, adelanto: args\.adelanto === true \}\);/);
  assert.match(leer("src/app/api/paciente/payments/checkout/route.ts"), /montoParaLink\(\{ sugerido: invoice\.balance, saldo: invoice\.balance, noSeDebe, adelanto: body\?\.adelanto === true \}\)/);
});

test("A8: la lista de Pacientes ya no trae todas las facturas con deuda de la clínica", () => {
  const ruta = leer("src/app/api/patients/route.ts");
  assert.doesNotMatch(ruta, /select: \{ id: true, patientId: true, balance: true \},\n\s*\}\),/);
  assert.match(ruta, /candidatasNoExigibles\(ctx\.clinicId\)/);
});

test("v7: «Cobrar hoy» — «además tiene $X por cobrar» sin lo que aún no se debe", () => {
  const facturas = [
    { id: "nota-plan", status: "PENDING", balance: 2050.5 },
    { id: "extra", status: "PARTIAL", balance: 300 },
    { id: "pagada", status: "PAID", balance: 0 },
  ];
  assert.deepEqual(pendientesPrevios(facturas), { cuantas: 2, saldo: 2350.5 }, "sin datos, como siempre");
  assert.deepEqual(pendientesPrevios(facturas, { "nota-plan": 2050.5 }), { cuantas: 1, saldo: 300 }, "plan sin hacer: no cuenta");
  assert.deepEqual(pendientesPrevios(facturas, { "nota-plan": 1250.5 }), { cuantas: 2, saldo: 1100 }, "lo hecho sí");
});

test("v8 · V1 (caso de la QA): plan $2,600, $800 hecho, $1,000 pagado → debe $0; por hacer $1,800, de los que $200 ya pagados", () => {
  const nota = {
    id: "n1", total: 2600, paid: 1000, createdAt: new Date("2026-10-20T16:00:00Z"), discount: 0, taxRate: null, taxIncluded: true,
    items: [
      { name: "Limpieza", quantity: 1, unitPrice: 800, planItemId: "f1" },
      { name: "Corona", quantity: 1, unitPrice: 1800, planItemId: "f2" },
    ],
  };
  const filas = new Map<string, FilaParaDeuda>([
    ["f1", { id: "f1", estado: "hecho", hechoEn: new Date("2026-10-25T16:00:00Z") }],
    ["f2", { id: "f2", estado: "pendiente", hechoEn: null }],
  ]);
  const d = deudaDeNotaDelPlan(nota, filas, null);
  // Lo que suman la ficha («aún no se debe» = por hacer sin pagar) y el endpoint (`adelanto`, con tope en lo por hacer).
  const aunNoSeDebe = d.porHacerSinPagar;
  const adelanto = Math.min(d.saldoAFavor, d.porHacer);
  assert.equal(d.debe, 0);
  assert.equal(aunNoSeDebe, 1600);
  assert.equal(adelanto, 200, "«De lo por hacer, $200 ya están pagados»");
  assert.equal(aunNoSeDebe + adelanto, 1800, "«Además, $1,800 por hacer» = el «Por hacer» de la Cuenta del plan");
  assert.equal(d.porHacer, 1800);
});

test("v8 · V2: «Completar consulta» una sola a la vez (ref + botones desactivados) y sin guardar dos veces", () => {
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  const desde = ficha.indexOf("const handleEndConsult = useCallback(");
  const guardia = ficha.slice(desde, ficha.indexOf("}, [t]);", desde));
  assert.match(guardia, /if \(completandoConsultaRef\.current\) return;\n\s*completandoConsultaRef\.current = true;\n\s*setCompletandoConsulta\(true\);/);
  assert.match(guardia, /finally \{\n\s*if \(tope\) clearTimeout\(tope\);\n\s*completandoConsultaRef\.current = false;\n\s*setCompletandoConsulta\(false\);/);
  assert.match(ficha, /cerrarConsultaRef\.current = cerrarConsulta;/);
  assert.match(ficha, /onClose=\{\(\) => handleEndConsult\(\)\}\n\s*ocupado=\{completandoConsulta\}/);
  const barra = leer("src/components/dashboard/patient-detail/consult-bar.tsx");
  assert.equal((barra.match(/disabled=\{ocupado\}/g) ?? []).length, 2, "«Completar» y la X");
  // El formulario: un guardado en curso se espera, no se repite (botón «Guardar consulta» incluido).
  const form = leer("src/components/clinical/dental-form.tsx");
  assert.match(form, /if \(guardadoEnCursoRef\.current\) return guardadoEnCursoRef\.current;/);
  assert.match(form, /if \(guardadoEnCursoRef\.current\) return \(await guardadoEnCursoRef\.current\) \? "guardada" : "fallo";/);
  assert.match(form, /onSubmit=\{e => \{ e\.preventDefault\(\); void guardar\(\); \}\}/);
});

test("v8 · V3 y sospecha 1: el motivo de la barra cuenta; vitales, exploración, pronóstico y dientes son «algo escrito»", () => {
  const form = leer("src/components/clinical/dental-form.tsx");
  assert.match(form, /dxs\.length === 0 && !motivoEnLaBarraRef\.current\)/);
  assert.match(form, /tieneContenido\(form\) \|\| tieneContenido\(vitals\) \|\| tieneContenido\(exploracion\) \|\|\n\s*!!pronostico \|\| dxs\.length > 0 \|\| selectedProcs\.length > 0 \|\| odoBasesRef\.current\.size > 0;/);
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  // Solo cuenta lo que la barra de verdad dejó en la nota (PATCH bien), y solo motivo o diagnóstico.
  assert.match(ficha, /barraEnLaNota = !!r\?\.ok;/);
  assert.match(ficha, /const motivoODiagnostico = barraEnLaNota && !!\(borrador\.subjective\.trim\(\) \|\| borrador\.assessment\.trim\(\)\);/);
  assert.match(ficha, /guardarConsulta\(\{ motivoODiagnostico \}\)/);
});

test("v9 · M1: la Cuenta del plan llama «Pagado por adelantado» a lo pagado de más sobre lo hecho; «saldo a favor» es solo el libro", () => {
  const tarjeta = leer("src/components/dashboard/expediente-rediseno/cuenta-del-plan.tsx");
  assert.match(tarjeta, /<div data-cifra="pagado-por-adelantado">\n\s*<dt>\{t\("planTratamiento\.cobro\.pagadoPorAdelantado"\)\}<\/dt>/);
  assert.doesNotMatch(tarjeta, /planTratamiento\.cobro\.saldoAFavor/, "ningún «Saldo a favor» para dinero que sigue en la nota");
  const es = JSON.parse(leer("src/i18n/dictionaries/es.json"));
  const en = JSON.parse(leer("src/i18n/dictionaries/en.json"));
  assert.equal(es.planTratamiento.cobro.pagadoPorAdelantado, "Pagado por adelantado");
  assert.equal(en.planTratamiento.cobro.pagadoPorAdelantado, "Paid in advance");
  // Lo que dice lo mismo en «Estado de cuenta» y la ayuda de la tarjeta: «pagados por adelantado», no «a favor».
  // v14 (QA): el mismo rótulo que la tarjeta, «Pagado por adelantado: $X».
  assert.ok(es.patients.sideCards.pagadoDeLoPorHacer.startsWith(es.planTratamiento.cobro.pagadoPorAdelantado));
  assert.match(es.planTratamiento.cobro.tambienAFavor, /pagados por adelantado/);
  assert.doesNotMatch(es.planTratamiento.cobro.ayudaAdelanto, /a favor/);
});

test("v9 · observación 1: «Completar consulta» tiene tope: pasado, suelta los botones y avisa", () => {
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  assert.match(ficha, /const TOPE_COMPLETAR_CONSULTA_MS = 90_000;/);
  const desde = ficha.indexOf("const handleEndConsult = useCallback(");
  const guardia = ficha.slice(desde, ficha.indexOf("}, [t]);", desde));
  assert.match(guardia, /Promise\.race\(\[/);
  assert.match(guardia, /setTimeout\(\(\) => resolver\("tarda"\), TOPE_COMPLETAR_CONSULTA_MS\)/);
  assert.match(guardia, /if \(resultado === "tarda"\) toast\.error\(t\("patients\.consult\.completeSlow"\)/);
  const es = JSON.parse(leer("src/i18n/dictionaries/es.json"));
  assert.ok(es.patients.consult.completeSlow);
});

test("A9 (27-oct): con cuotas acordadas manda la mensualidad — Caja, Cuenta del plan, aviso, Sabina y la ficha usan la misma regla", () => {
  // Una sola regla (`deudaConCuotasAcordadas`), en Caja (→ `loQueAunNoSeDebe`, portal, Inbox, Pacientes) y en la Cuenta del plan.
  const caja = leer("src/lib/caja.ts");
  assert.match(caja, /const deuda = deLoHecho && esPlanAPlazos\(porFactura\.get\(f\.id\)\) \? deudaConCuotasAcordadas\(deLoHecho, delCalendario\) : deLoHecho;/);
  assert.match(caja, /if \(deuda\?\.porCuotas\) porVencerCuotasC \+= /);
  const cuenta = leer("src/lib/treatments/cobro.server.ts");
  assert.match(cuenta, /deudaConCuotasAcordadas\(deLoHecho, estadoDelPlan\(calendarioDeCuotas\(c, l\.nota\.total\), pagosDesdeFilas\(cobros\.get\(f\.id\)\), hoy\)\.importeVencido\)/);
  const ayudante = leer("src/lib/dinero/lo-que-se-debe.server.ts");
  assert.match(ayudante, /const porVencer = Math\.round\(\(\(s\.porVencerOrto \?\? 0\) \+ \(s\.porVencerCuotas \?\? 0\)\) \* 100\) \/ 100;/);
  // El bot y el WhatsApp de cobranza ya siguen el calendario de cuotas: la misma cuenta (`estadoDelPlan`).
  const datos = leer("src/lib/whatsapp/cobranza/datos.ts");
  assert.match(datos, /const estado = estadoDelPlan\(cuotas, f\.pagos, hoy\);/);
  // El aviso de saldo (ruta y tarjeta de Sabina): lo vencido y, aparte, el saldo total.
  const ruta = leer("src/app/api/invoices/[id]/send-whatsapp/route.ts");
  assert.match(ruta, /const aCuotas = noSeDebe\.porVencer > 0;\n\s*if \(aCuotas\) saldoTotalDelTratamiento = invoice\.balance;/);
  const sabina = leer("src/lib/sabina/dinero/avisar-saldo.ts");
  assert.match(sabina, /const m = await mensajeDe\(ctx, f, aCuotas \? saldoCompleto : null\);/);
  assert.match(sabina, /saldoTotalDelTratamiento,\n/);
  // La ficha dice por qué: cuotas vencidas, no «lo hecho».
  const tarjeta = leer("src/components/dashboard/expediente-rediseno/cuenta-del-plan.tsx");
  assert.match(tarjeta, /c\.aCuotas \? "planTratamiento\.cobro\.vencidoCuotas" : "planTratamiento\.cobro\.vencidoDe"/);
  assert.match(tarjeta, /t\("planTratamiento\.cobro\.cuotasAyuda"\)/);
  const abono = leer("src/components/dashboard/cobrar-hoy/abono-al-plan.tsx");
  assert.match(abono, /plan\.aCuotas \? "planTratamiento\.cobro\.debeHoyCuotas" : "planTratamiento\.cobro\.debeHoy"/);
  // v14: la forma de la cuenta vive en un ayudante que usan /cuentas y las acciones («Hecho», «Cerrar plan»).
  assert.match(leer("src/lib/treatments/cuenta-para-la-ficha.server.ts"), /aCuotas: cuenta\.aCuotas \?\? false,/);
  for (const idioma of ["es", "en"]) {
    const cobro = JSON.parse(leer(`src/i18n/dictionaries/${idioma}.json`)).planTratamiento.cobro;
    for (const k of ["vencidoCuotas", "cuotasAyuda", "tambienAdelantoCuotas", "cerrarSigueCuotas", "debeHoyCuotas", "ayudaAdelantoCuotas"]) {
      assert.ok(cobro[k], `${idioma}: planTratamiento.cobro.${k}`);
    }
    for (const k of ["vencidoCuotas", "tambienAdelantoCuotas", "cerrarSigueCuotas"]) assert.match(cobro[k], /\{monto\}/);
    assert.match(cobro.ayudaAdelantoCuotas, /\{debe\}[\s\S]*\{saldo\}/);
  }
});

test("v11 · «Hecho» en la tarjeta del plan: misma acción que la consulta, refresca la ficha sin recargar; plan cerrado sin botones", async () => {
  const tarjeta = leer("src/components/dashboard/expediente-rediseno/plan-tratamiento.tsx");
  assert.match(tarjeta, /<ProcedimientosDelPlan\n\s*planId=\{plan\.id\}\n\s*estadoDelPlan=\{plan\.status\}/);
  assert.match(tarjeta, /onCambio=\{\(\) => onCuentaCambio\?\.\(\[\]\)\}/, "relee cuentas, «Estado de cuenta» y el odontograma (alCambiarDineroDePlanes)");
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  assert.match(ficha, /puedeMarcarHecho=\{canEditTreatments \|\| currentUser\.role === "SUPER_ADMIN"\}/);
  assert.match(ficha, /refresco=\{`\$\{refrescoCuentas\}\|/);
  // `loQueAunNoSeDebe` (cabecera, «Estado de cuenta», Cobrar hoy) se relee con el mismo `refrescoCuentas`.
  assert.match(ficha, /useLoQueAunNoSeDebe\(\n\s*patient\.id,\n[^\n]*\n\s*`\$\{refrescoCuentas\}\|/);
  const bloque = leer("src/components/dashboard/expediente-rediseno/procedimientos-del-plan.tsx");
  assert.match(bloque, /^"use client";/);
  assert.match(bloque, /const cerrado = ESTADOS_DE_PLAN_SIN_HECHO\.includes\(estadoDelPlan\);\n\s*const conBotones = puede && !cerrado;/);
  // v17 (decisión 1): con la cita elegida (o «sin cita» y su motivo).
  assert.match(bloque, /await marcarHecho\(planId, \[f\.id\], "citaId" in eleccion \? eleccion\.citaId : null, undefined, \{\n\s*conCuenta: true,/);
  assert.match(bloque, /await deshacerHecho\(planId, f\.id, undefined, \{ conCuenta: true \}\)/);
  const ruta = leer("src/app/api/treatments/[id]/route.ts");
  assert.match(ruta, /const deniedPerm = esHecho && ctx\.role === "SUPER_ADMIN" \? null : denyIfMissingPermission\(ctx, "treatments\.edit"\);/);
  for (const idioma of ["es", "en"]) {
    const h = JSON.parse(leer(`src/i18n/dictionaries/${idioma}.json`)).planTratamiento.hecho;
    for (const k of ["procedimientos", "estadoPorHacer", "estadoEnCurso", "estadoHecho", "botonHecho", "marcando", "marcarAria", "deshacerAria", "ayudaTarjeta", "planCerrado"]) {
      assert.ok(h[k], `${idioma}: planTratamiento.hecho.${k}`);
    }
    assert.ok(h.error.plan_cerrado, `${idioma}: planTratamiento.hecho.error.plan_cerrado`);
    assert.match(h.estadoHecho, /\{fecha\}/);
  }

  // El cliente del deshacer: estado y avisos del servidor; un PATCH de antes (sin `item`) no es un éxito.
  const { deshacerHecho, ESTADOS_DE_PLAN_SIN_HECHO } = await import("@/lib/treatments/marcar-hecho-cliente");
  assert.deepEqual(ESTADOS_DE_PLAN_SIN_HECHO, ["ABANDONED"]);
  const pedidos: Array<{ url: string; body: string }> = [];
  const responde = (status: number, cuerpo: unknown) => async (url: string, init?: RequestInit) => {
    pedidos.push({ url, body: String(init?.body) });
    return new Response(JSON.stringify(cuerpo), { status });
  };
  const ok = await deshacerHecho("p 1", "f1", responde(200, {
    success: true, item: { id: "f1" }, estado: "en_curso", mensaje: "Listo.",
    odontograma: { conflictos: [{ mensaje: "Diente 16: no se devolvió." }] }, // sin motivo: no es un conflicto que se sepa decir
  }));
  // v12 (t5, m3): datos, no el texto español del servidor (la tarjeta lo dice en su idioma).
  assert.deepEqual(ok, { ok: true, status: 200, estado: "en_curso" });
  assert.equal(pedidos[0].url, "/api/treatments/p%201");
  assert.deepEqual(JSON.parse(pedidos[0].body), { action: "deshacer_hecho", itemId: "f1" });
  assert.deepEqual(await deshacerHecho("p", "f1", responde(409, { error: "Este plan está cerrado.", code: "plan_cerrado" })), { ok: false, status: 409, error: "Este plan está cerrado.", codigo: "plan_cerrado" });
  assert.equal((await deshacerHecho("p", "f1", responde(200, { success: true }))).noDisponible, true);
});

test("v12 · m3: los avisos de «Hecho» / «Deshacer» de la tarjeta salen en el idioma de la pantalla, no en el español del servidor", async () => {
  const { avisoDeHecho, avisoDeDeshacer, errorDeHecho, marcarHecho, deshacerHecho, CODIGOS_DE_HECHO, RESULTADOS_DE_HECHO } = await import("@/lib/treatments/marcar-hecho-cliente");
  const { getDict } = await import("@/i18n/dictionaries");
  const { makeT } = await import("@/i18n/t");
  const en = makeT(getDict("en"));
  const es = makeT(getDict("es"));
  const dicEn = JSON.parse(leer("src/i18n/dictionaries/en.json")).planTratamiento.hecho;
  // Cada estado, motivo y código tiene su texto en los dos idiomas.
  for (const d of [dicEn, JSON.parse(leer("src/i18n/dictionaries/es.json")).planTratamiento.hecho]) {
    for (const k of RESULTADOS_DE_HECHO) assert.ok(d.resultado[k], `resultado.${k}`);
    for (const k of CODIGOS_DE_HECHO) assert.ok(d.error[k], `error.${k}`);
  }

  // Marcar: el servidor manda su texto en español; la tarjeta usa el estado.
  const r = await marcarHecho("p", ["f1"], null, async () => new Response(JSON.stringify({
    success: true, items: [{ id: "f1", estado: "hecho" }],
    odontograma: [{ itemId: "f1", estado: "sin_cambio", mensaje: "Hecho. Este procedimiento no cambia el odontograma." }],
  }), { status: 200 }));
  assert.deepEqual(r, { ok: true, status: 200, resultado: "sin_cambio" });
  assert.equal(avisoDeHecho(en, r), dicEn.resultado.sin_cambio);
  assert.equal(avisoDeHecho(en, {}), dicEn.resultado.aplicado);
  assert.equal(avisoDeHecho(en, { resultado: "raro" }), dicEn.resultado.aplicado);

  // Deshacer: estado + conflictos como datos → frase en inglés, con el hallazgo en inglés.
  const d = await deshacerHecho("p", "f1", async () => new Response(JSON.stringify({
    success: true, item: { id: "f1" }, estado: "pendiente", mensaje: "Listo: el procedimiento vuelve a pendiente…",
    odontograma: { conflictos: [{ motivo: "cambio_posterior", toothNumber: 16, conditionId: "caries", nota: null, mensaje: "Diente 16: …" }] },
  }), { status: 200 }));
  assert.deepEqual(d.conflictos, [{ motivo: "cambio_posterior", toothNumber: 16, conditionId: "caries", nota: null }]);
  const frase = avisoDeDeshacer(en, d, () => "Caries");
  assert.equal(frase, `${dicEn.deshecho.pendiente} ${en("planTratamiento.hecho.conflicto.cambio_posterior", { diente: "16", hallazgo: "Caries", nota: "" })}`);
  assert.doesNotMatch(frase, /Listo|Diente/);
  assert.equal(avisoDeDeshacer(en, { estado: "en_curso" }, (x) => x), dicEn.deshecho.en_curso);

  // Errores por código; uno desconocido, el genérico.
  assert.equal(errorDeHecho(en, { codigo: "plan_cerrado" }), dicEn.error.plan_cerrado);
  assert.equal(errorDeHecho(es, { codigo: "plan_cerrado" }), "Este plan está cerrado: ya no se marcan ni se deshacen procedimientos.");
  assert.equal(errorDeHecho(en, { codigo: "otro" }), dicEn.error.generico);

  // La tarjeta no enseña el texto del servidor: ni `mensaje` ni `error`.
  const bloque = leer("src/components/dashboard/expediente-rediseno/procedimientos-del-plan.tsx");
  assert.match(bloque, /toast\.success\(avisoDeHecho\(t, r\)\);/);
  assert.match(bloque, /toast\.success\(avisoDeDeshacer\(t, r, nombreDeHallazgo\), \{ duration: 8000 \}\);/);
  assert.match(bloque, /toast\.error\(errorDeHecho\(t, r, "marcar"\)\);/);
  assert.match(bloque, /toast\.error\(errorDeHecho\(t, r, "deshacer"\)\);/);
  assert.doesNotMatch(bloque, /r\.mensaje|r\.error/);
  // El servidor usa la misma lista de códigos.
  assert.match(leer("src/lib/treatments/aplicar-hecho.server.ts"), /const CODIGOS_HECHO = CODIGOS_DE_HECHO;/);
});

test("v12 · m2: con cuotas (o sin ver dinero) la ayuda de «Procedimientos» no dice que lo hecho pasa a «Debe»", () => {
  const tarjeta = leer("src/components/dashboard/expediente-rediseno/plan-tratamiento.tsx");
  assert.match(tarjeta, /debeSigueLoHecho=\{!!cuentas\?\.get\(plan\.id\) && !cuentas\.get\(plan\.id\)!\.aCuotas\}/);
  const bloque = leer("src/components/dashboard/expediente-rediseno/procedimientos-del-plan.tsx");
  assert.match(bloque, /debeSigueLoHecho = false/, "por omisión, sin hablar de «Debe»");
  // v13 (t5, n1): además, solo si lo por hacer ya está en una nota (`ayudaHablaDeDebe`).
  assert.match(bloque, /const conDebe = ayudaHablaDeDebe\(debeSigueLoHecho, vivas\);/);
  assert.match(bloque, /t\(conDebe \? "planTratamiento\.hecho\.ayudaTarjeta" : "planTratamiento\.hecho\.ayudaTarjetaSinDebe"\)/);
  for (const idioma of ["es", "en"]) {
    const h = JSON.parse(leer(`src/i18n/dictionaries/${idioma}.json`)).planTratamiento.hecho;
    assert.match(h.ayudaTarjeta, idioma === "es" ? /«Debe»/ : /“Owes”/);
    assert.doesNotMatch(h.ayudaTarjetaSinDebe, /Debe|Owes/);
    assert.match(h.ayudaTarjetaSinDebe, idioma === "es" ? /odontograma se actualiza\. Se puede deshacer\.$/ : /odontogram is updated\. It can be undone\.$/);
  }
});

test("v12 · m1: con cuotas, «Además» de la ficha dice solo las cuotas que aún no vencen, sin «ya pagados»; sin cuotas, como v8", () => {
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  assert.match(ficha, /const \{ total: aunNoSeDebe, adelanto: adelantoEnPlanes, adelantoCuotas: adelantoEnPlanesConCuotas, cuotas: cuotasPorVencer, porFactura: aunNoSeDebePorFactura, listo: montosListos, fallo: montosFallo, intentoFallido: montosIntentoFallido, reintentar: reintentarMontos \} = useLoQueAunNoSeDebe\(/);
  assert.match(ficha, /const porHacerCompleto = Math\.round\(\(aunNoSeDebe - cuotasPorVencer \+ adelantoEnPlanes\) \* 100\) \/ 100;/);
  // Los tres sitios que lo pintan reciben las cuotas aparte.
  assert.equal((ficha.match(/pagadoDeLoPorHacer: pagadoPorAdelantado,\n\s*cuotasPorVencer,/g) ?? []).length, 2);
  assert.match(ficha, /pagadoDeLoPorHacer: pagadoPorAdelantado, cuotasPorVencer, cargando: montosCargando, fallo: montosFallo, onReintentar: reintentarMontos \}\}/);
  for (const archivo of [
    "src/components/dashboard/pacientes-rediseno/resumen.tsx",
    "src/components/dashboard/patient-detail/side-cards.tsx",
    "src/components/dashboard/patient-detail/billing-tab.tsx",
  ]) {
    const x = leer(archivo);
    assert.match(x, /data-cuotas-por-vencer/, archivo);
    assert.match(x, /t\("patients\.sideCards\.cuotasPorVencer", \{ monto: /, archivo);
  }
  // El adelanto («ya pagados») no cuenta las notas con cuotas.
  const ayudante = leer("src/lib/dinero/lo-que-se-debe.server.ts");
  // v15 (t5 de la v14, M1-b): el adelanto de las notas con cuotas va APARTE (no entra en lo por hacer).
  assert.match(leer("src/lib/dinero/lo-que-se-debe.server.ts"), /if \(esPlanAPlazos\(condiciones\.get\(id\)\)\) con \+= centavos;/);
  assert.match(leer("src/app/api/patients/[id]/lo-que-aun-no-se-debe/route.ts"), /porVencerCuotas: r\.porVencerCuotas,/);
  const es = JSON.parse(leer("src/i18n/dictionaries/es.json")).patients.sideCards;
  const en = JSON.parse(leer("src/i18n/dictionaries/en.json")).patients.sideCards;
  assert.equal(es.cuotasPorVencer, "Además, {monto} de cuotas que aún no vencen");
  assert.equal(en.cuotasPorVencer, "Plus {monto} in installments not yet due");
});

test("v13 · n1: la ayuda solo dice «pasa a Debe» si lo que falta por hacer ya está en una nota de cobro", async () => {
  const { ayudaHablaDeDebe } = await import("@/lib/treatments/marcar-hecho-cliente");
  const fila = (estado: string, invoiceId: string | null) => ({ estado, invoiceId });
  // Plan sin aceptar (sin nota): «Hecho» no crea cobros → sin «Debe».
  assert.equal(ayudaHablaDeDebe(true, [fila("pendiente", null), fila("pendiente", null)]), false);
  // Aceptado: lo por hacer está en la nota.
  assert.equal(ayudaHablaDeDebe(true, [fila("pendiente", "n1"), fila("hecho", "n1")]), true);
  // Solo quedan por hacer filas agregadas después de la nota (sin nota).
  assert.equal(ayudaHablaDeDebe(true, [fila("hecho", "n1"), fila("en_curso", null)]), false);
  assert.equal(ayudaHablaDeDebe(true, [fila("cancelado", "n1"), fila("pendiente", null)]), false);
  // Con cuotas o sin cuenta (v12 m2), nunca.
  assert.equal(ayudaHablaDeDebe(false, [fila("pendiente", "n1")]), false);
});

test("v13 · n2: un error sin código no cae al genérico de «marcar»: 403 → permiso; si no, el genérico de la acción", async () => {
  const { errorDeHecho } = await import("@/lib/treatments/marcar-hecho-cliente");
  const { getDict } = await import("@/i18n/dictionaries");
  const { makeT } = await import("@/i18n/t");
  const en = makeT(getDict("en"));
  const es = makeT(getDict("es"));
  const e = (l: string) => JSON.parse(leer(`src/i18n/dictionaries/${l}.json`)).planTratamiento.hecho.error;
  const [errEs, errEn] = [e("es"), e("en")];
  // 403 sin código (permiso, doctor de otro plan, visibilidad): permiso, en los dos idiomas y en las dos acciones.
  assert.equal(errorDeHecho(en, { status: 403 }, "marcar"), errEn.sin_permiso);
  assert.equal(errorDeHecho(en, { status: 403 }, "deshacer"), errEn.sin_permiso);
  assert.equal(errorDeHecho(es, { status: 403 }, "deshacer"), "No tienes permiso para marcar o deshacer procedimientos de este plan. Pídeselo al administrador.");
  assert.match(errEn.sin_permiso, /permission/);
  // El código manda sobre el status (el 403 del odontograma tiene su propio texto).
  assert.equal(errorDeHecho(en, { status: 403, codigo: "sin_permiso_odontograma" }, "deshacer"), errEn.sin_permiso_odontograma);
  // 404, 401, red caída: el genérico de lo que se pulsó.
  assert.equal(errorDeHecho(en, { status: 404 }, "marcar"), errEn.generico);
  assert.equal(errorDeHecho(en, { status: 404 }, "deshacer"), errEn.genericoDeshacer);
  assert.equal(errorDeHecho(es, { status: 0 }, "deshacer"), "No se pudo deshacer el procedimiento.");
  assert.equal(errEn.genericoDeshacer, "The procedure couldn't be undone.");
  assert.doesNotMatch(errEs.genericoDeshacer, /marcar/);
  // Por omisión (la consulta, que solo marca): como antes.
  assert.equal(errorDeHecho(en, {}), errEn.generico);
});


test("v14 · 1: «Estado de cuenta» (Resumen, lateral, Facturación) dice «Pagado por adelantado» con la cifra de la tarjeta (centavos)", () => {
  const es = JSON.parse(leer("src/i18n/dictionaries/es.json"));
  const en = JSON.parse(leer("src/i18n/dictionaries/en.json"));
  assert.equal(es.patients.sideCards.pagadoDeLoPorHacer, "Pagado por adelantado: {monto}");
  assert.equal(en.patients.sideCards.pagadoDeLoPorHacer, "Paid in advance: {monto}");
  assert.ok(en.patients.sideCards.pagadoDeLoPorHacer.startsWith(en.planTratamiento.cobro.pagadoPorAdelantado));
  for (const [f, valor] of [
    ["src/components/dashboard/pacientes-rediseno/resumen.tsx", "finanzas.pagadoDeLoPorHacer"],
    ["src/components/dashboard/patient-detail/side-cards.tsx", "finance.pagadoDeLoPorHacer"],
    ["src/components/dashboard/patient-detail/billing-tab.tsx", "summary.pagadoDeLoPorHacer"],
  ] as const) {
    // La tarjeta pinta $300.00 (fmtMXNdec): los tres sitios, igual (antes $300, y $300.50 salía $301).
    // v16: por el ayudante, que formatea con fmtMXNdec.
    assert.ok(leer(f).includes(`textoPagadoPorAdelantado(t, ${valor} ?? 0, `), f);
  }
});

test("v14 · 2: la Cuenta del plan cambia con la respuesta de «Hecho» / «Deshacer» / «Cerrar plan», y ninguna lectura vieja pisa una nueva", () => {
  const ruta = leer("src/app/api/treatments/[id]/route.ts");
  assert.match(ruta, /denyIfMissingPermission\(ctx, "billing\.view"\) \|\| denyIfMissingPermission\(ctx, "treatments\.view"\)\) return res;/);
  assert.match(ruta, /cuentaDeUnPlanParaLaFicha\(ctx\.clinicId, plan\.id\)/);
  const cerrar = leer("src/app/api/treatments/[id]/cerrar/route.ts");
  assert.match(cerrar, /denyIfMissingPermission\(ctx, "billing\.view"\) \|\| denyIfMissingPermission\(ctx, "treatments\.view"\)\n\s*\? null\n\s*: await cuentaDeUnPlanParaLaFicha\(ctx\.clinicId, plan\.id\)/);
  // Una sola forma de la cuenta: la de /cuentas y la de las acciones salen del mismo ayudante.
  assert.match(leer("src/app/api/treatments/cuentas/route.ts"), /await cuentaParaLaFicha\(\{ clinicId: ctx\.clinicId, plan: p,/);
  const tarjeta = leer("src/components/dashboard/expediente-rediseno/cuenta-del-plan.tsx");
  assert.match(tarjeta, /if \(paciente\.current !== delPaciente \|\| n < aplicado\.current\) return;/);
  assert.doesNotMatch(tarjeta, /vivo = false/, "una lectura en curso ya no se tira al cambiar la clave");
  assert.match(tarjeta, /const nueva = cuentaDeLaRespuesta\(cuerpo\);\n\s*if \(nueva\) onCuenta\?\.\(nueva\);/);
  const proc = leer("src/components/dashboard/expediente-rediseno/procedimientos-del-plan.tsx");
  assert.equal((proc.match(/if \(r\.cuenta\) onCuenta\?\.\(r\.cuenta\);/g) ?? []).length, 2, "al marcar y al deshacer");
  const plan = leer("src/components/dashboard/expediente-rediseno/plan-tratamiento.tsx");
  assert.match(plan, /onCambio=\{onCuentaCambio\} onCuenta=\{onCuentaNueva\} /);
  assert.match(plan, /onCuenta=\{onCuentaNueva\}\n/);
  assert.match(leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx"), /onCuentaNueva=\{cuentasDePlanes\.poner\}/);
});

test("v14 · 3: «Tratamientos detectados» no dice «Cancelar factura»: «Cerrar» si no ofrece factura (todo es del plan), «No facturar» si la ofrece", () => {
  const modal = leer("src/components/dashboard/patient-detail/treatments-modal.tsx");
  assert.doesNotMatch(modal, /treatmentsModal\.cancelInvoice/);
  assert.match(modal, /const ofreceFactura = rows\.length > 0 \|\| !hayPlan;/);
  assert.match(modal, /\{ofreceFactura \? t\("patients\.treatmentsModal\.noFacturar"\) : t\("common\.close"\)\}/);
  assert.match(modal, /\{ofreceFactura && \(/, "factura y presupuesto, solo con lo de fuera de todo plan (como antes)");
  const es = JSON.parse(leer("src/i18n/dictionaries/es.json"));
  const en = JSON.parse(leer("src/i18n/dictionaries/en.json"));
  assert.equal(es.patients.treatmentsModal.noFacturar, "No facturar");
  assert.equal(en.patients.treatmentsModal.noFacturar, "Don't invoice");
  assert.equal(es.common.close, "Cerrar");
});

test("v14 · 4: «Movimientos» (recientes y completo) se relee cuando la ficha cambia algo del paciente", () => {
  const mov = leer("src/components/dashboard/pacientes-rediseno/movimientos.tsx");
  assert.match(mov, /\}, \[patientId, q\.page, q\.pageSize, q\.categoria, q\.desde, q\.hasta, clave\]\);/);
  assert.match(mov, /useMovimientos\(patientId, consulta, clave\);[\s\S]*useMovimientos\(patientId, consulta, clave\);/);
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  assert.match(ficha, /<MovimientosRecientes patientId=\{patient\.id\} onVerCompleto=\{\(\) => setTab\("movimientos"\)\} clave=\{claveMovimientos\} \/>/);
  assert.match(ficha, /<MovimientosCompleto patientId=\{patient\.id\} clave=\{claveMovimientos\} \/>/);
  assert.match(ficha, /appointments\.map\(\(a: any\) => `\$\{a\.id\}:\$\{a\.status\}`\)/, "una cita completada cambia la clave");
  // Y la ruta de «Completar consulta» sigue escribiendo su movimiento (no era un hueco del registro).
  assert.match(leer("src/app/api/appointments/[id]/complete/route.ts"), /patientId: existing\.patientId,\n\s*texto: textoCita\.completada\(/);
});

test("v15 · M1 (b): «Pagado por adelantado» de «Estado de cuenta» suma también el adelanto de las notas a plazos, pero no entra en «Además… por hacer»", () => {
  const servidor = leer("src/lib/dinero/lo-que-se-debe.server.ts");
  assert.match(servidor, /if \(esPlanAPlazos\(condiciones\.get\(id\)\)\) con \+= centavos;\n\s*else sin \+= centavos;/);
  const ruta = leer("src/app/api/patients/[id]/lo-que-aun-no-se-debe/route.ts");
  // arreglos1 (m1 de t12): en paralelo con la otra cadena; la forma del resultado no cambia.
  assert.match(ruta, /const \[r, \{ sinCuotas: adelanto, conCuotas: adelantoCuotas \}\] = await Promise\.all\(\[/);
  assert.match(ruta, /\.then\(\(notasDePlan\) => adelantosEnNotasDePlan\(ctx\.clinicId, notasDePlan\.map/);
  assert.match(ruta, /porFactura: r\.porFactura, adelanto, adelantoCuotas \}/);
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  // Lo por hacer sigue SIN el adelanto con cuotas; el rótulo lo suma.
  assert.match(ficha, /const porHacerCompleto = Math\.round\(\(aunNoSeDebe - cuotasPorVencer \+ adelantoEnPlanes\) \* 100\) \/ 100;/);
  assert.match(ficha, /const pagadoPorAdelantado = Math\.round\(\(adelantoEnPlanes \+ adelantoEnPlanesConCuotas\) \* 100\) \/ 100;/);
  assert.equal((ficha.match(/pagadoDeLoPorHacer: pagadoPorAdelantado/g) ?? []).length, 3, "Resumen, lateral y Facturación");
  // Facturación ya no lo cuelga de «Además…»: sale aunque no haya nada por hacer sin pagar (v16: en su propia línea).
  assert.match(leer("src/components/dashboard/patient-detail/billing-tab.tsx"), /\{!redesignOn && !summary\.cargando && !summary\.fallo && \(summary\.pagadoDeLoPorHacer \?\? 0\) > 0\.005 && \(/);
});

test("v15 · M2: todas las cifras de «Estado de cuenta» (Resumen, lateral, Facturación) con centavos, como la tarjeta", () => {
  const bloque = (archivo: string, ini: string, fin: string) => {
    const x = leer(archivo);
    const i = x.indexOf(ini);
    assert.ok(i >= 0, archivo);
    return x.slice(i, x.indexOf(fin, i));
  };
  const resumen = bloque("src/components/dashboard/pacientes-rediseno/resumen.tsx", "── 2. Estado de cuenta", "{/* Sin botón de cobro aquí");
  const lateral = bloque("src/components/dashboard/patient-detail/side-cards.tsx", "Estado de cuenta — solo con permiso", "{/* CFDI");
  const facturacion = bloque("src/components/dashboard/patient-detail/billing-tab.tsx", "Mini-resumen", "<CardNew");
  for (const [nombre, x] of [["Resumen", resumen], ["lateral", lateral], ["Facturación", facturacion]] as const) {
    assert.doesNotMatch(x, /formatCurrency\(|fmtMXN\(/, `${nombre}: nada redondeado a pesos`);
    for (const clave of ["aunNoSeDebe", "cuotasPorVencer"]) {
      assert.match(x, new RegExp(`t\\("patients\\.sideCards\\.${clave}", \\{ monto: fmtMXNdec\\(`), `${nombre}: ${clave}`);
    }
    // «Pagado por adelantado», por el ayudante (v16), que formatea con fmtMXNdec.
    assert.match(x, /textoPagadoPorAdelantado\(t, /, `${nombre}: pagado por adelantado`);
  }
  // ws1-t11: «…» mientras la cifra no es la de las facturas de ahora; luego, con centavos.
  // arreglos1 (M1 de t12): «—» si la lectura falló (con «Reintentar» al lado).
  assert.match(resumen, /\{finanzas\.fallo \? "—" : finanzas\.cargando \? "…" : fmtMXNdec\(finanzas\.saldo\)\}/, "Debe");
  assert.match(lateral, /<strong>\{finance\.fallo \? "—" : finance\.cargando \? "…" : fmtMXNdec\(finance\.balance\)\}<\/strong>/, "Debe");
  assert.match(facturacion, /value=\{summary\.fallo \? "—" : summary\.cargando \? "…" : fmtMXNdec\(summary\.balance\)\}/, "Debe");
  assert.match(leer("src/lib/dinero/pagado-por-adelantado-texto.ts"), /monto: fmtMXNdec\(monto\)/);
  // v16 (t5 de la v15, m2): «Costo del plan» y «+N planes · total activos» de «Tratamiento activo» (la misma
  // cifra que «Planes activos» del bloque), también con centavos.
  const tratamiento = bloque("src/components/dashboard/pacientes-rediseno/resumen.tsx", "pacientesRediseno.resumen.costoPlan", "</Tarjeta>");
  assert.match(tratamiento, /\{fmtMXNdec\(plan\.costo\)\}/, "Costo del plan");
  assert.match(tratamiento, /\{fmtMXNdec\(planesActivos\.totalCosto\)\}/, "total activos");
  assert.doesNotMatch(tratamiento, /formatCurrency\(/, "Tratamiento activo: nada redondeado a pesos");
  assert.match(resumen, /\{fmtMXNdec\(finanzas\.plan \?\? 0\)\}/, "Planes activos del bloque");
});

test("v15 · M3: la cuenta solo viaja si el cuerpo trae conCuenta: true (la tarjeta); «Hoy en el sillón» no la pide", () => {
  assert.match(leer("src/app/api/treatments/[id]/route.ts"), /if \(body\.conCuenta !== true\) return res;/);
  assert.match(leer("src/app/api/treatments/[id]/cerrar/route.ts"), /const cuenta = body\?\.conCuenta !== true \|\| denyIfMissingPermission/);
  const proc = leer("src/components/dashboard/expediente-rediseno/procedimientos-del-plan.tsx");
  assert.match(proc, /await deshacerHecho\(planId, f\.id, undefined, \{ conCuenta: true \}\)/);
  assert.match(leer("src/components/dashboard/expediente-rediseno/cuenta-del-plan.tsx"), /body: JSON\.stringify\(\{ motivo, conCuenta: true \}\)/);
  // La consulta llama igual que antes: sin opciones.
  assert.match(leer("src/components/dashboard/patient-detail/treatments-modal.tsx"), /await marcarHecho\(planId, ids, appointmentId \|\| null\);/);
});

test("v16 · m1: «Pagado por adelantado» en su propia línea DESPUÉS de las cuotas (no parece parte de «Además…»); con Debe, el texto de la tarjeta", async () => {
  for (const [archivo, debe] of [
    ["src/components/dashboard/pacientes-rediseno/resumen.tsx", "finanzas.saldo"],
    ["src/components/dashboard/patient-detail/side-cards.tsx", "finance.balance"],
    ["src/components/dashboard/patient-detail/billing-tab.tsx", "summary.balance"],
  ] as const) {
    const x = leer(archivo);
    const cuotas = x.indexOf("data-cuotas-por-vencer");
    const adelanto = x.indexOf("data-pagado-de-lo-por-hacer");
    assert.ok(cuotas > 0 && adelanto > cuotas, `${archivo}: después de «cuotas que aún no vencen»`);
    assert.ok(x.indexOf("data-aun-no-se-debe") < cuotas, `${archivo}: «Además…» va antes`);
    assert.ok(x.includes(`(t, ${debe.split(".")[0]}.pagadoDeLoPorHacer ?? 0, ${debe})`), `${archivo}: con el Debe del bloque`);
  }
  // Facturación: ya no «Además… · Pagado por adelantado» en la misma línea.
  assert.doesNotMatch(leer("src/components/dashboard/patient-detail/billing-tab.tsx"), /join\(" · "\)/);

  // El texto, con los diccionarios reales: sin Debe, el rótulo; con Debe, el de la tarjeta («… sobre lo hecho»).
  const { textoPagadoPorAdelantado } = await import("@/lib/dinero/pagado-por-adelantado-texto");
  const { getDict } = await import("@/i18n/dictionaries");
  const { makeT } = await import("@/i18n/t");
  const es = makeT(getDict("es" as any));
  const en = makeT(getDict("en" as any));
  assert.equal(textoPagadoPorAdelantado(es, 500, 0), "Pagado por adelantado: $500.00");
  assert.equal(textoPagadoPorAdelantado(es, 500, 867), "Además, $500.00 ya están pagados por adelantado sobre lo hecho.");
  assert.equal(textoPagadoPorAdelantado(en, 300.5, 0), "Paid in advance: $300.50");
  assert.match(textoPagadoPorAdelantado(en, 500, 867), /already paid in advance over the work done/);
  // El mismo texto que la tarjeta con cuotas atrasadas (cuenta-del-plan.tsx).
  assert.match(leer("src/components/dashboard/expediente-rediseno/cuenta-del-plan.tsx"), /"planTratamiento\.cobro\.tambienAdelantoCuotas"/);
});

test("v17: las 4 decisiones del 28-oct cableadas — cita del «Hecho», detalle de la cita, presupuesto en la tarjeta y «Hecho» en el plan de otro doctor", () => {
  // 1. La tarjeta pregunta la cita; «Hoy en el sillón» no (la cita es la de la consulta).
  const proc = leer("src/components/dashboard/expediente-rediseno/procedimientos-del-plan.tsx");
  assert.match(proc, /onClick=\{\(\) => setEligiendo\(eligiendo === f\.id \? null : f\.id\)\}/, "«Hecho» abre la elección, no marca");
  assert.match(proc, /<ElegirCitaDelHecho\n/);
  assert.match(proc, /\.\.\.\("sinCita" in eleccion \? \{ sinCita: eleccion\.motivo \} : \{\}\)/);
  assert.match(leer("src/components/dashboard/patient-detail/treatments-modal.tsx"), /await marcarHecho\(planId, ids, appointmentId \|\| null\);/);
  assert.doesNotMatch(leer("src/components/dashboard/patient-detail/treatments-modal.tsx"), /ElegirCitaDelHecho/);
  const elegir = leer("src/components/dashboard/expediente-rediseno/elegir-cita-del-hecho.tsx");
  assert.match(elegir, /^"use client";/);
  assert.match(elegir, /disabled=\{!lista \|\| enviando\}/, "solo pide una elección válida: el aviso de nota no deshabilita");
  const servidor = leer("src/lib/treatments/aplicar-hecho.server.ts");
  assert.match(servidor, /if \(!motivo\) return error\("motivo_sin_cita", 400\);/);
  assert.match(servidor, /\.\.\.\(citaSinNota \? \{ citaSinNota: true \} : \{\}\)/);
  assert.match(servidor, /if \(citaId && plan\.patientId && body\.avisarSinNota === true\) \{/, "solo si se pide: «Hoy en el sillón» no paga la consulta");
  assert.match(proc, /conCuenta: true,\n\s*avisarSinNota: true,/);
  // 2. El detalle de la cita, en las DOS agendas, sin importar nada de agenda-nueva/ (interruptor-agenda).
  assert.match(leer("src/components/dashboard/agenda-nueva/panel-cita.tsx"), /<EnEstaCita appointmentId=\{dto\.id\}/);
  assert.match(leer("src/components/dashboard/agenda/agenda-detail-panel.tsx"), /<EnEstaCita appointmentId=\{appt\.id\}/);
  const enCita = leer("src/components/dashboard/plan-a-agenda/en-esta-cita.tsx") + leer("src/components/dashboard/plan-a-agenda/en-esta-cita.module.css");
  assert.doesNotMatch(enCita, /agenda-nueva/);
  assert.doesNotMatch(enCita, /#[0-9a-fA-F]{3,6}\b/, "sin hex: tokens");
  assert.match(leer("src/app/api/appointments/[id]/plan-de-la-cita/route.ts"), /denyIfMissingPermission\(ctx, "agenda\.view"\)/);
  assert.match(leer("src/lib/treatments/plan-de-la-cita.server.ts"), /debeHoy: patientId \? await debeDelPaciente\(clinicId, patientId\) : 0/);
  // «Debe hoy» = el «Debe» de la ficha (v18, t5 m1: con su regla, `debe-de-la-ficha.ts`; candado v18).
  const debe = leer("src/lib/dinero/lo-que-se-debe.server.ts");
  assert.match(debe, /return debeDeLaFicha\(saldo, r\.total\);/);
  // 3. «Convertir en presupuesto» en la tarjeta: el MISMO componente, dentro de «Cuenta del plan», justo tras «Abonar».
  const tarjeta = leer("src/components/dashboard/expediente-rediseno/plan-tratamiento.tsx");
  assert.match(tarjeta, /<ConvertirEnPresupuesto\n\s*planId=\{plan\.id\}/);
  assert.match(tarjeta, /&& !\(cuentaDelPlan && cuentaDelPlan\.notas\.length > 0\)/, "con nota (plan aceptado) no sale");
  assert.match(leer("src/components/dashboard/expediente-rediseno/cuenta-del-plan.tsx"), /\{t\("planTratamiento\.cobro\.abonar"\)\}\n\s*<\/button>\n\s*\)\}\n\s*\{presupuesto\}/);
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  assert.match(ficha, /onAbrirPresupuesto=\{canCreateQuotes \? \(q\) => \{ setPresupuestoAbrir\(q\.id\); setTab\("presupuestos"\); \} : undefined\}/);
  assert.match(ficha, /onEscribirNota=\{canEditRecords && formularioConsulta === "dental"/);
  // 4. Otro doctor: SOLO marcar/deshacer; editar, cambiar estado y borrar siguen acotados.
  const ruta = leer("src/app/api/treatments/[id]/route.ts");
  assert.match(ruta, /if \(ctx\.isDoctor && plan\.doctorId !== ctx\.userId && !esHecho\) \{/);
  assert.equal((ruta.match(/if \(ctx\.isDoctor && plan\.doctorId !== ctx\.userId\) \{/g) ?? []).length, 1, "DELETE sin cambio");
  assert.match(leer("src/app/api/treatments/[id]/cerrar/route.ts"), /ctx\.isDoctor && plan\.doctorId !== ctx\.userId/);
  for (const archivo of ["src/components/dashboard/expediente-rediseno/procedimientos-del-plan.tsx", "src/components/dashboard/patient-detail/treatments-modal.tsx"]) {
    assert.match(leer(archivo), /&todosLosDoctores=1/, archivo);
  }
  // Textos en es y en.
  for (const idioma of ["es", "en"]) {
    const d = JSON.parse(leer(`src/i18n/dictionaries/${idioma}.json`));
    assert.ok(d.planTratamiento.hecho.error.motivo_sin_cita, `${idioma}: motivo_sin_cita`);
    for (const k of ["titulo", "cargando", "errorCarga", "ninguna", "hoy", "sinNota", "sinCita", "motivo", "motivoPh", "avisoSinNota", "marcarYEscribir", "volver", "confirmar"]) {
      assert.ok(d.planTratamiento.hecho.cita[k], `${idioma}: planTratamiento.hecho.cita.${k}`);
    }
    for (const k of ["titulo", "hecho", "enCurso", "porHacer", "debeHoy"]) assert.ok(d.agenda.enEstaCita[k], `${idioma}: agenda.enEstaCita.${k}`);
  }
  assert.equal(JSON.parse(leer("src/i18n/dictionaries/es.json")).planTratamiento.hecho.cita.avisoSinNota, "Esta cita no tiene nota clínica. Escríbela para respaldar el procedimiento.");
});

test("v18 (t5 de la v17): «Debe hoy» con la regla de la ficha (m1) y la nota ligada a la cita elegida (m2)", () => {
  // m1: UNA regla para la ficha y para «Debe hoy»: todo menos canceladas (borradores incluidos) − lo que aún no se debe.
  const regla = leer("src/lib/dinero/debe-de-la-ficha.ts");
  assert.match(regla, /export const cuentaEnElDebeDeLaFicha = \(inv: \{ status\?: string \| null \}\): boolean => !isVoidedInvoice\(inv\);/);
  assert.match(regla, /return Math\.max\(0, Math\.round\(\(saldo - aunNoSeDebe\) \* 100\) \/ 100\);/);
  assert.doesNotMatch(regla, /^"use client"|@prisma|@\/lib\/prisma/m, "puro: lo usan navegador y servidor");
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  assert.match(ficha, /\.filter\(\(inv\) => cuentaEnElDebeDeLaFicha\(inv\)\)/);
  assert.match(ficha, /const saldoQueSeDebe = debeDeLaFicha\(totalBalance, aunNoSeDebe\);/);
  const debe = leer("src/lib/dinero/lo-que-se-debe.server.ts");
  assert.match(debe, /where: \{ clinicId, patientId \},/, "las facturas de la ficha: las del paciente en ESTA clínica");
  assert.match(debe, /const cuentan = facturas\.filter\(\(f\) => cuentaEnElDebeDeLaFicha\(\{ status: String\(f\.status\) \}\)\);/);
  assert.match(debe, /String\(f\.status\) !== "DRAFT" && \(Number\(f\.balance\) \|\| 0\) > 0/, "lo que aún no se debe, de las por cobrar (como /lo-que-aun-no-se-debe)");
  // Pacientes y Caja NO cambian (decisión de Rafael pendiente).
  assert.match(leer("src/lib/caja.ts"), /status:  \{ notIn: \["DRAFT", "CANCELLED"\] \},/);
  // m2: la cita elegida viaja hasta «Nueva consulta» y el servidor la liga con sus guardas.
  const proc = leer("src/components/dashboard/expediente-rediseno/procedimientos-del-plan.tsx");
  assert.match(proc, /if \(r\.citaSinNota && opciones\.escribirNota && onEscribirNota && opciones\.cita\) onEscribirNota\(opciones\.cita\);/);
  assert.match(ficha, /\(cita\) => \{ setCitaParaLaNota\(cita\); setTab\(CONSULT_FORM_TAB\); \}/);
  assert.equal((ficha.match(/citaElegida=\{citaParaLaNota\} onQuitarCitaElegida=\{\(\) => setCitaParaLaNota\(null\)\}/g) ?? []).length, 2, "las dos ropas de «Nueva consulta»");
  const form = leer("src/components/clinical/dental-form.tsx");
  assert.match(form, /const appointmentId = citaElegida\?\.id \?\? citaEnCursoId \?\? \(await fetchTodayAppointmentId\(patientId\)\);/);
  assert.match(form, /\.\.\.\(citaElegida \? \{ citaElegida: true \} : \{\}\),/);
  const ruta = leer("src/app/api/clinical/route.ts");
  assert.match(ruta, /if \(citaPedida && data\.citaElegida === true\) \{/);
  // 28-nov-2026: «quien escribe» pasó a ser el DOCTOR DE LA NOTA (el que atendió; sin selector, la sesión).
  assert.match(ruta, /else if \(esBorradorAdoptable\(yaLigada\) && yaLigada\.doctorId === doctorDeLaNota\) \{/, "solo adopta el borrador del doctor de la nota");
  const reglaNota = leer("src/lib/treatments/cita-del-hecho.ts");
  assert.match(reglaNota, /return CITA_TERMINADA\.includes\(cita\.status\) \|\| cita\.momento === "pasado";/);
  const elegir = leer("src/components/dashboard/expediente-rediseno/elegir-cita-del-hecho.tsx");
  assert.match(elegir, /\{puedeEscribirNota && cita\.notaLigable && \(/, "sin botón donde no se puede ligar");
  for (const idioma of ["es", "en"]) {
    const d = JSON.parse(leer(`src/i18n/dictionaries/${idioma}.json`));
    for (const k of ["avisoSinNotaDeOtro", "suDoctor"]) assert.ok(d.planTratamiento.hecho.cita[k], `${idioma}: ${k}`);
    for (const k of ["linkedToChosenAppointment", "unlinkChosenAppointment", "notLinkedToChosen"]) assert.ok(d.clinical.dentalForm[k], `${idioma}: clinical.dentalForm.${k}`);
    assert.match(d.planTratamiento.hecho.cita.avisoSinNotaDeOtro, /\{doctor\}/);
  }
});

test("v19 (t5 de la v18, m1): «Nueva consulta» dice bien la cita elegida — «la cita de hoy a las 10:00», «la cita del martes 27 de octubre a las 10:00» (es/en)", async () => {
  const { getDict } = await import("@/i18n/dictionaries");
  const { makeT } = await import("@/i18n/t");
  const { fraseDeLaCitaElegida } = await import("@/lib/treatments/cita-del-hecho");
  const es = makeT(getDict("es"));
  const en = makeT(getDict("en"));
  const zona = "America/Mexico_City";
  const ahora = new Date("2026-10-28T17:00:00Z"); // miércoles 28 de octubre, 11:00 en CDMX
  const frase = (t: typeof es, iso: string, locale: "es" | "en") => fraseDeLaCitaElegida(t, iso, { zona, locale, ahora });
  // Hoy a las 10:00 (CDMX = UTC−6).
  assert.equal(frase(es, "2026-10-28T16:00:00Z", "es"), "la cita de hoy a las 10:00");
  assert.equal(frase(en, "2026-10-28T16:00:00Z", "en"), "today's appointment at 10:00 AM");
  // Otro día.
  assert.equal(frase(es, "2026-10-27T16:00:00Z", "es"), "la cita del martes 27 de octubre a las 10:00");
  assert.equal(frase(en, "2026-10-27T16:00:00Z", "en"), "the appointment on Tuesday, October 27 at 10:00 AM");
  // La 1 de la tarde va en 24 h; la 1 de la madrugada, en singular.
  assert.equal(frase(es, "2026-10-27T19:30:00Z", "es"), "la cita del martes 27 de octubre a las 13:30");
  assert.equal(frase(es, "2026-10-28T07:05:00Z", "es"), "la cita de hoy a la 1:05");
  // Otro año, con el año.
  assert.equal(frase(es, "2025-12-30T16:00:00Z", "es"), "la cita del martes 30 de diciembre de 2025 a las 10:00");
  assert.equal(frase(en, "2025-12-30T16:00:00Z", "en"), "the appointment on Tuesday, December 30, 2025 at 10:00 AM");
  // El día de hoy se decide en la zona de la clínica: a las 23:30 de CDMX ya es mañana en UTC, y sigue siendo «hoy».
  assert.equal(fraseDeLaCitaElegida(es, "2026-10-29T05:30:00Z", { zona, locale: "es", ahora: new Date("2026-10-29T05:40:00Z") }), "la cita de hoy a las 23:30");
  // Las dos frases completas del formulario, con los diccionarios reales: ya no «la cita del Hoy, 10:00 a.m.».
  const hoyEs = frase(es, "2026-10-28T16:00:00Z", "es");
  assert.equal(es("clinical.dentalForm.linkedToChosenAppointment", { cita: hoyEs }), "Esta nota quedará ligada a la cita de hoy a las 10:00, en la que se marcó el procedimiento como hecho.");
  assert.equal(
    es("clinical.dentalForm.notLinkedToChosen", { cita: frase(es, "2026-10-27T16:00:00Z", "es") }),
    "La nota se guardó, pero no quedó ligada a la cita del martes 27 de octubre a las 10:00: esa cita ya tiene su nota o ya no admite otra.",
  );
  assert.equal(
    en("clinical.dentalForm.linkedToChosenAppointment", { cita: frase(en, "2026-10-28T16:00:00Z", "en") }),
    "This note will be linked to today's appointment at 10:00 AM, where the procedure was marked as done.",
  );
  // Sin fecha legible, una frase neutra (nunca «Invalid Date»).
  assert.equal(frase(es, "no-es-fecha", "es"), "la cita elegida");
  // El formulario arma la frase él mismo (de la fecha que viaja); ya no recibe una etiqueta.
  const form = leer("src/components/clinical/dental-form.tsx");
  assert.match(form, /t\("clinical\.dentalForm\.linkedToChosenAppointment", \{ cita: fraseDeLaCitaElegida\(t, citaElegida\.startsAt, \{ zona: zonaClinica, locale \}\) \}\)/);
  assert.doesNotMatch(form + leer("src/components/dashboard/expediente-rediseno/elegir-cita-del-hecho.tsx"), /etiqueta: etiqueta\(|citaElegida\.etiqueta/);
});

