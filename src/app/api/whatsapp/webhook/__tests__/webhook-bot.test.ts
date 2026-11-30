/**
 * Webhook de WhatsApp de punta a punta — arreglos de la auditoría del bot
 * (ws1-t3: #1, #5, #7, #10, #11, #15, #19, #20).
 *
 * `npm run test:wa-webhook-bot`
 *
 * Se ejecuta el POST DE VERDAD con un payload firmado como lo firma Meta.
 * Dobles: Prisma (en memoria), el envío a Meta, el motor del bot y los efectos
 * laterales (Google, movimientos, anticipos). Nada sale a WhatsApp ni a
 * Anthropic.
 *
 * Para ver el fallo ANTES del arreglo: `WEBHOOK_RUTA=<copia de la ruta vieja>`.
 */
import { before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { WhatsAppApiError } from "@/lib/whatsapp/errors";

const SECRETO = "secreto-de-prueba";
process.env.WHATSAPP_APP_SECRET = SECRETO;
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;

const PNID = "pnid-rafael";
const CLINICA = {
  id: "cl-rafael",
  name: "Rafael Clinica",
  timezone: "America/Mexico_City",
  waPhoneNumberId: PNID,
  waAccessToken: "tok",
  waConnected: true,
};
const OTRA_CLINICA = { ...CLINICA, id: "cl-otra", waPhoneNumberId: "pnid-otra" };
// Un teléfono distinto por prueba: el rate-limit del bot (6/min por
// remitente) es real y se acumularía entre pruebas.
let telN = 0;
let TEL = "5215500000000";

// ── Estado del doble ────────────────────────────────────────────────────────
type Msg = {
  id: string;
  threadId: string;
  direction: "IN" | "OUT";
  body: string;
  externalId: string | null;
  sentAt: Date;
  isInternal: boolean;
  sentById: string | null;
  attachments: unknown;
  deliveryStatus?: string | null;
  errorCode?: number | null;
  errorTitle?: string | null;
};
const e = {
  mensajes: [] as Msg[],
  hilo: { id: "th1", botActive: true as boolean, botState: null as unknown },
  recordatorios: [] as any[],
  citasActualizadas: [] as any[],
  /** WS1-T3 v7 — el estado REAL de la cita al escribir (la clínica pudo cambiarlo tras la lectura). */
  estadoDeLaCita: "SCHEDULED",
  sqlCrudo: [] as string[],
  enviados: [] as Array<{ to: string; body: string; interactive?: any }>,
  interactivoFalla: null as Error | null,
  envioFalla: null as Error | null,
  turnos: [] as Array<{ incomingText: string; botState: unknown; firstName?: string | null; eleccion?: any }>,
  turnoRespuesta: { reply: "respuesta del bot", intent: "SMALLTALK", newBotState: undefined as unknown } as any,
  turnoDemoraMs: 0,
  enCurso: 0,
  maxEnCurso: 0,
  desconectada: [] as string[],
  botConfig: { enabled: true, canBookAppointments: true },
  clinicLookups: [] as unknown[],
  hilosActualizados: [] as any[],
  /** ws1-t2 — Clinic.waBillingOk de CLINICA, y las escrituras que recibió. */
  billingOk: false,
  billingEscrituras: [] as boolean[],
  billingFalla: null as Error | null,
};
let seq = 0;

function coincide(m: Msg, w: any): boolean {
  if (!w) return true;
  if (Array.isArray(w.OR) && !w.OR.some((o: any) => coincide(m, o))) return false;
  if (typeof w.body?.startsWith === "string" && !m.body.startsWith(w.body.startsWith)) return false;
  if (typeof w.externalId?.startsWith === "string" && !(m.externalId ?? "").startsWith(w.externalId.startsWith)) return false;
  if (typeof w.threadId === "string" && m.threadId !== w.threadId) return false;
  if (w.direction && m.direction !== w.direction) return false;
  if (typeof w.body === "string" && m.body !== w.body) return false;
  if (typeof w.externalId === "string" && m.externalId !== w.externalId) return false;
  if (w.externalId?.in && !w.externalId.in.includes(m.externalId)) return false;
  if (w.id?.not && m.id === w.id.not) return false;
  if (w.sentAt?.gt && !(m.sentAt > w.sentAt.gt)) return false;
  if (w.sentAt?.gte && !(m.sentAt >= w.sentAt.gte)) return false;
  if (w.isInternal === false && m.isInternal) return false;
  if (typeof w.deliveryStatus === "string" && m.deliveryStatus !== w.deliveryStatus) return false;
  if (typeof w.errorCode === "number" && m.errorCode !== w.errorCode) return false;
  if (w.attachments && m.attachments != null) return false;
  return true;
}

const prismaFalso = {
  clinic: {
    findUnique: async ({ where }: any) => {
      e.clinicLookups.push(where.waPhoneNumberId);
      if (where.waPhoneNumberId === undefined) throw new Error("findUnique sin clave única (Prisma lanza)");
      if (where.waPhoneNumberId === CLINICA.waPhoneNumberId) return { ...CLINICA, waBillingOk: e.billingOk };
      return [CLINICA, OTRA_CLINICA].find((c) => c.waPhoneNumberId === where.waPhoneNumberId) ?? null;
    },
    // ws1-t2 — solo la usa waBillingOk (billing-ok.ts); respeta el where como Prisma.
    updateMany: async ({ where, data }: any) => {
      if (e.billingFalla) throw e.billingFalla;
      if (where?.id !== CLINICA.id || typeof data?.waBillingOk !== "boolean") return { count: 0 };
      if (typeof where.waBillingOk === "boolean" && where.waBillingOk !== e.billingOk) return { count: 0 };
      e.billingOk = data.waBillingOk;
      e.billingEscrituras.push(data.waBillingOk);
      return { count: 1 };
    },
    // Lo que hace Prisma de verdad con `undefined`: descarta la clave y
    // devuelve la primera fila. Solo lo usa la ruta vieja.
    findFirst: async ({ where }: any) => {
      e.clinicLookups.push(where?.waPhoneNumberId);
      if (where?.waPhoneNumberId === undefined) return CLINICA;
      return [CLINICA, OTRA_CLINICA].find((c) => c.waPhoneNumberId === where.waPhoneNumberId) ?? null;
    },
  },
  inboxMessage: {
    findFirst: async ({ where, orderBy }: any) => {
      const lista = e.mensajes.filter((m) => coincide(m, where));
      return (orderBy?.sentAt === "desc" ? lista.at(-1) : lista[0]) ?? null;
    },
    findMany: async ({ where }: any) => e.mensajes.filter((m) => coincide(m, where)).slice(-10).reverse(),
    count: async () => 0,
    create: async ({ data }: any) => {
      if (data.externalId && e.mensajes.some((m) => m.threadId === data.threadId && m.externalId === data.externalId)) {
        throw new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "x" });
      }
      const m: Msg = {
        id: `m${++seq}`,
        threadId: data.threadId,
        direction: data.direction,
        body: data.body,
        externalId: data.externalId ?? null,
        sentAt: data.sentAt ?? new Date(),
        isInternal: !!data.isInternal,
        sentById: data.sentById ?? null,
        attachments: data.attachments ?? null,
        deliveryStatus: data.deliveryStatus ?? null,
        errorCode: data.errorCode ?? null,
        errorTitle: data.errorTitle ?? null,
      };
      e.mensajes.push(m);
      return { id: m.id };
    },
    update: async ({ where, data }: any) => {
      const m = e.mensajes.find((x) => x.id === where?.id);
      if (m) Object.assign(m, data);
      return {};
    },
  },
  inboxThread: {
    findUnique: async () => ({ botActive: e.hilo.botActive, botState: e.hilo.botState }),
    update: async ({ data }: any) => {
      e.hilosActualizados.push(data);
      if (data.botActive !== undefined) e.hilo.botActive = data.botActive;
      if (data.botState !== undefined) e.hilo.botState = data.botState === Prisma.DbNull ? null : data.botState;
      return {};
    },
  },
  whatsAppReminder: {
    findMany: async () => e.recordatorios,
    updateMany: async () => ({ count: 0 }),
    // ws1-t2 — los 131042 que solo quedan en whatsapp_reminders (billing-ok.ts).
    findFirst: async ({ where }: any) =>
      e.recordatorios.find(
        (r) =>
          r.clinicId === where.clinicId &&
          r.status === where.status &&
          (r.errorMsg ?? "").includes(where.errorMsg?.contains ?? "") &&
          (where.OR ?? []).some((o: any) =>
            o.sentAt?.gte ? r.sentAt && r.sentAt >= o.sentAt.gte : r.sentAt == null && r.createdAt >= o.createdAt.gte,
          ),
      ) ?? null,
  },
  whatsAppBotConfig: { findUnique: async () => e.botConfig },
  appointment: {
    update: async (args: any) => {
      e.citasActualizadas.push(args);
      return {};
    },
    updateMany: async (args: any) => escribirCita(args),
  },
  $transaction: async (fn: any) =>
    fn({ appointment: { update: async (args: any) => (e.citasActualizadas.push(args), {}), updateMany: async (args: any) => escribirCita(args) } }),
  $executeRaw: (strings: TemplateStringsArray) => {
    e.sqlCrudo.push(strings.join("?"));
    return Promise.resolve(1);
  },
};

