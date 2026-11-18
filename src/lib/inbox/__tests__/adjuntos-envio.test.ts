// ws1-t11 — reglas para mandar un archivo por WhatsApp desde el Inbox: qué
// tipos van, cuánto pueden pesar, cuándo se apaga el clip y qué se guarda.
// Los límites son los de Meta Cloud API (ver la cabecera de adjuntos-envio.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACCEPT_ENVIO,
  LIMITE_ENVIO_BYTES,
  LIMITE_META_DOCUMENTO_BYTES,
  carpetaDeAdjuntos,
  clasificarParaEnvio,
  cuerpoSinPie,
  megas,
  motivoClipApagado,
  perfilDeEnvio,
  rutaDeAdjunto,
} from "../adjuntos-envio";

const MB = 1024 * 1024;

test("límites: imagen 5 MB, video y audio 16 MB (los de Meta); documento, tope propio que no pasa del de Meta", () => {
  assert.equal(LIMITE_ENVIO_BYTES.image, 5 * MB);
  assert.equal(LIMITE_ENVIO_BYTES.video, 16 * MB);
  assert.equal(LIMITE_ENVIO_BYTES.audio, 16 * MB);
  assert.equal(LIMITE_META_DOCUMENTO_BYTES, 100 * MB);
  assert.ok(LIMITE_ENVIO_BYTES.document <= LIMITE_META_DOCUMENTO_BYTES);
});

test("cada tipo que Meta deja mandar se clasifica con el MIME que Meta espera", () => {
  const casos: Array<[string, string, string]> = [
    ["foto.JPG", "image", "image/jpeg"],
    ["foto.jpeg", "image", "image/jpeg"],
    ["captura.png", "image", "image/png"],
    ["video.mp4", "video", "video/mp4"],
    ["audio.mp3", "audio", "audio/mpeg"],
    ["nota.m4a", "audio", "audio/mp4"],
    ["nota.aac", "audio", "audio/aac"],
    ["voz.ogg", "audio", "audio/ogg"],
    ["Presupuesto.pdf", "document", "application/pdf"],
    ["carta.docx", "document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["lista.xlsx", "document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["plan.pptx", "document", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ];
  for (const [nombre, tipo, mime] of casos) {
    const c = clasificarParaEnvio({ nombre, bytes: 1000 });
    assert.equal(c.ok, true, nombre);
    if (c.ok) {
      assert.equal(c.tipo, tipo, nombre);
      assert.equal(c.metaMime, mime, nombre);
    }
  }
});

test("lo que no va se dice antes de subir: tipo no admitido, sin extensión, vacío", () => {
  for (const nombre of ["virus.exe", "pagina.html", "dibujo.svg", "escaneo.stl", "todo.zip", "notas.txt", "viejo.doc", "sin-extension", "foto.heic", "anim.gif", "x.webp"]) {
    const c = clasificarParaEnvio({ nombre, bytes: 1000 });
    assert.deepEqual(c, { ok: false, motivo: "tipo", tipo: null, maxBytes: null }, nombre);
  }
  assert.deepEqual(clasificarParaEnvio({ nombre: "foto.jpg", bytes: 0 }), { ok: false, motivo: "vacio", tipo: "image", maxBytes: 5 * MB });
  assert.equal(clasificarParaEnvio({ nombre: "foto.jpg", bytes: Number.NaN }).ok, false);
});

test("límite por tipo: justo en el tope pasa; un byte más, no — y dice el tope", () => {
  for (const [nombre, tipo] of [["a.jpg", "image"], ["a.mp4", "video"], ["a.mp3", "audio"], ["a.pdf", "document"]] as const) {
    const max = LIMITE_ENVIO_BYTES[tipo];
    assert.equal(clasificarParaEnvio({ nombre, bytes: max }).ok, true, nombre);
    assert.deepEqual(clasificarParaEnvio({ nombre, bytes: max + 1 }), { ok: false, motivo: "tamano", tipo, maxBytes: max }, nombre);
  }
  assert.equal(megas(5 * MB), "5 MB");
});

test("perfil de validación: el archivo tiene que SER por sus bytes lo que dice su nombre", () => {
  assert.equal(perfilDeEnvio("virus.exe"), null);
  const pdf = perfilDeEnvio("Presupuesto.pdf")!;
  assert.deepEqual(pdf.mimesPermitidos, ["application/pdf"]);
  assert.equal(pdf.pdfProfundo, true);
  assert.equal(pdf.maxBytes, LIMITE_ENVIO_BYTES.document);
  const jpg = perfilDeEnvio("foto.jpg")!;
  assert.deepEqual(jpg.mimesPermitidos, ["image/jpeg"]);
  assert.equal(jpg.imagen, true);
  // .ogg solo con OPUS: un Vorbis se detecta "audio/ogg" a secas y Meta lo rechaza.
  assert.deepEqual(perfilDeEnvio("voz.ogg")!.mimesPermitidos, ["audio/ogg; codecs=opus"]);
  // file-type llama "audio/x-m4a" a lo que Meta espera como "audio/mp4".
  assert.deepEqual(perfilDeEnvio("nota.m4a")!.mimesPermitidos, ["audio/x-m4a"]);
});

test("el clip se apaga con su motivo: sin permiso, otro canal, nota interna, ventana de 24 h cerrada", () => {
  const base = { canal: "WHATSAPP", ventanaAbierta: true, puedeEnviar: true, modo: "reply" as const };
  assert.equal(motivoClipApagado(base), null);
  assert.equal(motivoClipApagado({ ...base, puedeEnviar: false }), "permiso");
  for (const canal of ["EMAIL", "PORTAL", "PORTAL_FORM", null, undefined]) {
    assert.equal(motivoClipApagado({ ...base, canal }), "canal", String(canal));
  }
  assert.equal(motivoClipApagado({ ...base, modo: "internal" }), "nota");
  assert.equal(motivoClipApagado({ ...base, ventanaAbierta: false }), "ventana");
  // sin permiso manda sobre todo lo demás
  assert.equal(motivoClipApagado({ canal: "EMAIL", ventanaAbierta: false, puedeEnviar: false, modo: "internal" }), "permiso");
});

test("la copia se guarda por clínica y por hilo, con uuid y la extensión del formato (nunca el nombre del usuario)", () => {
  assert.equal(carpetaDeAdjuntos("cli_a", "hilo1"), "cli_a/inbox/hilo1/");
  assert.equal(rutaDeAdjunto("cli_a", "hilo1", "uuid-1", "Mi Presupuesto (final).PDF"), "cli_a/inbox/hilo1/uuid-1.pdf");
  assert.equal(rutaDeAdjunto("cli_a", "hilo1", "uuid-1", "../../otra/cosa.jpg"), "cli_a/inbox/hilo1/uuid-1.jpg");
});

test("cuerpo del mensaje cuando no hay pie, y el accept del selector", () => {
  assert.equal(cuerpoSinPie("image", "x.jpg"), "📷 Foto");
  assert.equal(cuerpoSinPie("video", "x.mp4"), "🎥 Video");
  assert.equal(cuerpoSinPie("audio", "x.mp3"), "🎵 Audio");
  assert.equal(cuerpoSinPie("document", "Presupuesto.pdf"), "📄 Presupuesto.pdf");
  assert.ok(ACCEPT_ENVIO.split(",").includes(".pdf") && ACCEPT_ENVIO.split(",").includes(".jpg"));
  assert.equal(ACCEPT_ENVIO.includes(".exe"), false);
});
