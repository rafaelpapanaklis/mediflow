/**
 * Lo CLÍNICO de un plan de tratamiento dental, en funciones puras.
 *
 * `model TreatmentPlan` guarda nombre, sesiones, intervalo y costo; no tiene
 * dónde poner dientes, caras, fases ni alternativas. Mientras Rafael decide
 * las tablas nuevas (reporte ws1-t2, punto 3), la ventana recoge todo eso y
 * lo escribe como TEXTO ordenado en `description`: el único campo libre del
 * plan, que ni el cron de seguimiento ni el portal del paciente leen
 * (`patient-portal/types.ts`: «TreatmentPlan: … NUNCA description»).
 *
 * ⛔ `name` NO se toca aquí: viaja en el WhatsApp de seguimiento
 * (`api/cron/treatment-followup`), así que se queda corto y limpio.
 *
 * Nada de esto cambia lo que recibe `POST /api/treatments`: los mismos siete
 * campos de siempre, con los mismos tipos.
 */
import { FASE_DE_PROCEDIMIENTO, fasesDeHallazgos } from "@/lib/treatments/sugerir-procedimiento";
import { CLAVE_DE_MARCA } from "@/lib/odontogram/estado-marca";

/** Las fases con las que se ordena un plan dental, en su orden clínico. */
export const FASES = ["urgencia", "sistemica", "higienica", "correctiva", "restauradora", "mantenimiento"] as const;
export type Fase = (typeof FASES)[number];

/** Clave i18n del nombre de cada fase. */
export const FASE_CLAVE: Record<Fase, string> = {
  urgencia: "planTratamiento.fase.urgencia",
  sistemica: "planTratamiento.fase.sistemica",
  higienica: "planTratamiento.fase.higienica",
  correctiva: "planTratamiento.fase.correctiva",
  restauradora: "planTratamiento.fase.restauradora",
  mantenimiento: "planTratamiento.fase.mantenimiento",
};

export const PRONOSTICOS = ["bueno", "reservado", "malo"] as const;
export type Pronostico = (typeof PRONOSTICOS)[number] | "";

export const PRONOSTICO_CLAVE: Record<Exclude<Pronostico, "">, string> = {
  bueno: "planTratamiento.pronostico.bueno",
  reservado: "planTratamiento.pronostico.reservado",
  malo: "planTratamiento.pronostico.malo",
};

/** Un procedimiento del plan: qué, dónde, en qué fase y cuánto. */
export interface Renglon {
  id: string;
  fase: Fase;
  procedimiento: string;
  /** id del tarifario (`ProcedureCatalog`) si el nombre salió de ahí. */
  procedimientoId: string | null;
  /** Dientes FDI tal como se teclean: «16, 26». */
  dientes: string;
  /** Caras marcadas, en el orden en que se leen: M O D V L. */
  caras: string[];
  /** El hallazgo que lo justifica («Caries»). */
  motivo: string;
  cantidad: string;
  precio: string;
  /** El precio lo puso el tarifario (y no una mano): se puede volver a pisar. */
  precioDelTarifario: boolean;
  /** Minutos de sillón (del tarifario); 0 = no se sabe. */
  minutos: number;
  /**
   * Ventana rápida (ws1-t5, P3): el renglón que nació de un chip del odontograma guarda qué
   * hallazgos consume («16:caries»), qué procedimiento se sugirió (`ClaveProcedimiento`) y el
   * hallazgo de origen de la fila (`HallazgoDeOrigen` del contrato). Un renglón tecleado a mano
   * no los lleva; el texto de `description` no los usa.
   */
  origen?: string[];
  clave?: string | null;
  hallazgo?: { condicion: string; diente: number | null; caras: string[]; entryId: string | null } | null;
  /** La sugerencia es una de varias razonables: la ventana lo dice junto al renglón. */
  revisar?: boolean;
}

export interface PlanClinico {
  diagnostico: string;
  pronostico: Pronostico;
  renglones: Renglon[];
  alternativa: string;
  notas: string;
}

