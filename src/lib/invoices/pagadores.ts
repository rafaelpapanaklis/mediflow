// ═══════════════════════════════════════════════════════════════════════════
// «PAGA OTRA PERSONA» (ws1-t10, aprobado por Rafael): quién paga cada cobro.
//
// A veces quien paga un tratamiento NO es el paciente (mamá, papá, pareja,
// empresa). Esas personas viven en UNA sola lista: el modelo Guardian
// (`ped_guardians`), la misma que usan el responsable de pago de ortodoncia y
// los tutores de pediatría. Cada cobro guarda quién lo pagó en `payment_payers`
// (referencia a la persona + COPIA de su nombre y parentesco al momento del
// pago: el recibo de ayer no cambia si mañana la editan o la dan de baja).
//
// PURO: sin Prisma, sin React, sin servidor. Lo usan las rutas, la ficha, el
// PDF y las pruebas. El SQL que lo activa: sql/paga-otra-persona.sql.
// ═══════════════════════════════════════════════════════════════════════════

import { labelParentesco } from "@/lib/consent/default-signer";
import { normalizarRfc } from "@/lib/invoices/cfdi-reglas";
import { errorDeReceptor } from "@/lib/cfdi/receptor";
import { normalizarFiscales, type DatosFiscales } from "@/lib/orthodontics/receptor-responsable";

/** Los valores del enum `PedGuardianRelationship` (no se inventa ninguno: sin ALTER TYPE). */
export const PARENTESCOS = [
  "madre", "padre", "tutor_legal", "abuelo", "abuela", "tio", "tia", "hermano", "hermana", "otro",
] as const;
export type Parentesco = (typeof PARENTESCOS)[number];

export function esParentesco(v: unknown): v is Parentesco {
  return typeof v === "string" && (PARENTESCOS as readonly string[]).includes(v);
}

const PARENTESCO_EN: Record<Parentesco, string> = {
  madre: "Mother", padre: "Father", tutor_legal: "Legal guardian", abuelo: "Grandfather", abuela: "Grandmother",
  tio: "Uncle", tia: "Aunt", hermano: "Brother", hermana: "Sister", otro: "Other",
};

/** Largo máximo de lo que se teclea (lo mismo valida el servidor). */
export const MAX_NOMBRE = 120;
export const MAX_RELACION = 60;

/**
 * Cómo se lee el parentesco: con «otro» y un detalle («Pareja», «Empresa
 * Acme»), el detalle; si no, la palabra del catálogo. En minúsculas para la
 * frase del recibo («María (madre)»); la pantalla la capitaliza.
 */
export function parentescoLegible(parentesco: string | null | undefined, detalle?: string | null, locale?: string | null): string {
  const d = (detalle ?? "").trim();
  const p = String(parentesco ?? "").trim();
  if (d && (p === "otro" || !p)) return d;
  if (!p) return "";
  const en = typeof locale === "string" && locale.toLowerCase().startsWith("en");
  if (en && esParentesco(p)) return PARENTESCO_EN[p];
  if (p === "otro") return d;
  return labelParentesco(p);
}

/** Las palabras del catálogo (es y en), en minúsculas: solo ESAS se escriben en minúsculas en las frases. */
const PALABRAS_DEL_CATALOGO = new Set(
  PARENTESCOS.flatMap((p) => [labelParentesco(p), PARENTESCO_EN[p]]).map((x) => x.toLowerCase()),
);

/**
 * El parentesco para una frase («María (madre)»): las palabras del catálogo en
 * minúsculas; el detalle libre de «otro» TAL COMO SE TECLEÓ («Empresa ACME
 * S.A. de C.V.», no «empresa acme s.a. de c.v.») — rev1, hallazgo 5.
 */
export function parentescoParaFrase(parentesco?: string | null): string {
  const par = (parentesco ?? "").trim();
  return PALABRAS_DEL_CATALOGO.has(par.toLowerCase()) ? par.toLowerCase() : par;
}

/** «María Pérez (madre)», «Acme (Empresa ACME S.A.)», o solo el nombre. */
export function nombreYParentesco(nombre: string, parentesco?: string | null): string {
  const par = parentescoParaFrase(parentesco);
  return par ? `${nombre} (${par})` : nombre;
}

/**
 * ¿Con quién sale un envío por `canal`? Con quien pagó SOLO si tiene ese canal;
 * si no, el respaldo de siempre (el responsable de ortodoncia; sin él, quien
 * llama cae al paciente) — rev1, hallazgo 2.
 */
