// «Tratamientos detectados» solo con lo de ESTA consulta (ws1-t11, arreglo 7 aprobado por Rafael el 24-nov-2026).
//
// Al completar la consulta, la ventana «Tratamientos detectados / ¿qué se hizo hoy?» proponía facturar todo lo que
// el odontograma tenía en azul que no estuviera en la foto de la consulta anterior. Sin foto anterior (la primera
// consulta con el sistema, o marcas hechas fuera de una consulta) TODO lo azul contaba como «hecho hoy»: la resina
// del 14 marcada «Realizado» en una visita anterior salió como $1,500 a facturar (QA de t12, «Ronda Denty», 07).
//
// La regla, ahora, encima de la de siempre (diff contra la foto anterior, lo rojo y lo previo nunca):
//   1. Solo cuenta una marca PUESTA o CAMBIADA de estado desde que empezó esta consulta (`inicioDeLaConsulta`).
//      Una marca de otro día no se propone, aunque no haya foto anterior.
//   2. Lo que ya está en una nota de cobro de esta visita (creada desde que empezó la consulta, o ligada a la cita)
//      no se vuelve a proponer (`sinLoYaFacturado`): el borrador de la nota de la consulta, «Cobrar hoy»…
//
// PURO: sin base ni React. Lo que lee la base está en `lo-de-esta-consulta.server.ts`.

import { emparejarConElPlan, soloLoDeFuera, type FilaParaEmparejar } from "@/lib/treatments/sin-doble-cobro";

/** Lo que hace falta de la cita para saber cuándo empezó la consulta. */
export interface CitaParaElCorte {
  startsAt: Date;
  /** «Registrar llegada» (CHECKED_IN). */
  checkedInAt?: Date | null;
  /** «Pasar a consulta» (IN_PROGRESS). */
  startedAt?: Date | null;
}

/**
 * Margen hacia atrás del corte: el reloj del servidor de la app (que pone `startedAt`) y el de la base (que pone
 * `estadoDesde`) no son el mismo. Un minuto no alcanza a meter nada de otro día.
 */
export const HOLGURA_DEL_CORTE_MS = 60_000;

const ZONA_POR_DEFECTO = "America/Mexico_City";

/** La zona de la clínica, o México si no es una zona que el entorno conozca (nunca lanza: el cierre no se cae). */
function zonaValida(zona: string | null | undefined): string {
  if (!zona) return ZONA_POR_DEFECTO;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zona });
    return zona;
  } catch {
    return ZONA_POR_DEFECTO;
  }
}

