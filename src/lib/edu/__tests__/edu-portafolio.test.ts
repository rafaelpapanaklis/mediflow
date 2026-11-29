/**
 * DaleControl INSTITUCIONAL — el PORTAFOLIO DEL ESTUDIANTE.
 *
 * Run:  npx tsx --test src/lib/edu/__tests__/edu-portafolio.test.ts
 *
 * Qué se fija aquí, y por qué cada cosa:
 *
 *   1. PRIVACIDAD. El portafolio sale de la escuela: el paciente no lleva
 *      nombre y una foto de rostro o sin clasificar no entra sola.
 *   2. ALCANCE. Quién abre el portafolio de quién, a quién le viajan las
 *      fotos y quién puede incluir las restringidas. Una prueba por regla.
 *   3. FOTOS → CASOS → PARES. Una foto no acaba en el caso de otro.
 *   4. LA SELECCIÓN que se guarda en el navegador no se cree a ciegas.
 *   5. EL REPARTO EN HOJAS. Nada se sale de la hoja: ni el resumen, ni una
 *      evaluación larguísima.
 *   6. LA HOJA DE ESTILOS: ni un hex, su prefijo, y el papel con sus saltos.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EDU_PORTAFOLIO_CRITERIO_COMENTARIO_MAX,
  EDU_PORTAFOLIO_DEFECTO_MAX,
  EDU_PORTAFOLIO_FOTO_MARGEN_ANTES_DIAS,
  EDU_PORTAFOLIO_ESTADOS_ELEGIBLES,
  EDU_PORTAFOLIO_HOJA,
  EDU_PORTAFOLIO_LEYENDA,
  EDU_PORTAFOLIO_MAX_CASOS,
  EDU_PORTAFOLIO_MAX_PARES,
  EDU_PORTAFOLIO_MAX_PROCESO,
  EDU_PORTAFOLIO_TIPOS_CLINICOS,
  EDU_PORTAFOLIO_TIPOS_ROSTRO,
  EDU_PORTAFOLIO_TACHADO,
  EDU_PORTAFOLIO_ESTADOS_FUERA,
  eduPortafolioEgresadoConservaFotos,
  eduPortafolioFotosCerradas,
  eduPortafolioArmarEvaluacion,
  eduPortafolioTacharPaciente,
  eduPortafolioAlcanceFotos,
  eduPortafolioAlternar,
  eduPortafolioContarFotos,
  eduPortafolioFiltrarViaje,
  eduPortafolioFotoClase,
  eduPortafolioFotoEntra,
  eduPortafolioFotoRotulo,
  eduPortafolioHojas,
  eduPortafolioLeerSeleccion,
  eduPortafolioMover,
  eduPortafolioPaciente,
  eduPortafolioPares,
  eduPortafolioPesoEvaluacion,
  eduPortafolioPesoCabeza,
  eduPortafolioPesoFotos,
  eduPortafolioPesoFotosMin,
  eduPortafolioPesoRequisito,
  eduPortafolioProcedimientos,
  eduPortafolioRepartirFotos,
  eduPortafolioSeleccionInicial,
  type EduPortafolioCaso,
  type EduPortafolioEvaluacion,
  type EduPortafolioFoto,
  type EduPortafolioHoja,
  type EduPortafolioRequisito,
} from "../portafolio-core";
import { EDU_ROLE_DEFAULTS } from "../permissions";
import { eduVisibility } from "../visibility";
import { EDU_NAV_ITEMS, EDU_NAV_LABELS, EDU_PHOTO_TYPES, type EduPhotoStage, type EduPhotoType } from "../types";
import { EDU_AUDIT_ACTIONS, EDU_AUDIT_ENTITIES } from "../auditoria-core";

const RAIZ = join(__dirname, "..", "..", "..", "..");

function crudo(...tramos: string[]): string {
  return readFileSync(join(RAIZ, ...tramos), "utf8");
}

/** El archivo sin comentarios: lo que se afirma es sobre el CÓDIGO. */
function fuente(...tramos: string[]): string {
  return crudo(...tramos)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
}

const CSS_PORTAFOLIO = readFileSync(
  join(RAIZ, "src", "app", "instituto", "tema", "funcion-portafolio.css"),
  "utf8",
);

// ── Fábricas ────────────────────────────────────────────────────────────

let serie = 0;
function foto(
  stage: EduPhotoStage,
  photoType: EduPhotoType,
  dia: string,
  extra: Partial<EduPortafolioFoto> = {},
): EduPortafolioFoto {
  serie += 1;
  return {
    id: `f${serie}`,
    stage,
    photoType,
    clase: eduPortafolioFotoClase(photoType),
    capturedAt: `${dia}T15:00:00.000Z`,
    capturedLabel: dia,
    width: 2400,
    height: 1800,
    url: `https://almacen.invalid/${serie}.jpg`,
    ...extra,
  };
}

function evaluacion(extra: Partial<EduPortafolioEvaluacion> = {}): EduPortafolioEvaluacion {
  return {
    puntaje: "9.20",
    escalaMax: 10,
    rubrica: "Rúbrica clínica",
    docente: "Docente de Prueba",
    fecha: "3 jun 2026",
    comentario: "Buen manejo del caso.",
    criterios: [
      { nombre: "Diagnóstico", peso: 40, puntaje: "9.00", comentario: null },
      { nombre: "Técnica", peso: 60, puntaje: "9.33", comentario: null },
    ],
    ...extra,
  };
}

function caso(id: string, extra: Partial<EduPortafolioCaso> = {}): EduPortafolioCaso {
  return {
    id,
    status: "COMPLETED",
    statusLabel: "Terminado",
    terminado: true,
    paciente: "Paciente P-0001 · Mujer · 34 años",
    folio: "P-0001",
    procedimiento: "Raspado y alisado radicular",
    categoria: "Periodoncia",
    especialidad: "Periodoncia",
    abierto: "2026-03-12T15:00:00.000Z",
    abiertoLabel: "12 mar 2026",
    cerradoLabel: "3 jun 2026",
    supervisor: "Docente de Prueba",
    evaluacion: evaluacion(),
    fotos: [],
    fotosRetenidas: 0,
    ...extra,
  };
}

// ═══════════════════════════════════════════════════════════════════════
// 1 · PRIVACIDAD
// ═══════════════════════════════════════════════════════════════════════

test("cada tipo de foto que existe está clasificado, y rostro y clínico no se pisan", () => {
  for (const tipo of EDU_PHOTO_TYPES) {
    const clase = eduPortafolioFotoClase(tipo);
    assert.ok(["clinica", "rostro", "sin-clasificar"].includes(clase), tipo);
  }
  for (const tipo of EDU_PORTAFOLIO_TIPOS_CLINICOS) {
    assert.equal(eduPortafolioFotoClase(tipo), "clinica");
    assert.ok(!EDU_PORTAFOLIO_TIPOS_ROSTRO.includes(tipo), `${tipo} está en las dos listas`);
  }
  for (const tipo of EDU_PORTAFOLIO_TIPOS_ROSTRO) {
    assert.equal(eduPortafolioFotoClase(tipo), "rostro");
  }
  // Los cuatro que enseñan la cara no pueden pasar a «clínica» por descuido.
  for (const tipo of ["FRONTAL", "SONRISA", "PERFIL_DER", "PERFIL_IZQ"] as const) {
    assert.equal(eduPortafolioFotoClase(tipo), "rostro", tipo);
  }
});

test("«Otra» y cualquier tipo desconocido quedan fuera por omisión", () => {
  assert.equal(eduPortafolioFotoClase("OTRA"), "sin-clasificar");
  assert.equal(eduPortafolioFotoClase("TIPO_QUE_ALGUIEN_INVENTE"), "sin-clasificar");
  assert.equal(eduPortafolioFotoEntra("OTRA", false), false);
  assert.equal(eduPortafolioFotoEntra("TIPO_QUE_ALGUIEN_INVENTE", false), false);
  assert.equal(eduPortafolioFotoEntra("", false), false);
});

test("sin el permiso de dirección no entra NINGUNA foto de rostro; con él, sí", () => {
  for (const tipo of EDU_PORTAFOLIO_TIPOS_ROSTRO) {
    assert.equal(eduPortafolioFotoEntra(tipo, false), false, tipo);
    assert.equal(eduPortafolioFotoEntra(tipo, true), true, tipo);
  }
  for (const tipo of EDU_PORTAFOLIO_TIPOS_CLINICOS) {
    assert.equal(eduPortafolioFotoEntra(tipo, false), true, tipo);
  }
  // Solo `true` enciende: un «1» o un «"true"» que venga del navegador no.
  assert.equal(eduPortafolioFotoEntra("FRONTAL", "true" as unknown as boolean), false);
  assert.equal(eduPortafolioFotoEntra("FRONTAL", 1 as unknown as boolean), false);
});