export const PLAN_VACIO: PlanClinico = { diagnostico: "", pronostico: "", renglones: [], alternativa: "", notas: "" };

/** El orden de lectura de las caras; la del centro es O (posterior) o I (anterior). */
export const CARAS = ["M", "O", "D", "V", "L"] as const;

// ── Dientes ────────────────────────────────────────────────────────────────

/** ¿Es un número FDI que existe? Permanentes 11–48, temporales 51–85. */
export function esFdi(n: number): boolean {
  if (!Number.isInteger(n)) return false;
  const cuadrante = Math.floor(n / 10);
  const pieza = n % 10;
  if (cuadrante >= 1 && cuadrante <= 4) return pieza >= 1 && pieza <= 8;
  if (cuadrante >= 5 && cuadrante <= 8) return pieza >= 1 && pieza <= 5;
  return false;
}

/** «16, 26 y 99» → { dientes: [16, 26], invalidos: ["99"] }, sin repetidos. */
export function leerDientes(texto: string): { dientes: number[]; invalidos: string[] } {
  const dientes: number[] = [];
  const invalidos: string[] = [];
  for (const trozo of texto.split(/[^0-9a-zA-Z]+/).filter(Boolean)) {
    const n = Number(trozo);
    if (/^\d+$/.test(trozo) && esFdi(n)) {
      if (!dientes.includes(n)) dientes.push(n);
    } else if (!/^y$/i.test(trozo)) {
      invalidos.push(trozo);
    }
  }
  return { dientes, invalidos };
}

/** Un diente anterior (incisivos y caninos) tiene borde incisal, no cara oclusal. */
export function esAnterior(fdi: number): boolean {
  return fdi % 10 <= 3;
}

/** La letra con la que se ENSEÑA la cara del centro para los dientes del renglón. */
export function letraCentro(dientes: number[]): "O" | "I" {
  return dientes.length > 0 && dientes.every(esAnterior) ? "I" : "O";
}

/** Pone o quita un diente del texto, conservando el orden en que se eligieron. */
export function alternarDiente(texto: string, fdi: number): string {
  const { dientes } = leerDientes(texto);
  const sig = dientes.includes(fdi) ? dientes.filter((d) => d !== fdi) : [...dientes, fdi];
  return sig.join(", ");
}

// ── Cuentas ────────────────────────────────────────────────────────────────

/**
 * Lo que se teclea en la cantidad de un renglón: solo un entero (revisión t8 de ws1-t12, N-P4).
 * «1.5» se guardaba «1.5 ×» y el presupuesto (`QuoteItem.quantity` es Int) lo redondeaba a 2.
 * Se corta en el primer punto o coma: «1.5» → «1», «2,5» → «2»; lo que no es dígito se va.
 */
export function soloEntero(valor: string): string {
  // Sin ceros a la izquierda, y un «0» suelto no se queda (t8, N3-P3): una cantidad vacía vale 1.
  return valor.split(/[.,]/)[0].replace(/\D/g, "").replace(/^0+/, "");
}

const numero = (v: string): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** La cantidad de un renglón: vacía o menor que 1 vale 1 (nunca se guarda «0 ×», t8 N3-P3). */
export function cantidadDe(r: Pick<Renglon, "cantidad">): number {
  const n = numero(r.cantidad);
  return n >= 1 ? n : 1;
}

/** El precio de un renglón, en centavos exactos: «100.004» es $100 (t8, N3-P8). */
export function precioDe(r: Pick<Renglon, "precio">): number {
  return Math.round(numero(r.precio) * 100) / 100;
}

export function importeRenglon(r: Renglon): number {
  return Math.round(cantidadDe(r) * precioDe(r) * 100) / 100;
}

/** Los renglones que dicen algo (con procedimiento), en orden de fase. */
export function renglonesUtiles(renglones: Renglon[]): Renglon[] {
  return renglones
    .filter((r) => r.procedimiento.trim() !== "")
    .map((r, i) => ({ r, i }))
    .sort((a, b) => FASES.indexOf(a.r.fase) - FASES.indexOf(b.r.fase) || a.i - b.i)
    .map((x) => x.r);
}