function diaEnZona(d: Date, zona: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: zona, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/** El instante en que empieza el día de `d` en la zona (con horario de verano: el desfase se mide ese día). */
export function inicioDelDiaEnZona(d: Date, zonaPedida: string): Date {
  const zona = zonaValida(zonaPedida);
  const [a, m, dd] = diaEnZona(d, zona).split("-").map(Number);
  const medianocheUtc = Date.UTC(a, m - 1, dd);
  let instante = medianocheUtc;
  for (let i = 0; i < 2; i++) {
    const p = new Intl.DateTimeFormat("en-US", {
      timeZone: zona, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(instante));
    const de = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0);
    const reloj = Date.UTC(de("year"), de("month") - 1, de("day"), de("hour"), de("minute"), de("second"));
    instante = medianocheUtc - (reloj - instante);
  }
  return new Date(instante);
}

/**
 * Desde cuándo es «esta consulta»: lo más temprano, DE HOY (zona de la clínica), entre la hora de la cita
 * (`startsAt`), la llegada (`checkedInAt`) y «Pasar a consulta» (`startedAt`). Así cuenta lo que se marcó con el
 * paciente ya en la clínica aunque aún no se pulsara «Pasar a consulta» (pasar al sillón desde «Agendada» no guarda
 * la llegada). Lo que no es de hoy no estira el corte hacia atrás: una cita reabierta guarda el `startedAt` de otro
 * día, y una cita de otro día que se cierra hoy no trae a hoy lo de entonces. Sin nada de hoy, el inicio del día de
 * hoy: nada de días anteriores. Con `HOLGURA_DEL_CORTE_MS` hacia atrás.
 */
export function inicioDeLaConsulta(cita: CitaParaElCorte, ahora: Date, zona: string | null | undefined): Date {
  const z = zonaValida(zona);
  const hoy = diaEnZona(ahora, z);
  const valida = (d: Date | null | undefined): d is Date => d instanceof Date && Number.isFinite(d.getTime());
  const deHoy = [cita.startsAt, cita.checkedInAt, cita.startedAt]
    .filter(valida)
    .filter((d) => d.getTime() <= ahora.getTime() && diaEnZona(d, z) === hoy)
    .map((d) => d.getTime());
  const inicio = deHoy.length ? Math.min(...deHoy) : inicioDelDiaEnZona(ahora, z).getTime();
  return new Date(inicio - HOLGURA_DEL_CORTE_MS);
}

/** La llave de LUGAR de una marca del odontograma: diente, cara y condición (sin el rojo/azul). */
export function lugarDeMarca(m: { toothNumber: number; surface: string | null; conditionId: string }): string {
  return `${m.toothNumber}:${m.surface ?? "_"}:${m.conditionId}`;
}

/** Una marca del odontograma con sus fechas: cuándo se creó y cuándo cambió de rojo/azul por última vez. */
export interface MarcaConFechas {
  toothNumber: number;
  surface: string | null;
  conditionId: string;
  createdAt: Date | string;
  estadoDesde?: Date | string | null;
}

/** Los lugares de las marcas puestas, o cambiadas de estado, desde `desde`. */
export function lugaresTocadosDesde(marcas: MarcaConFechas[], desde: Date): Set<string> {
  const t0 = desde.getTime();
  const out = new Set<string>();
  for (const m of marcas) {
    const creada = new Date(m.createdAt).getTime();
    const cambio = m.estadoDesde ? new Date(m.estadoDesde).getTime() : Number.NaN;
    if ((Number.isFinite(creada) && creada >= t0) || (Number.isFinite(cambio) && cambio >= t0)) out.add(lugarDeMarca(m));
  }
  return out;
}

/**
 * De los cambios contra la foto anterior, solo los «añadidos» que se tocaron en esta consulta. Los «quitados» no
 * se cobran nunca (`changesToTreatments` los ignora) y se dejan pasar tal cual.
 */
export function soloCambiosDeEstaConsulta<C extends { type: "added" | "removed"; toothNumber: number; surface: string | null; conditionId: string }>(
  cambios: C[],
  tocados: ReadonlySet<string>,
): C[] {
  return cambios.filter((c) => c.type !== "added" || tocados.has(lugarDeMarca(c)));
}

/** Una línea de una nota de cobro, tal como la guarda `invoices.items` (las dos formas que conviven). */
export interface LineaDeNota {
  code?: unknown;
  description?: unknown;
  name?: unknown;
  toothNumber?: unknown;
  quantity?: unknown;
  procedureCatalogId?: unknown;
  procedureId?: unknown;
}

/**
 * Las líneas de las notas ya hechas en esta visita, en la forma que entiende `emparejarConElPlan` (como si cada
 * línea fuera una «fila» que ya cubre ese procedimiento). Una línea sin diente cubre sus unidades de ese
 * procedimiento en cualquier diente; con diente, ese diente.
 */
export function lineasComoFilas(notas: Array<{ id: string; items: unknown }>): FilaParaEmparejar[] {
  const out: FilaParaEmparejar[] = [];
  for (const n of notas) {
    const items = Array.isArray(n.items) ? (n.items as LineaDeNota[]) : [];
    items.forEach((li, i) => {
      if (!li || typeof li !== "object") return;
      const nombre = String(li.description ?? li.name ?? "").trim();
      if (!nombre) return;
      const diente = Number(li.toothNumber);
      const procedureId = typeof li.procedureCatalogId === "string" ? li.procedureCatalogId : typeof li.procedureId === "string" ? li.procedureId : null;
      out.push({
        id: `${n.id}:${i}`,
        planId: n.id,
        nombre,
        procedureId,
        dientes: li.toothNumber != null && Number.isInteger(diente) ? [diente] : [],
        cantidad: Math.max(1, Math.round(Number(li.quantity) || 1)),
        estado: "pendiente",
        hechoEn: null,
        invoiceId: n.id,
      });
    });
  }
  return out;
}

/** Lo que «Completar consulta» propone (lo de `changesToTreatments`). */
export interface Propuesto {
  code: string;
  name: string;
  toothNumber: number;
  procedureCatalogId: string | null;
}

/**
 * Quita de lo propuesto lo que ya está en una nota de esta visita. Se empareja con la misma regla que el plan
 * (`emparejarConElPlan`: mismo procedimiento o mismo tipo, mismo diente o sin diente, por unidades): «Resina 14»
 * cobrada con «Cobrar hoy» durante la consulta no vuelve a salir; una resina del 16 sí.
 */
export function sinLoYaFacturado<P extends Propuesto>(propuestos: P[], lineas: FilaParaEmparejar[]): P[] {
  if (propuestos.length === 0 || lineas.length === 0) return propuestos;
  const cosas = propuestos.map((p) => ({ ...p, nombre: p.name, codigo: p.code, procedureId: p.procedureCatalogId, diente: p.toothNumber, cantidad: 1 }));
  const e = emparejarConElPlan(cosas, lineas);
  return soloLoDeFuera(cosas, e).map(({ nombre: _n, codigo: _c, procedureId: _p, diente: _d, cantidad: _q, ...p }) => p as unknown as P);
}

/**
 * La fila del plan se marcó hecha en ESTA consulta: ligada a esta cita, o hecha desde que empezó la consulta.
 * «Ya hecho» de la ventana enseña solo estas (una fila hecha ayer no es lo que se hizo hoy).
 */
export function hechaEnEstaConsulta(
  f: { citaId?: string | null; hechoEn?: string | Date | null },
  appointmentId: string,
  consultaDesde: string | null,
): boolean {
  if (appointmentId && f.citaId === appointmentId) return true;
  if (!consultaDesde || !f.hechoEn) return false;
  const desde = new Date(consultaDesde).getTime(), en = new Date(f.hechoEn).getTime();
  return Number.isFinite(desde) && Number.isFinite(en) && en >= desde;
}