test("el paciente se nombra por folio, sexo y edad — nunca por su nombre", () => {
  assert.equal(
    eduPortafolioPaciente({ folio: "P-0100", sex: "FEMALE", ageYears: 34 }),
    "Paciente P-0100 · Mujer · 34 años",
  );
  assert.equal(eduPortafolioPaciente({ folio: "P-7", sex: "MALE", ageYears: 1 }), "Paciente P-7 · Hombre · 1 año");
  // Lo que no se sabe se omite, no se rellena.
  assert.equal(eduPortafolioPaciente({ folio: "P-8", sex: "UNSPECIFIED", ageYears: null }), "Paciente P-8");
  assert.equal(eduPortafolioPaciente({ folio: "P-9" }), "Paciente P-9");
  assert.equal(eduPortafolioPaciente({ folio: "  " }), "Paciente sin folio");
  // La firma de la función no acepta nombre: no hay por dónde colarlo.
  const conNombre = eduPortafolioPaciente({
    folio: "P-1",
    firstName: "Diana",
    lastName: "Zamora",
  } as unknown as { folio: string });
  assert.ok(!/Diana|Zamora/.test(conNombre));
});

test("lo que viaja a la pantalla no tiene dónde llevar el nombre del paciente", () => {
  const core = fuente("src", "lib", "edu", "portafolio-core.ts");
  const inicio = core.indexOf("export interface EduPortafolioCaso");
  const cuerpo = core.slice(inicio, core.indexOf("}", inicio));
  assert.ok(inicio > -1);
  assert.ok(!/patientName|firstName|lastName|nombrePaciente/.test(cuerpo));

  const servidor = fuente("src", "lib", "edu", "portafolio.ts");
  // Del paciente se piden SOLO fecha de nacimiento y sexo.
  assert.match(servidor, /patient:\s*\{\s*select:\s*\{\s*birthDate:\s*true,\s*sex:\s*true\s*\}\s*\}/);
  // El nombre que trae la bitácora académica se usa UNA vez: para tacharlo
  // de los comentarios del docente. Nada más lo toca.
  assert.equal(servidor.split("patientName").length - 1, 1, "patientName se lee solo para tachar");
  assert.match(servidor, /const nombrePorCaso = new Map\(elegibles\.map\(\(c\) => \[c\.id, c\.patientName\]\)\);/);
  const usos = servidor.match(/nombrePorCaso\.[a-z]+\(g\.caseId\)/g) ?? [];
  assert.deepEqual(usos.sort(), ["nombrePorCaso.get(g.caseId)", "nombrePorCaso.has(g.caseId)"]);
});

test("la leyenda de uso académico dice lo que tiene que decir", () => {
  assert.match(EDU_PORTAFOLIO_LEYENDA, /uso académico/i);
  assert.match(EDU_PORTAFOLIO_LEYENDA, /sin nombre/i);
});

// ═══════════════════════════════════════════════════════════════════════
// 2 · ALCANCE — una prueba por regla
// ═══════════════════════════════════════════════════════════════════════

test("REGLA: caja no abre portafolios; estudiante, docente y dirección sí (por permiso)", () => {
  assert.ok(!EDU_ROLE_DEFAULTS.CAJA.includes("evaluacion.view"));
  for (const rol of ["ALUMNO", "DOCENTE", "DIRECCION"] as const) {
    assert.ok(EDU_ROLE_DEFAULTS[rol].includes("evaluacion.view"), rol);
  }
  // Las dos páginas y la ruta piden ESE permiso y no otro.
  for (const ruta of [
    ["src", "app", "instituto", "(panel)", "portafolio", "page.tsx"],
    ["src", "app", "instituto", "(panel)", "portafolio", "[id]", "page.tsx"],
  ]) {
    assert.match(fuente(...ruta), /hasEduPermission\(permUser,\s*"evaluacion\.view"\)/);
  }
  assert.match(
    fuente("src", "app", "api", "instituto", "portafolio", "[id]", "exportar", "route.ts"),
    /eduApiGuard\("evaluacion\.view"\)/,
  );
});

test("REGLA: el portafolio se abre con el alcance de la bitácora académica, antes de leer nada más", () => {
  const src = fuente("src", "lib", "edu", "portafolio.ts");
  const desde = src.indexOf("export async function getEduPortafolio(");
  const cuerpo = src.slice(desde, src.indexOf("\nexport ", desde + 1));
  const puerta = cuerpo.indexOf("await getEduBitacora(ctx, studentId");
  const primeraConsulta = cuerpo.indexOf("prisma.");
  assert.ok(puerta > -1, "getEduPortafolio tiene que pasar por getEduBitacora");
  assert.ok(primeraConsulta > puerta, "no se consulta nada antes de la puerta");
  assert.match(cuerpo.slice(puerta, primeraConsulta), /if \(!bitacora\) return null;/);
  // Los casos se releen acotados al instituto Y al estudiante ya validado.
  assert.match(cuerpo, /where:\s*\{\s*institutionId,\s*studentId:\s*bitacora\.studentId,\s*id:\s*\{\s*in:\s*caseIds\s*\}\s*\}/);
});

test("REGLA: un estudiante solo se alcanza a sí mismo y «Mi portafolio» solo sale con alcance propio", () => {
  const alumno = eduVisibility({ role: "ALUMNO", eduUserId: "u1", institutionId: "i1" } as never, "cases");
  assert.equal(alumno.kind, "own");
  const docente = eduVisibility({ role: "DOCENTE", eduUserId: "u2", institutionId: "i1" } as never, "cases");
  assert.equal(docente.kind, "supervised");
  const caja = eduVisibility({ role: "CAJA", eduUserId: "u3", institutionId: "i1" } as never, "cases");
  assert.equal(caja.kind, "none");

  const item = EDU_NAV_ITEMS.find((i) => i.key === "portafolio");
  assert.ok(item, "falta la entrada del menú");
  assert.equal(item.href, "/instituto/portafolio");
  assert.equal(item.permission, "evaluacion.view");
  assert.equal(EDU_NAV_LABELS.portafolio, "Mi portafolio");
  assert.match(
    fuente("src", "app", "instituto", "(panel)", "layout.tsx"),
    /item\.key === "portafolio" && caseScope\.kind !== "own"\) return false/,
  );
  // Y el id propio sale del alcance, no de la URL.
  const src = fuente("src", "lib", "edu", "portafolio.ts");
  const desde = src.indexOf("export async function getEduPortafolioPropio(");
  const cuerpo = src.slice(desde, src.indexOf("\nexport ", desde + 1));
  assert.match(cuerpo, /scope\.kind !== "own"\) return null/);
  assert.match(cuerpo, /where:\s*eduStudentScopeWhere\(\{\s*institutionId,\s*scope\s*\}\)/);
});

test("REGLA: las fotos solo viajan con el permiso de fotos y un alcance clínico", () => {
  assert.deepEqual(eduPortafolioAlcanceFotos({ kind: "own" }, true), { ver: true, restringidas: false });
  assert.deepEqual(eduPortafolioAlcanceFotos({ kind: "supervised" }, true), { ver: true, restringidas: false });
  assert.deepEqual(eduPortafolioAlcanceFotos({ kind: "all" }, true), { ver: true, restringidas: true });
  // Sin `estudios.view` no hay fotos, sea quien sea.
  for (const kind of ["own", "supervised", "all"]) {
    assert.deepEqual(eduPortafolioAlcanceFotos({ kind }, false), { ver: false, restringidas: false });
  }
  // Alcance nulo (caja), desconocido o ausente: nada.
  for (const alcance of [{ kind: "none" }, { kind: "lo-que-sea" }, null, undefined]) {
    assert.deepEqual(eduPortafolioAlcanceFotos(alcance, true), { ver: false, restringidas: false });
  }
});

test("REGLA: las fotos se piden solo de pacientes que quien mira puede abrir clínicamente", () => {
  const src = fuente("src", "lib", "edu", "portafolio.ts");
  // El mismo `where` que la pestaña Fotos de la ficha del paciente.
  assert.match(src, /eduPatientScopeWhere\(\{\s*institutionId,\s*scope:\s*alcanceClinico,\s*now\s*\}\)/);
  assert.match(src, /const alcanceClinico = eduClinicalScope\(ctx\);/);
  // La consulta de fotos va acotada al instituto, a ESOS pacientes y sin las retiradas.
  const desde = src.indexOf("prisma.eduClinicalPhoto.findMany(");
  assert.ok(desde > -1);
  const consulta = src.slice(desde, desde + 420);
  assert.match(consulta, /institutionId,/);
  assert.match(consulta, /patientId:\s*\{\s*in:\s*visibles\s*\}/);
  assert.match(consulta, /deletedAt:\s*null/);
  // Y solo las ligadas a SUS casos o sueltas del paciente: no las del caso de otro.
  assert.match(consulta, /OR:\s*\[\{\s*caseId:\s*\{\s*in:\s*caseIds\s*\}\s*\},\s*\{\s*caseId:\s*null\s*\}\]/);
  // Sin pacientes visibles no se consulta.
  assert.match(src, /visibles\.length === 0\s*\?\s*\[\]/);
});

