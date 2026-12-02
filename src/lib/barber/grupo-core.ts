// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — RESERVA EN GRUPO, núcleo PURO (idea 12, ws6-t8).
//
// Decisión de Rafael: «hasta 4 personas en una reserva (nombre de cada
// acompañante; el teléfono es del que reserva). Mismo horario con barberos
// distintos, o seguidas con el mismo. En agenda cada una es su cita,
// ligadas».
//
//   · «juntos»:   a la misma hora, cada persona con un barbero DISTINTO. Un
//                 horario sirve si hay al menos tantos barberos libres como
//                 personas (y, si se eligió barbero, él es uno de ellos).
//   · «seguidas»: una tras otra con el MISMO barbero. Es una cita larga
//                 partida en N: el barbero tiene que tener libre N veces lo
//                 que él tarda.
//
// Todas las personas llevan los mismos servicios (la barbería los cambia en
// el panel si alguien quiere otra cosa).
//
// Client-safe: lo usan la página de reservas (para preguntar) y el servidor
// (para decidir, dentro del candado).
// ═══════════════════════════════════════════════════════════════════════
import { cleanBarberClientName, pickLeastBusy } from "@/lib/barber/booking-core";

export const GRUPO_MAX_PERSONAS = 4;
export type ModoGrupo = "juntos" | "seguidas";

export function isModoGrupo(v: unknown): v is ModoGrupo {
  return v === "juntos" || v === "seguidas";
}

/** Personas válidas: 1 (reserva normal) a 4. Basura → 1. */
export function leerPersonas(raw: unknown): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= GRUPO_MAX_PERSONAS ? n : 1;
}

export interface GrupoPedido {
  modo: ModoGrupo;
  /** Nombres de los acompañantes (sin quien reserva): 1 a 3. */
  companions: string[];
  /**
   * Servicios PROPIOS de cada acompañante (mismo orden que `companions`). Solo
   * el bot de WhatsApp los manda (ws6-t2, «cada quien su servicio»); ausente o
   * null en una posición = lleva los mismos que quien reserva. La página de
   * reservas nunca los manda: allí todos llevan lo mismo, como siempre.
   */
  servicios?: (string[] | null)[];
}

/** Ids de servicio de un acompañante: 1 a 6, sin repetir, con forma de id. */
function leerServiciosPropios(raw: unknown): string[] | null | "bad" {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) return "bad";
  const ids = Array.from(new Set(raw.filter((x): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(x))));
  if (ids.length !== raw.length || ids.length > 6) return "bad";
  return ids.length > 0 ? ids : null;
}

/**
 * Lee el grupo que manda la página. null = reserva de UNA persona (sin
 * grupo). "bad" = vino un grupo pero mal (modo raro, más de 3 acompañantes o
 * un nombre que no es nombre): se rechaza, no se degrada en silencio.
 */
export function leerGrupo(raw: unknown, opts: { web: boolean }): GrupoPedido | null | "bad" {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return "bad";
  const r = raw as Record<string, unknown>;
  if (!isModoGrupo(r.mode)) return "bad";
  if (!Array.isArray(r.companions)) return "bad";
  if (r.companions.length === 0) return null;
  if (r.companions.length > GRUPO_MAX_PERSONAS - 1) return "bad";
  const out: string[] = [];
  const servicios: (string[] | null)[] = [];
  let conServicios = false;
  for (const item of r.companions) {
    // El bot (no la web) puede mandar `{ name, serviceIds }`: cada quien su servicio.
    let c: unknown = item;
    if (!opts.web && item && typeof item === "object" && !Array.isArray(item)) {
      const o = item as Record<string, unknown>;
      const propios = leerServiciosPropios(o.serviceIds);
      if (propios === "bad") return "bad";
      if (propios) conServicios = true;
      servicios.push(propios);
      c = o.name;
    } else {
      servicios.push(null);
    }
    // Misma regla del nombre que quien reserva: viaja dentro de la agenda y
    // de los mensajes de la barbería, no puede ser una liga ni un teléfono.
    const name = opts.web
      ? cleanBarberClientName(c)
      : typeof c === "string" && c.trim().length >= 2 && c.trim().length <= 80
        ? c.trim().replace(/\s+/g, " ")
        : null;
    if (!name) return "bad";
    out.push(name);
  }
  return conServicios ? { modo: r.mode, companions: out, servicios } : { modo: r.mode, companions: out };
}

