// ws1-t11 — lo que sale hacia Meta al mandar un archivo, y que el aprendizaje
// del bot no toma como «respuesta del equipo» un mensaje con archivo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sendWhatsAppMedia } from "@/lib/whatsapp";
import { preguntaPrevia, respuestaPosterior } from "@/lib/whatsapp/bot/aprende/detectar";
import { buildMediaHeaders, pickAttachment } from "@/app/api/whatsapp/media/media-response";

test("sendWhatsAppMedia: el cuerpo que pide Meta para cada tipo (pie en foto/video/documento, nunca en audio)", async () => {
  const enviados: any[] = [];
  const fetchReal = globalThis.fetch;
  globalThis.fetch = (async (url: any, init?: any) => {
    enviados.push({ url: String(url), auth: init.headers.Authorization, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ messages: [{ id: "wamid.X" }] }), { status: 200 });
  }) as typeof fetch;
  try {
    await sendWhatsAppMedia("PN1", "TOKEN", "5550001111", { type: "image", mediaId: "M1", caption: "Así quedó", filename: "foto.jpg" });
    await sendWhatsAppMedia("PN1", "TOKEN", "5550001111", { type: "document", mediaId: "M2", caption: "Tu presupuesto", filename: "Presupuesto.pdf" });
    await sendWhatsAppMedia("PN1", "TOKEN", "5550001111", { type: "audio", mediaId: "M3", caption: "no debe salir", filename: "a.mp3" });
    const r = await sendWhatsAppMedia("PN1", "TOKEN", "5550001111", { type: "video", mediaId: "M4" });
    assert.equal(r.messages[0].id, "wamid.X");
  } finally {
    globalThis.fetch = fetchReal;
  }
  assert.ok(enviados.every((e) => e.url.endsWith("/PN1/messages") && e.auth === "Bearer TOKEN" && e.body.messaging_product === "whatsapp"));
  assert.deepEqual(enviados.map((e) => [e.body.type, e.body[e.body.type]]), [
    ["image", { id: "M1", caption: "Así quedó" }],
    ["document", { id: "M2", caption: "Tu presupuesto", filename: "Presupuesto.pdf" }],
    ["audio", { id: "M3" }],
    ["video", { id: "M4" }],
  ]);
});

test("aprendizaje del bot: un mensaje del equipo con archivo no cuenta como respuesta, ni uno del paciente como pregunta", () => {
  const t0 = new Date("2026-11-17T16:00:00Z").getTime();
  const msg = (id: string, min: number, direction: "IN" | "OUT", body: string, attachments: unknown = null, sentById: string | null = null) => ({
    id, direction, body, attachments, sentById, isInternal: false, externalId: direction === "OUT" && !sentById ? "sys:bot:x" : `wamid.${id}`,
    sentAt: new Date(t0 + min * 60_000),
  });
  const adjunto = [{ kind: "document", storageKey: "c/inbox/t/u.pdf", name: "Presupuesto.pdf", mime: "application/pdf", size: 10, mediaId: "M1" }];
  const hilo: any[] = [
    msg("p1", 0, "IN", "¿Cuánto cuesta una limpieza?"),
    msg("b1", 1, "OUT", "No tengo ese dato, te atiende una persona."),
    msg("e1", 5, "OUT", "📄 Presupuesto.pdf", adjunto, "u1"),          // archivo mandado con el clip
    msg("e2", 6, "OUT", "La limpieza cuesta $600.", null, "u1"),       // texto normal
    msg("p2", 20, "IN", "📷 Te mandaron una foto", [{ kind: "image", mediaId: "M9" }]),
  ];
  const respuesta = respuestaPosterior(hilo, 1);
  assert.deepEqual(respuesta?.ids, ["e2"]);
  assert.equal(respuesta?.texto.includes("Presupuesto.pdf"), false);
  // y lo que mandó el paciente con archivo tampoco es «pregunta»
  assert.deepEqual(preguntaPrevia(hilo, 4).ids.includes("p2"), false);
});

test("proxy: lo que mandó la clínica se identifica por su copia, y se sirve con el tipo que se validó al guardarla", () => {
  const propio = { kind: "document", storageKey: "cli_a/inbox/hilo_1/u.pdf", name: "Presupuesto.pdf", mime: "application/pdf", size: 84000, mediaId: "M1" };
  assert.deepEqual(pickAttachment([propio], null), {
    mediaId: "M1", storageKey: "cli_a/inbox/hilo_1/u.pdf", filename: "Presupuesto.pdf", mime: "application/pdf", kind: "document", size: 84000,
  });
  // sin media id de Meta (Meta lo rechazó) sigue habiendo qué servir
  assert.equal(pickAttachment([{ kind: "image", storageKey: "cli_a/inbox/hilo_1/u.jpg", mime: "image/jpeg" }], null)?.mediaId, null);

  // El navegador subió el objeto declarando text/html: lo que se sirve es el tipo validado.
  const h = buildMediaHeaders({
    upstream: new Headers({ "content-type": "text/html", "content-length": "84000" }),
    metaMime: "application/pdf",
    stored: { filename: "Presupuesto.pdf", mime: "application/pdf" },
    download: false,
    forceType: "application/pdf",
  });
  assert.equal(h.get("content-type"), "application/pdf");
  assert.match(h.get("content-disposition")!, /^inline; filename="Presupuesto\.pdf"/);
  assert.equal(h.get("x-content-type-options"), "nosniff");
});