export function contactoConCanal<T extends { telefono?: string | null; correo?: string | null }>(
  pagador: T | null | undefined,
  respaldo: T | null | undefined,
  canal: "telefono" | "correo",
): T | null {
  const tiene = (x: T | null | undefined) => !!(canal === "telefono" ? x?.telefono : x?.correo)?.trim();
  if (pagador && tiene(pagador)) return pagador;
  return respaldo ?? null;
}

const comparable = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Tras timbrar, ¿los fiscales se guardan en la persona que pagó? Solo si lo
 * timbrado SIGUE SIENDO DE ELLA (rev1 #3 + rev2 A):
 *  - el RFC timbrado es el que tenía guardado (y se precargó); o
 *  - no tenía RFC guardado y la razón social timbrada es su nombre o su razón social.
 * Nunca el RFC del paciente ni uno genérico. Si la recepcionista cambió el receptor
 * a otra persona (el paciente sin RFC capturado, el papá…), no se guarda nada.
 */
export function guardarFiscalesEnPersona(a: {
  /** Lo timbrado. */
  timbrado: { rfc: string; nombre?: string | null };
  /** La persona como estaba antes de timbrar (lo que se precargó). */
  persona: { nombre: string; fiscales?: Partial<DatosFiscales> | null };
  rfcPaciente?: string | null;
}): boolean {
  const rfc = normalizarRfc(a.timbrado.rfc);
  if (!rfc || rfc === "XAXX010101000" || rfc === "XEXX010101000") return false;
  if (rfc === normalizarRfc(a.rfcPaciente ?? "")) return false;
  const rfcGuardado = normalizarRfc(a.persona.fiscales?.rfc ?? "");
  if (rfcGuardado) return rfc === rfcGuardado;
  const nombre = comparable(a.timbrado.nombre);
  if (!nombre) return false;
  return nombre === comparable(a.persona.nombre) || (!!comparable(a.persona.fiscales?.nombre) && nombre === comparable(a.persona.fiscales?.nombre));
}

// ── Ids ────────────────────────────────────────────────────────────────────
// Los ids de la base no tienen una sola forma: uuid, cuid, cuid2 y también ids
// escritos a mano (`prueba-orto-pac-02`, `demo-altabrisa-patient-01`…). Validar
// una forma concreta tiraba «Paciente inválido» con datos buenos. Aquí solo se
// descarta lo que no puede ser un id (vacío, espacios, comillas, barras, >64);
// la protección real es que toda consulta filtra por el clinicId de la sesión.
const ID_SEGURO = /^[A-Za-z0-9_-]{1,64}$/;

export function esIdDePersona(v: unknown): v is string {
  return typeof v === "string" && ID_SEGURO.test(v);
}

/**
 * Lo que llega del cobro como «¿Quién paga?»: vacío / "paciente" / null = el
 * paciente (lo de siempre). Un id = esa persona. Cualquier otra cosa = error
 * (no se cobra a nombre de alguien que no se pudo reconocer).
 */
export function leerPagadorDelCuerpo(v: unknown): { ok: true; guardianId: string | null } | { ok: false; error: string } {
  if (v === undefined || v === null || v === "" || v === "paciente") return { ok: true, guardianId: null };
  if (esIdDePersona(v)) return { ok: true, guardianId: v };
  return { ok: false, error: "La persona que paga no es válida. Vuelve a elegir «¿Quién paga?»." };
}

// ── Alta / edición ────────────────────────────────────────────────────────

export interface PersonaQuePagaEntrada {
  nombre?: unknown;
  parentesco?: unknown;
  relacion?: unknown;
  telefono?: unknown;
  correo?: unknown;
  rfc?: unknown;
  razonSocial?: unknown;
  regimen?: unknown;
  cp?: unknown;
}

export interface PersonaQuePagaDatos {
  nombre: string;
  parentesco: Parentesco;
  /** Detalle libre («Pareja», «Empresa Acme»). Solo se guarda con el SQL. */
  relacion: string;
  /** "" = sin teléfono (la columna de Guardian es NOT NULL). */
  telefono: string;
  correo: string | null;
  fiscales: DatosFiscales;
}

const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RFC_FORMA = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;

const s = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * Valida lo tecleado en «Paga otra persona». Nombre obligatorio; lo demás
 * opcional. Los fiscales se validan COMO el receptor del CFDI
 * (`lib/cfdi/receptor.ts`): RFC con forma de RFC, CP de cinco dígitos y, si
 * vienen RFC y régimen, que el régimen aplique a ese tipo de persona.
 */
export function validarPersonaQuePaga(e: PersonaQuePagaEntrada): { ok: true; datos: PersonaQuePagaDatos } | { ok: false; error: string; campo: string } {
  const nombre = s(e.nombre, MAX_NOMBRE).replace(/\s+/g, " ");
  if (nombre.length < 2) return { ok: false, error: "Escribe el nombre de la persona que paga.", campo: "nombre" };
  const parentesco: Parentesco = esParentesco(e.parentesco) ? e.parentesco : "otro";
  const relacion = s(e.relacion, MAX_RELACION);
  const telefono = s(e.telefono, 30).replace(/[^\d+]/g, "");
  if (telefono && telefono.replace(/\D/g, "").length < 7) return { ok: false, error: "El teléfono no parece completo.", campo: "telefono" };
  const correo = s(e.correo, 160).toLowerCase() || null;
  if (correo && !CORREO.test(correo)) return { ok: false, error: "El correo no es válido.", campo: "correo" };

  const fiscales = normalizarFiscales({
    rfc: normalizarRfc(e.rfc),
    nombre: s(e.razonSocial, 250),
    regimen: s(e.regimen, 10),
    cp: s(e.cp, 10),
  });
  if (fiscales.rfc && !RFC_FORMA.test(fiscales.rfc)) {
    return { ok: false, error: "El RFC no tiene la forma de un RFC (12 caracteres empresa, 13 persona física).", campo: "rfc" };
  }
  if (typeof e.cp === "string" && e.cp.trim() && !/^\d{5}$/.test(fiscales.cp)) {
    return { ok: false, error: "El código postal fiscal es de cinco dígitos.", campo: "cp" };
  }
  if (fiscales.rfc && fiscales.regimen) {
    const err = errorDeReceptor({ rfc: fiscales.rfc, regimenFiscal: fiscales.regimen }, "");
    if (err) return { ok: false, error: err.replace(/del paciente/g, "de esta persona"), campo: "regimen" };
  }
  return { ok: true, datos: { nombre, parentesco, relacion, telefono, correo, fiscales } };
}

// ── Lo que sale en el recibo ──────────────────────────────────────────────

/** Quién pagó un cobro, tal como se guardó AL COBRAR (copia, no la persona de hoy). */
export interface PagadorDePago {
  guardianId: string | null;
  nombre: string;
  /** Ya legible («madre», «Pareja»…) o vacío. */
  parentesco: string;
}

/**
 * La frase del comprobante: «Recibimos pagos de María Pérez (madre) por
 * $1,500.00 y de Juan Pérez (padre) por $200.00, por el tratamiento de Luis
 * Pérez.» Dice «pagos» porque suma lo COBRADO a cada persona (no es un neto:
 * los reembolsos van en su propio renglón y no se restan aquí — rev1, hallazgo 4).
 * Sin nadie (todo lo pagó el paciente) devuelve null: el recibo sale EXACTAMENTE
 * como hoy, sin esta línea.
 */
export function fraseRecibimosPagosDe(personas: ReadonlyArray<{ pagador: PagadorDePago; monto?: string | null }>, paciente: string): string | null {
  const partes = personas
    .filter((x) => x.pagador?.nombre?.trim())
    .map((x, i) => `${i === 0 ? "" : "de "}${nombreYParentesco(x.pagador.nombre.trim(), x.pagador.parentesco)}${x.monto ? ` por ${x.monto}` : ""}`);
  if (partes.length === 0) return null;
  const lista = partes.length === 1 ? partes[0] : `${partes.slice(0, -1).join(", ")} y ${partes[partes.length - 1]}`;
  return `Recibimos pagos de ${lista}, por el tratamiento de ${paciente}.`;
}

/** Una sola persona (atajo de la de arriba). */
export function textoRecibimosDe(a: { pagador: PagadorDePago | null | undefined; paciente: string; monto?: string | null }): string | null {
  return a.pagador ? fraseRecibimosPagosDe([{ pagador: a.pagador, monto: a.monto }], a.paciente) : null;
}

/** Lo que se ve junto a un pago en la ficha, en Caja y en el comprobante: «Pagó: María Pérez (madre)». */
export function textoPagoDe(p: PagadorDePago | null | undefined): string | null {
  if (!p || !p.nombre.trim()) return null;
  return `Pagó: ${nombreYParentesco(p.nombre.trim(), p.parentesco)}`;
}

/** Lo que se añade a la frase de Movimientos de un cobro: « (pagó María Pérez, madre)», o "" si pagó el paciente. */
export function textoPagadorEnMovimiento(p: PagadorDePago | null | undefined): string {
  if (!p || !p.nombre.trim()) return "";
  const par = parentescoParaFrase(p.parentesco);
  return ` (pagó ${p.nombre.trim()}${par ? `, ${par}` : ""})`;
}

/**
 * ¿Quién pagó la factura? Solo cuentan los cobros con dinero (no reembolsos
 * ni traspasos). "paciente" = todos los pagó el paciente (o no hay datos);
 * una persona = TODOS los pagó esa misma persona; "varios" = mezcla. Lo usa
 * el CFDI de la factura completa para saber a nombre de quién precargarlo.
 */
export function pagadorDeLaFactura(
  pagos: ReadonlyArray<{ id: string; method: string }>,
  porPago: ReadonlyMap<string, PagadorDePago> | Record<string, PagadorDePago | undefined>,
): { tipo: "paciente" } | { tipo: "persona"; pagador: PagadorDePago } | { tipo: "varios"; nombres: string[] } {
  const leer = (id: string): PagadorDePago | undefined =>
    porPago instanceof Map ? porPago.get(id) : (porPago as Record<string, PagadorDePago | undefined>)[id];
  const conDinero = pagos.filter((p) => p.method !== "refund");
  if (conDinero.length === 0) return { tipo: "paciente" };
  const claves = new Set<string>();
  const nombres: string[] = [];
  let unico: PagadorDePago | null = null;
  for (const p of conDinero) {
    const x = leer(p.id);
    const clave = x ? (x.guardianId ?? `nombre:${x.nombre}`) : "paciente";
    if (!claves.has(clave)) {
      claves.add(clave);
      nombres.push(x ? nombreYParentesco(x.nombre, x.parentesco) : "el paciente");
    }
    if (x) unico = x;
  }
  if (claves.size === 1) return unico ? { tipo: "persona", pagador: unico } : { tipo: "paciente" };
  return { tipo: "varios", nombres };
}

/**
 * El pagador de un cobro (o de toda la factura) en la forma que ya entiende la
 * precarga del CFDI (`receptorInicial` de ortodoncia): SUS fiscales si los
 * tiene; si no, al menos su nombre (nunca el RFC del paciente con el nombre de
 * otro). `personas` = la lista de hoy (para sus fiscales); si ya se dio de baja,
 * sale solo con el nombre que se copió al cobrar.
 */
export function responsableDesdePagador(
  pagador: PagadorDePago,
  personas: ReadonlyArray<{ id: string; correo?: string | null; fiscales?: DatosFiscales | null }>,
): { guardianId: string; nombreCompleto: string; parentesco: string; email: string | null; fiscales: DatosFiscales } {
  const hoy = pagador.guardianId ? personas.find((p) => p.id === pagador.guardianId) : undefined;
  return {
    guardianId: pagador.guardianId ?? "",
    nombreCompleto: pagador.nombre,
    parentesco: pagador.parentesco,
    email: hoy?.correo ?? null,
    fiscales: normalizarFiscales(hoy?.fiscales ?? {}),
  };
}

/**
 * Coherencia con el SAT al cobrar: si la factura YA tiene su CFDI (a nombre de
 * X) y este abono lo paga otra persona, el comprobante fiscal no cambia de
 * receptor (no hay complemento de pago a otro RFC). El cobro lo dice en una
 * línea y sigue: el recibo sí sale a nombre de quien pagó. null = nada que avisar.
 */
export function avisoReceptorYaTimbrado(a: { receptorTimbrado: { nombre: string; rfc?: string | null } | null | undefined; pagador: { nombre: string } | null | undefined }): string | null {
  if (!a.receptorTimbrado || !a.pagador) return null;
  const quien = a.receptorTimbrado.nombre?.trim() || a.receptorTimbrado.rfc || "otro receptor";
  if (quien.toLowerCase() === a.pagador.nombre.trim().toLowerCase()) return null;
  return `Esta factura ya está timbrada a nombre de ${quien}: el CFDI no cambia. El recibo de este pago sí sale a nombre de ${a.pagador.nombre}.`;
}