mock.module("@/lib/prisma", { namedExports: { prisma: prismaFalso } });
mock.module("@/lib/whatsapp", {
  namedExports: {
    sendWhatsAppMessage: async (_p: string, _t: string, to: string, body: string) => {
      if (e.envioFalla) throw e.envioFalla;
      e.enviados.push({ to, body });
      return { messages: [{ id: `wamid.${e.enviados.length}` }] };
    },
    sendWhatsAppInteractive: async (_p: string, _t: string, to: string, interactive: any) => {
      if (e.envioFalla) throw e.envioFalla;
      if (e.interactivoFalla) throw e.interactivoFalla;
      e.enviados.push({ to, body: interactive.body.text, interactive });
      return { messages: [{ id: `wamid.${e.enviados.length}` }] };
    },
  },
});
mock.module("@/lib/whatsapp/bot/engine", {
  namedExports: {
    runBotTurn: async (input: any) => {
      e.enCurso++;
      e.maxEnCurso = Math.max(e.maxEnCurso, e.enCurso);
      e.turnos.push({ incomingText: input.incomingText, botState: input.botState, firstName: input.patient?.firstName, eleccion: input.eleccion });
      if (e.turnoDemoraMs) await new Promise((r) => setTimeout(r, e.turnoDemoraMs));
      e.enCurso--;
      return { ...e.turnoRespuesta, newBotState: e.turnoRespuesta.newBotState ?? { paso: e.turnos.length } };
    },
  },
});
mock.module("@/lib/whatsapp/inbox-log", {
  namedExports: {
    findPatientsByWhatsAppPhone: async () => [{ id: "pac1", phone: TEL, firstName: "Ana" }],
    findPatientByWhatsAppPhone: async () => ({ id: "pac1" }),
    upsertWhatsAppThread: async () => ({ id: e.hilo.id, botActive: e.hilo.botActive, botState: e.hilo.botState, patientId: "pac1" }),
  },
});
mock.module("@/lib/agenda/legacy-helpers", {
  namedExports: { timeHHMMInTz: () => "10:00" },
});
mock.module("@/lib/whatsapp/connection", {
  namedExports: { markWhatsAppDisconnected: async (id: string) => void e.desconectada.push(id) },
});
mock.module("@/lib/whatsapp/provision-templates", { namedExports: { ingestTemplateStatusUpdate: async () => {} } });
mock.module("@/lib/reminders/reschedule.server", { namedExports: { cancelPendingRemindersForAppointment: async () => {} } });
mock.module("@/lib/anticipos/cita-cancelada.server", { namedExports: { marcarPendienteSiHayDinero: async () => {} } });
mock.module("@/lib/whatsapp/bot/movimientos-bot", { namedExports: { anotarRespuestaARecordatorio: async () => {} } });
mock.module("@/lib/agenda/google-sync", { namedExports: { sincronizarCitaEnSegundoPlano: async () => {} } });
// ws1-t5 (notas de voz): su módulo carga whisper.ts (server-only). Aquí no
// llegan audios: se queda «como antes».
mock.module("@/lib/whatsapp/bot/nota-de-voz", {
  namedExports: {
    entenderNotaDeVoz: async () => ({ accion: "como_antes" }),
    MSG_NO_PUDE: "No pude escuchar tu audio",
    MSG_DEMASIADO_LARGO: "Tu audio es muy largo",
  },
});
mock.module("@/lib/whatsapp/bot/handoff", {
  namedExports: {
    reactivarBotSiVencioHandoff: async () => false,
    anotarHandoffEnInbox: async () => {},
    leerHandoff: () => null,
  },
});

const RUTA = process.env.WEBHOOK_RUTA ? path.resolve(process.env.WEBHOOK_RUTA) : "../route";
let POST: (req: any) => Promise<Response>;
before(async () => {
  ({ POST } = await import(RUTA));
});

