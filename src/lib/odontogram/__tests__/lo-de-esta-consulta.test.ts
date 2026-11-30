/**
 * «Tratamientos detectados» solo con lo de ESTA consulta (ws1-t11, arreglo 7 aprobado por Rafael el 24-nov-2026).
 * La regla pura (`lo-de-esta-consulta.ts`). El caso de t12 («Ronda Denty», captura 07): la resina del 14 marcada
 * «Realizado» en una visita anterior, sin foto anterior, salía en «Fuera del plan» como $1,500 a facturar.
 *
 * Run: npm run test:completar-solo-hoy
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HOLGURA_DEL_CORTE_MS,
  hechaEnEstaConsulta,
  inicioDeLaConsulta,
  inicioDelDiaEnZona,
  lineasComoFilas,
  lugaresTocadosDesde,
  sinLoYaFacturado,
  soloCambiosDeEstaConsulta,
} from "../lo-de-esta-consulta";

const CDMX = "America/Mexico_City";
const iso = (s: string) => new Date(s);
const menosHolgura = (d: Date) => new Date(d.getTime() - HOLGURA_DEL_CORTE_MS).toISOString();

test("el corte: lo más temprano de HOY entre la hora de la cita, la llegada y «Pasar a consulta» (con un minuto de holgura)", () => {
  const ahora = iso("2026-11-25T01:10:00Z"); // 24-nov 19:10 CDMX
  const cita = iso("2026-11-25T00:45:00Z"); // 18:45
  // Pasó al sillón desde «Agendada» (sin llegada), marcó a las 18:50 y pulsó «Pasar a consulta» a las 18:55.
  assert.equal(inicioDeLaConsulta({ startsAt: cita, startedAt: iso("2026-11-25T00:55:00Z") }, ahora, CDMX).toISOString(), menosHolgura(cita));
  // Llegó antes de su hora: desde la llegada.
  const llegada = iso("2026-11-25T00:30:00Z");
  assert.equal(inicioDeLaConsulta({ startsAt: cita, checkedInAt: llegada, startedAt: iso("2026-11-25T00:55:00Z") }, ahora, CDMX).toISOString(), menosHolgura(llegada));
});

test("una consulta empezada antes de la hora de su cita (cita de las 14:00, atendida a las 06:21): desde el inicio real", () => {
  const startedAt = iso("2026-11-24T12:21:00Z"); // 06:21 CDMX
  const r = inicioDeLaConsulta({ startsAt: iso("2026-11-24T20:00:00Z"), startedAt }, iso("2026-11-24T13:00:00Z"), CDMX);
  assert.equal(r.toISOString(), menosHolgura(startedAt));
});

test("lo que no es de HOY no estira el corte: llegada de otro día, «Pasar a consulta» de una cita reabierta", () => {
  const ahora = iso("2026-11-25T01:10:00Z");
  const cita = iso("2026-11-25T00:45:00Z");
  assert.equal(inicioDeLaConsulta({ startsAt: cita, checkedInAt: iso("2026-11-22T17:00:00Z") }, ahora, CDMX).toISOString(), menosHolgura(cita));
  assert.equal(inicioDeLaConsulta({ startsAt: cita, startedAt: iso("2026-11-21T17:00:00Z") }, ahora, CDMX).toISOString(), menosHolgura(cita), "el startedAt viejo de una cita reabierta");
});

test("sin nada de hoy (una cita de otro día que se cierra hoy): desde el inicio del día de HOY en la zona de la clínica", () => {
  const ahora = iso("2026-11-25T01:10:00Z"); // 24-nov 19:10 CDMX (UTC−6)
  assert.equal(inicioDelDiaEnZona(ahora, CDMX).toISOString(), "2026-11-24T06:00:00.000Z");
  assert.equal(
    inicioDeLaConsulta({ startsAt: iso("2026-11-21T17:00:00Z"), checkedInAt: iso("2026-11-21T16:50:00Z"), startedAt: iso("2026-11-21T17:05:00Z") }, ahora, CDMX).toISOString(),
    menosHolgura(iso("2026-11-24T06:00:00Z")),
  );
  // Zona inválida o ausente: México, sin tumbar el cierre.
  assert.equal(inicioDeLaConsulta({ startsAt: iso("2026-11-20T00:00:00Z") }, ahora, null).toISOString(), menosHolgura(iso("2026-11-24T06:00:00Z")));
  assert.equal(inicioDeLaConsulta({ startsAt: iso("2026-11-20T00:00:00Z") }, ahora, "Zona/Inventada").toISOString().slice(0, 10), "2026-11-24");
});

test("marcas tocadas: creada o cambiada de rojo/azul desde el corte; lo de otra visita, no", () => {
  const desde = iso("2026-11-25T00:46:00Z");
  const tocados = lugaresTocadosDesde(
    [
      // t12: la resina del 14 marcada «Realizado» el 21-nov.
      { toothNumber: 14, surface: "O", conditionId: "restoration", createdAt: "2026-11-21T22:00:00Z", estadoDesde: "2026-11-21T22:00:00Z" },
      // Roja desde antes y pasada a azul HOY: es trabajo de hoy.
      { toothNumber: 16, surface: "O", conditionId: "restoration", createdAt: "2026-11-21T22:00:00Z", estadoDesde: "2026-11-25T00:55:00Z" },
      // Puesta hoy (sin estado: un hallazgo, o la base sin la columna).
      { toothNumber: 48, surface: null, conditionId: "ext_done", createdAt: "2026-11-25T00:58:00Z" },
      // Vieja y sin estado.
      { toothNumber: 36, surface: null, conditionId: "crown", createdAt: "2026-10-01T15:00:00Z", estadoDesde: null },
    ],
    desde,
  );
  assert.deepEqual([...tocados].sort(), ["16:O:restoration", "48:_:ext_done"]);
});

test("el caso de t12: sin foto anterior, todo el odontograma es «cambio», pero solo queda lo tocado hoy", () => {
  const cambios = [
    { toothNumber: 14, surface: "O", conditionId: "restoration", type: "added" as const, estado: "hecho" as const },
    { toothNumber: 37, surface: "O", conditionId: "sealant", type: "added" as const, estado: "hecho" as const },
    { toothNumber: 16, surface: "O", conditionId: "restoration", type: "added" as const, estado: "hecho" as const },
    { toothNumber: 15, surface: "D", conditionId: "caries", type: "removed" as const },
  ];
  assert.deepEqual(soloCambiosDeEstaConsulta(cambios, new Set()).map((c) => `${c.toothNumber}${c.surface}`), ["15D"], "nada de otra visita; lo quitado pasa (nunca se cobra)");
  assert.deepEqual(
    soloCambiosDeEstaConsulta(cambios, new Set(["16:O:restoration"])).filter((c) => c.type === "added").map((c) => c.toothNumber),
    [16],
  );
});

const resina = (diente: number) => ({ code: "ODO_RESINA", name: "Restauración con resina", toothNumber: diente, surface: "O" as const, unitPrice: 1500, procedureCatalogId: "p-resina" });

test("nada ya facturado: la resina del 14 cobrada en esta visita (con su diente) no vuelve a salir; la del 16 sí", () => {
  const lineas = lineasComoFilas([{ id: "inv1", items: [{ code: "ODO_RESINA", description: "Restauración con resina", toothNumber: 14, quantity: 1, unitPrice: 1500 }] }]);
  assert.deepEqual(sinLoYaFacturado([resina(14), resina(16)], lineas).map((p) => p.toothNumber), [16]);
  // Lo que se devuelve conserva la forma de lo propuesto (lo que la ventana pinta).
  assert.deepEqual(sinLoYaFacturado([resina(16)], lineas), [resina(16)]);
});

test("nada ya facturado: una línea sin diente («Cobrar hoy» con el concepto del tarifario) cubre UNA resina", () => {
  const lineas = lineasComoFilas([{ id: "inv2", items: [{ description: "Resina 1 cara", quantity: 1, unitPrice: 700 }] }]);
  assert.equal(sinLoYaFacturado([resina(14), resina(16)], lineas).length, 1);
});

test("otra cosa en la nota de la visita («Consulta general»): no quita nada", () => {
  const lineas = lineasComoFilas([{ id: "inv3", items: [{ description: "Consulta general", quantity: 1, unitPrice: 400 }, null, { description: "  " }] }]);
  assert.equal(lineas.length, 1, "las líneas vacías no cuentan");
  assert.deepEqual(sinLoYaFacturado([resina(14)], lineas), [resina(14)]);
  assert.deepEqual(sinLoYaFacturado([], lineas), []);
  assert.deepEqual(sinLoYaFacturado([resina(14)], []), [resina(14)]);
});

test("«Ya hecho» de la ventana: solo lo del plan hecho en esta consulta", () => {
  const desde = "2026-11-25T00:46:00.000Z";
  assert.equal(hechaEnEstaConsulta({ citaId: "cita-hoy", hechoEn: "2026-11-21T22:00:00Z" }, "cita-hoy", desde), true, "ligada a esta cita");
  assert.equal(hechaEnEstaConsulta({ citaId: null, hechoEn: "2026-11-25T00:50:00Z" }, "cita-hoy", desde), true, "hecha durante la consulta");
  assert.equal(hechaEnEstaConsulta({ citaId: null, hechoEn: "2026-11-24T23:00:00Z" }, "cita-hoy", desde), false, "hecha antes (aunque sea en las últimas 24 h)");
  assert.equal(hechaEnEstaConsulta({ citaId: "otra", hechoEn: "2026-11-21T22:00:00Z" }, "cita-hoy", desde), false, "de otra visita");
  assert.equal(hechaEnEstaConsulta({ citaId: null, hechoEn: "2026-11-25T00:50:00Z" }, "cita-hoy", null), false, "sin corte, solo lo de esta cita");
});
