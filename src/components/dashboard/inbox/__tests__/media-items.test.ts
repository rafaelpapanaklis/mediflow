// ws1-t11 — la parte sin React de los adjuntos del Inbox: leer lo guardado,
// decidir qué es cada archivo y cómo se abre, y qué texto queda bajo una foto.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bubbleLayoutOf,
  captionForBubble,
  failureFromStatus,
  fileFlavor,
  formatBytes,
  formatDuration,
  mediaSrc,
  normalizeAttachments,
  probeMedia,
  viewerModeOf,
  type MediaItem,
} from "../media-items";

const meta = (over: Partial<Extract<MediaItem, { via: "meta" }>>): MediaItem => ({
  via: "meta", index: 0, kind: "document", filename: null, mime: null, voice: false, size: null, stored: false, saved: null, ...over,
});

test("normalizeAttachments: basura no tumba el hilo", () => {
  for (const raw of [null, undefined, "x", 3, {}, { mediaId: "M1" }, [], [null, 1, "a", []], [{}]]) {
    assert.equal(normalizeAttachments(raw), null);
  }
});

test("normalizeAttachments: cada forma guardada y su índice real (el ?i= del proxy)", () => {
  const items = normalizeAttachments([
    { kind: "image", mediaId: "M1", mime: "image/jpeg" },
    null,
    { kind: "audio", mediaId: "A1", mime: "audio/ogg; codecs=opus", voice: true },
    { kind: "raro", mediaId: "X1", filename: " escaneo.stl " },
    { url: "https://cdn/x.pdf", name: "x.pdf", size: 2048 },
    { name: "Factura A-12.pdf", mime: "application/pdf", size: 84000 },
    { kind: "unsupported", waType: "edit", code: 131051 },
  ]);
  assert.deepEqual(items, [
    { via: "meta", index: 0, kind: "image", filename: null, mime: "image/jpeg", voice: false, size: null, stored: false, saved: null },
    { via: "meta", index: 2, kind: "audio", filename: null, mime: "audio/ogg; codecs=opus", voice: true, size: null, stored: false, saved: null },
    { via: "meta", index: 3, kind: "document", filename: "escaneo.stl", mime: null, voice: false, size: null, stored: false, saved: null },
    { via: "url", index: 4, url: "https://cdn/x.pdf", name: "x.pdf", mime: null, size: 2048 },
    { via: "record", index: 5, name: "Factura A-12.pdf", mime: "application/pdf", size: 84000 },
    { via: "unsupported", index: 6, waType: "edit", code: 131051 },
  ]);
});

test("fileFlavor: primero la extensión, luego el MIME; SVG nunca es imagen", () => {
  assert.equal(fileFlavor("Reporte.PDF", null), "pdf");
  assert.equal(fileFlavor(null, "application/pdf"), "pdf");
  assert.equal(fileFlavor("rx.jpg", "application/octet-stream"), "image");
  assert.equal(fileFlavor("receta.docx", null), "word");
  assert.equal(fileFlavor(null, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), "word");
  assert.equal(fileFlavor("lista.xlsx", null), "sheet");
  assert.equal(fileFlavor("escaneo.stl", "application/vnd.ms-pki.stl"), "model3d");
  assert.equal(fileFlavor(null, "application/vnd.ms-pki.stl"), "model3d");
  assert.equal(fileFlavor("datos.json", "application/json"), "text");
  assert.equal(fileFlavor("dibujo.svg", "image/svg+xml"), "file");
  assert.equal(fileFlavor(null, "image/svg+xml"), "file");
  assert.equal(fileFlavor(null, null), "file");
  assert.equal(fileFlavor("sin-extension", "application/octet-stream"), "file");
});

test("viewerModeOf: qué se abre dentro del panel y qué solo se descarga", () => {
  assert.equal(viewerModeOf(meta({ kind: "image" })), "image");
  assert.equal(viewerModeOf(meta({ kind: "sticker" })), "image");
  assert.equal(viewerModeOf(meta({ kind: "video" })), "video");
  assert.equal(viewerModeOf(meta({ kind: "audio" })), null);
  assert.equal(viewerModeOf(meta({ filename: "Reporte.pdf" })), "pdf");
  assert.equal(viewerModeOf(meta({ mime: "application/pdf" })), "pdf");
  // la radiografía mandada «como documento» se abre como foto
  assert.equal(viewerModeOf(meta({ filename: "panoramica.jpg", mime: "image/jpeg" })), "image");
  for (const filename of ["receta.docx", "escaneo.stl", "todo.zip", "dibujo.svg", "pagina.html"]) {
    assert.equal(viewerModeOf(meta({ filename })), null, filename);
  }
  // de fuera del proxy: solo imágenes; un PDF de fuera no entra en un iframe del panel
  assert.equal(viewerModeOf({ via: "url", index: 0, url: "https://cdn/a.png?x=1", name: null, mime: null, size: null }), "image");
  assert.equal(viewerModeOf({ via: "url", index: 0, url: "https://cdn/a.pdf", name: "a.pdf", mime: null, size: null }), null);
  assert.equal(viewerModeOf({ via: "record", index: 0, name: "a.pdf", mime: null, size: null }), null);
  assert.equal(viewerModeOf({ via: "unsupported", index: 0, waType: "edit", code: null }), null);
});