beforeEach(() => {
  TEL = `52155${String(++telN).padStart(8, "0")}`;
  e.mensajes = [];
  e.hilo = { id: "th1", botActive: true, botState: null };
  e.recordatorios = [];
  e.citasActualizadas = [];
  e.estadoDeLaCita = "SCHEDULED";
  e.sqlCrudo = [];
  e.enviados = [];
  e.envioFalla = null;
  e.interactivoFalla = null;
  e.turnos = [];
  e.turnoRespuesta = { reply: "respuesta del bot", intent: "SMALLTALK", newBotState: undefined };
  e.turnoDemoraMs = 0;
  e.enCurso = 0;
  e.maxEnCurso = 0;
  e.desconectada = [];
  e.botConfig = { enabled: true, canBookAppointments: true };
  e.clinicLookups = [];
  e.hilosActualizados = [];
  e.billingOk = false;
  e.billingEscrituras = [];
  e.billingFalla = null;
});

// ── Payloads ────────────────────────────────────────────────────────────────
let wamidSeq = 0;
function mensaje(texto: string) {
  return { from: TEL, id: `wamid.IN.${++wamidSeq}`, type: "text", text: { body: texto } };
}
function cambio(msgs: any[], pnid: string | null = PNID) {
  return {
    field: "messages",
    value: {
      messaging_product: "whatsapp",
      ...(pnid ? { metadata: { phone_number_id: pnid } } : {}),
      contacts: [{ profile: { name: "Ana" } }],
      messages: msgs,
    },
  };
}
function peticion(body: unknown) {
  const raw = JSON.stringify(body);
  const firma = "sha256=" + createHmac("sha256", SECRETO).update(raw).digest("hex");
  return new Request("https://x/api/whatsapp/webhook", {
    method: "POST",
    headers: { "x-hub-signature-256": firma, "content-type": "application/json" },
    body: raw,
  });
}
const enviar = (texto: string) => POST(peticion({ entry: [{ id: "waba", changes: [cambio([mensaje(texto)])] }] }));

function recordatorio(over: Partial<any> = {}) {
  const r = {
    id: "rec1",
    clinicId: CLINICA.id,
    type: "APPT_AUTO",
    status: "SENT",
    sentAt: new Date(Date.now() - 3_600_000),
    appointmentId: "cita1",
    // `patient.phone`: el webhook lo carga para saber a qué número salió el
    // recordatorio (seguridad nº9); aquí el recordatorio salió al número que escribe.
    appointment: { id: "cita1", status: "SCHEDULED", patientId: "pac1", startsAt: new Date("2026-10-08T16:00:00Z"), patient: { phone: TEL } },
    ...over,
  };
  // Una cita a medida conserva el `patient.phone` de la base salvo que la prueba lo cambie.
  if (over.appointment) r.appointment = { patient: { phone: TEL }, ...over.appointment };
  return r;
}
const cancelo = () => e.citasActualizadas.some((a) => a.data?.status === "CANCELLED");

// ── #1 ──────────────────────────────────────────────────────────────────────
describe("#1 — una frase con «no» ya no cancela la cita del recordatorio", () => {
  it("«¿no tienen estacionamiento?» no cancela y la contesta el bot", async () => {
    e.recordatorios = [recordatorio()];
    await enviar("¿no tienen estacionamiento?");
    assert.equal(cancelo(), false, "la cita no debe cancelarse");
    assert.ok(!e.enviados.some((m) => m.body.includes("cancelada")), "no se dice «cita cancelada»");
    assert.equal(e.turnos.length, 1, "la pregunta pasa al bot");
  });

  it("«no» suelto pide CANCELAR, sin cancelar; «cancelar» después sí cancela", async () => {
    e.recordatorios = [recordatorio()];
    await enviar("no");
    assert.equal(cancelo(), false);
    assert.ok(e.enviados.at(-1)?.body.includes("responde *CANCELAR*"), "se le pide la palabra");
    assert.equal(e.turnos.length, 0);

    await enviar("cancelar");
    assert.equal(cancelo(), true);
    assert.ok(e.enviados.at(-1)?.body.includes("cancelada"));
  });

  it("«quiero reagendar» no cancela y va al flujo de agenda del bot", async () => {
    e.recordatorios = [recordatorio()];
    await enviar("quiero reagendar");
    assert.equal(cancelo(), false);
    assert.deepEqual(e.turnos.map((t) => t.incomingText), ["quiero reagendar"]);
  });

  it("«confirmo» sigue confirmando", async () => {
    e.recordatorios = [recordatorio()];
    await enviar("confirmo");
    assert.ok(e.citasActualizadas.some((a) => a.data?.status === "CONFIRMED"));
  });
});

// ── #15 ─────────────────────────────────────────────────────────────────────
describe("#15 — una pregunta con recordatorio pendiente se contesta", () => {
  it("no manda «No te entendí» y pasa al bot", async () => {
    e.recordatorios = [recordatorio()];
    await enviar("¿dónde están ubicados?");
    assert.ok(!e.enviados.some((m) => m.body.includes("No te entendí")));
    assert.equal(e.turnos.length, 1);
    assert.equal(e.enviados.at(-1)?.body, "respuesta del bot");
  });
});

// ── #5 ──────────────────────────────────────────────────────────────────────
describe("#5 — una encuesta sin contestar no se come el siguiente mensaje", () => {
  it("encuesta de hace 90 días + «hola, quiero una cita» → al bot, la encuesta no se toca", async () => {
    e.recordatorios = [
      recordatorio({ id: "enc", type: "FOLLOWUP", sentAt: new Date(Date.now() - 90 * 86_400_000), appointment: { id: "c0", status: "COMPLETED", patientId: "pac1", startsAt: new Date() } }),
    ];
    await enviar("hola, quiero una cita");
    assert.equal(e.turnos.length, 1);
    assert.equal(e.sqlCrudo.length, 0, "la encuesta no se cierra con un texto ajeno");
  });

  it("encuesta de hace 3 h + «excelente» → es la respuesta a la encuesta", async () => {
    e.recordatorios = [
      recordatorio({ id: "enc", type: "FOLLOWUP", sentAt: new Date(Date.now() - 3 * 3_600_000), appointment: { id: "c0", status: "COMPLETED", patientId: "pac1", startsAt: new Date() } }),
    ];
    await enviar("excelente");
    assert.equal(e.turnos.length, 0);
    assert.ok(e.sqlCrudo.some((q) => q.includes('"repliedAt"=NOW()')));
  });
});

// ── #10 ─────────────────────────────────────────────────────────────────────
describe("#10 — se procesa TODO lo que Meta agrupa en una llamada", () => {
  it("dos entradas, una con dos mensajes → tres IN y tres turnos", async () => {
    await POST(
      peticion({
        entry: [
          { id: "waba", changes: [cambio([mensaje("hola"), mensaje("quiero saber precios")])] },
          { id: "waba", changes: [cambio([mensaje("gracias")])] },
        ],
      }),
    );
    const ins = e.mensajes.filter((m) => m.direction === "IN").map((m) => m.body);
    assert.deepEqual(ins, ["hola", "quiero saber precios", "gracias"]);
    assert.equal(e.turnos.length, 3);
  });
});

