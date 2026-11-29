/**
 * EL SEMÁFORO Y LA COMA FLOTANTE.
 *
 * Run:  npx tsx --test src/lib/edu/__tests__/edu-semaforo-tolerancia.test.ts
 *
 * Con requisitos por rango de semestres los esperados son una suma de
 * fracciones, y un 3 exacto puede salir 3.0000000000000004: quien llevaba
 * justo lo esperado salía «Vigilar · lleva 3 · se esperan 3». Lo mismo le
 * pasaba al umbral de «vigilar». Todo se arma con las funciones de verdad.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { eduDirEstadoAgregado } from "../direccion-core";
import {
  eduAtrasoEstadoPorRatio,
  eduAtrasoVerdict,
  eduRequirementProgress,
  type EduCountableCase,
} from "../evaluacion-core";

const PROG = "prog_endo";

/**
 * Un requisito exigible entre `from` y `to`, con `hechos` casos terminados,
 * visto por un estudiante de `semestre`.
 */
function progreso(
  id: string,
  required: number,
  from: number,
  to: number,
  hechos: number,
  semestre: number,
) {
  const casos: EduCountableCase[] = Array.from({ length: hechos }, (_, i) => ({
    id: `${id}-${i}`,
    programId: PROG,
    status: "COMPLETED",
    procedureId: id,
    procedureCategory: null,
    procedureCategoryId: null,
  }));
  return eduRequirementProgress(
    {
      id,
      name: id,
      programId: PROG,
      semesterFrom: from,
      semesterTo: to,
      procedureId: id,
      category: null,
      categoryId: null,
      requiredCount: required,
      onlyCompleted: true,
    },
    casos,
    0.5,
    semestre,
  );
}

/** 4º semestre: 0.8 + 1.6 + 0.6, que en coma flotante es 3.0000000000000004. */
function planDeTres(hechos: [number, number, number]) {
  return [
    progreso("A", 1, 1, 5, hechos[0], 4),
    progreso("B", 2, 1, 5, hechos[1], 4),
    progreso("C", 1, 2, 6, hechos[2], 4),
  ];
}

test("🔴 quien lleva justo lo esperado va al día, aunque la suma salga 3.0000000000000004", () => {
  const v = eduAtrasoVerdict(planDeTres([1, 2, 0]), 0.5);
  assert.equal(v.esperados, 3.0000000000000004, "el caso real: la suma trae ruido");
  assert.equal(v.hechos, 3);
  assert.equal(v.estado, "AL_DIA");
  assert.match(v.motivo, /^Va al día: .* se esperan 3 de 4 y lleva 3\./);
});

test("con uno menos de lo esperado sigue sin ir al día", () => {
  // 2 de 3 = 0.67: por debajo del umbral de vigilar.
  assert.equal(eduAtrasoVerdict(planDeTres([1, 1, 0]), 0.5).estado, "ATRASADO");
});

test("🔴 justo en el umbral de vigilar no cae a atrasado por el mismo ruido", () => {
  // 2º semestre: 1 + 1 + 10/3 = 5.333333333333334; 4 hechos es el 75 % justo.
  const v = eduAtrasoVerdict(
    [
      progreso("A", 1, 1, 2, 1, 2),
      progreso("B", 1, 1, 2, 1, 2),
      progreso("C", 5, 1, 3, 2, 2),
    ],
    0.5,
  );
  assert.equal(v.hechos, 4);
  assert.ok(v.hechos / v.esperados < 0.75, "el caso real: la razón sale un pelo por debajo");
  assert.equal(v.estado, "VIGILAR");
});

test("🔴 dirección: la especialidad usa la misma tolerancia al sumar a sus estudiantes", () => {
  const v = eduAtrasoVerdict(planDeTres([1, 2, 0]), 0.5);
  const agregado = eduDirEstadoAgregado({
    hechos: v.hechos,
    totales: v.totales,
    hechosMedibles: v.hechos,
    esperados: v.esperados,
    totalesMedibles: v.totales,
    medibles: 1,
  });
  assert.equal(agregado.estado, "AL_DIA");

  const enElUmbral = eduDirEstadoAgregado({
    hechos: 4,
    totales: 7,
    hechosMedibles: 4,
    esperados: 5.333333333333334,
    totalesMedibles: 7,
    medibles: 1,
  });
  assert.equal(enElUmbral.estado, "VIGILAR");
});

test("el margen es de coma flotante: no mueve los umbrales", () => {
  assert.equal(eduAtrasoEstadoPorRatio(1), "AL_DIA");
  assert.equal(eduAtrasoEstadoPorRatio(0.999999), "VIGILAR");
  assert.equal(eduAtrasoEstadoPorRatio(0.75), "VIGILAR");
  assert.equal(eduAtrasoEstadoPorRatio(0.749999), "ATRASADO");
  assert.equal(eduAtrasoEstadoPorRatio(0), "ATRASADO");
});
