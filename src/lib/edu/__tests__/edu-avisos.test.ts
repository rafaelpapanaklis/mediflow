/**
 * AVISOS DEL PANEL (campana + contadores del menú).
 *
 * Dos mitades:
 *   1. El armado PURO (avisos-core.ts): qué le toca a quién, los textos, lo
 *      devuelto sin reenviar, el orden y el «nuevo».
 *   2. Los ALCANCES de verdad (avisos.ts) contra una base de mentira que
 *      EVALÚA los `where` (relaciones, some/none, in/notIn, fechas): un
 *      estudiante no recibe lo de otro, un docente no recibe firmas de quien
 *      no supervisa, otra escuela no se cuela y caja no recibe nada. Y cuántas
 *      consultas hace la ruta por rol.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EDU_AVISOS_MAX,
  eduAvisoCitasManana,
  eduAvisoHace,
  eduAvisosAlcance,
  eduAvisosCalificaciones,
  eduAvisosCifra,
  eduAvisosDecisiones,
  eduAvisosDevueltosPendientes,
  eduAvisosEtiqueta,
  eduAvisosFirmasPedidas,
  eduAvisosHayAlgo,
  eduAvisosLeeRespuesta,
  eduAvisosNuevos,
  eduAvisosOrdena,
  eduAvisosSinCalificar,
  eduAvisosVacio,
  type EduAviso,
  type EduAvisoFilaDecision,
} from "@/lib/edu/avisos-core";
import { eduAvisosAlcanceDeSesion, getEduAvisos, type EduAvisosDb } from "@/lib/edu/avisos";
import { eduVisibility, type EduClinicaContext } from "@/lib/edu/visibility";
import type { EduRole } from "@/lib/edu/types";

const NOW = new Date("2026-11-28T18:00:00.000Z"); // 12:00 en CDMX
const TZ = "America/Mexico_City";
const DESDE = new Date(NOW.getTime() - 14 * 86_400_000);
const hace = (dias: number, horas = 0) => new Date(NOW.getTime() - dias * 86_400_000 - horas * 3_600_000);

const TODO = () => true;
const solo = (...k: string[]) => (p: string) => k.includes(p);

// ═══════════════════════════════════════════════════════════════════════
// 1 · QUÉ LE TOCA A QUIÉN
// ═══════════════════════════════════════════════════════════════════════

test("docente (alcance supervised): firmas en lista + sin calificar, con campana", () => {
  const a = eduAvisosAlcance({ kind: "supervised", supervisorUserId: "d1" }, { kind: "supervised", supervisorUserId: "d1" }, TODO);
  assert.equal(a.campana, true);
  assert.equal(a.firmasPendientes, true);
  assert.equal(a.firmasEnLista, true);
  assert.equal(a.sinCalificar, true);
  assert.equal(a.decisiones, false);
  assert.equal(a.citasManana, false);
});

test("docente sin evaluacion.grade: no se le cuentan casos por calificar (no podría resolverlos)", () => {
  const a = eduAvisosAlcance(
    { kind: "supervised", supervisorUserId: "d1" },
    { kind: "supervised", supervisorUserId: "d1" },
    solo("autorizaciones.view", "autorizaciones.decide", "evaluacion.view"),
  );
  assert.equal(a.sinCalificar, false);
  assert.equal(a.firmasPendientes, true);
});

test("estudiante (alcance own): decisiones, calificaciones y cita de mañana; el contador va en Casos", () => {
  const a = eduAvisosAlcance({ kind: "own", studentUserId: "u1" }, { kind: "own", studentUserId: "u1" }, TODO);
  assert.equal(a.campana, true);
  assert.equal(a.decisiones, true);
  assert.equal(a.calificaciones, true);
  assert.equal(a.citasManana, true);
  assert.equal(a.devueltosEn, "casos");
  assert.equal(a.firmasPendientes, false);
  assert.equal(a.sinCalificar, false);
});

test("estudiante sin casos.view: el contador cae en Pacientes", () => {
  const a = eduAvisosAlcance(
    { kind: "own", studentUserId: "u1" },
    { kind: "own", studentUserId: "u1" },
    solo("autorizaciones.view", "pacientes.view"),
  );
  assert.equal(a.devueltosEn, "pacientes");
});

test("dirección (alcance all): solo el número de su bandeja, sin campana", () => {
  const a = eduAvisosAlcance({ kind: "all" }, { kind: "all" }, TODO);
  assert.equal(a.campana, false);
  assert.equal(a.firmasPendientes, true);
  assert.equal(a.firmasEnLista, false);
  assert.equal(a.sinCalificar, false);
  assert.equal(a.decisiones, false);
});

test("🔴 caja no recibe NADA clínico, aunque un override le encienda casos y autorizaciones", () => {
  const ctx: EduClinicaContext = { role: "CAJA", eduUserId: "c1", institutionId: "i1" };
  const a = eduAvisosAlcanceDeSesion(ctx, {
    role: "CAJA",
    permissionsOverride: { add: ["casos.view", "autorizaciones.view", "autorizaciones.decide", "evaluacion.view"] },
  } as never);
  assert.equal(eduAvisosHayAlgo(a), false);
  assert.equal(a.campana, false);
});

test("un rol desconocido cae en nada", () => {
  const ctx = { role: "RECTOR" as EduRole, eduUserId: "x", institutionId: "i1" };
  const a = eduAvisosAlcance(eduVisibility(ctx, "cases"), eduVisibility(ctx, "appointments"), TODO);
  assert.equal(eduAvisosHayAlgo(a), false);
});

test("el estado vacío le habla a cada quien de lo suyo", () => {
  const doc = eduAvisosAlcance({ kind: "supervised", supervisorUserId: "d" }, { kind: "supervised", supervisorUserId: "d" }, TODO);
  const est = eduAvisosAlcance({ kind: "own", studentUserId: "u" }, { kind: "own", studentUserId: "u" }, TODO);
  assert.match(eduAvisosVacio(doc), /firmas que te piden tus estudiantes/);
  assert.match(eduAvisosVacio(est), /tu docente firma/);
});

// ═══════════════════════════════════════════════════════════════════════
// 2 · LOS TEXTOS Y LAS REGLAS DEL ARMADO
// ═══════════════════════════════════════════════════════════════════════

const PERLA = { firstName: "Perla", lastName: "Sánchez" };
const PAULINA = { firstName: "Paulina", lastName: "Herrera" };
const JUAN = { firstName: "Juan", lastName: "Pérez" };

test("docente: «Perla Sánchez pide tu firma para el plan de tratamiento», a la bandeja", () => {
  const avisos = eduAvisosFirmasPedidas(
    [
      { id: "a1", stage: "PLAN", isEmergency: false, requestedAt: hace(1), requestedBy: PERLA, case: { patient: JUAN } },
      { id: "a2", stage: "SESSION", isEmergency: true, requestedAt: hace(0, 2), requestedBy: PERLA, case: { patient: JUAN } },
      { id: "a3", stage: "PLAN", isEmergency: false, requestedAt: hace(20), requestedBy: PERLA, case: { patient: JUAN } },
    ],
    DESDE,
  );
  assert.equal(avisos.length, 2, "la de hace 20 días no sale en la campana (sí cuenta en el menú)");
  assert.equal(avisos[0].titulo, "Perla Sánchez pide tu firma para el plan de tratamiento");
  assert.equal(avisos[0].detalle, "Paciente: Juan Pérez");
  assert.equal(avisos[0].href, "/instituto/autorizaciones");
  assert.equal(avisos[1].urgente, true);
});

test("docente: caso terminado sin calificar → la lista «Por calificar» de Evaluación", () => {
  const [a] = eduAvisosSinCalificar(
    [{ id: "c1", closedAt: hace(2), studentId: "st 1", patient: JUAN, student: { user: PERLA } }],
    DESDE,
  );
  assert.equal(a.titulo, "Caso terminado sin calificar");
  assert.equal(a.detalle, "Juan Pérez · Perla Sánchez");
  assert.equal(a.href, "/instituto/evaluacion?filtro=por-calificar");
});

function decision(p: Partial<EduAvisoFilaDecision> & { id: string }): EduAvisoFilaDecision {
  return {
    stage: "PLAN",
    status: "APPROVED",
    targetType: "EduRecord",
    targetId: "r1",
    requestedAt: hace(3),
    decidedAt: hace(2),
    decidedById: "doc",
    decisionNote: null,
    decidedBy: PAULINA,
    case: { id: "c1", status: "IN_TREATMENT", patientId: "p1", patient: JUAN },
    ...p,
  };
}

test("estudiante: firmó / pidió cambios / rechazó, con el motivo y el enlace a la ficha del caso", () => {
  const avisos = eduAvisosDecisiones(
    [
      decision({ id: "1", status: "APPROVED" }),
      decision({ id: "2", status: "CHANGES_REQUESTED", decisionNote: "  Falta  la radiografía   periapical " }),
      decision({ id: "3", status: "REJECTED", decisionNote: "No procede" }),
      decision({ id: "4", status: "APPROVED", stage: "PRESCRIPTION", targetType: "EduPrescription" }),
    ],
    "yo",
    DESDE,
  );
  assert.deepEqual(
    avisos.map((a) => a.titulo),
    [
      "Paulina Herrera firmó el plan de tratamiento",
      "Paulina Herrera te pidió cambios en el plan de tratamiento",
      "Paulina Herrera rechazó el plan de tratamiento",
      "Paulina Herrera firmó una receta",
    ],
  );
  assert.equal(avisos[1].detalle, "Paciente: Juan Pérez · Falta la radiografía periapical");
  assert.equal(avisos[0].href, "/instituto/pacientes/p1/casos");
  assert.equal(avisos[3].href, "/instituto/pacientes/p1/recetas");
  assert.deepEqual(avisos.map((a) => a.tipo), ["firmado", "cambios", "rechazado", "firmado"]);
});

test("🔴 el reenvío del propio estudiante NO es «te pidió cambios» (decidedById nulo)", () => {
  const avisos = eduAvisosDecisiones(
    [decision({ id: "x", status: "CHANGES_REQUESTED", decidedById: null, decidedBy: null, decisionNote: "Sustituida por un reenvío. No la decidió nadie." })],
    "yo",
    DESDE,
  );
  assert.equal(avisos.length, 0);
});

test("vencidas (EXPIRED), fuera de ventana o decididas por uno mismo no avisan", () => {
  const avisos = eduAvisosDecisiones(
    [
      decision({ id: "1", status: "EXPIRED" }),
      decision({ id: "2", decidedAt: hace(15) }),
      decision({ id: "3", decidedById: "yo" }),
      decision({ id: "4", status: "PENDING", decidedAt: null, decidedById: null }),
    ],
    "yo",
    DESDE,
  );
  assert.equal(avisos.length, 0);
});

test("devueltos pendientes: cuenta lo devuelto y SIN reenviar, en casos abiertos", () => {
  // Por destino (procedimiento). Plan y alta se resuelven por caso: ver ws2-t3 · 5.
  const filas = [
    // devuelta y sin reenviar → cuenta
    decision({ stage: "PROCEDURE", id: "a", status: "CHANGES_REQUESTED", targetId: "n1", requestedAt: hace(5), decidedAt: hace(4) }),
    // devuelta y YA reenviada (hay una petición posterior sobre n2) → no
    decision({ stage: "PROCEDURE", id: "b", status: "CHANGES_REQUESTED", targetId: "n2", requestedAt: hace(5), decidedAt: hace(4) }),
    decision({ stage: "PROCEDURE", id: "b2", status: "PENDING", targetId: "n2", requestedAt: hace(3), decidedAt: null, decidedById: null }),
    // sustituida por reenvío (nadie la decidió) → no
    decision({ stage: "PROCEDURE", id: "c", status: "CHANGES_REQUESTED", targetId: "n3", decidedById: null }),
    // caso cerrado → no
    decision({ stage: "PROCEDURE", id: "d", status: "CHANGES_REQUESTED", targetId: "n4", case: { id: "c9", status: "COMPLETED", patientId: "p", patient: JUAN } }),
    // devuelta hace 30 días y nunca reenviada → SÍ cuenta (el menú no tiene ventana)
    decision({ stage: "PROCEDURE", id: "e", status: "CHANGES_REQUESTED", targetId: "n5", requestedAt: hace(31), decidedAt: hace(30) }),
  ];
  assert.deepEqual(
    eduAvisosDevueltosPendientes(filas, "yo").map((f) => f.id),
    ["a", "e"],
  );
});

test("estudiante: te calificó / corrigió, con la escala al lado", () => {
  const avisos = eduAvisosCalificaciones(
    [
      { id: "g1", gradedAt: hace(1), finalScoreX100: 875, scaleMax: 10, correctsId: null, studentId: "s1", gradedById: "doc", gradedBy: PAULINA, case: { patient: JUAN } },
      { id: "g2", gradedAt: hace(0, 1), finalScoreX100: 900, scaleMax: 10, correctsId: "g1", studentId: "s1", gradedById: "doc", gradedBy: PAULINA, case: { patient: JUAN } },
      { id: "g3", gradedAt: hace(20), finalScoreX100: 900, scaleMax: 10, correctsId: null, studentId: "s1", gradedById: "doc", gradedBy: PAULINA, case: { patient: JUAN } },
    ],
    "yo",
    DESDE,
  );
  assert.equal(avisos.length, 2);
  assert.equal(avisos[0].titulo, "Paulina Herrera te calificó tu caso de Juan Pérez");
  assert.equal(avisos[0].detalle, "Calificación: 8.75 / 10");
  assert.equal(avisos[1].titulo, "Paulina Herrera corrigió la calificación de tu caso de Juan Pérez");
  assert.equal(avisos[0].href, "/instituto/evaluacion/s1");
});

test("mañana: un aviso por día (no uno por cita), con la primera hora", () => {
  const hora = (d: Date) => `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  const hoyInicio = new Date("2026-11-28T06:00:00.000Z");
  assert.equal(eduAvisoCitasManana([], "2026-11-29", hoyInicio, hora), null);
  const uno = eduAvisoCitasManana(
    [{ id: "x", startsAt: new Date("2026-11-29T15:00:00Z"), createdAt: hace(10), patient: JUAN, chair: { name: "Sillón 4" } }],
    "2026-11-29",
    hoyInicio,
    hora,
  );
  assert.equal(uno?.titulo, "Mañana tienes paciente a las 15:00");
  assert.equal(uno?.detalle, "Juan Pérez · Sillón 4");
  assert.equal(uno?.at, hoyInicio.toISOString(), "pasa HOY: se marca nuevo una vez al día");
  assert.equal(uno?.href, "/instituto/mi-dia?vista=semana&dia=2026-11-29");

  const varias = eduAvisoCitasManana(
    [
      { id: "b", startsAt: new Date("2026-11-29T17:00:00Z"), createdAt: hace(0, 1), patient: PERLA, chair: null },
      { id: "a", startsAt: new Date("2026-11-29T14:30:00Z"), createdAt: hace(3), patient: JUAN, chair: { name: "S2" } },
    ],
    "2026-11-29",
    hoyInicio,
    hora,
  );
  assert.equal(varias?.titulo, "Mañana tienes 2 citas; la primera a las 14:30");
  assert.equal(varias?.at, hace(0, 1).toISOString(), "agendada hoy después de medianoche: cuenta desde que se agendó");
});

function aviso(id: string, at: Date): EduAviso {
  return { id, tipo: "firmado", at: at.toISOString(), titulo: id, detalle: null, href: "/instituto/casos", urgente: false };
}

test("orden: del más nuevo al más viejo, con tope", () => {
  const lista = Array.from({ length: 40 }, (_, i) => aviso(`a${i}`, hace(0, i)));
  const out = eduAvisosOrdena([...lista].reverse());
  assert.equal(out.length, EDU_AVISOS_MAX);
  assert.equal(out[0].id, "a0");
  assert.equal(out[1].id, "a1");
});

test("«nuevo»: lo posterior a la última vez que se abrió la campana; sin nada guardado, todo", () => {
  const lista = [aviso("viejo", hace(2)), aviso("nuevo", hace(0, 1))];
  assert.deepEqual([...eduAvisosNuevos(lista, null)].sort(), ["nuevo", "viejo"]);
  assert.deepEqual([...eduAvisosNuevos(lista, hace(1).toISOString())], ["nuevo"]);
  assert.deepEqual([...eduAvisosNuevos(lista, NOW.toISOString())], []);
  assert.deepEqual([...eduAvisosNuevos(lista, "basura")].sort(), ["nuevo", "viejo"]);
});

test("accesible: la campana dice el número; la cifra se corta en 99+", () => {
  assert.equal(eduAvisosEtiqueta(0), "Avisos, no hay nuevos");
  assert.equal(eduAvisosEtiqueta(1), "Avisos, 1 nuevo");
  assert.equal(eduAvisosEtiqueta(4), "Avisos, 4 nuevos");
  assert.equal(eduAvisosCifra(250), "99+");
  assert.equal(eduAvisoHace(hace(0, 3).toISOString(), NOW), "hace 3 h");
  assert.equal(eduAvisoHace(hace(1, 1).toISOString(), NOW), "ayer");
  assert.equal(eduAvisoHace(NOW.toISOString(), NOW), "ahora");
});

test("el navegador no se fía: un enlace fuera del panel se descarta, un contador raro también", () => {
  const r = eduAvisosLeeRespuesta({
    ahora: NOW.toISOString(),
    contadores: { autorizaciones: 3, casos: -1, raro: "x" },
    avisos: [
      { ...aviso("ok", NOW) },
      { ...aviso("fuera", NOW), href: "https://otro.sitio/robo" },
      { ...aviso("raiz", NOW), href: "/dashboard" },
    ],
  });
  assert.ok(r);
  assert.deepEqual(r.contadores, { autorizaciones: 3 });
  assert.deepEqual(r.avisos.map((a) => a.id), ["ok"]);
  assert.equal(eduAvisosLeeRespuesta(null), null);
  assert.equal(eduAvisosLeeRespuesta({ avisos: "no" }), null);
});

// ═══════════════════════════════════════════════════════════════════════
// 3 · LOS ALCANCES CONTRA UNA BASE DE MENTIRA QUE EVALÚA LOS `where`
// ═══════════════════════════════════════════════════════════════════════

type Fila = Record<string, unknown>;
const OPS = new Set(["in", "notIn", "gte", "gt", "lte", "lt", "not", "equals"]);

function valor(v: unknown): unknown {
  return v instanceof Date ? v.getTime() : v;
}

function cumpleCond(v: unknown, cond: Fila): boolean {
  for (const [op, arg] of Object.entries(cond)) {
    const a = valor(v);
    const b = valor(arg);
    switch (op) {
      case "in":
        if (!(arg as unknown[]).map(valor).includes(a)) return false;
        break;
      case "notIn":
        if ((arg as unknown[]).map(valor).includes(a)) return false;
        break;
      case "gte":
        if (a === null || a === undefined || (a as number) < (b as number)) return false;
        break;
      case "gt":
        if (a === null || a === undefined || (a as number) <= (b as number)) return false;
        break;
      case "lte":
        if (a === null || a === undefined || (a as number) > (b as number)) return false;
        break;
      case "lt":
        if (a === null || a === undefined || (a as number) >= (b as number)) return false;
        break;
      case "equals":
        if (a !== b) return false;
        break;
      case "not":
        if (arg && typeof arg === "object" && !(arg instanceof Date)) {
          if (cumpleCond(v, arg as Fila)) return false;
        } else if (a === b) return false;
        break;
      default:
        throw new Error(`operador sin doble: ${op}`);
    }
  }
  return true;
}

function cumple(fila: Fila, where: unknown): boolean {
  if (where === undefined) return true;
  if (where === null || typeof where !== "object") throw new Error("where raro");
  for (const [k, cond] of Object.entries(where as Fila)) {
    if (k === "AND") {
      if (!(cond as unknown[]).every((w) => cumple(fila, w))) return false;
      continue;
    }
    if (k === "OR") {
      if (!(cond as unknown[]).some((w) => cumple(fila, w))) return false;
      continue;
    }
    if (k === "NOT") {
      if (cumple(fila, cond)) return false;
      continue;
    }
    if (!(k in fila)) throw new Error(`la fila de mentira no tiene «${k}»: el doble no puede juzgar este where`);
    const v = fila[k];
    if (Array.isArray(v)) {
      const c = cond as Fila;
      if ("some" in c && !v.some((x) => cumple(x as Fila, c.some))) return false;
      if ("none" in c && v.some((x) => cumple(x as Fila, c.none))) return false;
      if ("every" in c && !v.every((x) => cumple(x as Fila, c.every))) return false;
      continue;
    }
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const claves = Object.keys(cond as Fila);
      if (claves.length > 0 && claves.every((c) => OPS.has(c))) {
        if (!cumpleCond(v, cond as Fila)) return false;
        continue;
      }
      // Relación a uno.
      if (v === null || v === undefined) return false;
      if (!cumple(v as Fila, cond)) return false;
      continue;
    }
    if (valor(v) !== valor(cond)) return false;
  }
  return true;
}

function ordena(filas: Fila[], orderBy: unknown): Fila[] {
  const lista = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
  const [primero] = lista as Record<string, "asc" | "desc">[];
  if (!primero) return filas;
  const [campo, dir] = Object.entries(primero)[0];
  return [...filas].sort((a, b) => {
    const x = valor(a[campo]) as number;
    const y = valor(b[campo]) as number;
    return dir === "asc" ? x - y : y - x;
  });
}

function baseDeMentira(tablas: Record<string, Fila[]>) {
  const llamadas: string[] = [];
  const modelo = (nombre: string) => ({
    findMany: async (args: { where?: unknown; orderBy?: unknown; take?: number }) => {
      llamadas.push(`${nombre}.findMany`);
      const filas = ordena((tablas[nombre] ?? []).filter((f) => cumple(f, args.where)), args.orderBy);
      return typeof args.take === "number" ? filas.slice(0, args.take) : filas;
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
  } as unknown as EduAvisosDb;
  return { db, llamadas };
}

// ── El mundo: dos escuelas, dos docentes, tres estudiantes ───────────────
function asignacion(supervisorUserId: string, institutionId: string, fin: Date | null = null) {
  return { institutionId, supervisorUserId, startsAt: hace(100), endsAt: fin };
}
function estudiante(id: string, userId: string, institutionId: string, supervisors: Fila[], user: Fila) {
  return { id, userId, institutionId, status: "ACTIVE", supervisors, user };
}

const S1 = estudiante("s1", "u1", "i1", [asignacion("d1", "i1")], PERLA); // de Paulina (d1)
const S2 = estudiante("s2", "u2", "i1", [asignacion("d2", "i1")], { firstName: "Otro", lastName: "Estudiante" }); // de d2
const S4 = estudiante("s4", "u4", "i1", [asignacion("d1", "i1", hace(3))], { firstName: "Rotó", lastName: "Ya" }); // d1 lo supervisó hasta hace 3 días
const S3 = estudiante("s3", "u3", "i2", [asignacion("d1", "i2")], { firstName: "De", lastName: "OtraEscuela" }); // otra escuela, mismo id de docente

function caso(id: string, est: Fila, status = "IN_TREATMENT", extra: Fila = {}) {
  return {
    id,
    institutionId: est.institutionId,
    studentId: est.id,
    student: est,
    status,
    patientId: `p-${id}`,
    patient: { firstName: "Paciente", lastName: id },
    closedAt: status === "COMPLETED" ? hace(1) : null,
    grades: [],
    ...extra,
  };
}
const C1 = caso("c1", S1);
const C2 = caso("c2", S2);
const C3 = caso("c3", S3);
const C4 = caso("c4", S4);
const C1T = caso("c1t", S1, "COMPLETED"); // terminado sin calificar, de s1
const C2T = caso("c2t", S2, "COMPLETED"); // terminado sin calificar, de s2
const C1G = caso("c1g", S1, "COMPLETED", { grades: [{ id: "g" }] }); // terminado y calificado

function aprobacion(id: string, c: Fila, p: Fila = {}) {
  return {
    id,
    institutionId: c.institutionId,
    caseId: c.id,
    case: c,
    stage: "PLAN",
    status: "PENDING",
    targetType: "EduRecord",
    targetId: `t-${id}`,
    isEmergency: false,
    requestedAt: hace(1),
    requestedBy: (c.student as Fila).user,
    decidedAt: null,
    decidedById: null,
    decidedBy: null,
    decisionNote: null,
    ...p,
  };
}

const APROBACIONES = [
  aprobacion("a1", C1),
  aprobacion("a2", C2),
  aprobacion("a3", C3),
  aprobacion("a4", C4),
  aprobacion("a1cerrado", C1T),
  aprobacion("a1ok", C1, { status: "APPROVED", decidedAt: hace(0, 5), decidedById: "d1", decidedBy: PAULINA }),
  aprobacion("a1cr", C1, { status: "CHANGES_REQUESTED", decidedAt: hace(0, 4), decidedById: "d1", decidedBy: PAULINA, decisionNote: "Corrige" }),
  aprobacion("a2ok", C2, { status: "APPROVED", decidedAt: hace(0, 3), decidedById: "d2", decidedBy: PAULINA }),
  aprobacion("a2cr", C2, { status: "CHANGES_REQUESTED", decidedAt: hace(0, 3), decidedById: "d2", decidedBy: PAULINA }),
];

function calif(id: string, c: Fila) {
  return {
    id,
    institutionId: c.institutionId,
    caseId: c.id,
    case: c,
    studentId: c.studentId,
    gradedAt: hace(1),
    finalScoreX100: 900,
    scaleMax: 10,
    correctsId: null,
    gradedById: "d1",
    gradedBy: PAULINA,
  };
}

function cita(id: string, est: Fila, startsAt: Date, status = "SCHEDULED") {
  return {
    id,
    institutionId: est.institutionId,
    studentId: est.id,
    student: est,
    startsAt,
    createdAt: hace(2),
    status,
    patient: { firstName: "Paciente", lastName: id },
    chair: { name: "Sillón 1" },
  };
}
const MANANA_10 = new Date("2026-11-29T16:00:00.000Z"); // 10:00 CDMX del 29
const PASADO_10 = new Date("2026-11-30T16:00:00.000Z");

const MUNDO = () =>
  baseDeMentira({
    eduCaseApproval: APROBACIONES,
    eduCase: [C1, C2, C3, C4, C1T, C2T, C1G],
    eduCaseGrade: [calif("g1", C1T), calif("g2", C2T), calif("g3", C3)],
    eduAppointment: [
      cita("m1", S1, MANANA_10),
      cita("m1x", S1, MANANA_10, "CANCELLED"),
      cita("m2", S2, MANANA_10),
      cita("m3", S3, MANANA_10),
      cita("pasado", S1, PASADO_10),
    ],
  });

async function avisosDe(role: EduRole, eduUserId: string, institutionId = "i1") {
  const ctx: EduClinicaContext = { role, eduUserId, institutionId };
  const alcance = eduAvisosAlcanceDeSesion(ctx, { role, permissionsOverride: null } as never);
  const { db, llamadas } = MUNDO();
  const r = await getEduAvisos(db, ctx, alcance, TZ, NOW);
  return { r, llamadas, alcance };
}

test("🔴 docente: solo firmas de los estudiantes que supervisa HOY, de su escuela y en casos abiertos", async () => {
  const { r } = await avisosDe("DOCENTE", "d1");
  const firmas = r.avisos.filter((a) => a.tipo === "firma-pedida").map((a) => a.id);
  assert.deepEqual(firmas, ["firma:a1"], "ni la de s2 (otro docente), ni s4 (rotó), ni s3 (otra escuela), ni la de un caso cerrado");
  assert.equal(r.contadores.autorizaciones, 1);
});

test("🔴 docente: casos sin calificar solo de los suyos (y no los ya calificados)", async () => {
  const { r } = await avisosDe("DOCENTE", "d1");
  assert.equal(r.contadores.evaluacion, 1);
  assert.deepEqual(
    r.avisos.filter((a) => a.tipo === "sin-calificar").map((a) => a.id),
    ["calificar:c1t"],
  );
  assert.equal(r.avisos.some((a) => a.tipo === "calificado" || a.tipo === "cita-manana"), false);
});

test("el otro docente ve lo suyo y no lo de Paulina", async () => {
  const { r } = await avisosDe("DOCENTE", "d2");
  assert.deepEqual(r.avisos.filter((a) => a.tipo === "firma-pedida").map((a) => a.id), ["firma:a2"]);
  assert.deepEqual(r.avisos.filter((a) => a.tipo === "sin-calificar").map((a) => a.id), ["calificar:c2t"]);
});

test("🔴 estudiante: solo lo suyo — ni decisiones, ni calificaciones, ni citas de otro", async () => {
  const { r } = await avisosDe("ALUMNO", "u1");
  const ids = r.avisos.map((a) => a.id).sort();
  assert.deepEqual(ids, ["calificacion:g1", "decision:a1cr", "decision:a1ok", "manana:2026-11-29"].sort());
  assert.equal(r.contadores.casos, 1, "lo devuelto con cambios y sin reenviar");
  assert.equal(r.contadores.autorizaciones, undefined);
  const manana = r.avisos.find((a) => a.tipo === "cita-manana");
  assert.equal(manana?.titulo, "Mañana tienes paciente a las 10:00", "la cancelada no cuenta; la hora es la del instituto");
});

test("el otro estudiante no recibe lo de Perla", async () => {
  const { r } = await avisosDe("ALUMNO", "u2");
  assert.equal(r.avisos.some((a) => a.id.includes("a1") || a.id === "calificacion:g1"), false);
  assert.deepEqual(
    r.avisos.filter((a) => a.tipo !== "cita-manana").map((a) => a.id).sort(),
    ["calificacion:g2", "decision:a2cr", "decision:a2ok"],
  );
});

test("🔴 otra escuela con los mismos ids no se cuela", async () => {
  const { r } = await avisosDe("DOCENTE", "d1", "i2");
  assert.deepEqual(r.avisos.filter((a) => a.tipo === "firma-pedida").map((a) => a.id), ["firma:a3"]);
});

test("dirección: el número de su bandeja (toda la escuela, sin casos cerrados) y ninguna lista", async () => {
  const { r, llamadas } = await avisosDe("DIRECCION", "dir");
  assert.deepEqual(r.contadores, { autorizaciones: 3 }, "a1, a2 y a4 de i1 en casos abiertos; ni a3 (otra escuela) ni a1cerrado");
  assert.deepEqual(r.avisos, []);
  assert.deepEqual(llamadas, ["eduCaseApproval.count"]);
});

test("caja: cero consultas y nada que recibir", async () => {
  const { r, llamadas, alcance } = await avisosDe("CAJA", "caja");
  assert.equal(eduAvisosHayAlgo(alcance), false);
  assert.deepEqual(r, { contadores: {}, avisos: [], ahora: NOW.toISOString() });
  assert.deepEqual(llamadas, []);
});

test("cuántas llamadas hace la ruta: docente 4 (dos count + dos listas), estudiante 3", async () => {
  const d = await avisosDe("DOCENTE", "d1");
  assert.deepEqual(d.llamadas.sort(), [
    "eduCase.count",
    "eduCase.findMany",
    "eduCaseApproval.count",
    "eduCaseApproval.findMany",
  ]);
  const e = await avisosDe("ALUMNO", "u1");
  assert.deepEqual(e.llamadas.sort(), ["eduAppointment.findMany", "eduCaseApproval.findMany", "eduCaseGrade.findMany"]);
});

test("🔴 sin institutionId no se consulta (un undefined borraría el filtro de tenant)", async () => {
  const { db, llamadas } = MUNDO();
  const ctx = { role: "DOCENTE", eduUserId: "d1", institutionId: undefined } as unknown as EduClinicaContext;
  const alcance = eduAvisosAlcance({ kind: "supervised", supervisorUserId: "d1" }, { kind: "supervised", supervisorUserId: "d1" }, TODO);
  await assert.rejects(() => getEduAvisos(db, ctx, alcance, TZ, NOW));
  assert.deepEqual(llamadas, []);
});

test("🔴 (ws2-t3 · 5) plan o alta devueltos se resuelven por CASO + ETAPA: reenviar en otra nota cuenta", () => {
  const caso2 = { id: "c2", status: "IN_TREATMENT", patientId: "p2", patient: JUAN };
  const filas = [
    // Plan devuelto en la nota 1 y plan nuevo en la nota 2 (ya firmado) → resuelto.
    decision({ id: "plan-devuelto", stage: "PLAN", status: "CHANGES_REQUESTED", targetId: "nota1", requestedAt: hace(5), decidedAt: hace(4) }),
    decision({ id: "plan-nuevo", stage: "PLAN", status: "APPROVED", targetId: "nota2", requestedAt: hace(3), decidedAt: hace(2) }),
    // Alta devuelta y reenviada en otra nota, aún pendiente → resuelta.
    decision({ id: "alta-devuelta", stage: "DISCHARGE", status: "CHANGES_REQUESTED", targetId: "nota3", requestedAt: hace(5), decidedAt: hace(4) }),
    decision({ id: "alta-nueva", stage: "DISCHARGE", status: "PENDING", targetId: "nota4", requestedAt: hace(1), decidedAt: null, decidedById: null }),
    // Un plan de OTRO caso no resuelve el del caso 2.
    decision({ id: "plan-c2", stage: "PLAN", status: "CHANGES_REQUESTED", targetId: "nota5", requestedAt: hace(5), decidedAt: hace(4), case: caso2 }),
    // Otra ETAPA del mismo caso tampoco: un alta no resuelve un plan.
    decision({ id: "plan-c2-alta", stage: "DISCHARGE", status: "PENDING", targetId: "nota6", requestedAt: hace(1), decidedAt: null, decidedById: null, case: caso2 }),
    // Una petición ANTERIOR de la etapa no resuelve nada.
    decision({ id: "plan-viejo-c2", stage: "PLAN", status: "APPROVED", targetId: "nota0", requestedAt: hace(9), decidedAt: hace(8), case: caso2 }),
  ];
  assert.deepEqual(eduAvisosDevueltosPendientes(filas, "yo").map((f) => f.id), ["plan-c2"]);
});

test("(ws2-t3 · 5) procedimiento y sesión siguen resolviéndose por destino", () => {
  const filas = [
    decision({ id: "proc-devuelto", stage: "PROCEDURE", status: "CHANGES_REQUESTED", targetId: "nota1", requestedAt: hace(5), decidedAt: hace(4) }),
    // Otro procedimiento del mismo caso, en otra nota: NO lo resuelve.
    decision({ id: "proc-otro", stage: "PROCEDURE", status: "PENDING", targetId: "nota2", requestedAt: hace(1), decidedAt: null, decidedById: null }),
    decision({ id: "sesion-devuelta", stage: "SESSION", status: "CHANGES_REQUESTED", targetType: "EduAppointment", targetId: "cita1", requestedAt: hace(5), decidedAt: hace(4) }),
    // La misma cita reenviada: sí.
    decision({ id: "sesion-reenviada", stage: "SESSION", status: "PENDING", targetType: "EduAppointment", targetId: "cita1", requestedAt: hace(1), decidedAt: null, decidedById: null }),
  ];
  assert.deepEqual(eduAvisosDevueltosPendientes(filas, "yo").map((f) => f.id), ["proc-devuelto"]);
});

test("🔴 (ws2-t3 · 10) docente: el contador es un count de TODO lo pendiente; la lista, solo la ventana y con tope de 30", async () => {
  // 35 firmas recientes y 5 de hace 20 días (fuera de la ventana de 14), todas de s1.
  const muchas = [
    ...Array.from({ length: 35 }, (_, i) => aprobacion(`n${i}`, C1, { requestedAt: hace(1, i) })),
    ...Array.from({ length: 5 }, (_, i) => aprobacion(`v${i}`, C1, { requestedAt: hace(20, i) })),
  ];
  const viejosSinCalificar = Array.from({ length: 3 }, (_, i) =>
    caso(`viejo${i}`, S1, "COMPLETED", { closedAt: hace(30) }),
  );
  const { db } = baseDeMentira({ eduCaseApproval: muchas, eduCase: [C1, C1T, ...viejosSinCalificar] });
  const pedidos: { modelo: string; take?: number; where?: unknown }[] = [];
  const espia = new Proxy(db as unknown as Record<string, Record<string, (a: never) => unknown>>, {
    get(base, modelo: string) {
      const m = base[modelo];
      return {
        count: (a: never) => m.count(a),
        findMany: (a: { take?: number; where?: unknown }) => {
          pedidos.push({ modelo, take: a.take, where: a.where });
          return m.findMany(a as never);
        },
      };
    },
  }) as unknown as EduAvisosDb;
  const ctx: EduClinicaContext = { role: "DOCENTE", eduUserId: "d1", institutionId: "i1" };
  const alcance = eduAvisosAlcanceDeSesion(ctx, { role: "DOCENTE", permissionsOverride: null } as never);
  const r = await getEduAvisos(espia, ctx, alcance, TZ, NOW);

  assert.equal(r.contadores.autorizaciones, 40, "el número cuenta también las viejas");
  assert.equal(r.contadores.evaluacion, 4, "c1t y los tres viejos sin calificar");
  for (const p of pedidos) assert.equal(p.take, 30, `${p.modelo}: la lista trae como mucho 30`);
  assert.equal(pedidos.length, 2);
  const firmas = r.avisos.filter((a) => a.tipo === "firma-pedida");
  assert.ok(firmas.length <= 30);
  assert.ok(firmas.every((a) => a.id.startsWith("firma:n")), "ninguna de fuera de la ventana");
  assert.deepEqual(
    r.avisos.filter((a) => a.tipo === "sin-calificar").map((a) => a.id),
    ["calificar:c1t"],
  );
});

test("(ws2-t3 · 12) dos citas mañana del MISMO paciente son «2 citas», no «2 pacientes»", () => {
  const hoyInicio = new Date("2026-11-28T06:00:00.000Z");
  const aviso = eduAvisoCitasManana(
    [
      { id: "a", startsAt: new Date("2026-11-29T15:00:00Z"), createdAt: hace(3), patient: JUAN, chair: null },
      { id: "b", startsAt: new Date("2026-11-29T18:00:00Z"), createdAt: hace(3), patient: JUAN, chair: null },
    ],
    "2026-11-29",
    hoyInicio,
    (d) => d.toISOString().slice(11, 16),
  );
  assert.equal(aviso?.titulo, "Mañana tienes 2 citas; la primera a las 15:00");
  assert.ok(!/pacientes/.test(aviso?.titulo ?? ""));
});

test("(ws2-t3-b · 4) la campana dice «ayer» en la zona del INSTITUTO: viaja en la respuesta", async () => {
  const ctx: EduClinicaContext = { role: "DOCENTE", eduUserId: "d1", institutionId: "i1" };
  const alcance = eduAvisosAlcanceDeSesion(ctx, { role: "DOCENTE", permissionsOverride: null } as never);
  const r = await getEduAvisos(MUNDO().db, ctx, alcance, "America/Tijuana", NOW);
  assert.equal(r.zona, "America/Tijuana");
  // El navegador la deja pasar; sin ella (o si no es texto) no la inventa.
  const leida = eduAvisosLeeRespuesta(JSON.parse(JSON.stringify(r)));
  assert.equal(leida?.zona, "America/Tijuana");
  const sin = eduAvisosLeeRespuesta({ ahora: NOW.toISOString(), avisos: [], zona: 7 });
  assert.ok(sin && !("zona" in sin));
  // El caso de la revisión: en México es «ayer»; en Tijuana, anteayer.
  const ahora = new Date("2026-11-27T20:00:00.000Z");
  assert.equal(eduAvisoHace("2026-11-26T07:00:00.000Z", ahora), "ayer");
  assert.equal(eduAvisoHace("2026-11-26T07:00:00.000Z", ahora, leida?.zona), "hace 2 días");
  // Y la campana se la entrega a eduAvisoHace.
  const campana = readFileSync(
    join(__dirname, "..", "..", "..", "components", "edu", "avisos", "edu-avisos.tsx"),
    "utf8",
  );
  assert.match(campana, /zona=\{datos\?\.zona\}/);
  assert.match(campana, /eduAvisoHace\(aviso\.at, ahora, zona\)/);
});

test("(ws2-t3 · 14) «ayer» es solo el día natural anterior en hora de México", () => {
  const ahora = new Date("2026-11-28T18:00:00.000Z"); // 12:00 del 28 en CDMX
  // 46 h antes: las 14:00 del 26 en CDMX. Antes decía «ayer».
  assert.equal(eduAvisoHace("2026-11-26T20:00:00.000Z", ahora), "hace 2 días");
  // 34 h antes: las 02:00 del 27 en CDMX → ayer.
  assert.equal(eduAvisoHace("2026-11-27T08:00:00.000Z", ahora), "ayer");
  // Por debajo de 24 h siguen las horas, aunque sea del día anterior.
  assert.equal(eduAvisoHace("2026-11-27T23:00:00.000Z", ahora), "hace 19 h");
  // La zona cuenta: a las 00:30 del 28 en CDMX, lo de las 23:00 del 26 son dos días.
  const pasadaMedianoche = new Date("2026-11-28T06:30:00.000Z");
  assert.equal(eduAvisoHace("2026-11-27T05:00:00.000Z", pasadaMedianoche), "hace 2 días");
  // Una zona que no sirve no rompe: se usa México.
  assert.equal(eduAvisoHace("2026-11-27T08:00:00.000Z", ahora, "Zona/Inventada"), "ayer");
});