// ── #19 ─────────────────────────────────────────────────────────────────────
describe("#19 — sin phone_number_id no se resuelve ninguna clínica", () => {
  it("mensaje sin metadata: no entra al Inbox de nadie", async () => {
    await POST(peticion({ entry: [{ id: "waba", changes: [cambio([mensaje("hola")], null)] }] }));
    assert.equal(e.mensajes.length, 0, "no se ingestó en ninguna clínica");
    assert.equal(e.turnos.length, 0);
  });
});

// ── #7 ──────────────────────────────────────────────────────────────────────
describe("#7 — las respuestas del bot guardan su wamid y el fallo se ve", () => {
  it("OUT con externalId sys:bot:<wamid>", async () => {
    await enviar("hola");
    const out = e.mensajes.find((m) => m.direction === "OUT");
    assert.equal(out?.externalId, "sys:bot:wamid.1");
  });

  it("si Meta rechaza (token 190): OUT FAILED con el código, conexión apagada y el estado del bot se guarda", async () => {
    e.envioFalla = new WhatsAppApiError({ message: "(#190) Session expired", code: 190, httpStatus: 401 });
    e.turnoRespuesta = { reply: "hola!", intent: "SMALLTALK", newBotState: { flow: "booking" } };
    await enviar("hola");
    const out = e.mensajes.find((m) => m.direction === "OUT");
    assert.ok(out, "la respuesta queda registrada aunque falló");
    assert.equal(out?.deliveryStatus, "FAILED");
    assert.equal(out?.errorCode, 190);
    assert.deepEqual(e.desconectada, [CLINICA.id]);
    assert.deepEqual(e.hilo.botState, { flow: "booking" });
  });

  it("un estado de Meta (delivered) encuentra la respuesta del bot por su wamid", async () => {
    await enviar("hola");
    const out = e.mensajes.find((m) => m.direction === "OUT")!;
    const busqueda = prismaFalso.inboxMessage.findFirst;
    let candidatos: string[] = [];
    prismaFalso.inboxMessage.findFirst = async (args: any) => {
      if (args?.where?.externalId?.in) candidatos = args.where.externalId.in;
      return busqueda(args);
    };
    try {
      await POST(
        peticion({
          entry: [{ id: "waba", changes: [{ field: "messages", value: { metadata: { phone_number_id: PNID }, statuses: [{ id: "wamid.1", status: "delivered", timestamp: "1790000000" }] } }] }],
        }),
      );
    } finally {
      prismaFalso.inboxMessage.findFirst = busqueda;
    }
    assert.ok(candidatos.includes(out.externalId!), `candidatos: ${candidatos.join(", ")}`);
  });
});

// ── #11 ─────────────────────────────────────────────────────────────────────
describe("#11 — un turno del bot a la vez por conversación", () => {
  it("dos mensajes casi juntos: nunca dos turnos a la vez, y el segundo ve el estado del primero", async () => {
    e.turnoDemoraMs = 150;
    const p1 = enviar("quiero agendar");
    await new Promise((r) => setTimeout(r, 20));
    const p2 = enviar("para mañana");
    await Promise.all([p1, p2]);
    assert.equal(e.maxEnCurso, 1, "turnos solapados");
    assert.equal(e.turnos.length, 2);
    assert.deepEqual(e.turnos[1].botState, { paso: 1 }, "el segundo turno arrancó con el estado guardado por el primero");
  });
});

// ── #17 (pedido de la pantalla C) ───────────────────────────────────────────
describe("el bot recibe el nombre del paciente", () => {
  it("firstName viaja a runBotTurn", async () => {
    await enviar("hola");
    assert.equal(e.turnos[0].firstName, "Ana");
  });
});

// ── ws1-t3: botones interactivos ────────────────────────────────────────────
function toque(id: string, titulo: string, contextoId?: string, tipo: "boton" | "lista" | "plantilla" = "boton") {
  const base: any = { from: TEL, id: `wamid.IN.${++wamidSeq}`, ...(contextoId ? { context: { from: "negocio", id: contextoId } } : {}) };
  if (tipo === "plantilla") return { ...base, type: "button", button: { payload: id, text: titulo } };
  return tipo === "lista"
    ? { ...base, type: "interactive", interactive: { type: "list_reply", list_reply: { id, title: titulo } } }
    : { ...base, type: "interactive", interactive: { type: "button_reply", button_reply: { id, title: titulo } } };
}
const tocar = (msg: any) => POST(peticion({ entry: [{ id: "waba", changes: [cambio([msg])] }] }));
const agendadoEnCurso = () => ({ flow: "booking", mode: "create", step: "slot", updatedAt: Date.now() });