export function subtotalesPorFase(renglones: Renglon[]): { fase: Fase; renglones: Renglon[]; subtotal: number }[] {
  const utiles = renglonesUtiles(renglones);
  return FASES
    .map((fase) => {
      const suyos = utiles.filter((r) => r.fase === fase);
      return { fase, renglones: suyos, subtotal: Math.round(suyos.reduce((a, r) => a + importeRenglon(r), 0) * 100) / 100 };
    })
    .filter((f) => f.renglones.length > 0);
}

export function totalProcedimientos(renglones: Renglon[]): number {
  return Math.round(renglonesUtiles(renglones).reduce((a, r) => a + importeRenglon(r), 0) * 100) / 100;
}

/**
 * Sesiones HECHAS de un plan: las que tienen fecha de realizado (`completedAt`). Una sesión sin
 * ella está agendada (planes importados, N8), no hecha: contar `sessions.length` decía «18/18»
 * de un plan con 4 hechas. La usan el Resumen y la pestaña del plan de la ficha (ws1-t5, P10).
 */
export function sesionesHechas(sesiones: ReadonlyArray<{ completedAt?: unknown } | null | undefined> | null | undefined): number {
  return (sesiones ?? []).filter((s) => !!s && !!s.completedAt).length;
}

/** Sin duración en el tarifario se supone una cita corta de sillón. */
export const MINUTOS_POR_DEFECTO = 45;
/** Lo que razonablemente se trabaja en una cita. */
export const MINUTOS_POR_SESION = 60;

/**
 * Sesiones que pide el plan: por fase, los minutos de sillón repartidos en
 * citas de una hora. Cada fase pide al menos una cita (no se mezclan fases en
 * la misma silla: entre ellas hay reevaluación o cicatrización).
 */
export function sesionesSugeridas(renglones: Renglon[]): number {
  let total = 0;
  for (const f of subtotalesPorFase(renglones)) {
    const minutos = f.renglones.reduce((a, r) => {
      const cantidad = r.cantidad.trim() === "" ? 1 : Math.max(1, numero(r.cantidad));
      return a + cantidad * (r.minutos > 0 ? r.minutos : MINUTOS_POR_DEFECTO);
    }, 0);
    total += Math.max(1, Math.ceil(minutos / MINUTOS_POR_SESION));
  }
  return total;
}

// ── Orden clínico: lo que depende de qué ───────────────────────────────────

const ES_ENDODONCIA = /endodon|conducto|pulpotom|pulpectom/i;
const ES_CORONA_O_POSTE = /corona|poste|perno|mu[ñn][oó]n|incrustaci|onlay|inlay|carilla|puente/i;
const ES_EXTRACCION = /extracci|exodon/i;
const ES_IMPLANTE = /implante/i;

export type AvisoOrden =
  | { tipo: "endoAntesDeCorona"; diente: number }
  | { tipo: "cicatrizacionAntesDeImplante"; diente: number };

/**
 * Dos dependencias duras que un plan no puede llevar al revés:
 *  · en un mismo diente, la endodoncia va ANTES que el poste o la corona;
 *  · entre extraer y poner el implante hay cicatrización: no van en la misma fase
 *    (salvo implante inmediato, que el doctor decide: por eso es aviso y no bloqueo).
 */
