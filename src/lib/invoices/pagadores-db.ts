// «Paga otra persona» (ws1-t10) — la parte con base de datos. Las reglas puras,
// en ./pagadores.ts. El SQL: sql/paga-otra-persona.sql (lo pega Rafael).
//
// UNA sola lista de personas: `ped_guardians` (modelo Guardian). Entran las del
// paciente (tutores de pediatría y las que se den de alta aquí) y los
// RESPONSABLES DE PAGO de sus casos de ortodoncia, aunque ese Guardian se haya
// capturado en un hermano (alta del caso, «persona compartida entre hermanos»).
//
// Las columnas nuevas NO van en schema.prisma a propósito (como
// lib/orthodontics/responsable-fiscal-db.ts): con una columna declarada y el SQL
// sin pegar, cualquier `select` de Guardian o Payment tiraría P2022 en toda la
// app. Van por SQL crudo detrás de una sonda. Sin el SQL:
//   · `estadoPagadores()` dice `activo: false` y la sección lo avisa;
//   · el cobro ignora «¿Quién paga?» y se registra como hoy (a nombre del paciente);
//   · los recibos, Caja y el CFDI salen exactamente como hoy.
//
// clinicId SIEMPRE de la sesión; una persona solo se usa con SU paciente.
// Sin "server-only" a propósito: las pruebas lo cargan con tsx.

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ACTIVE_PLAN_STATUSES } from "@/lib/orthodontics/specialty-kpis";
import { normalizarFiscales, type DatosFiscales } from "@/lib/orthodontics/receptor-responsable";
import { parentescoLegible, parentescoParaFrase, type PagadorDePago, type Parentesco, type PersonaQuePagaDatos } from "./pagadores";

type Tx = Prisma.TransactionClient;
type Db = typeof prisma | Tx;

// ── Sonda ──────────────────────────────────────────────────────────────────

let sonda: { activo: boolean; at: number } | null = null;
const TTL_MS = 60_000;

/**
 * ¿Está pegado sql/paga-otra-persona.sql? (la tabla `payment_payers` y las
 * columnas de `ped_guardians`). Un «sí» se recuerda; un «no», 60 s. Nunca lanza.
 */
export async function estadoPagadores(db: Db = prisma): Promise<{ activo: boolean }> {
  const t = Date.now();
  if (sonda && (sonda.activo || t - sonda.at < TTL_MS)) return { activo: sonda.activo };
  try {
    const filas = await db.$queryRaw<{ tabla: boolean; columnas: bigint | number }[]>`
      SELECT (to_regclass('public.payment_payers') IS NOT NULL) AS tabla,
             (SELECT COUNT(*) FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'ped_guardians'
                 AND column_name IN ('rfcFiscal', 'razonSocialFiscal', 'regimenFiscal', 'cpFiscal', 'relacionDetalle')) AS columnas`;
    const f = filas[0];
    const activo = f?.tabla === true && Number(f?.columnas ?? 0) === 5;
    sonda = { activo, at: t };
    return { activo };
  } catch (e) {
    console.warn("[pagadores] no se pudo comprobar el SQL:", e);
    return { activo: false };
  }
}

/** Solo para pruebas. */
export function _olvidarSondaPagadores(): void {
  sonda = null;
}

// ── La lista ───────────────────────────────────────────────────────────────

export interface PersonaQuePaga {
  id: string;
  nombre: string;
  parentesco: Parentesco | string;
  /** Detalle libre de «otro» («Pareja», «Empresa Acme»). */
  relacion: string;
  /** Ya legible: «Madre», «Pareja»… */
  parentescoTexto: string;
  telefono: string | null;
  correo: string | null;
  fiscales: DatosFiscales;
  /** Es el responsable de pago de un caso de ortodoncia de este paciente. */
  responsableOrtodoncia: boolean;
  /** Se capturó en ESTE paciente (no en un hermano): solo así se puede dar de baja desde aquí. */
  delPaciente: boolean;
  /**
   * rev1 (hallazgo MAYOR 1): tutor principal o responsable legal. De él dependen los
   * destinatarios del aviso de saldo, la factura por correo y el cobro automático
   * (`contactosDeResponsablesDeFacturas`), así que desde Facturación NO se da de baja ni se
   * le cambia teléfono/correo. Nombre, parentesco y fiscales, sí.
   */
  tutorPrincipal: boolean;
}

