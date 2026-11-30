// «Doctor que cobró» en cada pago (ws1-t11, caso White Smile, 30-nov-2026). Parte PURA: sin Prisma ni red.
// La parte con base de datos: ./doctor-que-cobro-db.ts. El SQL: sql/payment-doctor-que-cobro.sql (lo pega Rafael).
//
// Katy (White Smile): «para nosotros llevar un registro interno necesitamos saber qué doctor le realizó el pago
// al paciente». Rafael aprobó: selector por pago, editable después, SOLO interno.
//
// Reglas (todas aquí, para que pantalla, rutas y pruebas lean las mismas):
//   · POR DEFECTO: el doctor de la factura; si no tiene (o ya no recibe citas), el de la cita de HOY del
//     paciente (un solo doctor; si hoy lo vieron dos, no se adivina); si no, «Sin asignar».
//   · LISTA: usuarios activos de la clínica que reciben citas (RECIBE_CITAS_WHERE, como la nota del doctor).
//   · El cuerpo de un cobro trae `doctorCobroId`: AUSENTE = el servidor aplica el defecto (lo mismo que la
//     pantalla enseña sin tocar); `null` o "" = «Sin asignar»; un id = se valida (misma clínica, activo,
//     recibe citas). Ajeno o basura → 400.
//   · Cobros automáticos (Stripe del portal, Mercado Pago, cobro automático, anticipo pagado en línea),
//     saldo a favor aplicado y reembolsos/traspasos NO guardan doctor: al leerse caen a la regla de siempre
//     (`doctorEfectivoDelPago`: cita de la factura → doctor de la factura). El reembolso no lleva «Cobró».
//   · CAMBIARLO después: ADMIN y SUPER_ADMIN siempre; los demás solo con el permiso «Cambiar el doctor de
//     un pago» (`billing.paymentDoctor`) de Equipo → Permisos. Vale con la factura pagada o la caja
//     cerrada (no toca dinero); en una factura cancelada, no.
//
// ⛔ REGLA DURA: el paciente NUNCA lo ve. No sale en recibos, PDF, portal, WhatsApp, correos, CFDI ni APIs
// públicas. La columna NO está en schema.prisma (así ningún `include: { payments: true }` la lee) y solo la
// leen los archivos internos de la lista blanca de src/lib/dinero/__tests__/pago-doctor-que-cobro.test.ts, que lo fija.

import { hasPermission } from "@/lib/auth/permissions";
import { esIdDeLaBase } from "@/lib/validation/id";

/** La llave de Equipo → Permisos. */
export const PERMISO_CAMBIAR_DOCTOR_DE_PAGO = "billing.paymentDoctor" as const;

/** Métodos de Payment que NO son un cobro de una persona y nunca llevan «Cobró» (reembolso / traspaso). */
export const METODOS_SIN_DOCTOR = ["refund"] as const;

/** De dónde salió el doctor propuesto: lo enseña el selector. */
export type OrigenDoctorQueCobro = "factura" | "cita_de_hoy" | null;

export interface DoctorPropuesto {
  doctorId: string | null;
  origen: OrigenDoctorQueCobro;
}

/**
 * El doctor por defecto de un cobro (PURO): la factura manda; si no, la cita de hoy (un solo doctor); si no,
 * nadie. `validos` = los ids que reciben citas en la clínica (la lista del selector): un doctor que ya no está
 * en ella no se propone, porque el servidor no lo aceptaría.
 */
export function elegirDoctorPorDefecto(args: {
  facturaDoctorId?: string | null;
  doctoresDeHoy?: ReadonlyArray<string | null | undefined>;
  validos: ReadonlySet<string>;
}): DoctorPropuesto {
  const f = args.facturaDoctorId ?? null;
  if (f && args.validos.has(f)) return { doctorId: f, origen: "factura" };
  const hoy = Array.from(new Set((args.doctoresDeHoy ?? []).filter((d): d is string => !!d)));
  if (hoy.length === 1 && args.validos.has(hoy[0])) return { doctorId: hoy[0], origen: "cita_de_hoy" };
  return { doctorId: null, origen: null };
}

/**
 * Lo que pidió el cuerpo de un cobro. Un solo tipo y no una unión: el repo compila sin `strict` y una unión
 * no se estrecha por su booleano.
 */
export interface DoctorPedido {
  /** No vino `doctorCobroId`: el servidor pone el defecto. */
  omitido: boolean;
  /** Lo elegido; `null` = «Sin asignar». */
  doctorId: string | null;
  error: string | null;
}