/** Lo que tarda UNA persona del grupo: lo del catálogo y, con algunos barberos, lo suyo propio. */
export interface DuracionPersona {
  durationMin: number;
  durationByBarber?: ReadonlyMap<string, number> | null;
}

/**
 * Grupo donde cada quien lleva SU servicio (el bot, ws6-t2): qué hay que
 * buscar libre para que quepan TODAS las personas.
 *
 *   · «juntos»: el reparto de barberos se decide dentro del candado, así que a
 *     cada barbero se le pide el caso más largo (el MÁXIMO de las personas).
 *     Conservador: un horario ofrecido siempre alcanza para cualquier reparto.
 *   · «seguidas»: el mismo barbero, una tras otra → la SUMA (con los minutos
 *     propios de cada barbero en cada servicio).
 *
 * Con todos iguales da lo mismo que el grupo de siempre (juntos: la duración
 * de uno; seguidas: duracionesSeguidas, N veces la de uno).
 */
export function duracionesDelGrupo(
  personas: readonly DuracionPersona[],
  modo: ModoGrupo,
): { durationMin: number; durationByBarber: Map<string, number> } {
  const barberos = new Set<string>();
  for (const p of personas) for (const b of Array.from(p.durationByBarber?.keys() ?? [])) barberos.add(b);
  const junta = (xs: number[]) => (modo === "juntos" ? Math.max(0, ...xs) : xs.reduce((a, x) => a + x, 0));
  const map = new Map<string, number>();
  for (const b of Array.from(barberos)) {
    map.set(b, junta(personas.map((p) => p.durationByBarber?.get(b) ?? p.durationMin)));
  }
  return { durationMin: junta(personas.map((p) => p.durationMin)), durationByBarber: map };
}

/** «seguidas» con duraciones DISTINTAS por persona: inicio y fin de cada una, una tras otra. */
export function horariosEnFila(startAt: Date, minutos: readonly number[]): { startAt: Date; endAt: Date }[] {
  const out: { startAt: Date; endAt: Date }[] = [];
  let t = startAt.getTime();
  for (const m of minutos) {
    out.push({ startAt: new Date(t), endAt: new Date(t + m * 60_000) });
    t += m * 60_000;
  }
  return out;
}

/**
 * «seguidas»: la duración que hay que buscar libre es N veces la de cada
 * barbero. Devuelve la base y el mapa por barbero ya multiplicados.
 */
export function duracionesSeguidas(
  durationMin: number,
  durationByBarber: ReadonlyMap<string, number> | null | undefined,
  personas: number,
): { durationMin: number; durationByBarber: Map<string, number> } {
  const map = new Map<string, number>();
  for (const [b, d] of Array.from(durationByBarber?.entries() ?? [])) map.set(b, d * personas);
  return { durationMin: durationMin * personas, durationByBarber: map };
}

/**
 * «juntos»: de los libres por horario, solo los horarios con al menos
 * `personas` barberos libres y, si se eligió barbero, con él entre ellos.
 */
export function filtrarJuntos(
  free: ReadonlyMap<string, string[]>,
  personas: number,
  pinnedBarberId: string | null,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [time, ids] of Array.from(free.entries())) {
    if (ids.length < personas) continue;
    if (pinnedBarberId && ids.indexOf(pinnedBarberId) < 0) continue;
    out.set(time, ids.slice());
  }
  return out;
}

/**
 * «juntos»: qué barbero atiende a cada persona. Quien reserva se queda con el
 * que eligió (o el menos ocupado); los acompañantes, los siguientes menos
 * ocupados. Todos DISTINTOS. null = no alcanzan los barberos.
 */