describe("ws1-t3 — botones del recordatorio: la acción exacta, sin leer texto", () => {
  it("«❌ Cancelar» con el id del recordatorio cancela ESA cita y la bandeja dice qué tocó", async () => {
    e.recordatorios = [recordatorio()];
    await tocar(toque("rec.cancelar:rec1", "❌ Cancelar"));
    assert.equal(cancelo(), true);
    assert.equal(e.turnos.length, 0);
    const entrada = e.mensajes.find((m) => m.direction === "IN");
    assert.equal(entrada?.body, "🔘 Tocó el botón «❌ Cancelar»");
  });

  it("teléfono compartido con dos citas por confirmar: el botón dice cuál y no se pregunta", async () => {
    e.recordatorios = [
      recordatorio({ id: "recA", appointmentId: "citaA", appointment: { id: "citaA", status: "SCHEDULED", patientId: "pac1", startsAt: new Date("2026-10-08T16:00:00Z") } }),
      recordatorio({ id: "recB", appointmentId: "citaB", appointment: { id: "citaB", status: "SCHEDULED", patientId: "pac2", startsAt: new Date("2026-10-09T16:00:00Z") } }),
    ];
    await tocar(toque("rec.confirmar:recB", "✅ Confirmar"));
    const confirmadas = e.citasActualizadas.filter((a) => a.data?.status === "CONFIRMED").map((a) => a.where.id);
    assert.deepEqual(confirmadas, ["citaB"]);
    assert.ok(!e.enviados.some((m) => m.body.includes("más de una cita")), "no hay aviso de ambigüedad");
  });

  it("botón de un recordatorio que YA no está pendiente: no toca la OTRA cita pendiente", async () => {
    e.recordatorios = [recordatorio({ id: "recNuevo" })];
    await tocar(toque("rec.cancelar:recViejo", "❌ Cancelar"));
    assert.equal(cancelo(), false);
    assert.ok(e.enviados.at(-1)?.body.includes("ya no está pendiente"));
  });

  it("botón de PLANTILLA (type «button» con payload) confirma igual", async () => {
    e.recordatorios = [recordatorio()];
    await tocar(toque("rec.confirmar:rec1", "✅ Confirmar", "wamid.plantilla", "plantilla"));
    assert.ok(e.citasActualizadas.some((a) => a.data?.status === "CONFIRMED"));
  });

  it("«🔁 Reagendar» va al bot con la elección (aunque el recordatorio ya no esté pendiente)", async () => {
    await tocar(toque("rec.reagendar:recViejo", "🔁 Reagendar"));
    assert.equal(e.turnos.length, 1);
    assert.equal(e.turnos[0].eleccion?.id, "rec.reagendar:recViejo");
    assert.equal(cancelo(), false);
  });

  it("un «no» escrito pide CANCELAR CON botones, y la bandeja guarda las opciones; no se repite", async () => {
    e.recordatorios = [recordatorio()];
    await enviar("no");
    const ultimo = e.enviados.at(-1)!;
    assert.ok(ultimo.interactive, "salió como interactivo");
    assert.deepEqual(
      ultimo.interactive.action.buttons.map((b: any) => b.reply.id),
      ["rec.confirmar:rec1", "rec.reagendar:rec1", "rec.cancelar:rec1"],
    );
    const out = e.mensajes.filter((m) => m.direction === "OUT").at(-1)!;
    assert.match(out.body, /responde \*CANCELAR\*[\s\S]*\n\n🔘 Opciones: ✅ Confirmar · 🔁 Reagendar · ❌ Cancelar$/);
    // Segundo «no»: el aviso ya salió (con su línea de opciones en la bandeja)
    // y no se repite; como antes, el mensaje pasa al bot.
    await enviar("no");
    assert.equal(e.enviados.filter((m) => m.body.includes("responde *CANCELAR*")).length, 1, "el aviso con botones sale una sola vez");
  });
});

describe("ws1-t3 — respuestas del bot con botones", () => {
  it("el motor pide botones → sale interactivo, con su wamid y las opciones en la bandeja", async () => {
    e.turnoRespuesta = {
      reply: "¿Confirmas?",
      intent: "BOOK_APPOINTMENT",
      newBotState: agendadoEnCurso(),
      interactivo: { tipo: "botones", botones: [{ id: "bk.confirm.si", titulo: "✅ Sí" }, { id: "bk.confirm.no", titulo: "❌ No" }] },
    };
    await enviar("hola");
    assert.equal(e.enviados.at(-1)?.interactive?.type, "button");
    const out = e.mensajes.find((m) => m.direction === "OUT")!;
    assert.equal(out.externalId, "sys:bot:wamid.1");
    assert.equal(out.body, "¿Confirmas?\n\n🔘 Opciones: ✅ Sí · ❌ No");
  });

  it("si Meta rechaza el interactivo (131009), sale el MISMO texto como texto normal", async () => {
    e.interactivoFalla = new WhatsAppApiError({ message: "(#131009) Parameter value is not valid", code: 131009, httpStatus: 400 });
    e.turnoRespuesta = {
      reply: "¿Confirmas?",
      intent: "BOOK_APPOINTMENT",
      interactivo: { tipo: "botones", botones: [{ id: "bk.confirm.si", titulo: "✅ Sí" }] },
    };
    await enviar("hola");
    assert.deepEqual(e.enviados.map((m) => m.body), ["¿Confirmas?"]);
    assert.equal(e.enviados[0].interactive, undefined);
    const out = e.mensajes.find((m) => m.direction === "OUT")!;
    assert.equal(out.body, "¿Confirmas?", "la bandeja no dice que hubo botones");
    assert.equal(out.deliveryStatus, null);
  });

  it("tocar una opción del ÚLTIMO mensaje del bot pasa al motor con el id exacto", async () => {
    e.hilo.botState = agendadoEnCurso();
    e.turnoRespuesta = { reply: "Lista", intent: "BOOK_APPOINTMENT", newBotState: agendadoEnCurso() };
    await enviar("quiero agendar"); // el bot contesta → wamid.1
    await tocar(toque("bk.slot.10:30", "10:30", "wamid.1", "lista"));
    assert.equal(e.turnos.length, 2);
    assert.deepEqual(e.turnos[1].eleccion, { id: "bk.slot.10:30", titulo: "10:30" });
    assert.equal(e.turnos[1].incomingText, "10:30");
  });

  it("tocar una opción de un mensaje ANTERIOR no llega al motor: se avisa", async () => {
    e.hilo.botState = agendadoEnCurso();
    e.turnoRespuesta = { reply: "Lista", intent: "BOOK_APPOINTMENT", newBotState: agendadoEnCurso() };
    await enviar("quiero agendar"); // wamid.1
    await enviar("mañana"); // wamid.2
    await tocar(toque("bk.slot.10:30", "10:30", "wamid.1", "lista"));
    assert.equal(e.turnos.length, 2, "el toque viejo no corre turno");
    assert.ok(e.enviados.at(-1)?.body.includes("mensaje anterior"));
  });

  it("tocar una opción con el agendado ya vencido: se avisa, sin turno", async () => {
    e.hilo.botState = null;
    await tocar(toque("bk.confirm.si", "✅ Sí", "wamid.x"));
    assert.equal(e.turnos.length, 0);
    assert.ok(e.enviados.at(-1)?.body.includes("ya vencieron"));
  });
});

/** Como la base: el `updateMany` solo escribe si la cita casa con su `where` (clínica y estado). */
function escribirCita(args: any) {
  const w = args.where ?? {};
  const casa = w.clinicId === CLINICA.id && (!w.status?.in || w.status.in.includes(e.estadoDeLaCita));
  if (!casa) return { count: 0 };
  e.citasActualizadas.push(args);
  return { count: 1 };
}

// ── WS1-T3 v7 (revisión t8 de la v6) ────────────────────────────────────────
describe("WS1-T3 v7 — la clínica cambió la cita justo cuando el paciente contestaba", () => {
  it("«confirmo» cuando la cita ya se canceló: no la revive, no dice «confirmada», le explica", async () => {
    e.recordatorios = [recordatorio()];
    e.estadoDeLaCita = "CANCELLED";
    await enviar("confirmo");
    assert.equal(e.citasActualizadas.length, 0);
    assert.ok(e.enviados.at(-1)?.body.includes("ya no está activa"));
    assert.ok(!e.enviados.some((m) => m.body.includes("*confirmada*")));
  });

  it("«❌ Cancelar» cuando la clínica ya le marcó la llegada: no la cancela encima, no dice «cancelada»", async () => {
    e.recordatorios = [recordatorio()];
    e.estadoDeLaCita = "CHECKED_IN";
    await tocar(toque("rec.cancelar:rec1", "❌ Cancelar"));
    assert.equal(cancelo(), false);
    assert.ok(e.enviados.at(-1)?.body.includes("ya no está activa"));
    assert.ok(!e.enviados.some((m) => m.body.includes("ha sido *cancelada*")));
  });
});

