// ws1-t11 — qué se guarda en la bandeja cuando llega algo que no es texto.
// Cada tipo de Meta tiene su caso: los que ya se veían (no pueden cambiar ni
// una letra: hay mensajes guardados y listas que dependen de esas frases) y
// los que antes caían todos en «el panel todavía no sabe mostrar».
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  UNSUPPORTED_BODY,
  WA_ERROR_FIRST_MESSAGE_UNAVAILABLE,
  describeIncoming,
} from "../describe-incoming";

test("texto: null (lo cubre rawText); sin mensaje: null", () => {
  assert.equal(describeIncoming({ type: "text", text: { body: "hola" } }), null);
  assert.equal(describeIncoming(null), null);
  assert.equal(describeIncoming(undefined), null);
});

test("foto: frase de siempre, pie detrás y adjunto por media id", () => {
  assert.deepEqual(describeIncoming({ type: "image", image: { id: "M1", mime_type: "image/jpeg" } }), {
    body: "📷 Te mandaron una foto",
    attachments: [{ kind: "image", mediaId: "M1", mime: "image/jpeg" }],
  });
  assert.equal(
    describeIncoming({ type: "image", image: { id: "M1", caption: "  Me la tomaron en octubre " } })?.body,
    "📷 Te mandaron una foto — Me la tomaron en octubre",
  );
});

test("foto sin media id: se cuenta que llegó, sin adjunto que pedir", () => {
  assert.deepEqual(describeIncoming({ type: "image", image: {} }), {
    body: "📷 Te mandaron una foto",
    attachments: null,
  });
});

test("video", () => {
  assert.deepEqual(describeIncoming({ type: "video", video: { id: "V1", mime_type: "video/mp4", caption: "mira" } }), {
    body: "🎥 Te mandaron un video — mira",
    attachments: [{ kind: "video", mediaId: "V1", mime: "video/mp4" }],
  });
});

test("nota de voz y audio se distinguen, y la nota de voz queda marcada", () => {
  assert.deepEqual(describeIncoming({ type: "audio", audio: { id: "A1", mime_type: "audio/ogg; codecs=opus", voice: true } }), {
    body: "🎤 Te mandaron una nota de voz",
    attachments: [{ kind: "audio", mediaId: "A1", mime: "audio/ogg; codecs=opus", voice: true }],
  });
  assert.deepEqual(describeIncoming({ type: "audio", audio: { id: "A2", mime_type: "audio/mpeg" } }), {
    body: "🎵 Te mandaron un audio",
    attachments: [{ kind: "audio", mediaId: "A2", mime: "audio/mpeg" }],
  });
});

test("documento: lleva su nombre en la frase y en el adjunto", () => {
  assert.deepEqual(
    describeIncoming({ type: "document", document: { id: "D1", mime_type: "application/pdf", filename: " Reporte.pdf " } }),
    {
      body: "📄 Te mandaron el archivo Reporte.pdf",
      attachments: [{ kind: "document", mediaId: "D1", mime: "application/pdf", filename: "Reporte.pdf" }],
    },
  );
  assert.equal(
    describeIncoming({ type: "document", document: { id: "D2" } })?.body,
    "📄 Te mandaron el archivo sin nombre",
  );
});

test("calcomanía, ubicación, contacto y reacción: igual que antes", () => {
  assert.deepEqual(describeIncoming({ type: "sticker", sticker: { id: "S1", mime_type: "image/webp" } }), {
    body: "Te mandaron una calcomanía",
    attachments: [{ kind: "sticker", mediaId: "S1", mime: "image/webp" }],
  });
  assert.deepEqual(
    describeIncoming({ type: "location", location: { latitude: 20.97, longitude: -89.62, name: "Consultorio", address: "Calle 60" } }),
    { body: "📍 Te mandaron su ubicación: https://maps.google.com/?q=20.97,-89.62 — Consultorio, Calle 60", attachments: null },
  );
  assert.deepEqual(
    describeIncoming({ type: "contacts", contacts: [{ name: { formatted_name: "Dr. Pech" }, phones: [{ phone: "+52 999 000 0000" }] }] }),
    { body: "👤 Te compartieron el contacto de Dr. Pech (+52 999 000 0000)", attachments: null },
  );
  assert.deepEqual(describeIncoming({ type: "reaction", reaction: { emoji: "👍" } }), {
    body: "Reaccionó 👍 a un mensaje",
    attachments: null,
  });
  assert.equal(describeIncoming({ type: "reaction", reaction: {} })?.body, "Quitó su reacción a un mensaje");
});

// ── Lo nuevo: lo que Meta avisa pero no entrega ─────────────────────────────

test("primer mensaje a un número de la app WhatsApp Business (131060): dice por qué y dónde verlo", () => {
  const out = describeIncoming({
    type: "unsupported",
    errors: [{ code: WA_ERROR_FIRST_MESSAGE_UNAVAILABLE, title: "This message is currently unavailable." }],
  });
  assert.match(out!.body, /primer mensaje de un paciente nuevo/);
  assert.match(out!.body, /WhatsApp del consultorio/);
  assert.notEqual(out!.body, UNSUPPORTED_BODY);
  assert.deepEqual(out!.attachments, [{ kind: "unsupported", waType: "unavailable", code: 131060 }]);
});