/**
 * El aviso cuando se intenta tocar lo que no se toca desde aquí (rev2 B: no promete una
 * pantalla que no existe; dónde se edita al tutor sin caso de ortodoncia lo decide Rafael).
 */
export const TEXTO_TUTOR_PRINCIPAL = "A este contacto le llegan los avisos de saldo; su teléfono y correo no se cambian aquí.";
/** El responsable de un caso de ortodoncia sí tiene dónde: el caso. */
export const TEXTO_RESPONSABLE_ORTODONCIA = "A este contacto le llegan los avisos de saldo; su teléfono y correo se cambian en el caso de ortodoncia.";
export const textoTutorPrincipal = (p: { responsableOrtodoncia: boolean }) => (p.responsableOrtodoncia ? TEXTO_RESPONSABLE_ORTODONCIA : TEXTO_TUTOR_PRINCIPAL);

const soloDigitos = (v: string | null | undefined) => String(v ?? "").replace(/[^\d+]/g, "");
const correoIgual = (a: string | null | undefined, b: string | null | undefined) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

const SIN_FISCALES: DatosFiscales = { rfc: "", nombre: "", regimen: "", cp: "" };
const SELECT_GUARDIAN = { id: true, clinicId: true, patientId: true, fullName: true, parentesco: true, phone: true, email: true, principal: true, esResponsableLegal: true, deletedAt: true } as const;

async function extrasDe(clinicId: string, ids: string[], db: Db): Promise<Map<string, { fiscales: DatosFiscales; relacion: string }>> {
  const salida = new Map<string, { fiscales: DatosFiscales; relacion: string }>();
  if (ids.length === 0 || !(await estadoPagadores(db)).activo) return salida;
  const filas = await db.$queryRaw<{ id: string; rfcFiscal: string | null; razonSocialFiscal: string | null; regimenFiscal: string | null; cpFiscal: string | null; relacionDetalle: string | null }[]>`
    SELECT "id", "rfcFiscal", "razonSocialFiscal", "regimenFiscal", "cpFiscal", "relacionDetalle"
      FROM "ped_guardians" WHERE "clinicId" = ${clinicId} AND "id" IN (${Prisma.join(ids)})`;
  for (const f of filas) {
    salida.set(f.id, {
      fiscales: normalizarFiscales({ rfc: f.rfcFiscal ?? "", nombre: f.razonSocialFiscal ?? "", regimen: f.regimenFiscal ?? "", cp: f.cpFiscal ?? "" }),
      relacion: (f.relacionDetalle ?? "").trim(),
    });
  }
  return salida;
}

/**
 * Las personas que pueden pagar por este paciente: sus Guardian vivos + los
 * responsables de pago de sus casos de ortodoncia. Primero los responsables de
 * ortodoncia, luego el tutor principal, luego por nombre.
 */
export async function personasQuePaganDelPaciente(clinicId: string, patientId: string, db: Db = prisma): Promise<PersonaQuePaga[]> {
  if (!clinicId || !patientId) return [];
  const [propios, casos] = await Promise.all([
    db.guardian.findMany({ where: { clinicId, patientId, deletedAt: null }, select: SELECT_GUARDIAN, orderBy: { createdAt: "asc" }, take: 50 }),
    db.orthodonticTreatmentPlan.findMany({
      where: { clinicId, patientId, deletedAt: null, responsibleGuardianId: { not: null } },
      select: { responsibleGuardian: { select: SELECT_GUARDIAN } },
      take: 20,
    }),
  ]);
  const porId = new Map<string, (typeof propios)[number]>();
  for (const g of propios) porId.set(g.id, g);
  const deOrto = new Set<string>();
  for (const c of casos) {
    const g = c.responsibleGuardian;
    // El responsable de OTRA clínica o dado de baja no entra (cinturón: la FK no lo impide).
    if (!g || g.clinicId !== clinicId || g.deletedAt) continue;
    deOrto.add(g.id);
    if (!porId.has(g.id)) porId.set(g.id, g);
  }
  const ids = Array.from(porId.keys());
  const extras = await extrasDe(clinicId, ids, db);
  const lista: (PersonaQuePaga & { principal: boolean })[] = ids.map((id) => {
    const g = porId.get(id)!;
    const x = extras.get(id);
    return {
      id,
      nombre: g.fullName,
      parentesco: String(g.parentesco),
      relacion: x?.relacion ?? "",
      parentescoTexto: parentescoLegible(String(g.parentesco), x?.relacion),
      telefono: g.phone?.trim() || null,
      correo: g.email?.trim() || null,
      fiscales: x?.fiscales ?? SIN_FISCALES,
      responsableOrtodoncia: deOrto.has(id),
      delPaciente: g.patientId === patientId,
      tutorPrincipal: g.principal === true || g.esResponsableLegal === true,
      principal: g.principal === true,
    };
  });
  lista.sort((a, b) =>
    Number(b.responsableOrtodoncia) - Number(a.responsableOrtodoncia) ||
    Number(b.principal) - Number(a.principal) ||
    a.nombre.localeCompare(b.nombre, "es"),
  );
  return lista.map(({ principal: _p, ...resto }) => resto);
}