test("REGLA: a quien no es dirección no le viaja ni el enlace de una foto restringida", () => {
  const fotos = [
    { id: "a", photoType: "INTRAORAL_FRONTAL" },
    { id: "b", photoType: "FRONTAL" },
    { id: "c", photoType: "OTRA" },
    { id: "d", photoType: "OCLUSAL_SUP" },
  ];
  const sin = eduPortafolioFiltrarViaje(fotos, false);
  assert.deepEqual(sin.viajan.map((f) => f.id), ["a", "d"]);
  assert.equal(sin.retenidas, 2);
  const con = eduPortafolioFiltrarViaje(fotos, true);
  assert.equal(con.viajan.length, 4);
  assert.equal(con.retenidas, 0);

  // El servidor firma SOLO lo que viaja.
  const src = fuente("src", "lib", "edu", "portafolio.ts");
  assert.match(src, /eduPortafolioFiltrarViaje\(lista, puedeIncluirRestringidas\)/);
  assert.match(src, /for \(const f of filtro\.viajan\) rutas\.push\(f\.storagePath\);/);
  assert.match(src, /puedeIncluirRestringidas = verFotos && alcanceFotos\.restringidas/);
});

test("REGLA: el renglón de la bitácora no le cree al navegador ni el estudiante ni los casos", () => {
  const src = fuente("src", "lib", "edu", "portafolio.ts");
  const desde = src.indexOf("export async function registrarEduPortafolioExport(");
  const cuerpo = src.slice(desde);
  assert.match(cuerpo, /\.\.\.eduStudentScopeWhere\(\{\s*institutionId,\s*scope,\s*now\s*\}\),\s*id\s*\}/);
  assert.match(cuerpo, /where:\s*\{\s*institutionId,\s*studentId:\s*alumno\.id,\s*id:\s*\{\s*in:\s*pedidos\s*\}\s*\}/);
  // «Con rostro» solo consta si de verdad era dirección.
  assert.match(cuerpo, /input\?\.conRestringidas === true && scope\.kind === "all"/);
  // Se escribe con el ayudante de siempre y con una acción y entidades del catálogo.
  assert.ok((EDU_AUDIT_ACTIONS as readonly string[]).includes("export"));
  for (const entidad of ["student", "case"]) {
    assert.ok((EDU_AUDIT_ENTITIES as readonly string[]).includes(entidad));
    assert.match(cuerpo, new RegExp(`entity:\\s*"${entidad}"`));
  }
  assert.ok(!/eduAuditLog\.create/.test(cuerpo), "la bitácora tiene un solo escritor");
});

test("los casos traspasados, abandonados o en valoración no se presentan", () => {
  assert.deepEqual([...EDU_PORTAFOLIO_ESTADOS_ELEGIBLES].sort(), ["ASSIGNED", "COMPLETED", "IN_TREATMENT", "ON_HOLD"]);
});

// ═══════════════════════════════════════════════════════════════════════
// 3 · FOTOS → CASOS → PARES
// ═══════════════════════════════════════════════════════════════════════

test("una foto va al caso que dice; suelta, solo si el paciente tiene un único caso", () => {
  const casos = [
    { id: "c1", patientId: "p1", abierto: "2026-03-01T15:00:00.000Z", cerrado: null },
    { id: "c2", patientId: "p2", abierto: "2026-03-01T15:00:00.000Z", cerrado: null },
    { id: "c3", patientId: "p2", abierto: "2026-03-01T15:00:00.000Z", cerrado: null },
  ];
  const dia = "2026-04-01T15:00:00.000Z";
  const { porCaso: reparto, sinCasoFuera } = eduPortafolioRepartirFotos(
    casos,
    [
      { id: "f1", caseId: "c1", patientId: "p1", capturedAt: dia },
      { id: "f2", caseId: null, patientId: "p1", capturedAt: dia }, // suelta, un solo caso → c1
      { id: "f3", caseId: null, patientId: "p2", capturedAt: dia }, // suelta, dos casos → de nadie
      { id: "f4", caseId: "c3", patientId: "p2", capturedAt: dia },
      { id: "f5", caseId: "caso-de-otro-estudiante", patientId: "p1", capturedAt: dia }, // nunca
      { id: "f6", caseId: null, patientId: "paciente-ajeno", capturedAt: dia },
    ],
    { casosPorPaciente: new Map([["p1", 1], ["p2", 2]]), now: new Date("2026-06-01T15:00:00.000Z") },
  );
  assert.deepEqual(reparto.get("c1")!.map((f) => f.id), ["f1", "f2"]);
  assert.deepEqual(reparto.get("c2")!.map((f) => f.id), []);
  assert.deepEqual(reparto.get("c3")!.map((f) => f.id), ["f4"]);
  assert.equal(reparto.size, 3);
  // f3 no entra y se cuenta; f6 ni es de este portafolio.
  assert.equal(sinCasoFuera, 1);
});

test("REGLA (ws2-t3 · 2): una foto suelta NO entra si el paciente tiene otro caso, aunque sea de OTRO estudiante", () => {
  // El estudiante A solo tiene un caso con el paciente; el estudiante B tiene otro.
  const casosDeA = [{ id: "a1", patientId: "p1", abierto: "2026-03-01T15:00:00.000Z", cerrado: null }];
  const foto = { id: "suelta", caseId: null, patientId: "p1", capturedAt: "2026-04-01T15:00:00.000Z" };
  const now = new Date("2026-06-01T15:00:00.000Z");
  const conOtro = eduPortafolioRepartirFotos(casosDeA, [foto], {
    casosPorPaciente: new Map([["p1", 2]]),
    now,
  });
  assert.deepEqual(conOtro.porCaso.get("a1"), []);
  assert.equal(conOtro.sinCasoFuera, 1);
  // Si de verdad es su único caso, entra.
  const solo = eduPortafolioRepartirFotos(casosDeA, [foto], { casosPorPaciente: new Map([["p1", 1]]), now });
  assert.deepEqual(solo.porCaso.get("a1")!.map((f) => f.id), ["suelta"]);
  assert.equal(solo.sinCasoFuera, 0);
  // Sin el conteo de la base (paciente desconocido) se falla cerrado.
  const sinDato = eduPortafolioRepartirFotos(casosDeA, [foto], { casosPorPaciente: new Map(), now });
  assert.deepEqual(sinDato.porCaso.get("a1"), []);
});

test("REGLA (ws2-t3 · 2): una foto suelta solo entra entre la apertura (menos el margen) y el cierre del caso", () => {
  const DIA = 24 * 60 * 60 * 1000;
  const abierto = new Date("2026-03-31T18:00:00.000Z");
  const cerrado = new Date("2026-05-15T18:00:00.000Z");
  const now = new Date("2026-08-01T18:00:00.000Z");
  const casoCerrado = [{ id: "c", patientId: "p", abierto, cerrado }];
  const en = (t: number, casos = casoCerrado) =>
    eduPortafolioRepartirFotos(
      casos,
      [{ id: "f", caseId: null, patientId: "p", capturedAt: new Date(t) }],
      { casosPorPaciente: new Map([["p", 1]]), now },
    ).porCaso.get("c")!.length === 1;

  assert.equal(EDU_PORTAFOLIO_FOTO_MARGEN_ANTES_DIAS, 30);
  // El «antes» de la valoración: hasta 30 días antes de abrir.
  assert.ok(en(abierto.getTime() - 29 * DIA));
  assert.ok(en(abierto.getTime() - EDU_PORTAFOLIO_FOTO_MARGEN_ANTES_DIAS * DIA));
  assert.ok(!en(abierto.getTime() - 31 * DIA), "de antes del margen: de otro tratamiento");
  // Dentro del caso.
  assert.ok(en(abierto.getTime() + 10 * DIA));
  // Tras el cierre: solo la holgura del día del alta.
  assert.ok(en(cerrado.getTime() + 2 * 60 * 60 * 1000));
  assert.ok(!en(cerrado.getTime() + 2 * DIA), "de después del cierre: no es de este caso");
  // Caso abierto: el cierre es hoy.
  const abiertoHoy = [{ id: "c", patientId: "p", abierto, cerrado: null }];
  assert.ok(en(now.getTime() - DIA, abiertoHoy));
  assert.ok(!en(now.getTime() + 3 * DIA, abiertoHoy));
});