export function avisosDeOrden(renglones: Renglon[]): AvisoOrden[] {
  const utiles = renglonesUtiles(renglones);
  const avisos: AvisoOrden[] = [];
  const fase = (r: Renglon) => FASES.indexOf(r.fase);
  const dientesDe = (r: Renglon) => leerDientes(r.dientes).dientes;
  const vistos = new Set<string>();
  const avisar = (a: AvisoOrden) => {
    const k = `${a.tipo}:${a.diente}`;
    if (!vistos.has(k)) { vistos.add(k); avisos.push(a); }
  };

  for (const a of utiles) {
    for (const b of utiles) {
      if (a === b) continue;
      const comunes = dientesDe(a).filter((d) => dientesDe(b).includes(d));
      for (const diente of comunes) {
        if (ES_ENDODONCIA.test(a.procedimiento) && ES_CORONA_O_POSTE.test(b.procedimiento) && fase(b) < fase(a)) {
          avisar({ tipo: "endoAntesDeCorona", diente });
        }
        if (ES_EXTRACCION.test(a.procedimiento) && ES_IMPLANTE.test(b.procedimiento) && fase(b) <= fase(a)) {
          avisar({ tipo: "cicatrizacionAntesDeImplante", diente });
        }
      }
    }
  }
  return avisos;
}

// ── El texto que se guarda en `description` ────────────────────────────────

export interface Rotulos {
  diagnostico: string;
  pronostico: string;
  total: string;
  alternativa: string;
  notas: string;
  por: string;
  fase: (f: Fase) => string;
  pronosticoValor: (p: Exclude<Pronostico, "">) => string;
  dinero: (n: number) => string;
  /**
   * La ventana de hoy escribe los precios EXACTOS (`dineroExacto`, con centavos cuando los hay) y
   * lo deja dicho con `MARCA_EXACTO` en la línea del total (ws1-t12, t8 N3-P2). Sin esto, el texto
   * es como el de antes.
   */
  exacto?: boolean;
}

/**
 * La marca de «precios exactos»: un espacio duro (U+00A0) justo después de «Total de
 * procedimientos:». Se ve igual que un espacio en pantalla, en la ventana de editar y en el PDF
 * del expediente (está en WinAnsi, la Helvetica lo pinta), y solo la escribe la ventana de hoy.
 * Un plan sin ella es de los de antes, cuyo texto redondeaba los precios a pesos.
 */
export const MARCA_EXACTO = "\u00a0";

/** Con lo que empieza una descripción escrita por esta ventana. */
export const MARCA_PLAN = "▸ ";

export function esDescripcionDePlan(descripcion: string | null | undefined): boolean {
  return !!descripcion && descripcion.startsWith(MARCA_PLAN);
}

/**
 * Lo que cabe en la TARJETA del plan (ws1-t10): antes se enseñaba solo el primer renglón del texto
 * y, en un plan sin diagnóstico, ese renglón es la primera fase («Fase I · Higiénica — $6,400»),
 * como si el plan fuera solo eso.
 *  · `texto`: el primer renglón si es diagnóstico o pronóstico (o la descripción de las de antes,
 *    tal cual); null si el plan empieza directo con una fase.
 *  · `fases`: el título de CADA fase con su subtotal, en su orden («Fase II · Correctiva — $5,700»).
 * Un título de fase es un renglón «▸ » sin «:» (diagnóstico, total, alternativa y notas llevan
 * «Rótulo:») cuya siguiente línea con texto es un renglón «• ». No depende de las líneas en blanco:
 * el texto se puede editar a mano en «Editar plan» y alguien puede borrarlas.
 */
export function resumenDeDescripcion(descripcion: string): { texto: string | null; fases: string[] } {
  if (!esDescripcionDePlan(descripcion)) return { texto: descripcion, fases: [] };
  const lineas = descripcion.split("\n").map((l) => l.trim());
  const siguienteConTexto = (i: number) => lineas.slice(i + 1).find((l) => l !== "") ?? "";
  const esTituloDeFase = (i: number) =>
    lineas[i].startsWith(MARCA_PLAN.trim()) && !lineas[i].includes(":") && siguienteConTexto(i).startsWith("•");
  const fases = lineas.flatMap((l, i) => (esTituloDeFase(i) ? [l.slice(MARCA_PLAN.length)] : []));
  return { texto: esTituloDeFase(0) ? null : lineas[0].slice(MARCA_PLAN.length), fases };
}