// ── Seguridad (auditoría «cloudflare», nº9) ─────────────────────────────────
describe("nº9 — la respuesta a un recordatorio cuenta solo desde el número al que salió", () => {
  it("un «CANCELAR» de un +1 que acaba igual que el paciente mexicano NO cancela su cita", async () => {
    // El recordatorio salió al 33 1234 5678 (México); escribe +1 331 234 5678.
    TEL = "13312345678";
    e.recordatorios = [recordatorio({ payload: { enviadoA: "523312345678" }, appointment: { ...recordatorio().appointment, patient: { phone: "33 1234 5678" } } })];
    await enviar("cancelar");
    assert.equal(cancelo(), false, "la cita no se toca");
    assert.ok(!e.enviados.some((m) => m.body.includes("cancelada")), "no se le dice «cita cancelada»");
  });

  it("un «CONFIRMAR» desde otro número tampoco confirma ni enseña la fecha de la cita", async () => {
    // Un número distinto por prueba (el bot limita por remitente y recuerda lo ya contestado).
    TEL = "13312345670";
    e.recordatorios = [recordatorio({ appointment: { ...recordatorio().appointment, patient: { phone: "33 1234 5670" } } })];
    await enviar("confirmar");
    assert.ok(!e.citasActualizadas.some((a) => a.data?.status === "CONFIRMED"), "la cita no se confirma");
    assert.ok(!e.enviados.some((m) => m.body.includes("confirmada")), "no se contesta con la cita");
  });

  it("el paciente de verdad (wa_id 521…) sigue cancelando su cita como siempre", async () => {
    TEL = "5213312345671";
    e.recordatorios = [recordatorio({ payload: { enviadoA: "523312345671" } })];
    await enviar("cancelar");
    assert.equal(cancelo(), true);
  });

  // Revisión t12 (M1): hay países cuyo número completo mide 10 dígitos. El wa_id
  // danés «4521234567» no es el paciente de Uruapan «452 123 4567», ni el
  // noruego «4741234567» el de Lagos de Moreno «474 123 4567».
  it("un «CANCELAR» de un wa_id danés de 10 dígitos NO cancela la cita del paciente de Uruapan", async () => {
    TEL = "4521234567";
    e.recordatorios = [recordatorio({ payload: { enviadoA: "524521234567" }, appointment: { ...recordatorio().appointment, patient: { phone: "452 123 4567" } } })];
    await enviar("cancelar");
    assert.equal(cancelo(), false, "la cita no se toca");
    assert.ok(!e.enviados.some((m) => m.body.includes("cancelada")), "no se le dice «cita cancelada»");
  });

  it("un «CONFIRMAR» de un wa_id noruego no confirma el recordatorio viejo (sin enviadoA) del paciente de Lagos", async () => {
    TEL = "4741234567";
    e.recordatorios = [recordatorio({ appointment: { ...recordatorio().appointment, patient: { phone: "474 123 4567" } } })];
    await enviar("confirmar");
    assert.ok(!e.citasActualizadas.some((a) => a.data?.status === "CONFIRMED"), "la cita no se confirma");
    assert.ok(!e.enviados.some((m) => m.body.includes("confirmada")), "no se contesta con la cita");
  });

  it("el paciente de Uruapan (wa_id 521 452…) sí cancela su cita", async () => {
    TEL = "5214521234568";
    e.recordatorios = [recordatorio({ payload: { enviadoA: "524521234568" }, appointment: { ...recordatorio().appointment, patient: { phone: "452 123 4568" } } })];
    await enviar("cancelar");
    assert.equal(cancelo(), true);
  });

  // Revisión t12 (DM2, v4): un teléfono mexicano guardado con «+» y sin 52
  // («+656 123 4567», Ciudad Juárez) sigue siendo México, como en producción.
  it("la paciente de Juárez guardada como «+656 123 4567» cancela su recordatorio viejo (sin enviadoA) desde su wa_id", async () => {
    TEL = "5216561234567";
    e.recordatorios = [recordatorio({ appointment: { ...recordatorio().appointment, patient: { phone: "+656 123 4567" } } })];
    await enviar("cancelar");
    assert.equal(cancelo(), true);
  });

  it("un wa_id de Singapur de 10 dígitos (+65 6123 4567) no cancela la cita de la paciente de Juárez", async () => {
    TEL = "6561234568";
    e.recordatorios = [recordatorio({ appointment: { ...recordatorio().appointment, patient: { phone: "+656 123 4568" } } })];
    await enviar("cancelar");
    assert.equal(cancelo(), false);
  });
});

// ── ws1-t11 — lo que Meta avisa pero NO entrega ─────────────────────────────
// Decisión de Rafael (17-nov-2026): al paciente no se le contesta nada, y en el
// hilo queda una nota interna (que el paciente nunca recibe) diciendo dónde verlo.
const RECIBI = "Recibí tu archivo, en un momento te atiende una persona.";
const NOTA = "Para ver este mensaje, ábrelo en el WhatsApp de tu celular.";
const NOTA_EDITADO = "El paciente editó un mensaje. Para ver el texto corregido, ábrelo en el WhatsApp de tu celular.";
const entrante = (extra: Record<string, unknown>) => ({ from: TEL, id: `wamid.IN.${++wamidSeq}`, ...extra });
const recibir = (msg: unknown) => POST(peticion({ entry: [{ id: "waba", changes: [cambio([msg])] }] }));
const notas = () => e.mensajes.filter((m) => m.isInternal);
const noSoportado = (tipo?: string, code = 131051) =>
  entrante({ type: "unsupported", errors: [{ code, title: "Message type unknown" }], ...(tipo ? { unsupported: { type: tipo } } : {}) });

