/**
 * rev1 (M3, 28-nov-2026): al firmar la hoja de control ligada a una cita, la hoja adopta (o absorbe) el
 * borrador de la consulta SOLO si es de quien firma. El de OTRO doctor no se firma a su nombre ni se le quita
 * el texto: la hoja crea su propia nota a nombre de quien firma y ese borrador queda pendiente de su doctor.
 *
 * Run: npm run test:nota-doctor-que-atendio
 */
import { test, mock } from "node:test";
import assert from "node:assert/strict";

type Fila = {
  id: string;
  patientId: string;
  doctorId?: string | null;
  subjective: string | null;
  objective: string | null;
  assessment: string | null;
  plan: string | null;
  specialtyData: Record<string, unknown>;
};
let notas: Fila[] = [];
let creadas: Fila[] = [];

type Where = { id?: string; patientId?: string; specialtyData?: { path: string[]; equals: string } };
const coincide = (n: Fila, w: Where) =>
  (!w.id || n.id === w.id) &&
  (!w.patientId || n.patientId === w.patientId) &&
  (!w.specialtyData || n.specialtyData[w.specialtyData.path[0]] === w.specialtyData.equals);

mock.module("@/lib/prisma", {
  namedExports: {
    prisma: {
      procedureCatalog: { findMany: async () => [] },
      medicalRecord: {
        findFirst: async ({ where }: { where: Where }) => notas.find((n) => coincide(n, where)) ?? null,
        findMany: async ({ where }: { where: Where }) => [...notas].reverse().filter((n) => coincide(n, where)),
        create: async ({ data }: { data: Omit<Fila, "id"> }) => {
          const fila = { ...data, id: `nueva${creadas.length + 1}` } as Fila;
          creadas.push(fila);
          notas.push(fila);
          return { id: fila.id };
        },
        update: async ({ where, data }: { where: { id: string }; data: Partial<Fila> }) => {
          const i = notas.findIndex((n) => n.id === where.id);
          notas[i] = { ...notas[i], ...data };
          return notas[i];
        },
      },
    },
  },
});
mock.module("../catalog-procedures", { namedExports: { listarProcedimientosDeOrtodoncia: async () => [] } });

const borrador = (extra: Partial<Fila> = {}): Fila => ({
  id: "borrador", patientId: "p1", doctorId: "dr-x",
  subjective: "Refiere dolor en el 24", objective: null, assessment: null, plan: null,
  specialtyData: { status: "DRAFT", appointmentId: "cita1", capturadoPorId: "katy", capturadoPorNombre: "Katy" },
  ...extra,
});
const firma = {
  clinicId: "c1", patientId: "p1", planId: "plan", userId: "dra-y", cardId: "hoja1", cardNumber: 4,
  visitDate: new Date("2026-11-28T18:00:00Z"), appointmentId: "cita1",
  soap: { s: "", o: "Higiene buena", a: "", p: "Control en 4 semanas" },
  pedidos: undefined, firmar: true,
};

test("la Dra. Y firma la hoja de una cita del Dr. X: el borrador del Dr. X NO se firma ni se toca", async () => {
  notas = [borrador()]; creadas = [];
  const { escribirNotaDeHoja } = await import("../procedimientos-de-hoja-db");
  const r = await escribirNotaDeHoja(firma);
  assert.equal(r.ok, true);
  const delX = notas.find((n) => n.id === "borrador")!;
  assert.equal(delX.specialtyData.status, "DRAFT", "sigue pendiente de su doctor");
  assert.equal(delX.doctorId, "dr-x");
  assert.equal(delX.subjective, "Refiere dolor en el 24", "no se le quita el texto");
  assert.equal(delX.specialtyData.absorbidaEnNota, undefined, "ni se marca absorbido");
  assert.equal(creadas.length, 1, "la hoja crea SU nota");
  assert.equal(creadas[0].doctorId, "dra-y", "a nombre de quien firma");
  assert.equal(creadas[0].specialtyData.status, "SIGNED");
  assert.equal(creadas[0].subjective, "", "sin el texto del Dr. X");
});

test("con nota propia de la hoja, el borrador ajeno tampoco se absorbe", async () => {
  notas = [
    borrador(),
    { id: "deHoja", patientId: "p1", doctorId: "dra-y", subjective: "", objective: "", assessment: "", plan: "", specialtyData: { status: "DRAFT", treatmentCardId: "hoja1", appointmentId: "cita1" } },
  ];
  creadas = [];
  const { escribirNotaDeHoja } = await import("../procedimientos-de-hoja-db");
  const r = await escribirNotaDeHoja(firma);
  assert.equal(r.notaId, "deHoja");
  const delX = notas.find((n) => n.id === "borrador")!;
  assert.equal(delX.specialtyData.absorbidaEnNota, undefined);
  assert.equal(notas.find((n) => n.id === "deHoja")!.subjective, "", "el texto del Dr. X no pasa a la nota de la Dra. Y");
});

test("si el borrador ES de quien firma, se adopta como siempre y sin «Capturó» (lo firma quien lo escribe)", async () => {
  notas = [borrador({ doctorId: "dra-y" })]; creadas = [];
  const { escribirNotaDeHoja } = await import("../procedimientos-de-hoja-db");
  const r = await escribirNotaDeHoja(firma);
  assert.equal(r.notaId, "borrador");
  assert.equal(creadas.length, 0);
  const n = notas[0];
  assert.equal(n.specialtyData.status, "SIGNED");
  assert.equal(n.specialtyData.capturadoPorId, undefined);
  assert.equal(n.specialtyData.capturadoPorNombre, undefined);
});
