// ws1-t11 — lo que el proxy de adjuntos decide sin tocar la red: qué adjunto
// se pidió, con qué tipo se sirve, en línea o descarga, con qué nombre, y qué
// se contesta cuando Meta ya no tiene el archivo.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildMediaHeaders,
  canInline,
  contentDisposition,
  fallbackFilename,
  pickAttachment,
  resolveContentType,
  upstreamFailure,
} from "../media-response";

const PDF = { mediaId: "D1", kind: "document", mime: "application/pdf", filename: "Reporte radiológico.pdf" };

test("pickAttachment: índice 0 por defecto, y solo sirve lo que vive en Meta", () => {
  const list = [{ kind: "image", mediaId: "M1", mime: "image/jpeg" }, PDF, { url: "https://x/y.pdf", name: "y.pdf" }];
  assert.deepEqual(pickAttachment(list, null), { mediaId: "M1", filename: null, mime: "image/jpeg", kind: "image" });
  assert.deepEqual(pickAttachment(list, ""), { mediaId: "M1", filename: null, mime: "image/jpeg", kind: "image" });
  assert.equal(pickAttachment(list, "1")?.filename, "Reporte radiológico.pdf");
  // adjunto mandado por el panel (lleva url, no mediaId): no es del proxy
  assert.equal(pickAttachment(list, "2"), null);
});

test("pickAttachment: índices raros, basura y la marca de «no se puede mostrar» no sirven nada", () => {
  const list = [{ kind: "image", mediaId: "M1" }];
  for (const i of ["-1", "1.5", "abc", "99", "1e3"]) assert.equal(pickAttachment(list, i), null, i);
  assert.equal(pickAttachment(null, null), null);
  assert.equal(pickAttachment({ mediaId: "M1" }, null), null);
  assert.equal(pickAttachment([null], null), null);
  assert.equal(pickAttachment([[{ mediaId: "M1" }]], null), null);
  assert.equal(pickAttachment([{ mediaId: "" }], null), null);
  assert.equal(pickAttachment([{ kind: "unsupported", waType: "edit", code: 131051 }], null), null);
});

test("canInline: PDF, imagen, audio y video sí; html, svg y lo desconocido se descargan", () => {
  for (const ok of ["application/pdf", "image/jpeg", "IMAGE/PNG", "audio/ogg; codecs=opus", "video/mp4"]) {
    assert.equal(canInline(ok), true, ok);
  }
  for (const no of ["text/html", "image/svg+xml", "application/octet-stream", "application/xhtml+xml", "text/javascript", ""]) {
    assert.equal(canInline(no), false, no);
  }
});

test("Content-Type: manda Meta; un tipo genérico se afina solo hacia tipos seguros", () => {
  // Meta dice algo concreto: se respeta, aunque el nombre diga otra cosa.
  assert.equal(
    resolveContentType({ upstream: "application/pdf", metaMime: "application/pdf", storedMime: null, filename: "x.html" }),
    "application/pdf",
  );
  assert.equal(
    resolveContentType({ upstream: "text/html", metaMime: "text/html", storedMime: "application/pdf", filename: "x.pdf" }),
    "text/html",
  );
  // El caso real: el PDF llega de Meta como octet-stream y no se podía abrir en el visor.
  assert.equal(
    resolveContentType({ upstream: "application/octet-stream", metaMime: "application/octet-stream", storedMime: "application/pdf", filename: null }),
    "application/pdf",
  );
  assert.equal(
    resolveContentType({ upstream: "application/octet-stream", metaMime: null, storedMime: null, filename: "Radiografía.PDF" }),
    "application/pdf",
  );
  assert.equal(
    resolveContentType({ upstream: null, metaMime: "audio/ogg; codecs=opus", storedMime: null, filename: null }),
    "audio/ogg; codecs=opus",
  );
  assert.equal(
    resolveContentType({ upstream: "binary/octet-stream", metaMime: null, storedMime: "audio/ogg; codecs=opus", filename: null }),
    "audio/ogg",
  );
});

test("Content-Type: nunca se adivina hacia algo que se ejecute", () => {
  for (const [storedMime, filename] of [
    ["text/html", "pagina.html"],
    ["image/svg+xml", "dibujo.svg"],
    ["application/javascript", "x.js"],
    [null, "x.xml"],
    [null, "modelo.stl"],
  ] as Array<[string | null, string]>) {
    const type = resolveContentType({ upstream: "application/octet-stream", metaMime: null, storedMime, filename });
    assert.equal(type, "application/octet-stream", `${storedMime} / ${filename}`);
    assert.equal(canInline(type), false);
  }
});