describe("ws1-t11 — lo que Meta no entrega: sin respuesta del bot y con nota interna", () => {
  it("primer mensaje a un número de la app WhatsApp Business (131060): 0 envíos a Meta + 1 nota interna", async () => {
    await recibir(noSoportado(undefined, 131060));
    assert.equal(e.enviados.length, 0);
    assert.equal(e.turnos.length, 0);
    const [entro] = e.mensajes.filter((m) => m.direction === "IN");
    assert.match(entro.body, /primer mensaje de un paciente nuevo/);
    assert.deepEqual(entro.attachments, [{ kind: "unsupported", waType: "unavailable", code: 131060 }]);
    assert.equal(notas().length, 1);
    const nota = notas()[0];
    assert.equal(nota.body, NOTA);
    assert.equal(nota.direction, "OUT");
    assert.equal(nota.sentById, null);
    // `sys:`: fuera del tope diario del bot; y con el wamid del mensaje, una sola por mensaje
    assert.equal(nota.externalId, `sys:system:no-visible:wamid.IN.${wamidSeq}`);
    assert.ok(nota.sentAt > entro.sentAt);
  });

  it("tipos que la API no soporta (131051: una sola vista, encuesta, sin detalle): 0 envíos + 1 nota cada uno", async () => {
    for (const tipo of ["media_placeholder", "poll_creation", undefined]) {
      e.mensajes = [];
      e.enviados = [];
      await recibir(noSoportado(tipo));
      assert.equal(e.enviados.length, 0, String(tipo));
      assert.deepEqual(notas().map((n) => n.body), [NOTA], String(tipo));
    }
  });

  it("mensaje EDITADO: no se contesta (ya tenía el original) y la nota dice que lo editó", async () => {
    await enviar("mañana a las 10");
    const enviadosAntes = e.enviados.length; // la respuesta del bot al texto original
    await recibir(noSoportado("edit"));
    assert.equal(e.enviados.length, enviadosAntes);
    assert.equal(e.turnos.length, 1);
    assert.deepEqual(notas().map((n) => n.body), [NOTA_EDITADO]);
    assert.equal(e.enviados.some((x) => x.body === RECIBI), false);
  });

  it("reintento de Meta del mismo mensaje: sigue habiendo UNA sola nota", async () => {
    const msg = noSoportado(undefined, 131060);
    await recibir(msg);
    await recibir(msg);
    assert.equal(e.mensajes.filter((m) => m.direction === "IN").length, 1);
    assert.equal(notas().length, 1);
    assert.equal(e.enviados.length, 0);
  });

  it("con el bot en pausa pasa lo mismo: nada al paciente y la nota para el equipo", async () => {
    e.hilo.botActive = false;
    await recibir(noSoportado("media_placeholder"));
    assert.equal(e.enviados.length, 0);
    assert.deepEqual(notas().map((n) => n.body), [NOTA]);
  });

  it("reaccionó o fijó un mensaje (vía «unsupported»): ni respuesta ni nota", async () => {
    await recibir(noSoportado("reaction"));
    await recibir(noSoportado("pin"));
    assert.equal(e.enviados.length, 0);
    assert.equal(notas().length, 0);
    assert.equal(e.mensajes.filter((m) => m.direction === "IN").length, 2);
  });

  it("foto y PDF que SÍ llegan: «Recibí tu archivo…» igual que antes, y sin nota", async () => {
    await recibir(entrante({ type: "image", image: { id: "MEDIA_FOTO", mime_type: "image/jpeg" } }));
    assert.deepEqual(e.enviados.map((x) => x.body), [RECIBI]);
    assert.equal(notas().length, 0);
    assert.equal(e.turnos.length, 0);

    e.mensajes = [];
    e.enviados = [];
    await recibir(entrante({ type: "document", document: { id: "MEDIA_PDF", mime_type: "application/pdf", filename: "Reporte.pdf" } }));
    assert.deepEqual(e.enviados.map((x) => x.body), [RECIBI]);
    assert.equal(notas().length, 0);
  });

  it("foto con el bot en pausa: no se contesta (como antes) y tampoco hay nota", async () => {
    e.hilo.botActive = false;
    await recibir(entrante({ type: "image", image: { id: "MEDIA_FOTO", mime_type: "image/jpeg" } }));
    assert.equal(e.enviados.length, 0);
    assert.equal(notas().length, 0);
  });

  it("un texto normal después de un mensaje no entregado lo contesta el bot como siempre", async () => {
    await recibir(noSoportado(undefined, 131060));
    await enviar("hola, quiero una cita");
    assert.equal(e.turnos.length, 1);
    assert.equal(e.turnos[0].incomingText, "hola, quiero una cita");
    assert.equal(notas().length, 1);
  });
});