test("REGLA (ws2-t3 · 2): el servidor cuenta los casos del paciente de TODOS los estudiantes en una sola consulta agrupada", () => {
  const src = fuente("src", "lib", "edu", "portafolio.ts");
  const desde = src.indexOf("prisma.eduCase.groupBy(");
  assert.ok(desde > -1, "una consulta agrupada, no una por paciente");
  const consulta = src.slice(desde, desde + 260);
  assert.match(consulta, /by:\s*\["patientId"\]/);
  // Sin filtro de estudiante: cuenta los de cualquiera. Y dentro del instituto.
  assert.match(consulta, /where:\s*\{\s*institutionId,\s*patientId:\s*\{\s*in:\s*patientIds\s*\}\s*\}/);
  assert.ok(!/studentId/.test(consulta));
  assert.match(src, /eduPortafolioRepartirFotos\([\s\S]*?\{\s*casosPorPaciente,\s*now\s*\}/);
  assert.match(src, /fotosSinCasoFuera:\s*sinCasoFuera/);
  // Y la pantalla lo dice.
  const pantalla = fuente("src", "components", "edu", "portafolio", "portafolio-screen.tsx");
  assert.match(pantalla, /data\.fotosSinCasoFuera > 0/);
  assert.match(pantalla, /subidas sin caso no entran/);
});

test("los pares juntan el mismo ángulo: el antes más antiguo con el después más reciente", () => {
  const a1 = foto("PRE", "INTRAORAL_FRONTAL", "2026-03-01");
  const a2 = foto("PRE", "INTRAORAL_FRONTAL", "2026-03-10");
  const d1 = foto("POST", "INTRAORAL_FRONTAL", "2026-05-01");
  const d2 = foto("POST", "INTRAORAL_FRONTAL", "2026-06-01");
  const o1 = foto("PRE", "OCLUSAL_SUP", "2026-03-01");
  const o2 = foto("POST", "OCLUSAL_SUP", "2026-06-01");
  const r = eduPortafolioPares([d1, o2, a2, a1, d2, o1]);
  assert.equal(r.pares.length, 2);
  assert.deepEqual([r.pares[0].antes?.id, r.pares[0].despues?.id], [a1.id, d2.id]);
  assert.deepEqual([r.pares[1].antes?.id, r.pares[1].despues?.id], [o1.id, o2.id]);
  // Las dos repetidas no se enseñan, y se cuentan.
  assert.equal(r.sobrantes, 2);
});

test("lo que no tiene pareja de su ángulo se junta en orden, y lo que sobra va con su hueco", () => {
  const a = foto("PRE", "INTRAORAL_DER", "2026-03-01");
  const d = foto("POST", "OCLUSAL_INF", "2026-06-01");
  const cruzado = eduPortafolioPares([a, d]);
  assert.equal(cruzado.pares.length, 1);
  assert.deepEqual([cruzado.pares[0].antes?.id, cruzado.pares[0].despues?.id], [a.id, d.id]);

  const solo = eduPortafolioPares([a]);
  assert.deepEqual(solo.pares, [{ antes: a, despues: null }]);
  const soloDespues = eduPortafolioPares([d]);
  assert.deepEqual(soloDespues.pares, [{ antes: null, despues: d }]);
  assert.deepEqual(eduPortafolioPares([]), { pares: [], proceso: [], sobrantes: 0 });
});

test("«durante» y «control» van a la tira de proceso, y los topes se respetan", () => {
  const fotos = [
    foto("DURANTE", "INTRAORAL_FRONTAL", "2026-04-01"),
    foto("CONTROL", "INTRAORAL_FRONTAL", "2026-09-01"),
    foto("DURANTE", "OCLUSAL_SUP", "2026-04-15"),
    foto("DURANTE", "OCLUSAL_INF", "2026-04-20"),
    foto("CONTROL", "OCLUSAL_SUP", "2026-10-01"),
  ];
  for (const tipo of EDU_PORTAFOLIO_TIPOS_CLINICOS) {
    fotos.push(foto("PRE", tipo, "2026-03-01"), foto("POST", tipo, "2026-06-01"));
  }
  const r = eduPortafolioPares(fotos);
  assert.equal(r.pares.length, EDU_PORTAFOLIO_MAX_PARES);
  assert.equal(r.proceso.length, EDU_PORTAFOLIO_MAX_PROCESO);
  // En orden de fecha.
  assert.deepEqual(
    r.proceso.map((f) => f.capturedAt),
    r.proceso.map((f) => f.capturedAt).slice().sort(),
  );
  // 5 pares posibles − 3 que caben = 2 pares (4 fotos) + 1 de proceso fuera.
  assert.equal(r.sobrantes, 5);
  // Ningún par mete una foto de proceso.
  for (const p of r.pares) {
    assert.equal(p.antes?.stage, "PRE");
    assert.equal(p.despues?.stage, "POST");
  }
});

test("el rótulo de una foto dice etapa, ángulo y fecha; «Otra» no se anuncia", () => {
  assert.equal(
    eduPortafolioFotoRotulo({ stage: "PRE", photoType: "INTRAORAL_FRONTAL", capturedLabel: "12 mar 2026" }),
    "Antes · Intraoral frontal · 12 mar 2026",
  );
  assert.equal(
    eduPortafolioFotoRotulo({ stage: "POST", photoType: "OTRA", capturedLabel: "3 jun 2026" }),
    "Después · 3 jun 2026",
  );
});

// ═══════════════════════════════════════════════════════════════════════
// 4 · LA SELECCIÓN
// ═══════════════════════════════════════════════════════════════════════

test("la primera vez entran los terminados, en su orden y hasta el tope", () => {
  const casos = [
    { id: "a", terminado: true },
    { id: "b", terminado: false },
    { id: "c", terminado: true },
  ];
  assert.deepEqual(eduPortafolioSeleccionInicial(casos), ["a", "c"]);
  const muchos = Array.from({ length: 30 }, (_, i) => ({ id: `k${i}`, terminado: true }));
  assert.equal(eduPortafolioSeleccionInicial(muchos).length, EDU_PORTAFOLIO_DEFECTO_MAX);
});

test("lo guardado en el navegador no se cree: solo ids presentables, sin repetir y con tope", () => {
  const elegibles = ["a", "b", "c"];
  assert.deepEqual(eduPortafolioLeerSeleccion('{"orden":["c","a"]}', elegibles), ["c", "a"]);
  // Un caso que ya no es presentable (se traspasó) desaparece; el orden se conserva.
  assert.deepEqual(eduPortafolioLeerSeleccion({ orden: ["c", "zzz", "a", "c", 7, null] }, elegibles), ["c", "a"]);
  // Una selección vacía ES una selección: el estudiante desmarcó todo.
  assert.deepEqual(eduPortafolioLeerSeleccion('{"orden":[]}', elegibles), []);
  // Basura → null (se usa la de por defecto).
  for (const basura of [null, undefined, "", "no es json", "[]", '{"orden":"a"}', 42, {}]) {
    assert.equal(eduPortafolioLeerSeleccion(basura, elegibles), null);
  }
  const muchos = Array.from({ length: 80 }, (_, i) => `k${i}`);
  assert.equal(eduPortafolioLeerSeleccion({ orden: muchos }, muchos)!.length, EDU_PORTAFOLIO_MAX_CASOS);
});

test("mover y alternar no rompen la lista", () => {
  assert.deepEqual(eduPortafolioMover(["a", "b", "c"], "b", -1), ["b", "a", "c"]);
  assert.deepEqual(eduPortafolioMover(["a", "b", "c"], "b", 1), ["a", "c", "b"]);
  const igual = ["a", "b"];
  assert.equal(eduPortafolioMover(igual, "a", -1), igual);
  assert.equal(eduPortafolioMover(igual, "b", 1), igual);
  assert.equal(eduPortafolioMover(igual, "no-esta", 1), igual);

  assert.deepEqual(eduPortafolioAlternar(["a"], "b"), ["a", "b"]);
  assert.deepEqual(eduPortafolioAlternar(["a", "b"], "a"), ["b"]);
  const lleno = Array.from({ length: EDU_PORTAFOLIO_MAX_CASOS }, (_, i) => `k${i}`);
  assert.equal(eduPortafolioAlternar(lleno, "uno-mas"), lleno);
});

// ═══════════════════════════════════════════════════════════════════════
// 5 · EL REPARTO EN HOJAS
// ═══════════════════════════════════════════════════════════════════════

test("los procedimientos cuentan todos los casos, los más hechos primero", () => {
  const filas = eduPortafolioProcedimientos([
    { procedimiento: "Endodoncia", terminado: true },
    { procedimiento: "Resina", terminado: true },
    { procedimiento: "Resina", terminado: true },
    { procedimiento: "Resina", terminado: false },
    { procedimiento: null, terminado: false },
  ]);
  assert.deepEqual(filas, [
    { nombre: "Resina", terminados: 2, enCurso: 1 },
    { nombre: "Endodoncia", terminados: 1, enCurso: 0 },
    { nombre: "Sin procedimiento registrado", terminados: 0, enCurso: 1 },
  ]);
});

/** Lo que pesa una hoja de resumen según el mismo modelo que la reparte. */
function pesoResumen(hoja: Extract<EduPortafolioHoja, { tipo: "resumen" }>): number {
  const H = EDU_PORTAFOLIO_HOJA;
  let total = 0;
  hoja.bloques.forEach((b, i) => {
    if (i > 0) total += H.hueco;
    if (b.tipo === "cifras") total += H.titulo + H.cifras;
    else if (b.tipo === "procedimientos" || b.tipo === "indice") {
      total += H.titulo + H.cabezaTabla + H.filaTabla * b.filas.length;
    } else if (b.tipo === "requisitos") {
      total += H.titulo + b.filas.reduce((n, r) => n + eduPortafolioPesoRequisito(r), 0);
    }
    else if (b.tipo === "firmas") total += H.firmas;
    else total += H.leyenda;
  });
  return total;
}

test("el documento abre con portada y resumen, y trae una hoja por caso en el orden elegido", () => {
  const casos = [caso("a"), caso("b"), caso("c")];
  const hojas = eduPortafolioHojas({ requisitos: [], casos }, ["c", "a", "no-existe"]);
  assert.equal(hojas[0].tipo, "portada");
  assert.equal(hojas[1].tipo, "resumen");
  const deCaso = hojas.filter((h) => h.tipo === "caso");
  assert.deepEqual(deCaso.map((h) => (h.tipo === "caso" ? [h.numero, h.caso.id] : null)), [
    [1, "c"],
    [2, "a"],
  ]);
  // El índice del resumen lista exactamente esos casos, con su número.
  const indice = hojas
    .flatMap((h) => (h.tipo === "resumen" ? h.bloques : []))
    .flatMap((b) => (b.tipo === "indice" ? b.filas : []));
  assert.deepEqual(indice.map((f) => [f.numero, f.casoId]), [
    [1, "c"],
    [2, "a"],
  ]);
  assert.equal(indice[0].calificacion, "9.20 / 10");
});

test("un requisito de nombre largo pesa dos líneas", () => {
  const corto = eduPortafolioPesoRequisito({ nombre: "Cirugía periodontal" });
  const largo = eduPortafolioPesoRequisito({
    nombre: "Raspado y alisado radicular por cuadrante (mínimo de la especialidad)",
  });
  assert.equal(corto, EDU_PORTAFOLIO_HOJA.filaRequisito);
  assert.equal(largo, EDU_PORTAFOLIO_HOJA.filaRequisito + EDU_PORTAFOLIO_HOJA.requisitoLinea);
  // Y la hoja de estilos lo deja doblar a dos, no a tres.
  assert.match(CSS_PORTAFOLIO, /\.edu-pf-req__nombre \{[^}]*-webkit-line-clamp: 2;/);
});

test("un índice corto no se parte: si no cabe con las firmas, empieza hoja con ellas", () => {
  const requisitos: EduPortafolioRequisito[] = Array.from({ length: 9 }, (_, i) => ({
    nombre: `Requisito ${i + 1}`,
    hechos: 1,
    pedidos: 2,
    cumplido: false,
  }));
  const casos = Array.from({ length: 5 }, (_, i) => caso(`k${i}`, { procedimiento: `Procedimiento ${i}` }));
  const hojas = eduPortafolioHojas({ requisitos, casos }, casos.map((c) => c.id));
  const resumen = hojas.filter((h): h is Extract<EduPortafolioHoja, { tipo: "resumen" }> => h.tipo === "resumen");
  assert.equal(resumen.length, 2);
  const tramos = resumen.flatMap((h) => h.bloques).filter((b) => b.tipo === "indice");
  assert.equal(tramos.length, 1, "el índice de cinco casos va entero");
  assert.deepEqual(resumen[1].bloques.map((b) => b.tipo), ["indice", "firmas", "leyenda"]);
  // Y el índice lleva el folio solo, sin sexo ni edad.
  const fila = tramos[0].tipo === "indice" ? tramos[0].filas[0] : null;
  assert.equal(fila?.folio, "P-0001");
});

test("sin casos elegidos el documento sigue siendo portada y resumen, con su leyenda", () => {
  const hojas = eduPortafolioHojas({ requisitos: [], casos: [caso("a")] }, []);
  assert.deepEqual(hojas.map((h) => h.tipo), ["portada", "resumen"]);
  const bloques = hojas[1].tipo === "resumen" ? hojas[1].bloques.map((b) => b.tipo) : [];
  assert.ok(bloques.includes("cifras"));
  assert.ok(bloques.includes("leyenda"));
  assert.ok(!bloques.includes("indice"));
});

test("el documento no pasa del tope de casos aunque la selección venga inflada", () => {
  const casos = Array.from({ length: 60 }, (_, i) => caso(`k${i}`));
  const hojas = eduPortafolioHojas({ requisitos: [], casos }, casos.map((c) => c.id));
  assert.equal(hojas.filter((h) => h.tipo === "caso").length, EDU_PORTAFOLIO_MAX_CASOS);
});

test("NINGUNA hoja de resumen rebasa el alto útil, por largo que sea el plan", () => {
  const requisitos: EduPortafolioRequisito[] = Array.from({ length: 47 }, (_, i) => ({
    // Uno de cada tres trae un nombre de dos líneas, como en un plan real.
    nombre: i % 3 === 0 ? `Requisito ${i + 1} por cuadrante (mínimo de la especialidad, con supervisión)` : `Requisito ${i + 1}`,
    hechos: i % 5,
    pedidos: 5,
    cumplido: i % 5 === 0,
  }));
  const casos = Array.from({ length: 38 }, (_, i) =>
    caso(`k${i}`, { procedimiento: `Procedimiento ${i % 17}`, terminado: i % 3 !== 0 }),
  );
  const hojas = eduPortafolioHojas({ requisitos, casos }, casos.map((c) => c.id));
  const resumen = hojas.filter((h): h is Extract<EduPortafolioHoja, { tipo: "resumen" }> => h.tipo === "resumen");
  assert.ok(resumen.length >= 3, "con 47 requisitos y 38 casos el resumen ocupa varias hojas");
  for (const hoja of resumen) {
    assert.ok(pesoResumen(hoja) <= EDU_PORTAFOLIO_HOJA.util, `hoja de resumen con ${pesoResumen(hoja)} px`);
    assert.ok(hoja.bloques.length > 0);
  }
  // No se pierde ni un renglón al partir.
  const bloques = resumen.flatMap((h) => h.bloques);
  const cuenta = (tipo: string) =>
    bloques.reduce((n, b) => n + (b.tipo === tipo && "filas" in b ? b.filas.length : 0), 0);
  assert.equal(cuenta("requisitos"), 47);
  assert.equal(cuenta("indice"), 38);
  assert.equal(cuenta("procedimientos"), 17);
  // Lo que sigue en otra hoja lo dice.
  const tramos = bloques.filter((b) => b.tipo === "requisitos");
  assert.ok(tramos.length >= 2);
  assert.equal("continua" in tramos[0] && tramos[0].continua, false);
  assert.equal("continua" in tramos[1] && tramos[1].continua, true);
  // El cierre nunca va solo: la hoja de las firmas trae al menos dos renglones de la tabla.
  for (const hoja of resumen) {
    if (!hoja.bloques.some((b) => b.tipo === "firmas")) continue;
    const tabla = hoja.bloques.find((b) => "filas" in b);
    assert.ok(tabla && "filas" in tabla && tabla.filas.length >= 2, "las firmas quedaron solas en una hoja");
  }
  // Firmas y leyenda salen una sola vez, al final.
  assert.equal(bloques.filter((b) => b.tipo === "firmas").length, 1);
  assert.equal(bloques.filter((b) => b.tipo === "leyenda").length, 1);
  assert.equal(bloques[bloques.length - 1].tipo, "leyenda");
});

test("una evaluación corta va en la hoja del caso; una larga se va a la siguiente y no aplasta las fotos", () => {
  const fotos = [
    foto("PRE", "INTRAORAL_FRONTAL", "2026-03-01"),
    foto("POST", "INTRAORAL_FRONTAL", "2026-06-01"),
    foto("PRE", "OCLUSAL_SUP", "2026-03-01"),
    foto("POST", "OCLUSAL_SUP", "2026-06-01"),
  ];
  const corta = caso("corta", { fotos });
  const larga = caso("larga", {
    fotos,
    evaluacion: evaluacion({
      comentario: "Observación. ".repeat(150),
      criterios: Array.from({ length: 9 }, (_, i) => ({
        nombre: `Criterio ${i + 1}`,
        peso: 11,
        puntaje: "8.00",
        comentario: "Detalle del criterio. ".repeat(10).trim(),
      })),
    }),
  });
  const hojas = eduPortafolioHojas({ requisitos: [], casos: [corta, larga] }, ["corta", "larga"]);
  const tipos = hojas.slice(2).map((h) => (h.tipo === "caso" ? `caso:${h.caso.id}:${h.conEvaluacion}` : h.tipo));
  // Sin tira de proceso, ninguna hoja de evaluación dice traerla.
  assert.ok(hojas.every((h) => h.tipo !== "evaluacion" || h.conProceso === false));
  assert.equal(tipos[0], "caso:corta:true");
  assert.equal(tipos[1], "caso:larga:false");
  assert.ok(tipos.slice(2).every((t) => t === "evaluacion"));
  assert.ok(tipos.length >= 3);

  // Ningún criterio se pierde ni se repite al repartir la evaluación.
  const hojasEval = hojas.filter((h): h is Extract<EduPortafolioHoja, { tipo: "evaluacion" }> => h.tipo === "evaluacion");
  assert.equal(hojasEval[0].inicio, true);
  assert.ok(hojasEval.slice(1).every((h) => h.inicio === false));
  assert.deepEqual(
    hojasEval.flatMap((h) => h.criterios.map((c) => c.nombre)),
    larga.evaluacion!.criterios.map((c) => c.nombre),
  );
});

test("si la evaluación se va a otra hoja, se lleva la tira de proceso y los pares se quedan con la suya", () => {
  const fotos = [
    foto("PRE", "INTRAORAL_FRONTAL", "2026-03-01"),
    foto("POST", "INTRAORAL_FRONTAL", "2026-06-01"),
    foto("PRE", "OCLUSAL_SUP", "2026-03-01"),
    foto("POST", "OCLUSAL_SUP", "2026-06-01"),
    foto("DURANTE", "INTRAORAL_FRONTAL", "2026-04-01"),
  ];
  const hojas = eduPortafolioHojas({ requisitos: [], casos: [caso("a", { fotos })] }, ["a"]).slice(2);
  assert.deepEqual(hojas.map((h) => h.tipo), ["caso", "evaluacion"]);
  assert.equal(hojas[0].tipo === "caso" && hojas[0].conProceso, false);
  assert.equal(hojas[1].tipo === "evaluacion" && hojas[1].conProceso, true);
  assert.equal(hojas[1].tipo === "evaluacion" && hojas[1].inicio, true);

  // Sin evaluación no hay segunda hoja: la tira se queda con los pares.
  const sola = eduPortafolioHojas({ requisitos: [], casos: [caso("a", { fotos, evaluacion: null })] }, ["a"]).slice(2);
  assert.equal(sola.length, 1);
  assert.equal(sola[0].tipo === "caso" && sola[0].conProceso, true);

  // Y si todo cabe (un par, una tira, una evaluación sin criterios), una sola hoja.
  const junta = eduPortafolioHojas(
    {
      requisitos: [],
      casos: [caso("a", { fotos: [fotos[0], fotos[1], fotos[4]], evaluacion: evaluacion({ criterios: [] }) })],
    },
    ["a"],
  ).slice(2);
  assert.equal(junta.length, 1);
  assert.equal(junta[0].tipo === "caso" && junta[0].conProceso && junta[0].conEvaluacion, true);
});

test("el alto que se reserva a las fotos crece con los pares y con la tira de proceso", () => {
  assert.equal(eduPortafolioPesoFotos(0, 0), 0);
  assert.ok(eduPortafolioPesoFotos(1, 0) >= 240);
  assert.ok(eduPortafolioPesoFotos(2, 0) > eduPortafolioPesoFotos(1, 0));
  assert.ok(eduPortafolioPesoFotos(3, 0) > eduPortafolioPesoFotos(2, 0));
  assert.ok(eduPortafolioPesoFotos(3, 4) > eduPortafolioPesoFotos(3, 0));
  // EL PEOR CASO CABE: todos los pares en su mínimo, la tira de proceso y un
  // procedimiento de dos líneas siguen dentro de la hoja. Si alguien sube un
  // tope o un alto, esto es lo que avisa.
  assert.ok(
    eduPortafolioPesoFotosMin(EDU_PORTAFOLIO_MAX_PARES, EDU_PORTAFOLIO_MAX_PROCESO) +
      eduPortafolioPesoCabeza("x".repeat(90)) +
      EDU_PORTAFOLIO_HOJA.sinEvaluacion <=
      EDU_PORTAFOLIO_HOJA.util,
  );
  assert.ok(eduPortafolioPesoFotosMin(2, 0) < eduPortafolioPesoFotos(2, 0));
  assert.ok(eduPortafolioPesoCabeza("x".repeat(90)) > eduPortafolioPesoCabeza("Resina"));
  assert.equal(eduPortafolioPesoCabeza(null), EDU_PORTAFOLIO_HOJA.casoCabeza);
  // El suelo del CSS y el del modelo son el mismo número.
  assert.match(CSS_PORTAFOLIO, /\.edu-pf-par \{[^}]*min-height: calc\(var\(--u\) \* 134\);/);
  assert.equal(EDU_PORTAFOLIO_HOJA.parMin, 134);
  assert.equal(eduPortafolioPesoEvaluacion(null), 0);
  assert.ok(eduPortafolioPesoEvaluacion(evaluacion()) > EDU_PORTAFOLIO_HOJA.evalCabeza);
});

test("las fotos que cuenta el documento son las que de verdad se pintan", () => {
  const restringida = foto("PRE", "FRONTAL", "2026-03-01");
  const fotos = [
    foto("PRE", "INTRAORAL_FRONTAL", "2026-03-01"),
    foto("POST", "INTRAORAL_FRONTAL", "2026-06-01"),
    foto("DURANTE", "OCLUSAL_SUP", "2026-04-01"),
    restringida,
  ];
  const casos = [caso("a", { fotos }), caso("b")];
  const hojas = eduPortafolioHojas({ requisitos: [], casos }, ["a", "b"]);
  assert.equal(eduPortafolioContarFotos(hojas, false), 3);
  assert.equal(eduPortafolioContarFotos(hojas, true), 4);
});

// ═══════════════════════════════════════════════════════════════════════
// 6 · LA HOJA DE ESTILOS Y LA PLANTILLA
// ═══════════════════════════════════════════════════════════════════════

const CSS = crudo("src", "app", "instituto", "tema", "funcion-portafolio.css");
const CSS_SIN_COMENTARIOS = CSS.replace(/\/\*[\s\S]*?\*\//g, "");

test("la hoja del portafolio no escribe ni un color a mano", () => {
  assert.equal(CSS_SIN_COMENTARIOS.match(/#[0-9a-fA-F]{3,8}\b/g), null);
  assert.equal(CSS_SIN_COMENTARIOS.match(/\brgba?\(/g), null);
});

test("todas sus clases son suyas (prefijo edu-pf) y no redefine piezas comunes", () => {
  const clases = new Set(Array.from(CSS_SIN_COMENTARIOS.matchAll(/\.(edu-[a-z0-9_-]+)/g), (m) => m[1]));
  assert.ok(clases.size > 30);
  for (const clase of clases) {
    assert.ok(clase === "edu-pf" || clase.startsWith("edu-pf-"), `clase ajena en la hoja: .${clase}`);
  }
  // Y la base no tiene ninguna con ese prefijo (no hay choque posible).
  const base = crudo("src", "app", "instituto", "edu-theme.css");
  assert.equal(base.match(/\.edu-pf\b/g), null);
});

test("el papel: cada hoja mide carta, salta de página y no se parte; lo que no es documento no se imprime", () => {
  const desde = CSS_SIN_COMENTARIOS.indexOf("@media print");
  assert.ok(desde > -1);
  const papel = CSS_SIN_COMENTARIOS.slice(desde);
  assert.match(papel, /\.edu-pf-noprint\s*\{\s*display:\s*none !important;/);
  const hoja = papel.slice(papel.indexOf(".edu-pf-hoja {"));
  assert.match(hoja, /width:\s*8\.5in;/);
  assert.match(hoja, /height:\s*11in;/);
  assert.match(hoja, /break-after:\s*page;/);
  assert.match(hoja, /break-inside:\s*avoid;/);
  assert.match(papel, /print-color-adjust:\s*exact;/);
  // El @page vive en la pantalla para que no se le pegue al recibo ni al corte.
  assert.equal(CSS_SIN_COMENTARIOS.match(/@page/g), null);
  assert.match(
    crudo("src", "components", "edu", "portafolio", "portafolio-screen.tsx"),
    /@page \{ size: letter; margin: 0; \}/,
  );
});

test("la pantalla tiene un solo botón lleno y el panel de selección no se imprime", () => {
  const pantalla = fuente("src", "components", "edu", "portafolio", "portafolio-screen.tsx");
  assert.equal(pantalla.match(/edu-btn--primary/g)?.length, 1);
  assert.match(pantalla, /Imprimir o guardar como PDF/);
  assert.match(pantalla, /className="edu-pf-panel edu-pf-noprint"/);
  assert.match(pantalla, /className="edu-pagehead edu-pf-noprint"/);
  // El renglón de la bitácora sale antes de abrir el diálogo.
  const imprimir = pantalla.slice(pantalla.indexOf("const imprimir"));
  assert.ok(imprimir.indexOf("/exportar") < imprimir.indexOf("window.print()"));
});

test("la plantilla lleva encabezado y pie con el número de hoja, y la leyenda en la portada", () => {
  const doc = fuente("src", "components", "edu", "portafolio", "portafolio-documento.tsx");
  assert.match(doc, /className="edu-pf-cabeza"/);
  assert.match(doc, /className="edu-pf-pie"/);
  assert.match(doc, /Hoja \{n\} de \{total\}/);
  assert.match(doc, /EDU_PORTAFOLIO_LEYENDA_CORTA/);
  assert.match(doc, /edu-pf-portada__leyenda">\{EDU_PORTAFOLIO_LEYENDA\}/);
  // Las fotos se cargan de inmediato: una imagen perezosa sale en blanco al imprimir.
  assert.ok(!/loading="lazy"/.test(doc));
});

// ═══════════════════════════════════════════════════════════════════════
// ws2-t3 · 1 · LOS COMENTARIOS DEL DOCENTE
// ═══════════════════════════════════════════════════════════════════════

const CALIFICACION_CON_NOMBRE = {
  puntaje: "9.20",
  escalaMax: 10,
  rubrica: "Rúbrica clínica",
  docente: "Docente de Prueba",
  fecha: "3 jun 2026",
  comentario: "Buen trato con la Sra. Juana Pérez.",
  criterios: [
    { nombre: "Diagnóstico", peso: 40, puntaje: "9.00", comentario: "Juana llegó con dolor." },
    { nombre: "Técnica", peso: 60, puntaje: "9.33", comentario: null },
  ],
};

test("REGLA: sin la casilla, los comentarios del docente NO viajan (general ni por criterio); la calificación sí", () => {
  const e = eduPortafolioArmarEvaluacion(CALIFICACION_CON_NOMBRE, {
    incluirComentarios: false,
    nombresPaciente: ["Juana Pérez López"],
  });
  assert.equal(e.comentario, null);
  assert.deepEqual(e.criterios.map((c) => c.comentario), [null, null]);
  assert.equal(e.puntaje, "9.20");
  assert.deepEqual(e.criterios.map((c) => c.puntaje), ["9.00", "9.33"]);
  assert.ok(!JSON.stringify(e).includes("Juana"), "ni rastro del texto libre");
  // Y lo que no dice nada también es «fuera»: el valor por omisión es apagado.
  const porOmision = eduPortafolioArmarEvaluacion(CALIFICACION_CON_NOMBRE, {
    incluirComentarios: undefined as unknown as boolean,
    nombresPaciente: [],
  });
  assert.equal(porOmision.comentario, null);
});

test("REGLA: con la casilla, los comentarios salen con el nombre del paciente tachado", () => {
  const e = eduPortafolioArmarEvaluacion(CALIFICACION_CON_NOMBRE, {
    incluirComentarios: true,
    nombresPaciente: ["Juana Pérez López"],
  });
  assert.equal(e.comentario, `Buen trato con la Sra. ${EDU_PORTAFOLIO_TACHADO}.`);
  assert.equal(e.criterios[0].comentario, `${EDU_PORTAFOLIO_TACHADO} llegó con dolor.`);
  assert.equal(e.criterios[1].comentario, null);
});

test("REGLA (ws2-t3-b · 1): el comentario por criterio se tacha ANTES de recortarlo: un apellido en la posición 235 no sale partido", () => {
  const max = EDU_PORTAFOLIO_CRITERIO_COMENTARIO_MAX;
  const antes = "Buen aislamiento y control. ".repeat(20).slice(0, 234) + " ";
  assert.equal(antes.length, 235);
  const largo = `${antes}Villaseñor llegó puntual a la cita de control.`;
  assert.equal(largo.indexOf("Villaseñor"), 235, "el apellido queda a caballo del corte");
  const e = eduPortafolioArmarEvaluacion(
    {
      ...CALIFICACION_CON_NOMBRE,
      comentario: null,
      criterios: [{ nombre: "Técnica", peso: 100, puntaje: "9.00", comentario: largo }],
    },
    { incluirComentarios: true, nombresPaciente: ["Juana Villaseñor"] },
  );
  const sale = e.criterios[0].comentario ?? "";
  assert.ok(!/Vill/i.test(sale), `ni un trozo del apellido: «${sale.slice(225)}»`);
  assert.ok(sale.startsWith(antes), "el resto del comentario sigue igual");
  assert.ok(sale.length <= max + 1 && sale.endsWith("…"), "y sigue recortado al tope");
  // El servidor entrega el comentario entero: si recorta él, el tachado llega tarde.
  const src = fuente("src", "lib", "edu", "portafolio.ts");
  assert.ok(!/eduPortafolioRecortar/.test(src), "portafolio.ts no recorta antes de tachar");
});

test("el tachado no distingue mayúsculas ni acentos, solo palabra entera, y deja las partículas", () => {
  const nombres = ["María de la Luz Ñúñez"];
  assert.equal(
    eduPortafolioTacharPaciente("maria NUÑEZ y la doctora; Mariana sin tocar.", nombres),
    `${EDU_PORTAFOLIO_TACHADO} y la doctora; Mariana sin tocar.`,
  );
  assert.equal(eduPortafolioTacharPaciente("Luz de la mañana", nombres), `${EDU_PORTAFOLIO_TACHADO} de la mañana`);
  assert.equal(eduPortafolioTacharPaciente(null, nombres), null);
  assert.equal(eduPortafolioTacharPaciente("Sin nombre aquí.", [null, ""]), "Sin nombre aquí.");
});

test("REGLA: el servidor arma la evaluación con la casilla y el nombre del caso; la página la lee de la URL; la bitácora lo anota", () => {
  const src = fuente("src", "lib", "edu", "portafolio.ts");
  assert.match(src, /eduPortafolioArmarEvaluacion\(/);
  assert.match(src, /incluirComentarios = opciones\.incluirComentarios === true/);
  assert.match(src, /nombresPaciente: \[nombrePorCaso\.get\(g\.caseId\)\]/);
  // Ya no se copia el comentario directo a lo que viaja.
  assert.ok(!/comentario:\s*textoLimpio\(g\.comment\)/.test(src));
  assert.match(src, /comentariosDelDocente: input\?\.conComentarios === true \? "incluidos" : "no"/);
  const pagina = fuente("src", "app", "instituto", "(panel)", "portafolio", "[id]", "page.tsx");
  assert.match(pagina, /busqueda\?\.comentarios === "1"/);
  assert.match(pagina, /incluirComentarios,/);
  const pantalla = fuente("src", "components", "edu", "portafolio", "portafolio-screen.tsx");
  assert.match(pantalla, /Incluir comentarios del docente/);
  assert.match(pantalla, /Revisa que no mencionen al paciente por su nombre/);
  assert.match(pantalla, /comentarios: data\.comentariosIncluidos/);
  assert.match(pantalla, /conComentarios: carga\.current\.comentarios/);
  const ruta = fuente("src", "app", "api", "instituto", "portafolio", "[id]", "exportar", "route.ts");
  assert.match(ruta, /conComentarios: body\?\.conComentarios/);
});

// ═══════════════════════════════════════════════════════════════════════
// ws2-t3 · 3 → ws2-t1-c · LA BAJA: FOTOS CERRADAS Y SE DICE. EL EGRESADO
// CONSERVA LAS DE SUS CASOS (decisión de Rafael, 29-nov). La prueba de
// punta a punta, con la base de mentira, está en edu-portafolio-egresado.
// ═══════════════════════════════════════════════════════════════════════

test("REGLA (ws2-t1-c): solo la BAJA que mira el suyo tiene las fotos cerradas; el egresado ya no", () => {
  assert.equal(eduPortafolioFotosCerradas({ kind: "own" }, "WITHDRAWN", true), "baja");
  assert.equal(eduPortafolioFotosCerradas({ kind: "own" }, "GRADUATED", true), null);
  for (const estado of ["ACTIVE", "ON_LEAVE", null, undefined]) {
    assert.equal(eduPortafolioFotosCerradas({ kind: "own" }, estado, true), null);
  }
  assert.equal(eduPortafolioFotosCerradas({ kind: "all" }, "WITHDRAWN", true), null);
  assert.equal(eduPortafolioFotosCerradas({ kind: "supervised" }, "WITHDRAWN", true), null);
  assert.equal(eduPortafolioFotosCerradas({ kind: "own" }, "WITHDRAWN", false), null);
});

test("REGLA (ws2-t1-c): la línea del egresado sale solo al egresado que mira el suyo con permiso de fotos", () => {
  assert.equal(eduPortafolioEgresadoConservaFotos({ kind: "own" }, "GRADUATED", true), true);
  assert.equal(eduPortafolioEgresadoConservaFotos({ kind: "own" }, "GRADUATED", false), false);
  for (const estado of ["ACTIVE", "ON_LEAVE", "WITHDRAWN", null, undefined]) {
    assert.equal(eduPortafolioEgresadoConservaFotos({ kind: "own" }, estado, true), false);
  }
  assert.equal(eduPortafolioEgresadoConservaFotos({ kind: "all" }, "GRADUATED", true), false);
  assert.equal(eduPortafolioEgresadoConservaFotos({ kind: "supervised" }, "GRADUATED", true), false);
});

test("los estados fuera del portafolio son los mismos que cierran los pacientes en visibility.ts (que NO cambia)", () => {
  const vis = fuente("src", "lib", "edu", "visibility.ts");
  const m = vis.match(/const EDU_STUDENT_FUERA: EduStudentStatus\[\] = \[([^\]]*)\]/);
  assert.ok(m, "visibility.ts sigue declarando EDU_STUDENT_FUERA");
  const deVis = m![1].split(",").map((t) => t.trim().replace(/"/g, "")).filter(Boolean).sort();
  assert.deepEqual([...EDU_PORTAFOLIO_ESTADOS_FUERA].sort(), deVis);
  // El egresado sigue fuera en la regla GENERAL: la apertura es del portafolio.
  assert.ok(deVis.includes("GRADUATED"));
  assert.match(vis, /scope\.kind === "own" \? \{ \.\.\.base, status: \{ notIn: EDU_STUDENT_FUERA \} \} : base/);
});

test("REGLA (ws2-t1-c): la apertura vive en la lectura de fotos del portafolio y el documento no afirma «sin registro» a la baja", () => {
  const src = fuente("src", "lib", "edu", "portafolio.ts");
  // El alcance de siempre sigue ahí; la apertura se le SUMA con un OR.
  assert.match(src, /eduPatientScopeWhere\(\{\s*institutionId,\s*scope:\s*alcanceClinico,\s*now\s*\}\)/);
  assert.match(src, /OR:\s*\[\s*eduPatientScopeWhere\(\{\s*institutionId,\s*scope:\s*alcanceClinico,\s*now\s*\}\),\s*delEgresado,?\s*\]/);
  assert.match(src, /eduPortafolioFotosCerradas\(\s*alcanceClinico,\s*ficha\?\.status \?\? null,\s*opciones\.puedeVerFotos,?\s*\)/);
  assert.match(src, /alcanceClinico\.kind === "own"\s*\?\s*prisma\.eduStudent\.findFirst\(\{\s*where:\s*\{\s*institutionId,\s*id:\s*bitacora\.studentId\s*\}/);
  // La pieza que abre solo se usa aquí, en todo src/.
  const doc = fuente("src", "components", "edu", "portafolio", "portafolio-documento.tsx");
  assert.match(doc, /fotosNoDisponibles=\{data\.fotosCerradas !== null \|\| data\.sinPermisoDeFotos\}/);
  assert.match(doc, /fotosNoDisponibles\s*\?\s*"Fotos no disponibles para esta cuenta\."/);
  const pantalla = fuente("src", "components", "edu", "portafolio", "portafolio-screen.tsx");
  assert.match(pantalla, /Con tu baja ya no puedes ver fotos de pacientes\./);
  assert.match(pantalla, /Pide a la dirección que genere tu portafolio\./);
  // Al egresado ya no se le manda a la dirección ni se le dice que no hay fotos.
  assert.doesNotMatch(pantalla, /Como egresado ya no puedes ver fotos/);
  assert.match(pantalla, /\{data\.egresadoConservaFotos && \(\s*<p className="edu-note">Como egresado conservas tu portafolio con las fotos de tus casos\.<\/p>/);
  assert.match(src, /^\s*egresadoConservaFotos,$/m);
});

// ── Las tres conexiones que la segunda revisión encontró sin prueba ─────

test("(ws2-t3-b) conexión: el servidor manda fotosCerradas y la pantalla pinta su aviso con él", () => {
  assert.match(fuente("src", "lib", "edu", "portafolio.ts"), /^\s*fotosCerradas,$/m);
  assert.match(fuente("src", "components", "edu", "portafolio", "portafolio-screen.tsx"), /\{data\.fotosCerradas && \(/);
});

test("(ws2-t3-b) conexión: el servidor manda desdeSemestre en cada requisito", () => {
  assert.match(
    fuente("src", "lib", "edu", "portafolio.ts"),
    /desdeSemestre:\s*!r\.met && r\.semesterFrom !== null && bitacora\.semester < r\.semesterFrom\s*\?\s*r\.semesterFrom\s*:\s*null,/,
  );
});

test("(ws2-t3-b) conexión: la casilla de comentarios vuelve a pedir la página con ?comentarios=1", () => {
  const src = fuente("src", "components", "edu", "portafolio", "portafolio-screen.tsx");
  assert.match(src, /onChange=\{\(e\) => alternarComentarios\(e\.target\.checked\)\}/);
  assert.match(src, /router\.replace\(si \? `\$\{ruta\}\?comentarios=1` : ruta,/);
});

test("(ws2-t3 · 7) «Mi portafolio» de un estudiante sin ficha le habla a él, no a la dirección", () => {
  const src = fuente("src", "app", "instituto", "(panel)", "portafolio", "page.tsx");
  const propio = src.indexOf('eduVisibility(ctx, "cases").kind === "own"');
  const direccion = src.indexOf("Entra a Estudiantes");
  assert.ok(propio > -1 && direccion > -1 && propio < direccion, "el vacío propio va antes que el de dirección");
  assert.match(src, /Tu cuenta todavía no tiene ficha de estudiante/);
  assert.match(src, /Pídele a la dirección que te inscriba/);
});

test("(ws2-t3 · 8) imprimir con Ctrl+P también deja el renglón, una vez por apertura del diálogo", () => {
  const src = fuente("src", "components", "edu", "portafolio", "portafolio-screen.tsx");
  assert.match(src, /window\.addEventListener\("beforeprint", antes\)/);
  assert.match(src, /window\.addEventListener\("afterprint", despues\)/);
  // Una sola llamada a la ruta, dentro de `registrar`, con su candado.
  assert.equal(src.split("/exportar`").length - 1, 1);
  assert.match(src, /if \(enDialogo\.current\) return;\s*enDialogo\.current = true;/);
  // El botón pasa por el mismo `registrar` antes de abrir el diálogo.
  assert.match(src, /registrar\(\);[\s\S]{0,400}window\.print\(\);/);
});

test("(ws2-t3 · 9) un caso solo asignado no es procedimiento «realizado» ni «en curso»", () => {
  const filas = eduPortafolioProcedimientos([
    { procedimiento: "Resina", terminado: true, status: "COMPLETED" },
    { procedimiento: "Resina", terminado: false, status: "IN_TREATMENT" },
    { procedimiento: "Resina", terminado: false, status: "ASSIGNED" },
    { procedimiento: "Endodoncia", terminado: false, status: "ASSIGNED" },
  ]);
  assert.deepEqual(filas, [{ nombre: "Resina", terminados: 1, enCurso: 1 }]);
  const src = fuente("src", "lib", "edu", "portafolio.ts");
  assert.match(src, /casosEnCurso: casos\.filter\(\(c\) => !c\.terminado && c\.status !== "ASSIGNED"\)\.length/);
});

test("(ws2-t3 · 9) un requisito de semestres futuros dice «Desde N.º semestre», no «Faltan N»", () => {
  const src = fuente("src", "lib", "edu", "portafolio.ts");
  assert.match(src, /!r\.met && r\.semesterFrom !== null && bitacora\.semester < r\.semesterFrom/);
  const doc = fuente("src", "components", "edu", "portafolio", "portafolio-documento.tsx");
  assert.match(doc, /r\.desdeSemestre\s*\?\s*`Desde \$\{r\.desdeSemestre\}\.º semestre`\s*:\s*`Faltan \$\{falta\}`/);
});