/** La persona `guardianId` si pertenece a la lista de ESTE paciente (y clínica); si no, null. */
export async function personaDelPaciente(clinicId: string, patientId: string, guardianId: string, db: Db = prisma): Promise<PersonaQuePaga | null> {
  if (!clinicId || !patientId || !guardianId) return null;
  const lista = await personasQuePaganDelPaciente(clinicId, patientId, db);
  return lista.find((p) => p.id === guardianId) ?? null;
}

// ── Alta, edición y baja ──────────────────────────────────────────────────

export type ResultadoPersona = { ok: true; persona: PersonaQuePaga } | { ok: false; error: string; status: number };

const SIN_SQL: ResultadoPersona = { ok: false, error: "«Paga otra persona» todavía no está activado en esta clínica (falta aplicar sql/paga-otra-persona.sql).", status: 409 };

async function escribirExtras(tx: Tx, clinicId: string, id: string, d: PersonaQuePagaDatos): Promise<void> {
  await tx.$executeRaw`
    UPDATE "ped_guardians"
       SET "rfcFiscal" = ${d.fiscales.rfc || null}, "razonSocialFiscal" = ${d.fiscales.nombre || null},
           "regimenFiscal" = ${d.fiscales.regimen || null}, "cpFiscal" = ${d.fiscales.cp || null},
           "relacionDetalle" = ${d.parentesco === "otro" ? d.relacion || null : null}
     WHERE "id" = ${id} AND "clinicId" = ${clinicId}`;
}

/**
 * Da de alta a una persona que paga por el paciente. NO es tutor principal ni
 * responsable legal (`principal`/`esResponsableLegal` en false): así no pasa a
 * ser quien recibe los recordatorios de saldo ni de cita (no está aprobado).
 */
export async function crearPersonaQuePaga(a: { clinicId: string; patientId: string; userId: string; datos: PersonaQuePagaDatos }): Promise<ResultadoPersona> {
  if (!a.clinicId || !a.patientId || !a.userId) return { ok: false, error: "Faltan datos", status: 400 };
  if (!(await estadoPagadores()).activo) return SIN_SQL;
  const paciente = await prisma.patient.findFirst({ where: { id: a.patientId, clinicId: a.clinicId }, select: { id: true } });
  if (!paciente) return { ok: false, error: "Paciente no encontrado", status: 404 };
  const id = await prisma.$transaction(async (tx) => {
    const g = await tx.guardian.create({
      data: {
        clinicId: a.clinicId,
        patientId: a.patientId,
        fullName: a.datos.nombre,
        parentesco: a.datos.parentesco as any,
        phone: a.datos.telefono,
        email: a.datos.correo,
        esResponsableLegal: false,
        principal: false,
        createdBy: a.userId,
      },
      select: { id: true },
    });
    await escribirExtras(tx, a.clinicId, g.id, a.datos);
    return g.id;
  });
  const persona = await personaDelPaciente(a.clinicId, a.patientId, id);
  return persona ? { ok: true, persona } : { ok: false, error: "No se pudo leer a la persona recién creada", status: 500 };
}