// ── ws1-t2: «Con método de pago» (Clinic.waBillingOk) por el webhook ────────
describe("ws1-t2 — waBillingOk sigue al resultado REAL de Meta, no a la aceptación", () => {
  const COBRADA = { billable: true, pricing_model: "PMP", category: "utility", type: "regular" };
  const GRATIS = { billable: false, pricing_model: "PMP", category: "service", type: "free_customer_service" };
  let n = 0;
  /** Una plantilla nuestra ya en el Inbox (como la deja sendWhatsAppLogged). */
  function plantillaEnviada(minutosAtras: number, over: Partial<Msg> = {}): Msg {
    const wamid = `wamid.TPL.${++n}`;
    const m: Msg = {
      id: `tpl${n}`,
      threadId: "th1",
      direction: "OUT",
      body: "Hola Ana, te recordamos tu cita…",
      externalId: `sys:reminder:${wamid}`,
      sentAt: new Date(Date.now() - minutosAtras * 60_000),
      isInternal: false,
      sentById: null,
      attachments: null,
      deliveryStatus: null,
      errorCode: null,
      errorTitle: null,
      ...over,
    };
    e.mensajes.push(m);
    return m;
  }
  const wamidDe = (m: Msg) => m.externalId!.replace(/^sys:reminder:/, "");
  const fallo131042 = (m: Msg) => ({
    id: wamidDe(m),
    status: "failed",
    timestamp: String(Math.floor(Date.now() / 1000)),
    errors: [{ code: 131042, title: "Business eligibility payment issue" }],
  });
  const exito = (m: Msg, status: string, pricing: unknown) => ({
    id: wamidDe(m),
    status,
    timestamp: String(Math.floor(Date.now() / 1000)),
    ...(pricing ? { pricing } : {}),
  });
  const estados = (statuses: any[]) =>
    POST(peticion({ entry: [{ id: "waba", changes: [{ field: "messages", value: { metadata: { phone_number_id: PNID }, statuses } }] }] }));

  it("131042 por webhook → waBillingOk=false (el caso de White Smile) y el mensaje queda FAILED", async () => {
    e.billingOk = true;
    const m = plantillaEnviada(5);
    const res = await estados([fallo131042(m)]);
    assert.equal(res.status, 200);
    assert.equal(e.billingOk, false);
    assert.deepEqual(e.billingEscrituras, [false]);
    assert.equal(m.deliveryStatus, "FAILED");
    assert.equal(m.errorCode, 131042);
  });

  it("un `failed` con otro código (131026, número sin WhatsApp) no toca el método de pago", async () => {
    e.billingOk = true;
    const m = plantillaEnviada(5);
    await estados([{ ...fallo131042(m), errors: [{ code: 131026, title: "Message undeliverable" }] }]);
    assert.equal(e.billingOk, true);
    assert.deepEqual(e.billingEscrituras, []);
  });

  it("entregado SIN pricing (no se sabe si fue plantilla) → no se pone verde", async () => {
    const m = plantillaEnviada(5);
    await estados([exito(m, "delivered", null)]);
    assert.equal(e.billingOk, false);
    assert.deepEqual(e.billingEscrituras, []);
  });

  it("texto libre gratis dentro de la ventana (category service, billable false) → no se pone verde", async () => {
    const m = plantillaEnviada(5);
    await estados([exito(m, "delivered", GRATIS)]);
    assert.equal(e.billingOk, false);
  });

  it("plantilla que Meta reporta COBRADA → waBillingOk=true", async () => {
    const m = plantillaEnviada(5);
    await estados([exito(m, "sent", COBRADA)]);
    assert.equal(e.billingOk, true);
    assert.deepEqual(e.billingEscrituras, [true]);
  });

  it("ya en verde: un cobro más no escribe nada (cero consultas extra en el caso común)", async () => {
    e.billingOk = true;
    const m = plantillaEnviada(5);
    await estados([exito(m, "delivered", COBRADA)]);
    assert.deepEqual(e.billingEscrituras, []);
  });

  it("cobro de una plantilla VIEJA llega tarde, con un 131042 más nuevo ya anotado → sigue en rojo", async () => {
    const vieja = plantillaEnviada(60);
    plantillaEnviada(5, { deliveryStatus: "FAILED", errorCode: 131042 });
    await estados([exito(vieja, "delivered", COBRADA)]);
    assert.equal(e.billingOk, false);
    assert.deepEqual(e.billingEscrituras, []);
  });

  it("cobro de una plantilla NUEVA después de un 131042 viejo (la clínica puso tarjeta) → verde", async () => {
    plantillaEnviada(60, { deliveryStatus: "FAILED", errorCode: 131042 });
    const nueva = plantillaEnviada(5);
    await estados([exito(nueva, "delivered", COBRADA)]);
    assert.equal(e.billingOk, true);
  });

  it("Meta manda `sent` (cobrable) y luego `failed` 131042 del MISMO mensaje → termina en rojo", async () => {
    const m = plantillaEnviada(5);
    await estados([exito(m, "sent", COBRADA)]);
    assert.equal(e.billingOk, true);
    await estados([fallo131042(m)]);
    assert.equal(e.billingOk, false);
  });

  it("desordenado: llega el `failed` 131042 y DESPUÉS el `sent` cobrable del mismo mensaje → sigue en rojo", async () => {
    e.billingOk = true;
    const m = plantillaEnviada(5);
    await estados([fallo131042(m)]);
    await estados([exito(m, "sent", COBRADA)]);
    assert.equal(e.billingOk, false);
    assert.equal(m.deliveryStatus, "FAILED");
  });

  it("mismo lote: gana el mensaje enviado más tarde (rechazo nuevo > cobro viejo → rojo; al revés → verde)", async () => {
    e.billingOk = true;
    const viejo = plantillaEnviada(30);
    const nuevo = plantillaEnviada(2);
    await estados([exito(viejo, "delivered", COBRADA), fallo131042(nuevo)]);
    assert.equal(e.billingOk, false, "el rechazo es de la plantilla más reciente");

    const viejo2 = plantillaEnviada(20);
    const nuevo2 = plantillaEnviada(1);
    // El 131042 de una plantilla anterior a la cobrada: la cobrada manda.
    // (Nota: `nuevo` sigue FAILED 131042 con sentAt de hace 2 min, anterior a nuevo2.)
    await estados([fallo131042(viejo2), exito(nuevo2, "delivered", COBRADA)]);
    assert.equal(e.billingOk, true);
  });

  it("un reintento de Meta de un 131042 YA anotado no vuelve a poner rojo tras un cobro posterior", async () => {
    const m = plantillaEnviada(30);
    await estados([fallo131042(m)]);
    assert.equal(e.billingOk, false);
    const nueva = plantillaEnviada(2);
    await estados([exito(nueva, "delivered", COBRADA)]);
    assert.equal(e.billingOk, true);
    await estados([fallo131042(m)]); // el mismo status, repetido por Meta
    assert.equal(e.billingOk, true);
  });

  it("un 131042 SÍNCRONO más nuevo (solo en whatsapp_reminders, sin fila en el Inbox) frena el verde de un cobro viejo", async () => {
    const vieja = plantillaEnviada(60);
    // La cola lo marcó FAILED al lanzar Meta el 131042 en la llamada (claim → sentAt).
    e.recordatorios = [
      recordatorio({ status: "FAILED", sentAt: new Date(Date.now() - 5 * 60_000), errorMsg: "(#131042) Business eligibility payment issue" }),
    ];
    await estados([exito(vieja, "read", COBRADA)]);
    assert.equal(e.billingOk, false);

    // Y el manual que falla al enviar (sin sentAt, cuenta su createdAt).
    e.recordatorios = [
      recordatorio({ type: "MANUAL", status: "FAILED", sentAt: null, createdAt: new Date(), errorMsg: "(#131042) Business eligibility payment issue" }),
    ];
    await estados([exito(vieja, "read", COBRADA)]);
    assert.equal(e.billingOk, false);

    // Un recordatorio fallido por OTRO motivo no frena nada.
    e.recordatorios = [recordatorio({ status: "FAILED", sentAt: new Date(), errorMsg: "(#131026) Message undeliverable" })];
    const nueva = plantillaEnviada(1);
    await estados([exito(nueva, "delivered", COBRADA)]);
    assert.equal(e.billingOk, true);
  });

  it("si la escritura de waBillingOk revienta, el webhook responde 200 y el estado del mensaje se aplica igual", async () => {
    e.billingOk = true;
    e.billingFalla = new Error("pooler saturado");
    const m = plantillaEnviada(5);
    const otro = plantillaEnviada(4);
    const res = await estados([fallo131042(m), exito(otro, "delivered", null)]);
    assert.equal(res.status, 200);
    assert.equal(m.deliveryStatus, "FAILED");
    assert.equal(otro.deliveryStatus, "DELIVERED");
    assert.equal(e.billingOk, true, "no se pudo escribir, pero nada se rompió");
  });

  it("aislamiento: un 131042 en el número de OTRA clínica no toca esta", async () => {
    e.billingOk = true;
    const m = plantillaEnviada(5);
    await POST(peticion({ entry: [{ id: "waba", changes: [{ field: "messages", value: { metadata: { phone_number_id: OTRA_CLINICA.waPhoneNumberId }, statuses: [fallo131042(m)] } }] }] }));
    assert.equal(e.billingOk, true);
    assert.deepEqual(e.billingEscrituras, []);
  });
});