test("mediaSrc: URLs del proxy para ver, descargar, preguntar y reintentar", () => {
  assert.equal(mediaSrc("msg 1/a", 0), "/api/whatsapp/media/msg%201%2Fa?i=0");
  assert.equal(mediaSrc("m", 2, { download: true }), "/api/whatsapp/media/m?i=2&dl=1");
  assert.equal(mediaSrc("m", 1, { probe: true }), "/api/whatsapp/media/m?i=1&probe=1");
  assert.equal(mediaSrc("m", 0, { attempt: 3 }), "/api/whatsapp/media/m?i=0&r=3");
  assert.equal(mediaSrc("m", 0, { attempt: 0 }), "/api/whatsapp/media/m?i=0");
});

test("failureFromStatus: cada respuesta del proxy tiene su aviso", () => {
  assert.equal(failureFromStatus(200), null);
  assert.equal(failureFromStatus(206), null);
  assert.equal(failureFromStatus(410), "expired");
  assert.equal(failureFromStatus(503), "disconnected");
  for (const s of [401, 403, 404]) assert.equal(failureFromStatus(s), "unavailable", String(s));
  for (const s of [500, 502, 504, 429]) assert.equal(failureFromStatus(s), "error", String(s));
});

test("probeMedia: nunca lanza; red caída = error (se ofrece reintentar)", async () => {
  const ok = await probeMedia("/x", {
    fetchImpl: (async () => new Response(JSON.stringify({ ok: true, mime: "application/pdf", size: 1200 }), { status: 200 })) as typeof fetch,
  });
  assert.deepEqual(ok, { failure: null, mime: "application/pdf", size: 1200 });

  const gone = await probeMedia("/x", {
    fetchImpl: (async () => new Response(JSON.stringify({ error: "expired" }), { status: 410 })) as typeof fetch,
  });
  assert.deepEqual(gone, { failure: "expired", mime: null, size: null });

  const down = await probeMedia("/x", {
    fetchImpl: (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch,
  });
  assert.deepEqual(down, { failure: "error", mime: null, size: null });

  // el proxy contestó 200 pero sin JSON (no debería): existe, sin datos
  const raro = await probeMedia("/x", { fetchImpl: (async () => new Response("<html>", { status: 200 })) as typeof fetch });
  assert.deepEqual(raro, { failure: null, mime: null, size: null });
});

test("captionForBubble: bajo una foto queda solo lo que escribió el paciente", () => {
  const foto = [{ kind: "image", mediaId: "M1" }];
  assert.equal(captionForBubble("📷 Te mandaron una foto", foto), "");
  assert.equal(captionForBubble("📷 Te mandaron una foto — Me la tomaron en octubre", foto), "Me la tomaron en octubre");
  assert.equal(captionForBubble("🎥 Te mandaron un video — mira — bien", [{ kind: "video", mediaId: "V1" }]), "mira — bien");
  assert.equal(captionForBubble("Te mandaron una calcomanía", [{ kind: "sticker", mediaId: "S1" }]), "");
  assert.equal(captionForBubble("🎤 Te mandaron una nota de voz", [{ kind: "audio", mediaId: "A1" }]), "");
  const pdf = [{ kind: "document", mediaId: "D1", filename: "Reporte — final.pdf" }];
  assert.equal(captionForBubble("📄 Te mandaron el archivo Reporte — final.pdf", pdf), "");
  assert.equal(captionForBubble("📄 Te mandaron el archivo Reporte — final.pdf — es de ayer", pdf), "es de ayer");
  assert.equal(captionForBubble("📄 Te mandaron el archivo sin nombre", [{ kind: "document", mediaId: "D2" }]), "");
});

test("captionForBubble: lo que no es la frase del webhook no se toca", () => {
  const audio = [{ kind: "audio", mediaId: "A1" }];
  // la transcripción de una nota de voz es justo lo que hay que leer
  assert.equal(captionForBubble("🎤 Nota de voz: quiero mover mi cita", audio), "🎤 Nota de voz: quiero mover mi cita");
  assert.equal(captionForBubble("Hola, buenas tardes", null), "Hola, buenas tardes");
  assert.equal(captionForBubble("📷 Te mandaron una foto", null), "📷 Te mandaron una foto");
  // sin archivo que pintar (la foto llegó sin media id), la frase es lo único que hay
  assert.equal(captionForBubble("📷 Te mandaron una foto", [{ kind: "unsupported", waType: "image" }]), "📷 Te mandaron una foto");
  assert.equal(captionForBubble("📷 Te mandaron una fotografía", [{ kind: "image", mediaId: "M1" }]), "📷 Te mandaron una fotografía");
});

test("bubbleLayoutOf: lo que el marco de la burbuja necesita saber", () => {
  assert.equal(bubbleLayoutOf(null), "none");
  assert.equal(bubbleLayoutOf([{ kind: "image", mediaId: "M1" }]), "visual");
  assert.equal(bubbleLayoutOf([{ kind: "video", mediaId: "V1" }]), "visual");
  assert.equal(bubbleLayoutOf([{ kind: "document", mediaId: "D1", filename: "rx.jpg" }]), "visual");
  assert.equal(bubbleLayoutOf([{ kind: "document", mediaId: "D1", filename: "a.pdf" }]), "card");
  assert.equal(bubbleLayoutOf([{ kind: "audio", mediaId: "A1" }]), "card");
  assert.equal(bubbleLayoutOf([{ name: "Factura.pdf", size: 10 }]), "card");
  assert.equal(bubbleLayoutOf([{ kind: "unsupported", waType: "edit" }]), "unsupported");
});

test("formatBytes y formatDuration", () => {
  assert.equal(formatBytes(900), "900 B");
  assert.equal(formatBytes(84000), "82 KB");
  assert.equal(formatBytes(1_258_291), "1.2 MB");
  assert.equal(formatDuration(0), "0:00");
  assert.equal(formatDuration(23.4), "0:23");
  assert.equal(formatDuration(83), "1:23");
  assert.equal(formatDuration(3725), "1:02:05");
  assert.equal(formatDuration(Number.POSITIVE_INFINITY), "0:00");
  assert.equal(formatDuration(Number.NaN), "0:00");
});

// ── ws1-t11 (enviar y guardar) ──────────────────────────────────────────────

test("lo que mandó la clínica con el clip: se sirve por el proxy desde nuestra copia y trae su peso", () => {
  const items = normalizeAttachments([
    { kind: "document", storageKey: "c1/inbox/t1/u.pdf", name: "Presupuesto.pdf", mime: "application/pdf", size: 84000, mediaId: "M9" },
    { kind: "image", storageKey: "c1/inbox/t1/u.jpg", name: "foto.jpg", mime: "image/jpeg", size: 1200 },
  ]);
  assert.deepEqual(items, [
    { via: "meta", index: 0, kind: "document", filename: "Presupuesto.pdf", mime: "application/pdf", voice: false, size: 84000, stored: true, saved: null },
    { via: "meta", index: 1, kind: "image", filename: "foto.jpg", mime: "image/jpeg", voice: false, size: 1200, stored: true, saved: null },
  ]);
  assert.equal(viewerModeOf(items![0]), "pdf");
  assert.equal(viewerModeOf(items![1]), "image");
});

test("la marca «guardado en el expediente» viaja con el adjunto; una marca rota se ignora", () => {
  const marca = { destino: "archivo", patientId: "p1", detalle: "XRAY_PANORAMIC", recordId: "f1", at: "2026-11-17T22:00:00.000Z" };
  const [uno] = normalizeAttachments([{ kind: "image", mediaId: "M1", savedTo: marca }])!;
  assert.deepEqual(uno.via === "meta" ? uno.saved : null, marca);
  for (const rota of [null, "x", { destino: "otro", patientId: "p1" }, { destino: "archivo" }, []]) {
    const [it] = normalizeAttachments([{ kind: "image", mediaId: "M1", savedTo: rota }])!;
    assert.equal(it.via === "meta" ? it.saved : "x", null);
  }
});

test("captionForBubble: un archivo mandado sin pie no repite su etiqueta bajo la burbuja", () => {
  const foto = [{ kind: "image", storageKey: "c/inbox/t/u.jpg", name: "foto.jpg" }];
  assert.equal(captionForBubble("📷 Foto", foto), "");
  assert.equal(captionForBubble("🎥 Video", [{ kind: "video", storageKey: "c/inbox/t/u.mp4", name: "v.mp4" }]), "");
  assert.equal(captionForBubble("🎵 Audio", [{ kind: "audio", storageKey: "c/inbox/t/u.mp3", name: "a.mp3" }]), "");
  const pdf = [{ kind: "document", storageKey: "c/inbox/t/u.pdf", name: "Presupuesto.pdf" }];
  assert.equal(captionForBubble("📄 Presupuesto.pdf", pdf), "");
  // con pie, el pie se queda entero
  assert.equal(captionForBubble("Te mando tu presupuesto", pdf), "Te mando tu presupuesto");
  assert.equal(captionForBubble("📷 Foto de tu radiografía", foto), "📷 Foto de tu radiografía");
});