test("mensaje editado (el ejemplo de la referencia de Meta): 131051 + unsupported.type=edit", () => {
  const out = describeIncoming({
    type: "unsupported",
    errors: [{ code: 131051, title: "Message type unknown", error_data: { details: "Message type is currently not supported." } }],
    unsupported: { type: "edit" },
  });
  assert.match(out!.body, /^✏️ Editó un mensaje/);
  assert.deepEqual(out!.attachments, [{ kind: "unsupported", waType: "edit", code: 131051 }]);
});

test("cada unsupported.type documentado tiene su frase propia (no la genérica)", () => {
  const tipos = [
    "button", "edit", "gif", "group_invite", "hsm", "image", "interactive", "keep_in_chat", "link_preview",
    "list", "location", "media_placeholder", "order", "pin", "poll_creation", "poll_update", "product", "reaction",
  ];
  const frases = new Set<string>();
  for (const tipo of tipos) {
    const out = describeIncoming({ type: "unsupported", errors: [{ code: 131051 }], unsupported: { type: tipo } });
    assert.ok(out, tipo);
    assert.notEqual(out.body, UNSUPPORTED_BODY, `${tipo} cayó en la frase genérica`);
    assert.deepEqual(out.attachments, [{ kind: "unsupported", waType: tipo, code: 131051 }], tipo);
    frases.add(out.body);
  }
  // Varias respuestas con botones comparten redacción a propósito; el resto es distinto.
  assert.ok(frases.size >= 14, `solo ${frases.size} frases distintas`);
});

test("unsupported sin detalle, o con un tipo que Meta todavía no documenta: la frase de siempre, pero guardando qué fue", () => {
  assert.deepEqual(describeIncoming({ type: "unsupported", errors: [{ code: 131051 }] }), {
    body: UNSUPPORTED_BODY,
    attachments: [{ kind: "unsupported", waType: "unsupported", code: 131051 }],
  });
  assert.deepEqual(describeIncoming({ type: "unsupported", unsupported: { type: "Algo_Nuevo" } }), {
    body: UNSUPPORTED_BODY,
    attachments: [{ kind: "unsupported", waType: "algo_nuevo" }],
  });
  assert.deepEqual(describeIncoming({ type: "tipo_del_futuro" }), {
    body: UNSUPPORTED_BODY,
    attachments: [{ kind: "unsupported", waType: "tipo_del_futuro" }],
  });
});

test("la frase genérica no cambió: hay mensajes guardados con ella", () => {
  assert.equal(
    UNSUPPORTED_BODY,
    "Te mandaron un mensaje que el panel todavía no sabe mostrar. Ábrelo en el WhatsApp del consultorio.",
  );
});

test("pedido del catálogo: cuenta los productos y lleva la nota del paciente", () => {
  const out = describeIncoming({
    type: "order",
    order: { text: "para el viernes", product_items: [{ quantity: 2 }, { quantity: 1 }] },
  });
  assert.equal(
    out!.body,
    "🛒 Te mandaron un pedido del catálogo de WhatsApp (3 productos) — para el viernes. Ábrelo en el WhatsApp del consultorio.",
  );
  assert.deepEqual(out!.attachments, [{ kind: "unsupported", waType: "order" }]);
  assert.match(describeIncoming({ type: "order", order: { product_items: [{}] } })!.body, /\(1 producto\)/);
});

test("aviso del sistema (cambió de número): se muestra el texto de WhatsApp, sin marca de «no se puede ver»", () => {
  assert.deepEqual(describeIncoming({ type: "system", system: { body: "Ana cambió de 5215550001 a 5215550002" } }), {
    body: "ℹ️ Aviso de WhatsApp: Ana cambió de 5215550001 a 5215550002",
    attachments: null,
  });
  assert.equal(describeIncoming({ type: "system" })!.body, "ℹ️ WhatsApp mandó un aviso sobre este chat.");
});

test("interactivo que no es botón ni lista (formulario de WhatsApp) y botón sin texto", () => {
  const flow = describeIncoming({ type: "interactive", interactive: { type: "nfm_reply", nfm_reply: {} } });
  assert.match(flow!.body, /^📝 Contestó un formulario de WhatsApp/);
  assert.deepEqual(flow!.attachments, [{ kind: "unsupported", waType: "interactive.nfm_reply" }]);
  assert.deepEqual(describeIncoming({ type: "interactive", interactive: {} })!.attachments, [
    { kind: "unsupported", waType: "interactive" },
  ]);
  assert.deepEqual(describeIncoming({ type: "button", button: {} })!.attachments, [{ kind: "unsupported", waType: "button" }]);
});

test("nunca devuelve un adjunto sin mediaId como si fuera un archivo", () => {
  for (const msg of [
    { type: "unsupported", errors: [{ code: 131060 }] },
    { type: "order", order: {} },
    { type: "interactive", interactive: { type: "nfm_reply" } },
    { type: "x" },
  ]) {
    for (const att of describeIncoming(msg)!.attachments ?? []) {
      assert.equal(att.kind, "unsupported");
      assert.equal("mediaId" in att, false);
    }
  }
});