test("Content-Disposition: nombre seguro, con su variante UTF-8", () => {
  assert.equal(contentDisposition("inline", null), "inline");
  assert.equal(
    contentDisposition("inline", "Reporte radiológico.pdf"),
    `inline; filename="Reporte radiol_gico.pdf"; filename*=UTF-8''Reporte%20radiol%C3%B3gico.pdf`,
  );
  const raro = contentDisposition("attachment", 'a"b;c\\d\r\n(1).pdf');
  assert.equal(raro.includes("\r") || raro.includes("\n"), false);
  assert.match(raro, /^attachment; filename="a_b_c_d__\(1\)\.pdf"; filename\*=UTF-8''/);
  assert.match(raro, /%281%29\.pdf$/);
});

test("nombre por defecto para lo que WhatsApp manda sin nombre", () => {
  assert.equal(fallbackFilename("image/jpeg"), "foto-whatsapp.jpg");
  assert.equal(fallbackFilename("audio/ogg; codecs=opus"), "audio-whatsapp.ogg");
  assert.equal(fallbackFilename("application/pdf"), "documento-whatsapp.pdf");
  assert.equal(fallbackFilename("application/octet-stream"), null);
});

test("PDF e imagen se sirven en línea (para el visor); ?dl=1 fuerza la descarga", () => {
  const upstream = new Headers({ "content-type": "application/pdf", "content-length": "1200" });
  const ver = buildMediaHeaders({ upstream, metaMime: "application/pdf", stored: PDF, download: false });
  assert.equal(ver.get("content-type"), "application/pdf");
  assert.match(ver.get("content-disposition")!, /^inline; filename="Reporte radiol_gico\.pdf"/);
  assert.equal(ver.get("content-length"), "1200");
  assert.equal(ver.get("x-content-type-options"), "nosniff");
  assert.equal(ver.get("cache-control"), "private, max-age=3600");

  const bajar = buildMediaHeaders({ upstream, metaMime: "application/pdf", stored: PDF, download: true });
  assert.match(bajar.get("content-disposition")!, /^attachment; filename=/);

  const foto = buildMediaHeaders({
    upstream: new Headers({ "content-type": "image/jpeg" }),
    metaMime: "image/jpeg",
    stored: { filename: null, mime: "image/jpeg" },
    download: true,
  });
  // sin nombre de WhatsApp: se guarda con un nombre que abre
  assert.match(foto.get("content-disposition")!, /^attachment; filename="foto-whatsapp\.jpg"/);
});

test("un .html mandado «como documento» jamás se pinta: descarga y nosniff", () => {
  const h = buildMediaHeaders({
    upstream: new Headers({ "content-type": "text/html; charset=utf-8" }),
    metaMime: "text/html",
    stored: { filename: "factura.html", mime: "text/html" },
    download: false,
  });
  assert.match(h.get("content-disposition")!, /^attachment;/);
  assert.equal(h.get("x-content-type-options"), "nosniff");
});

test("Range: el 206 conserva Content-Range y Accept-Ranges (adelantar un video o un audio)", () => {
  const h = buildMediaHeaders({
    upstream: new Headers({
      "content-type": "video/mp4",
      "content-length": "1024",
      "content-range": "bytes 0-1023/52000",
      "accept-ranges": "bytes",
      "set-cookie": "x=1",
      "x-fb-debug": "abc",
    }),
    metaMime: "video/mp4",
    stored: { filename: null, mime: "video/mp4" },
    download: false,
  });
  assert.equal(h.get("content-range"), "bytes 0-1023/52000");
  assert.equal(h.get("accept-ranges"), "bytes");
  assert.equal(h.get("content-length"), "1024");
  assert.match(h.get("content-disposition")!, /^inline/);
  // nada más de Meta se cuela
  assert.equal(h.get("set-cookie"), null);
  assert.equal(h.get("x-fb-debug"), null);
});

test("cuerpo que venía comprimido: no se copia un Content-Length que cortaría la respuesta", () => {
  const h = buildMediaHeaders({
    upstream: new Headers({ "content-type": "application/pdf", "content-length": "500", "content-encoding": "gzip" }),
    metaMime: "application/pdf",
    stored: PDF,
    download: false,
  });
  assert.equal(h.get("content-length"), null);
});

test("410: Meta ya no tiene el archivo (404 o 410 al descargar); lo demás es fallo de Meta (502)", () => {
  assert.deepEqual(upstreamFailure(404), { status: 410, error: "expired" });
  assert.deepEqual(upstreamFailure(410), { status: 410, error: "expired" });
  for (const s of [400, 401, 403, 429, 500, 502, 503]) {
    assert.deepEqual(upstreamFailure(s), { status: 502, error: "upstream" }, String(s));
  }
});