function lineaRenglon(r: Renglon, rot: Rotulos): string {
  const { dientes } = leerDientes(r.dientes);
  const centro = letraCentro(dientes);
  const caras = CARAS.filter((c) => r.caras.includes(c)).map((c) => (c === "O" ? centro : c)).join("");
  const donde = dientes.length > 0 ? ` — ${dientes.join(", ")}${caras ? ` (${caras})` : ""}` : "";
  const cantidad = cantidadDe(r);
  const precio = precioDe(r);
  const cuanto = precio > 0 ? ` · ${cantidad} × ${rot.dinero(precio)} = ${rot.dinero(importeRenglon(r))}` : "";
  const motivo = r.motivo.trim() ? ` · ${rot.por} ${r.motivo.trim()}` : "";
  return `• ${r.procedimiento.trim()}${donde}${cuanto}${motivo}`;
}

/**
 * El plan clínico como texto. Si no se llenó NADA clínico devuelve las notas
 * tal cual —lo mismo que mandaba la ventana de siempre—, de modo que quien
 * usa el plan como hoy guarda exactamente lo de hoy.
 */
export function componerDescripcion(plan: PlanClinico, rot: Rotulos): string {
  const notas = plan.notas.trim();
  const fases = subtotalesPorFase(plan.renglones);
  const hayClinico = plan.diagnostico.trim() || plan.pronostico || fases.length > 0 || plan.alternativa.trim();
  if (!hayClinico) return notas;

  const bloques: string[] = [];
  const cabeza: string[] = [];
  if (plan.diagnostico.trim()) cabeza.push(`${MARCA_PLAN}${rot.diagnostico}: ${plan.diagnostico.trim()}`);
  if (plan.pronostico) cabeza.push(`${MARCA_PLAN}${rot.pronostico}: ${rot.pronosticoValor(plan.pronostico)}`);
  if (cabeza.length > 0) bloques.push(cabeza.join("\n"));

  for (const f of fases) {
    const titulo = `${MARCA_PLAN}${rot.fase(f.fase)}${f.subtotal > 0 ? ` — ${rot.dinero(f.subtotal)}` : ""}`;
    bloques.push([titulo, ...f.renglones.map((r) => lineaRenglon(r, rot))].join("\n"));
  }
  const total = totalProcedimientos(plan.renglones);
  if (fases.length > 0 && total > 0) bloques.push(`${MARCA_PLAN}${rot.total}:${rot.exacto ? MARCA_EXACTO : " "}${rot.dinero(total)}`);
  if (plan.alternativa.trim()) bloques.push(`${MARCA_PLAN}${rot.alternativa}: ${plan.alternativa.trim()}`);
  if (notas) bloques.push(`${MARCA_PLAN}${rot.notas}: ${notas}`);
  return bloques.join("\n\n");
}

// ── Del odontograma al plan ────────────────────────────────────────────────

/**
 * Los hallazgos del odontograma que PIDEN tratamiento (la lista de problemas
 * de la que nace un plan) y la fase en la que de entrada se atienden. Sale de
 * LA lista compartida (`CONDICIONES_CLINICAS` de `sugerir-procedimiento.ts`),
 * la misma de la que sale lo que cobra «Completar consulta» (ws1-t5): lo que
 * no está aquí es trabajo ya hecho (restauraciones, coronas, implantes) o un
 * dato que no se trata por sí solo.
 */
export const HALLAZGO_FASE: Record<string, Fase> = fasesDeHallazgos();

export interface EntradaOdontograma {
  toothNumber: number;
  surface: string | null;
  conditionId: string;
  /** Rojo/azul (ws1-t6): `por_hacer` = marcado en rojo, sale como procedimiento del plan. */
  estado?: string | null;
  /** Cuándo se marcó (ISO; `createdAt` de la marca, o `updatedAt`). Sin ella = lo de la consulta aún sin guardar. */
  marcadaEn?: string | null;
}