/** Edita a una persona de la lista del paciente. No toca `principal` ni `esResponsableLegal`. */
export async function editarPersonaQuePaga(a: {
  clinicId: string; patientId: string; guardianId: string; datos: PersonaQuePagaDatos;
  /** false = el cuerpo no trajo teléfono ni correo (el formulario del tutor principal no los manda): se quedan como están. */
  contactoEnviado?: boolean;
}): Promise<ResultadoPersona & { antes?: PersonaQuePaga }> {
  if (!(await estadoPagadores()).activo) return SIN_SQL;
  const antes = await personaDelPaciente(a.clinicId, a.patientId, a.guardianId);
  if (!antes) return { ok: false, error: "Esta persona no está en la lista de este paciente", status: 404 };
  // rev1 (MAYOR 1): al tutor principal no se le cambian teléfono ni correo desde aquí.
  const enviado = a.contactoEnviado !== false;
  const cambiaContacto = enviado && (soloDigitos(antes.telefono) !== a.datos.telefono || !correoIgual(antes.correo, a.datos.correo));
  if (antes.tutorPrincipal && cambiaContacto) return { ok: false, error: textoTutorPrincipal(antes), status: 409 };
  await prisma.$transaction(async (tx) => {
    await tx.guardian.updateMany({
      where: { id: a.guardianId, clinicId: a.clinicId, deletedAt: null },
      // Del tutor principal se deja su teléfono y correo TAL CUAL (ni el formato se reescribe).
      data: antes.tutorPrincipal || !enviado
        ? { fullName: a.datos.nombre, parentesco: a.datos.parentesco as any }
        : { fullName: a.datos.nombre, parentesco: a.datos.parentesco as any, phone: a.datos.telefono, email: a.datos.correo },
    });
    await escribirExtras(tx, a.clinicId, a.guardianId, a.datos);
  });
  const persona = await personaDelPaciente(a.clinicId, a.patientId, a.guardianId);
  return persona ? { ok: true, persona, antes } : { ok: false, error: "No se pudo leer a la persona", status: 500 };
}

/**
 * Baja LÓGICA (deletedAt), nunca borrado: los recibos viejos siguen diciendo
 * quién pagó (la copia del nombre vive en `payment_payers`). No se da de baja
 * al responsable de un caso de ortodoncia activo (se cambia allí primero) ni a
 * una persona capturada en otro paciente (un hermano): se quitaría también de él.
 */
export async function bajaPersonaQuePaga(a: { clinicId: string; patientId: string; guardianId: string }): Promise<ResultadoPersona> {
  if (!(await estadoPagadores()).activo) return SIN_SQL;
  const persona = await personaDelPaciente(a.clinicId, a.patientId, a.guardianId);
  if (!persona) return { ok: false, error: "Esta persona no está en la lista de este paciente", status: 404 };
  if (persona.tutorPrincipal) return { ok: false, error: textoTutorPrincipal(persona), status: 409 };
  if (!persona.delPaciente) {
    return { ok: false, error: "Esta persona se registró en otro paciente (un hermano): quítala desde ahí o desde el caso de ortodoncia.", status: 409 };
  }
  const casoActivo = await prisma.orthodonticTreatmentPlan.findFirst({
    where: { clinicId: a.clinicId, responsibleGuardianId: a.guardianId, deletedAt: null, status: { in: ACTIVE_PLAN_STATUSES } },
    select: { id: true },
  });
  if (casoActivo) {
    return { ok: false, error: "Es el responsable de pago de un caso de ortodoncia activo: cámbialo primero en el caso.", status: 409 };
  }
  await prisma.guardian.updateMany({ where: { id: a.guardianId, clinicId: a.clinicId, patientId: a.patientId, deletedAt: null }, data: { deletedAt: new Date() } });
  return { ok: true, persona };
}

// ── El pagador de cada cobro ──────────────────────────────────────────────

/**
 * Para el cobro: valida que `guardianId` sea de la lista del paciente y
 * devuelve la COPIA que se guarda con el pago. Sin SQL: null (se cobra como
 * hoy). Con un id que no es de este paciente: error (no se cobra).
 */
export async function pagadorParaCobro(a: { clinicId: string; patientId: string | null; guardianId: string | null }): Promise<{ ok: true; pagador: PagadorDePago | null } | { ok: false; error: string; status: number }> {
  if (!a.guardianId) return { ok: true, pagador: null };
  if (!(await estadoPagadores()).activo) return { ok: true, pagador: null };
  if (!a.patientId) return { ok: false, error: "Esta factura no tiene paciente: no se puede elegir quién paga.", status: 400 };
  const p = await personaDelPaciente(a.clinicId, a.patientId, a.guardianId);
  if (!p) return { ok: false, error: "La persona que paga no es de este paciente (o ya se dio de baja). Vuelve a elegir «¿Quién paga?».", status: 400 };
  return { ok: true, pagador: { guardianId: p.id, nombre: p.nombre, parentesco: parentescoParaFrase(p.parentescoTexto) } };
}