export function repartirJuntos(
  candidates: readonly string[],
  personas: number,
  pinnedBarberId: string | null,
  load: ReadonlyMap<string, number>,
): string[] | null {
  const left = candidates.slice();
  const out: string[] = [];
  if (pinnedBarberId) {
    const i = left.indexOf(pinnedBarberId);
    if (i < 0) return null;
    out.push(pinnedBarberId);
    left.splice(i, 1);
  }
  while (out.length < personas) {
    const next = pickLeastBusy(left, load as Map<string, number>);
    if (!next) return null;
    out.push(next);
    left.splice(left.indexOf(next), 1);
  }
  return out;
}

/** «seguidas»: inicio y fin de cada persona, una tras otra. */
export function horariosSeguidas(
  startAt: Date,
  minutosPorPersona: number,
  personas: number,
): { startAt: Date; endAt: Date }[] {
  const out: { startAt: Date; endAt: Date }[] = [];
  for (let i = 0; i < personas; i++) {
    const s = new Date(startAt.getTime() + i * minutosPorPersona * 60_000);
    out.push({ startAt: s, endAt: new Date(s.getTime() + minutosPorPersona * 60_000) });
  }
  return out;
}

// ── La petición de horarios (ws6-t6, QA push10 F1) ─────────────────────
// `modo` dice QUÉ se pide (días u horas) y `grupo` el modo del grupo. Antes
// los dos iban en `modo`: la página mandaba `modo=dias` y el grupo lo pisaba
// con `modo=juntos`, la ruta lo leía como horas sin fecha → 400 y «No hay
// lugares libres» para toda reserva de 2 o más personas.

/** Lo que la página suma a la petición de días u horas cuando reserva en grupo. */
export function qsGrupo(enGrupo: boolean, personas: number, modo: ModoGrupo): Record<string, string> {
  return enGrupo ? { personas: String(personas), grupo: modo } : {};
}

export interface PeticionSlots {
  pide: "dias" | "horas";
  /** null = sin grupo (o un modo que no se entiende: se calcula para una persona). */
  grupo: ModoGrupo | null;
}

/**
 * Lee `modo` y `grupo` de la petición. También entiende la forma vieja (una
 * página o un caché de antes del arreglo): `modo=juntos|seguidas` es el modo
 * del grupo, y lo que se pide se deduce: con `fecha` son horas; sin ella y con
 * `dias` o `desde`, días. Sin nada de eso se piden horas, y la ruta contesta
 * 400 «Fecha inválida», como siempre.
 */
export function leerPeticionSlots(q: { get(name: string): string | null }): PeticionSlots {
  const modo = q.get("modo");
  const grupoRaw = q.get("grupo");
  const grupo = isModoGrupo(grupoRaw) ? grupoRaw : isModoGrupo(modo) ? modo : null;
  if (modo === "dias") return { pide: "dias", grupo };
  if (modo === "horas") return { pide: "horas", grupo };
  if (q.get("fecha") === null && (q.get("dias") !== null || q.get("desde") !== null)) {
    return { pide: "dias", grupo };
  }
  return { pide: "horas", grupo };
}

/**
 * « (y la de Juan)», « (y las de Juan y Pedro)»: para decirle a quien reservó
 * que las citas de sus acompañantes también se cancelaron (ws6-t2). Sin
 * acompañantes, «». Si alguno no tiene nombre, se dice «tu acompañante».
 */
export function yLasDe(nombres: readonly (string | null | undefined)[]): string {
  if (nombres.length === 0) return "";
  const xs = nombres.map((x) => (x ?? "").trim()).filter(Boolean);
  if (xs.length < nombres.length) {
    return nombres.length === 1 ? " (y la de tu acompañante)" : ` (y las de tus ${nombres.length} acompañantes)`;
  }
  const lista = xs.length === 1 ? xs[0] : `${xs.slice(0, -1).join(", ")} y ${xs[xs.length - 1]}`;
  return ` (y ${xs.length === 1 ? "la" : "las"} de ${lista})`;
}
