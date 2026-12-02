// «Doctor que cobró» en cada pago (ws1-t11, caso White Smile, 30-nov-2026). Parte PURA: sin Prisma ni red.
// La parte con base de datos: ./doctor-que-cobro-db.ts. El SQL: sql/payment-doctor-que-cobro.sql (lo pega Rafael).
//
// Katy (White Smile): «para nosotros llevar un registro interno necesitamos saber qué doctor le realizó el pago
// al paciente». Rafael aprobó: selector por pago, editable después, SOLO interno.
//
// Reglas (todas aquí, para que pantalla, rutas y pruebas lean las mismas):
//   · POR DEFECTO (arreglos 1, m1/m3/m4 — UNA regla en pantalla, servidor y Caja): el doctor que Caja le
//     pondría hoy a ese cobro: el de la CITA de la factura → el de la FACTURA → el de la cita de HOY del
//     paciente (un solo doctor; si hoy lo vieron dos, no se adivina) → «Sin asignar». Solo se propone a quien
//     está en la lista (recibe citas).
//   · LISTA: usuarios activos de la clínica que reciben citas (RECIBE_CITAS_WHERE, como la nota del doctor).
//   · Mientras el selector está pintado, la pantalla manda SIEMPRE lo que enseña (`doctorCobroId`): lo que
//     se ve = lo que se guarda. `null` o "" = «Sin asignar»; un id = se valida (misma clínica, activo,
//     recibe citas). Ajeno o basura → 400.
//   · SABINA (decisión del gerente, rev2 m-n1): igual que el selector pintado. Su tarjeta de cobro DICE el
//     doctor (la misma regla) y ejecutar lo manda: lo que dijo la tarjeta = lo que se guarda (se escribe
//     aunque coincida con lo que Caja calcularía sola).
//   · AUSENTE (rutas llamadas sin selector ni tarjeta) = el servidor aplica la misma regla; si coincide con lo
//     que Caja ya calcula sola (cita → factura), NO escribe nada (NULL sigue a la regla de siempre); si sale
//     de la cita de hoy, lo guarda.
//   · Cobros automáticos (Stripe del portal, Mercado Pago, cobro automático, anticipo pagado en línea),
//     saldo a favor aplicado («anticipo», m2) y reembolsos/traspasos NO guardan doctor: al leerse caen a la regla de siempre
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

/**
 * Métodos de Payment que NO son un cobro de una persona y nunca llevan «Cobró» ni «Cambiar»: el reembolso o
 * traspaso, y el saldo a favor APLICADO («anticipo», arreglos 1 m2: no es dinero que entre hoy; Caja tampoco
 * lo cuenta como ingreso). Mismo valor que METODO_ANTICIPO de lib/patient-credit-core.
 */
export const METODOS_SIN_DOCTOR = ["refund", "anticipo"] as const;

/** ¿Este método de Payment lleva doctor que cobró? */
export function llevaDoctor(metodo: string | null | undefined): boolean {
  return !(METODOS_SIN_DOCTOR as readonly string[]).includes(String(metodo ?? ""));
}

/** De dónde salió el doctor propuesto: lo enseña el selector. `cita` = la cita ligada a la factura. */
export type OrigenDoctorQueCobro = "cita" | "factura" | "cita_de_hoy" | null;

export interface DoctorPropuesto {
  doctorId: string | null;
  origen: OrigenDoctorQueCobro;
}

/**
 * El doctor por defecto de un cobro (PURO), la misma regla que Caja: la cita de la factura → la factura → la
 * cita de hoy (un solo doctor) → nadie. `validos` = los ids que reciben citas en la clínica (la lista del
 * selector): un doctor que ya no está en ella no se propone, porque el servidor no lo aceptaría.
 */
export function elegirDoctorPorDefecto(args: {
  citaDoctorId?: string | null;
  facturaDoctorId?: string | null;
  doctoresDeHoy?: ReadonlyArray<string | null | undefined>;
  validos: ReadonlySet<string>;
}): DoctorPropuesto {
  const c = args.citaDoctorId ?? null;
  if (c && args.validos.has(c)) return { doctorId: c, origen: "cita" };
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
  if (args.metodo === "anticipo") return "El saldo a favor aplicado no es un cobro: no lleva doctor que cobró.";
  if (!llevaDoctor(args.metodo)) return "Un reembolso no lleva doctor que cobró.";
  return null;
}

/**
 * Sin `doctorCobroId` en el cuerpo (Sabina, rutas sin selector): ¿hace falta ESCRIBIR el defecto? No, si es
 * justo lo que Caja ya calcula sola para un pago sin doctor (cita de la factura → factura): NULL sigue a esa
 * regla y no congela nada. Sí, si salió de la cita de hoy (Caja no lo sabría).
 */
export function hayQueGuardarElDefecto(args: { sugeridoId: string | null; citaDoctorId?: string | null; facturaDoctorId?: string | null }): boolean {
  if (!args.sugeridoId) return false;
  return args.sugeridoId !== (args.citaDoctorId ?? args.facturaDoctorId ?? null);
}

/**
 * Lo que una ventana de cobro suma a su cuerpo (arreglos 1, m3/m4): con el selector PINTADO, SIEMPRE lo que
 * enseña (`""` = «Sin asignar» → `null`), se haya tocado o no; sin pintar (o sin el SQL), nada: el servidor
 * aplica la misma regla.
 */
export function cuerpoDelCobro(args: { activo: boolean; pintado: boolean; valor: string }): { doctorCobroId?: string | null } {
  if (!args.activo || !args.pintado) return {};
  return { doctorCobroId: args.valor || null };
}

/**
 * Abono al plan (arreglos 1, m3): con qué nota se propone el doctor = la que DE VERDAD recibe el dinero (la
 * primera del reparto; sin monto aún, la primera abierta). Si el abono toca varias notas no hay un solo
 * doctor que enseñar: sin selector, y cada pago se apunta con la regla de su nota.
 */
export function notaDelSelectorDeAbono(reparto: ReadonlyArray<{ invoiceId: string }>, primeraAbierta: string | null): { invoiceId: string | null; variasNotas: boolean } {
  if (reparto.length > 1) return { invoiceId: reparto[0].invoiceId, variasNotas: true };
  return { invoiceId: reparto[0]?.invoiceId ?? primeraAbierta ?? null, variasNotas: false };
}

/**
 * «Cambiar» el doctor de un pago (arreglos 1, m8): abre con el doctor ACTUAL aunque ya no reciba citas (una
 * opción deshabilitada que lo dice) y «Guardar» no se enciende hasta que se elige algo distinto. Así un
 * «Guardar» sin mirar nunca borra la atribución.
 */
export function editorDeCambio(args: { actualId: string | null; doctores: ReadonlyArray<{ id: string }> ; elegido: string }): { actualFueraDeLista: boolean; puedeGuardar: boolean } {
  const actual = args.actualId ?? "";
  return {
    actualFueraDeLista: !!actual && !args.doctores.some((d) => d.id === actual),
    puedeGuardar: args.elegido !== actual,
  };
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