/** Guarda quién pagó estos cobros, DENTRO de la transacción del cobro. Sin pagador no escribe nada. */
export async function guardarPagadorDePagos(tx: Tx, a: { clinicId: string; paymentIds: string[]; pagador: PagadorDePago | null; userId: string }): Promise<void> {
  const ids = Array.from(new Set(a.paymentIds.filter(Boolean)));
  if (!a.pagador || ids.length === 0) return;
  const filas = ids.map((pid) => Prisma.sql`(${pid}, ${a.clinicId}, ${a.pagador!.guardianId}, ${a.pagador!.nombre}, ${a.pagador!.parentesco || null}, ${a.userId})`);
  await tx.$executeRaw`
    INSERT INTO "payment_payers" ("paymentId", "clinicId", "guardianId", "nombre", "parentesco", "createdBy")
    VALUES ${Prisma.join(filas)}
    ON CONFLICT ("paymentId") DO NOTHING`;
}

/** Quién pagó cada uno de estos cobros (solo los que no pagó el paciente). Sin SQL o con un fallo: vacío. */
export async function pagadoresDePagos(clinicId: string, paymentIds: string[], db: Db = prisma): Promise<Map<string, PagadorDePago>> {
  const salida = new Map<string, PagadorDePago>();
  const ids = Array.from(new Set(paymentIds.filter((x) => typeof x === "string" && x)));
  if (!clinicId || ids.length === 0) return salida;
  try {
    if (!(await estadoPagadores(db)).activo) return salida;
    for (let i = 0; i < ids.length; i += 500) {
      const tanda = ids.slice(i, i + 500);
      const filas = await db.$queryRaw<{ paymentId: string; guardianId: string | null; nombre: string; parentesco: string | null }[]>`
        SELECT "paymentId", "guardianId", "nombre", "parentesco" FROM "payment_payers"
         WHERE "clinicId" = ${clinicId} AND "paymentId" IN (${Prisma.join(tanda)})`;
      for (const f of filas) salida.set(f.paymentId, { guardianId: f.guardianId, nombre: f.nombre, parentesco: f.parentesco ?? "" });
    }
  } catch (e) {
    console.warn("[pagadores] no se pudo leer quién pagó:", e);
  }
  return salida;
}

/** Igual, como objeto plano (para mandar al cliente). */
export async function pagadoresDePagosObjeto(clinicId: string, paymentIds: string[]): Promise<Record<string, PagadorDePago>> {
  return Object.fromEntries(await pagadoresDePagos(clinicId, paymentIds));
}

// ── Envío del recibo / CFDI ────────────────────────────────────────────────

export interface ContactoDelPagador {
  nombre: string;
  parentesco: string;
  telefono: string | null;
  correo: string | null;
}

/**
 * A quién más se le ofrece el RECIBO o el CFDI: la persona que pagó (no el
 * paciente), con su teléfono y correo de HOY. Con `paymentId`, la de ese cobro;
 * con `cfdiId`, la del cobro de ese CFDI por pago (o, si es el de la factura
 * completa, la que pagó TODO); sin nada, la del último cobro con dinero de la
 * factura. null = lo pagó el paciente, no hay SQL, o la persona ya no está:
 * quien llama sigue con el responsable de ortodoncia o el paciente, como hoy.
 * Los recordatorios de saldo y de cita NO usan esto. Nunca lanza.
 */
