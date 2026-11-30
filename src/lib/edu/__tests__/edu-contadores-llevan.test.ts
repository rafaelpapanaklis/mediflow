/**
 * LOS CONTADORES DEL MENÚ LLEVAN A ALGO
 *   «Casos N» del estudiante → N casos marcados «Te pidieron cambios».
 *   «Evaluación N» del docente → la lista «Por calificar» con esos N.
 *
 * Run:  npm run test:edu
 *       (o npx tsx --test src/lib/edu/__tests__/edu-contadores-llevan.test.ts)
 *
 * SIN base de datos, pero con los cargadores DE VERDAD (avisos.ts y
 * por-calificar.ts) contra una base de mentira que SÍ APLICA el `where`:
 * tiene filas de otro docente, de un estudiante que ya rotó, de otro
 * estudiante y de otra escuela.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  eduAvisosAlcanceDeSesion,
  getEduAvisos,
  listEduCasosDevueltos,
  type EduAvisosDb,
} from "../avisos";
import { listEduPorCalificar, type EduPorCalificarDb } from "../por-calificar";
import {
  EDU_HREF_POR_CALIFICAR,
  EDU_POR_CALIFICAR_POR_PAGINA,
  eduNavDestino,
  eduPorCalificarHref,
  eduPorCalificarPagina,
} from "../por-calificar-core";
import {
  eduCasoDevueltoDestino,
  eduCasosDevueltosPrimero,
  eduCasosDevueltosVista,
} from "../casos-devueltos-core";
import { eduAnclaCaso, eduAnclaNota } from "../ancla-core";
import type { EduClinicaContext } from "../visibility";
import type { EduRole } from "../types";

const NOW = new Date("2026-11-29T18:00:00.000Z");
const TZ = "America/Mexico_City";
const DIA = 86_400_000;
const hace = (dias: number, horas = 0) => new Date(NOW.getTime() - dias * DIA - horas * 3_600_000);
const TODO = () => true;

// ── La base de mentira ──────────────────────────────────────────────────

type Fila = Record<string, any>;
const OPS = new Set(["in", "notIn", "gte", "gt", "lte", "lt", "not", "equals"]);
const valor = (v: any): any => (v instanceof Date ? v.getTime() : v);

function cumple(fila: Fila, where: any): boolean {
  if (!where) return true;
  return Object.entries(where as Fila).every(([k, cond]: [string, any]) => {
    if (cond === undefined) return true;
    if (k === "AND") return ([] as any[]).concat(cond).every((c) => cumple(fila, c));
    if (k === "OR") return (cond as any[]).some((c) => cumple(fila, c));
    if (k === "NOT") return !cumple(fila, cond);
    if (!(k in fila)) throw new Error(`el doble no conoce el campo «${k}»`);
    const v = fila[k];
    if (Array.isArray(v)) {
      if ("some" in cond && !v.some((x) => cumple(x, cond.some))) return false;
      if ("none" in cond && v.some((x) => cumple(x, cond.none))) return false;
      return true;
    }
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const claves = Object.keys(cond);
      if (claves.length > 0 && claves.every((c) => OPS.has(c))) {
        return claves.every((op) => {
          const a = valor(v);
          const arg = cond[op];
          if (op === "in") return (arg as any[]).map(valor).includes(a);
          if (op === "notIn") return !(arg as any[]).map(valor).includes(a);
          if (op === "equals") return a === valor(arg);
          if (op === "not") return a !== valor(arg);
          if (a === null || a === undefined) return false;
          if (op === "gte") return a >= valor(arg);
          if (op === "gt") return a > valor(arg);
          if (op === "lte") return a <= valor(arg);
          return a < valor(arg);
        });
      }
      return v !== null && v !== undefined && cumple(v, cond);
    }
    return valor(v) === valor(cond);
  });
}

function ordena(filas: Fila[], orderBy: any): Fila[] {
  const lista: Record<string, "asc" | "desc">[] = ([] as any[]).concat(orderBy ?? []);
  return [...filas].sort((a, b) => {
    for (const o of lista) {
      const [campo, dir] = Object.entries(o)[0];
      const x = valor(a[campo]);
      const y = valor(b[campo]);
      if (x === y) continue;
      return (x < y ? -1 : 1) * (dir === "asc" ? 1 : -1);
    }
    return 0;
  });
}

function base(tablas: Record<string, Fila[]>) {
  const llamadas: string[] = [];
  const modelo = (nombre: string) => ({
    findMany: async (args: { where?: unknown; orderBy?: unknown; take?: number; skip?: number }) => {
      llamadas.push(`${nombre}.findMany`);
      const filas = ordena((tablas[nombre] ?? []).filter((f) => cumple(f, args.where)), args.orderBy);
      const desde = args.skip ?? 0;
      return filas.slice(desde, typeof args.take === "number" ? desde + args.take : undefined);
    },
    count: async (args: { where?: unknown }) => {
      llamadas.push(`${nombre}.count`);
      return (tablas[nombre] ?? []).filter((f) => cumple(f, args.where)).length;
    },
  });
  const db = {
    eduCaseApproval: modelo("eduCaseApproval"),
    eduCase: modelo("eduCase"),
    eduCaseGrade: modelo("eduCaseGrade"),
    eduAppointment: modelo("eduAppointment"),
  } as unknown as EduAvisosDb & EduPorCalificarDb;
  return { db, llamadas };
}

// ── El mundo ────────────────────────────────────────────────────────────

const asignacion = (supervisorUserId: string, institutionId: string, fin: Date | null = null) => ({
  institutionId,
  supervisorUserId,
  startsAt: hace(100),
  endsAt: fin,
});
function estudiante(id: string, userId: string, institutionId: string, supervisors: Fila[]): Fila {
  return {
    id,
    userId,
    institutionId,
    status: "ACTIVE",
    matricula: `M-${id}`,
    supervisors,
    user: { firstName: "Estudiante", lastName: id, email: `${id}@demo.local` },
  };
}
const PERLA = estudiante("s1", "u1", "i1", [asignacion("d1", "i1")]);
const OTRA = estudiante("s2", "u2", "i1", [asignacion("d2", "i1")]);
const ROTO = estudiante("s4", "u4", "i1", [asignacion("d1", "i1", hace(3))]);
const AJENA = estudiante("s3", "u3", "i2", [asignacion("d1", "i2")]);

function caso(id: string, est: Fila, status = "IN_TREATMENT", extra: Fila = {}): Fila {
  return {
    id,
    institutionId: est.institutionId,
    studentId: est.id,
    student: est,
    status,
    patientId: `p-${id}`,
    patient: { id: `p-${id}`, folio: `P-${id}`, firstName: "Paciente", lastName: id },
    procedure: { name: "Raspado" },
    program: { name: "Periodoncia" },
    closedAt: status === "COMPLETED" ? hace(1) : null,
    grades: [],
    ...extra,
  };
}

let n = 0;
function peticion(c: Fila, p: Fila = {}): Fila {
  n += 1;
  return {
    id: `a${n}`,
    institutionId: c.institutionId,
    caseId: c.id,
    case: c,
    stage: "PLAN",
    status: "PENDING",
    targetType: "EduRecord",
    targetId: `nota${n}`,
    isEmergency: false,
    requestedAt: hace(5),
    requestedBy: c.student.user,
    decidedAt: null,
    decidedById: null,
    decidedBy: null,
    decisionNote: null,
    ...p,
  };
}
const devuelta = (c: Fila, p: Fila = {}) =>
  peticion(c, {
    status: "CHANGES_REQUESTED",
    decidedAt: hace(4),
    decidedById: "d1",
    decidedBy: { firstName: "Paulina", lastName: "Herrera" },
    decisionNote: "Falta la periapical",
    ...p,
  });

const UNO = caso("uno", PERLA);
const DOS = caso("dos", PERLA);
const REENVIADO = caso("reenviado", PERLA);
const CERRADO = caso("cerrado", PERLA, "COMPLETED", { grades: [{ id: "g" }] });
const SIN_NADA = caso("sinnada", PERLA);
const DE_OTRA = caso("deotra", OTRA);
const DE_AJENA = caso("deajena", AJENA);

const APROBACIONES = [
  // «uno»: DOS cosas devueltas (un procedimiento y una sesión) = un caso.
  devuelta(UNO, { stage: "PROCEDURE", targetId: "notaP", decidedAt: hace(3) }),
  devuelta(UNO, { stage: "SESSION", targetType: "EduAppointment", targetId: "cita1", decidedAt: hace(2) }),
  // «dos»: plan devuelto hace un mes y nunca reenviado (sin ventana).
  devuelta(DOS, { requestedAt: hace(40), decidedAt: hace(30), targetId: "notaVieja" }),
  // «reenviado»: plan devuelto y otro plan en OTRA nota → resuelto.
  devuelta(REENVIADO, { targetId: "n1" }),
  peticion(REENVIADO, { targetId: "n2", requestedAt: hace(1) }),
  // caso cerrado, sin nada, de otra estudiante y de otra escuela.
  devuelta(CERRADO),
  peticion(SIN_NADA),
  devuelta(DE_OTRA),
  devuelta(DE_AJENA),
];

const mundoCasos = () =>
  base({
    eduCaseApproval: APROBACIONES,
    eduCase: [UNO, DOS, REENVIADO, CERRADO, SIN_NADA, DE_OTRA, DE_AJENA],
    eduCaseGrade: [],
    eduAppointment: [],
  });

function sesion(role: EduRole, eduUserId: string, institutionId = "i1") {
  const ctx: EduClinicaContext = { role, eduUserId, institutionId };
  return { ctx, alcance: eduAvisosAlcanceDeSesion(ctx, { role, permissionsOverride: null } as never) };
}

// ═══════════════════════════════════════════════════════════════════════
// 1 · CASOS: lo marcado es lo que cuenta el menú
// ═══════════════════════════════════════════════════════════════════════

test("🔴 casos marcados = contador «Casos N», con las mismas filas (un caso con dos devoluciones cuenta una vez)", async () => {
  const { ctx, alcance } = sesion("ALUMNO", "u1");
  const menu = await getEduAvisos(mundoCasos().db, ctx, alcance, TZ, NOW);
  const marcados = await listEduCasosDevueltos(mundoCasos().db, ctx, alcance, NOW);

  assert.deepEqual(Array.from(marcados.keys()).sort(), ["dos", "uno"]);
  assert.equal(menu.contadores.casos, marcados.size);
  assert.deepEqual(
    marcados.get("uno")?.map((f) => f.stage),
    ["SESSION", "PROCEDURE"],
    "lo decidido más recientemente, primero",
  );
});

test("🔴 una sola consulta, sean los casos que sean", async () => {
  const { ctx, alcance } = sesion("ALUMNO", "u1");
  const { db, llamadas } = mundoCasos();
  await listEduCasosDevueltos(db, ctx, alcance, NOW);
  assert.deepEqual(llamadas, ["eduCaseApproval.findMany"]);
});

test("🔴 el estudiante solo marca lo suyo; docente, dirección y caja no marcan ni consultan", async () => {
  const otra = sesion("ALUMNO", "u2");
  const deOtra = await listEduCasosDevueltos(mundoCasos().db, otra.ctx, otra.alcance, NOW);
  assert.deepEqual(Array.from(deOtra.keys()), ["deotra"]);

  const ajena = sesion("ALUMNO", "u1", "i2");
  assert.equal((await listEduCasosDevueltos(mundoCasos().db, ajena.ctx, ajena.alcance, NOW)).size, 0);

  for (const [role, id] of [["DOCENTE", "d1"], ["DIRECCION", "dir"], ["CAJA", "caja"]] as const) {
    const s = sesion(role, id);
    const { db, llamadas } = mundoCasos();
    assert.equal((await listEduCasosDevueltos(db, s.ctx, s.alcance, NOW)).size, 0);
    assert.deepEqual(llamadas, [], role);
  }
});

test("🔴 sin institutionId no se consulta", async () => {
  const { db, llamadas } = mundoCasos();
  const { alcance } = sesion("ALUMNO", "u1");
  const ctx = { role: "ALUMNO", eduUserId: "u1", institutionId: undefined } as unknown as EduClinicaContext;
  await assert.rejects(() => listEduCasosDevueltos(db, ctx, alcance, NOW));
  await assert.rejects(() => listEduPorCalificar(db, ctx, 1, TZ, NOW));
  assert.deepEqual(llamadas, []);
});

test("nada devuelto: nada marcado y la lista se queda como venía", async () => {
  const { ctx, alcance } = sesion("ALUMNO", "u1");
  const { db } = base({ eduCaseApproval: [peticion(SIN_NADA)] });
  const marcados = await listEduCasosDevueltos(db, ctx, alcance, NOW);
  assert.equal(marcados.size, 0);
  const rows = [{ id: "a" }, { id: "b" }];
  assert.equal(eduCasosDevueltosPrimero(rows, eduCasosDevueltosVista(marcados, TODO, TZ)), rows);
});

test("los marcados van primero y el resto conserva su orden", () => {
  const rows = ["a", "b", "c", "d"].map((id) => ({ id }));
  assert.deepEqual(
    eduCasosDevueltosPrimero(rows, { d: [], b: [] }).map((r) => r.id),
    ["b", "d", "a", "c"],
  );
});

test("tocar el caso lleva a donde se corrige: la nota, la receta o la ficha del caso", () => {
  const nota = eduCasoDevueltoDestino({ targetType: "EduRecord", targetId: "r9" }, "c1", "p1", TODO);
  assert.equal(nota.href, `/instituto/pacientes/p1/expediente?caso=c1#${eduAnclaNota("r9")}`);
  assert.equal(
    eduCasoDevueltoDestino({ targetType: "EduPrescription", targetId: "x" }, "c1", "p1", TODO).href,
    "/instituto/pacientes/p1/recetas",
  );
  assert.equal(
    eduCasoDevueltoDestino({ targetType: "EduAppointment", targetId: "x" }, "c1", "p1", TODO).href,
    "/instituto/pacientes/p1/casos",
  );
  assert.equal(
    eduCasoDevueltoDestino({ targetType: "EduRecord", targetId: "r9" }, "c1", "p1", () => false).href,
    "/instituto/pacientes/p1/casos",
    "sin permiso de expediente, la ficha del caso",
  );
});

test("la vista dice qué se devolvió, quién, cuándo y el comentario; y no repite el enlace al caso", async () => {
  const { ctx, alcance } = sesion("ALUMNO", "u1");
  const vista = eduCasosDevueltosVista(
    await listEduCasosDevueltos(mundoCasos().db, ctx, alcance, NOW),
    TODO,
    TZ,
  );
  const [sesionDev, procedimiento] = vista.uno;
  assert.equal(sesionDev.titulo, "Te devolvieron la sesión");
  assert.match(sesionDev.quien, /^Paulina Herrera · .*27.*nov/);
  assert.equal(sesionDev.comentario, "Falta la periapical");
  assert.equal(sesionDev.caso, null, "la sesión ya lleva a la ficha del caso");
  assert.equal(procedimiento.destino.label, "Abrir la nota");
  assert.equal(procedimiento.caso?.href, "/instituto/pacientes/p-uno/casos");
});

test("campana: «te pidió cambios» sin reenviar lleva a Casos; lo ya reenviado, a la ficha", async () => {
  const { ctx, alcance } = sesion("ALUMNO", "u1");
  const r = await getEduAvisos(mundoCasos().db, ctx, alcance, TZ, NOW);
  const cambios = r.avisos.filter((a) => a.tipo === "cambios");
  const hrefDe = (cid: string) =>
    cambios.filter((a) => APROBACIONES.find((x) => `decision:${x.id}` === a.id)?.caseId === cid).map((a) => a.href);
  assert.deepEqual(hrefDe("uno"), ["/instituto/casos", "/instituto/casos"]);
  assert.deepEqual(hrefDe("reenviado"), ["/instituto/pacientes/p-reenviado/casos"]);
});

// ═══════════════════════════════════════════════════════════════════════
// 2 · EVALUACIÓN · «Por calificar»
// ═══════════════════════════════════════════════════════════════════════

const terminado = (id: string, est: Fila, dias: number, extra: Fila = {}) =>
  caso(id, est, "COMPLETED", { closedAt: hace(dias), ...extra });

function mundoCalificar(extraDePerla = 0) {
  const casos = [
    terminado("t-hoy", PERLA, 0),
    terminado("t-anio", PERLA, 400),
    terminado("t-mes", PERLA, 30),
    terminado("t-calificado", PERLA, 2, { grades: [{ id: "g" }] }),
    caso("abierto", PERLA),
    caso("abandonado", PERLA, "ABANDONED", { closedAt: hace(2) }),
    terminado("t-otro-docente", OTRA, 2),
    terminado("t-roto", ROTO, 2),
    terminado("t-otra-escuela", AJENA, 2),
    ...Array.from({ length: extraDePerla }, (_, i) =>
      terminado(`x${String(i).padStart(3, "0")}`, PERLA, 100 - i / 10),
    ),
  ];
  return base({ eduCase: casos, eduCaseApproval: [], eduCaseGrade: [], eduAppointment: [] });
}

test("🔴 por calificar: N es el contador del menú; sin ventana de 14 días ni tope de 3; el más viejo primero", async () => {
  const { ctx, alcance } = sesion("DOCENTE", "d1");
  const menu = await getEduAvisos(mundoCalificar().db, ctx, alcance, TZ, NOW);
  const lista = await listEduPorCalificar(mundoCalificar().db, ctx, 1, TZ, NOW);
  assert.equal(lista.total, menu.contadores.evaluacion);
  assert.deepEqual(lista.filas.map((f) => f.caseId), ["t-anio", "t-mes", "t-hoy"]);
  assert.deepEqual(lista.filas[0], {
    caseId: "t-anio",
    studentId: "s1",
    studentName: "Estudiante s1",
    matricula: "M-s1",
    patientId: "p-t-anio",
    patientName: "Paciente t-anio",
    patientFolio: "P-t-anio",
    procedimiento: "Raspado",
    programName: "Periodoncia",
    terminadoLabel: lista.filas[0].terminadoLabel,
  });
  assert.ok(lista.filas[0].terminadoLabel);
});

test("🔴 alcance: el docente solo sus estudiantes vigentes; dirección, su escuela; estudiante y caja, nada", async () => {
  const d2 = sesion("DOCENTE", "d2");
  assert.deepEqual(
    (await listEduPorCalificar(mundoCalificar().db, d2.ctx, 1, TZ, NOW)).filas.map((f) => f.caseId),
    ["t-otro-docente"],
  );
  const dir = sesion("DIRECCION", "dir");
  const todos = await listEduPorCalificar(mundoCalificar().db, dir.ctx, 1, TZ, NOW);
  assert.equal(todos.total, 5, "los tres de Perla, el del otro docente y el de quien rotó; no el de otra escuela");
  assert.equal(todos.filas.some((f) => f.caseId === "t-otra-escuela"), false);

  for (const [role, id] of [["ALUMNO", "u1"], ["CAJA", "caja"]] as const) {
    const s = sesion(role, id);
    const { db, llamadas } = mundoCalificar();
    assert.equal((await listEduPorCalificar(db, s.ctx, 1, TZ, NOW)).total, 0);
    assert.deepEqual(llamadas, [], role);
  }
});

test("dirección no recibe contador de Evaluación (el filtro le funciona sin él)", async () => {
  const { ctx, alcance } = sesion("DIRECCION", "dir");
  assert.equal(alcance.sinCalificar, false);
  const menu = await getEduAvisos(mundoCalificar().db, ctx, alcance, TZ, NOW);
  assert.equal(menu.contadores.evaluacion, undefined);
});

test("más de 50: se pagina sin repetir ni perder, y una página que sobra cae en la última", async () => {
  const { ctx } = sesion("DOCENTE", "d1");
  const total = 3 + 117;
  const vistos = new Set<string>();
  for (const p of [1, 2, 3]) {
    const { db, llamadas } = mundoCalificar(117);
    const pag = await listEduPorCalificar(db, ctx, p, TZ, NOW);
    assert.equal(pag.total, total);
    assert.equal(pag.paginas, 3);
    assert.equal(pag.filas.length, p < 3 ? EDU_POR_CALIFICAR_POR_PAGINA : 20);
    assert.deepEqual(llamadas, ["eduCase.count", "eduCase.findMany"]);
    for (const f of pag.filas) vistos.add(f.caseId);
  }
  assert.equal(vistos.size, total);
  const sobra = await listEduPorCalificar(mundoCalificar(117).db, ctx, 9, TZ, NOW);
  assert.equal(sobra.pagina, 3);
  assert.equal(sobra.filas.length, 20);
});

test("sin nada por calificar: total 0 y una sola consulta", async () => {
  const { ctx } = sesion("DOCENTE", "d1");
  const { db, llamadas } = base({ eduCase: [caso("abierto", PERLA)] });
  assert.equal((await listEduPorCalificar(db, ctx, 1, TZ, NOW)).total, 0);
  assert.deepEqual(llamadas, ["eduCase.count"]);
});

// ═══════════════════════════════════════════════════════════════════════
// 3 · LOS ENLACES
// ═══════════════════════════════════════════════════════════════════════

test("el filtro vive en la URL y la página se lee con cuidado", () => {
  assert.equal(EDU_HREF_POR_CALIFICAR, "/instituto/evaluacion?filtro=por-calificar");
  assert.equal(eduPorCalificarHref(1), EDU_HREF_POR_CALIFICAR);
  assert.equal(eduPorCalificarHref(3), `${EDU_HREF_POR_CALIFICAR}&pagina=3`);
  for (const mala of [null, "", "0", "-2", "1.5", "abc", "9999999"]) {
    assert.equal(eduPorCalificarPagina(mala), 1, String(mala));
  }
  assert.equal(eduPorCalificarPagina("4"), 4);
});

test("el menú: «Evaluación N» entra con el filtro; sin contador, y las demás opciones, como siempre", () => {
  const ev = { key: "evaluacion", href: "/instituto/evaluacion" };
  assert.equal(eduNavDestino({ ...ev, count: 7 }), EDU_HREF_POR_CALIFICAR);
  assert.equal(eduNavDestino(ev), "/instituto/evaluacion");
  assert.equal(eduNavDestino({ ...ev, count: 0 }), "/instituto/evaluacion");
  assert.equal(eduNavDestino({ key: "casos", href: "/instituto/casos", count: 1 }), "/instituto/casos");
});

const fuente = (...p: string[]) => readFileSync(join(__dirname, "..", "..", "..", ...p), "utf8");

test("el armazón, el Inicio del docente y las anclas usan las mismas piezas", () => {
  assert.match(fuente("components", "edu", "edu-shell.tsx"), /href=\{eduNavDestino\(item\)\}/);
  assert.match(
    fuente("components", "edu", "inicio", "docente.tsx"),
    /verTodo=\{\{ href: EDU_HREF_POR_CALIFICAR \}\}/,
  );
  assert.match(
    fuente("components", "edu", "expediente", "expediente-screen.tsx"),
    /id=\{eduAnclaNota\(n\.id\)\}/,
  );
  assert.match(
    fuente("components", "edu", "evaluacion", "bitacora-screen.tsx"),
    /id=\{eduAnclaCaso\(c\.id\)\}/,
  );
  assert.equal(eduAnclaCaso("c9"), "caso-c9");
});

test("🔴 Evaluación sin filtro no gana consultas: la lista solo se pide dentro del filtro", () => {
  const pagina = fuente("app", "instituto", "(panel)", "evaluacion", "page.tsx");
  const rama = pagina.indexOf("=== EDU_EVALUACION_FILTRO_POR_CALIFICAR)");
  const llamada = pagina.indexOf("await listEduPorCalificar(");
  const siempre = pagina.indexOf("const [page, programs, cohorts]");
  assert.ok(rama > 0 && rama < llamada && llamada < siempre);
  assert.equal(pagina.split("listEduPorCalificar(").length, 2, "una sola llamada");
  assert.match(pagina, /const conFiltro = scope\.kind !== "own";/);
});