export interface Hallazgo {
  clave: string;
  diente: number;
  caras: string[];
  conditionId: string;
  fase: Fase;
  /** Una marca ROJA del odontograma (ws1-t6): el procedimiento ya está decidido (resina, corona…). */
  porHacer?: boolean;
  /**
   * El hallazgo llegó en AZUL: «Realizado» o «De otra clínica (previo)» (ws1-t10, decisión 3 de
   * Rafael del 24-nov). P. ej. un «Ausente» de otra clínica: se sigue ofreciendo (implante…), pero
   * no entra con «Agregar todo»; el doctor lo agrega a mano si quiere (`chipsParaAgregarTodo`).
   */
  previo?: boolean;
  /**
   * Cuándo se marcó (la más nueva de sus caras), solo si TODAS traen fecha (ws1-t6 v5): una fila
   * hecha en otro plan tapa el chip solo si se hizo después (`ya-en-planes.ts`).
   */
  marcadaEn?: string;
}

/**
 * Cuándo se marcó una marca, tal como la devuelve `GET /api/odontogram` (ws1-t6 v5/v6): una ROJA,
 * desde que pasó a «por hacer» (`estadoDesde`, si la base lo guarda); lo demás, cuando se creó.
 * Cambiar el color o la nota no mueve `createdAt`; repintar en rojo sí mueve `estadoDesde`.
 */
export function fechaDeMarca(e: { estado?: string | null; estadoDesde?: string | null; createdAt?: string | null; updatedAt?: string | null }): string | null {
  if (e.estado === "por_hacer" && e.estadoDesde) return e.estadoDesde;
  return e.createdAt ?? e.updatedAt ?? null;
}

/**
 * Un hallazgo por (diente, condición), con sus caras juntas: «16 · MO · Caries». Las marcas de
 * procedimiento en ROJO («por hacer», ws1-t6) entran también, como lo que el doctor ya decidió
 * hacer: «16 · O · Resina» (`porHacer: true`, clave `16:restoration`).
 */
export function hallazgosPorTratar(entradas: EntradaOdontograma[]): Hallazgo[] {
  const mapa = new Map<string, Hallazgo>();
  const sinFecha = new Set<string>();
  for (const e of entradas) {
    // Realizado o previo (azul): ya está hecho, no es un problema por tratar (p. ej. «Extracción indicada» en azul).
    if ((e.estado === "hecho" || e.estado === "previo") && CLAVE_DE_MARCA[e.conditionId]) continue;
    const porHacer = e.estado === "por_hacer" && !!CLAVE_DE_MARCA[e.conditionId];
    const fase = porHacer ? FASE_DE_PROCEDIMIENTO[CLAVE_DE_MARCA[e.conditionId]] : HALLAZGO_FASE[e.conditionId];
    if (!fase || !esFdi(e.toothNumber)) continue;
    const clave = `${e.toothNumber}:${e.conditionId}`;
    const h = mapa.get(clave) ?? { clave, diente: e.toothNumber, caras: [], conditionId: e.conditionId, fase, ...(porHacer ? { porHacer } : {}) };
    // Un hallazgo en azul (realizado / de otra clínica) se ofrece, pero no se agrega solo (ws1-t10).
    if (e.estado === "hecho" || e.estado === "previo") h.previo = true;
    if (e.surface && (CARAS as readonly string[]).includes(e.surface) && !h.caras.includes(e.surface)) h.caras.push(e.surface);
    // la fecha del hallazgo: la de su cara más nueva; si alguna no la trae, no hay fecha fiable
    const en = e.marcadaEn ? Date.parse(e.marcadaEn) : NaN;
    if (!Number.isFinite(en)) { sinFecha.add(clave); delete h.marcadaEn; }
    else if (!sinFecha.has(clave) && (!h.marcadaEn || en > Date.parse(h.marcadaEn))) h.marcadaEn = new Date(en).toISOString();
    mapa.set(clave, h);
  }
  return [...mapa.values()].sort((a, b) => FASES.indexOf(a.fase) - FASES.indexOf(b.fase) || a.diente - b.diente);
}