export async function contactoDelPagador(clinicId: string, a: { invoiceId: string; paymentId?: string | null; cfdiId?: string | null }): Promise<ContactoDelPagador | null> {
  if (!clinicId || !a.invoiceId) return null;
  try {
    if (!(await estadoPagadores()).activo) return null;
    let paymentId = a.paymentId ?? null;
    if (!paymentId && a.cfdiId) {
      const filas = await prisma.$queryRaw<{ paymentId: string | null }[]>`
        SELECT "paymentId" FROM "cfdi_records" WHERE "id" = ${a.cfdiId} AND "clinicId" = ${clinicId}`.catch(() => []);
      paymentId = filas[0]?.paymentId ?? null;
    }
    const pagos = await prisma.payment.findMany({
      where: { invoiceId: a.invoiceId, invoice: { clinicId } },
      select: { id: true, method: true, paidAt: true },
      orderBy: { paidAt: "asc" },
    });
    const porPago = await pagadoresDePagos(clinicId, pagos.map((p) => p.id));
    let pagador: PagadorDePago | null = null;
    if (paymentId) pagador = porPago.get(paymentId) ?? null;
    else if (a.cfdiId) {
      // CFDI de la factura completa: solo si TODO lo pagó la misma persona.
      const conDinero = pagos.filter((p) => p.method !== "refund");
      const claves = new Set(conDinero.map((p) => porPago.get(p.id)?.guardianId ?? (porPago.get(p.id) ? `n:${porPago.get(p.id)!.nombre}` : "paciente")));
      pagador = claves.size === 1 && conDinero[0] ? porPago.get(conDinero[0].id) ?? null : null;
    } else {
      const ultimo = [...pagos].reverse().find((p) => p.method !== "refund");
      pagador = ultimo ? porPago.get(ultimo.id) ?? null : null;
    }
    if (!pagador?.guardianId) return null;
    const g = await prisma.guardian.findFirst({ where: { id: pagador.guardianId, clinicId, deletedAt: null }, select: { phone: true, email: true } });
    if (!g) return null;
    return { nombre: pagador.nombre, parentesco: pagador.parentesco, telefono: g.phone?.trim() || null, correo: g.email?.trim() || null };
  } catch (e) {
    console.warn("[pagadores] no se pudo leer el contacto de quien pagó:", e);
    return null;
  }
}

// ── CFDI ───────────────────────────────────────────────────────────────────

/** Los fiscales de una persona de la clínica (vacíos sin SQL o sin captura). */
export async function fiscalesDePersona(clinicId: string, guardianId: string): Promise<DatosFiscales> {
  const x = await extrasDe(clinicId, [guardianId], prisma).catch(() => new Map());
  return x.get(guardianId)?.fiscales ?? SIN_FISCALES;
}

/**
 * Tras timbrar a nombre de quien pagó, sus fiscales se guardan en ELLA (nunca
 * en el paciente). Solo si es de la lista de este paciente.
 */
export async function guardarFiscalesDePersona(a: { clinicId: string; patientId: string; guardianId: string; datos: Partial<DatosFiscales> }): Promise<{ ok: boolean; motivo?: string }> {
  if (!(await estadoPagadores()).activo) return { ok: false, motivo: "sin-sql" };
  const p = await personaDelPaciente(a.clinicId, a.patientId, a.guardianId);
  if (!p) return { ok: false, motivo: "no-es-del-paciente" };
  const d = normalizarFiscales(a.datos);
  const n = await prisma.$executeRaw`
    UPDATE "ped_guardians"
       SET "rfcFiscal" = ${d.rfc || null}, "razonSocialFiscal" = ${d.nombre || null},
           "regimenFiscal" = ${d.regimen || null}, "cpFiscal" = ${d.cp || null}
     WHERE "id" = ${a.guardianId} AND "clinicId" = ${a.clinicId}`;
  return { ok: n > 0 };
}

/** El receptor del CFDI VIGENTE de la factura completa, si ya se timbró (para el aviso del cobro). */
export async function receptorTimbradoDeFactura(clinicId: string, invoiceId: string): Promise<{ nombre: string; rfc: string } | null> {
  try {
    const r = await prisma.cfdiRecord.findFirst({
      where: { clinicId, invoiceId, status: "valid", tipoComprobante: "I" },
      orderBy: { createdAt: "desc" },
      select: { receptor: true },
    });
    const rec = (r?.receptor ?? null) as { nombre?: unknown; legal_name?: unknown; rfc?: unknown; tax_id?: unknown } | null;
    if (!rec) return null;
    const nombre = String(rec.nombre ?? rec.legal_name ?? "").trim();
    const rfc = String(rec.rfc ?? rec.tax_id ?? "").trim();
    return nombre || rfc ? { nombre, rfc } : null;
  } catch {
    return null;
  }
}