export const MENSAJE_DOCTOR_INVALIDO = "El doctor que cobró no es válido: elige uno de la lista o «Sin asignar».";

/** Lee `doctorCobroId` del cuerpo: ausente = defecto; null/"" = «Sin asignar»; id con forma de la base; lo demás, error. */
export function leerDoctorCobroDelCuerpo(valor: unknown): DoctorPedido {
  if (valor === undefined) return { omitido: true, doctorId: null, error: null };
  if (valor === null || valor === "") return { omitido: false, doctorId: null, error: null };
  if (esIdDeLaBase(valor)) return { omitido: false, doctorId: valor, error: null };
  return { omitido: false, doctorId: null, error: MENSAJE_DOCTOR_INVALIDO };
}

/**
 * Lo que se guarda en `payments."doctorId"`:
 *   · NULL  = nunca se eligió (pagos de antes, automáticos, reembolsos) → cae a la regla de siempre;
 *   · ""    = «Sin asignar» ELEGIDO a mano (no vuelve a caer al doctor de la factura);
 *   · un id = el doctor que cobró.
 */
export const SIN_ASIGNAR_ELEGIDO = "";

/** Lo que va a la columna para lo elegido (`null` = «Sin asignar» elegido). */
export function valorParaGuardar(doctorId: string | null): string {
  return doctorId ?? SIN_ASIGNAR_ELEGIDO;
}

/**
 * El doctor que se ENSEÑA y se CUENTA de un pago: el que se guardó en el pago («Sin asignar» elegido = nadie);
 * si nunca se eligió (pagos de antes, automáticos), la regla de siempre de Caja: el doctor de la cita de la
 * factura y, si no, el de la factura. Así las cifras de los pagos viejos no cambian. Un reembolso no lleva
 * doctor propio: cae a la misma regla (como hoy en el corte).
 */
export function doctorEfectivoDelPago(args: {
  pagoDoctorId?: string | null;
  citaDoctorId?: string | null;
  facturaDoctorId?: string | null;
}): { doctorId: string | null; guardado: boolean } {
  if (args.pagoDoctorId !== null && args.pagoDoctorId !== undefined) return { doctorId: args.pagoDoctorId || null, guardado: true };
  return { doctorId: args.citaDoctorId ?? args.facturaDoctorId ?? null, guardado: false };
}

/** ¿Puede esta persona cambiar el doctor de un pago? ADMIN y SUPER_ADMIN siempre; los demás, con el permiso. */
export function puedeCambiarDoctorDePago(
  user: { role: string; permissionsOverride?: string[] | null } | null | undefined,
): boolean {
  if (!user) return false;
  if (user.role === "SUPER_ADMIN" || user.role === "ADMIN") return true;
  return hasPermission(user, PERMISO_CAMBIAR_DOCTOR_DE_PAGO);
}

export const MENSAJE_SIN_PERMISO_DOCTOR_DE_PAGO =
  "No tienes permiso para cambiar el doctor de un pago. Pídeselo al administrador (Equipo → Permisos).";

/** ¿Se puede cambiar el doctor de este pago? `null` = sí; si no, el porqué. */
export function motivoParaNoCambiar(args: { estadoFactura: string; metodo: string }): string | null {
  if (args.estadoFactura === "CANCELLED") return "La factura está cancelada: el doctor de sus pagos ya no se cambia.";
  if ((METODOS_SIN_DOCTOR as readonly string[]).includes(args.metodo)) return "Un reembolso no lleva doctor que cobró.";
  return null;
}

/** «Mariana Cortés» o «Sin asignar». */
export function nombreODefecto(nombre: string | null | undefined): string {
  const n = String(nombre ?? "").trim();
  return n || "Sin asignar";
}

/** Lo que se añade a la frase de Movimientos de un cobro: « · cobró Mariana Cortés» (nada si no hay doctor). */
export function textoDoctorEnMovimiento(nombre: string | null | undefined): string {
  const n = String(nombre ?? "").trim();
  return n ? ` · cobró ${n}` : "";
}

/** La frase del cambio en Movimientos: «Cambió el doctor del pago de $500.00 del 3 nov 2026: A → B». */
export function textoCambioDeDoctor(args: { monto: string; fecha: string; antes: string | null; despues: string | null }): string {
  return `Cambió el doctor del pago de ${args.monto} del ${args.fecha}: ${nombreODefecto(args.antes)} → ${nombreODefecto(args.despues)}`;
}
