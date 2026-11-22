/**
 * ws1-t4 ronda 2 — fallas «de nuestra parte» al subir o ver archivos clínicos 2D.
 *
 *   npm run test:archivos-clinicos
 *
 * 1 subida > 4.5 MB (helper del navegador) · 2 copia de vista TIFF (decisión) ·
 * 3 .dcm en el visor de radiografías · 4 nombres con acentos y «#» · 5 mimeType
 * nulo · 6 URLs firmadas que caducan · 7 .tif en la importación · 8 HEIC en el
 * servidor. Las rutas se prueban aparte (src/app/api/xrays/__tests__/subida-directa.test.ts).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sanitizarNombreArchivo, validarArchivo, PERFILES, MENSAJE_HEIC } from "../validar-archivo";
import { tipoVisual, necesitaVistaPrevia, urlParaVer, extensionDe } from "../tipo-archivo-visual";
import {
  XRAY_ACCEPT,
  XRAY_MULTIPART_MAX_BYTES,
  MENSAJE_DICOM,
  extensionDeRadiografia,
  esDicomPorNombre,
  esPathDeRadiografia,
} from "../xray-direct-upload";
import { fetchSubidaRadiografia } from "../xray-upload-client";
import { BULK_FILE_EXT, isBulkFileExt, mimeForBulkFileExt } from "../patient-bulk-file-upload";
import {
  fusionarArchivosFrescos,
  puedeRefrescarPorError,
  urlsPorCaducar,
  URL_REFRESCO_MS,
} from "../../../app/dashboard/xrays/urls-firmadas";

// ── 4. Nombres ─────────────────────────────────────────────────────────────

test("4 · el nombre visible conserva acentos, ñ, «#», espacios y paréntesis", () => {
  for (const n of ["Radiografía #3 Velázquez.jpg", "Ñúñez (panorámica) 2026.tif", "Peña – control #12.pdf"]) {
    assert.equal(sanitizarNombreArchivo(n), n);
  }
});

test("4 · el saneador sigue quitando lo peligroso: rutas, control, invisibles, reservados, puntos dobles", () => {
  assert.equal(sanitizarNombreArchivo("../../etc/passwd"), "passwd");
  assert.equal(sanitizarNombreArchivo("C:\\fotos\\rx.jpg"), "rx.jpg");
  assert.equal(sanitizarNombreArchivo("rx\u202Egpj.exe"), "rxgpj.exe", "sin el RLO que invierte el texto");
  assert.equal(sanitizarNombreArchivo("a\u0000b\u0007c.jpg"), "abc.jpg");
  assert.equal(sanitizarNombreArchivo('a<b>c:"d|e?f*.jpg'), "a_b_c_d_e_f_.jpg");
  assert.equal(sanitizarNombreArchivo("x..jpg"), "x_jpg");
  assert.equal(sanitizarNombreArchivo("   "), "archivo");
  const largo = sanitizarNombreArchivo("é".repeat(300) + "😀.jpg");
  assert.ok(Array.from(largo).length <= 120);
  assert.ok(!largo.includes("\uFFFD"));
  // NFC: una «é» descompuesta se guarda compuesta (búsquedas y comparación estables).
  assert.equal(sanitizarNombreArchivo("Me\u0301ndez.jpg"), "Méndez.jpg");
});

test("4 · validarArchivo devuelve el nombre tal cual lo escribió la clínica (path aparte)", async () => {
  const sharp = (await import("sharp")).default;
  const jpg = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#888" } }).jpeg().toBuffer();
  const r = await validarArchivo({ bytes: jpg, nombreOriginal: "Radiografía #3 Velázquez.jpg", perfil: PERFILES.RADIOGRAFIA });
  assert.ok(r.ok);
  assert.equal(r.ok && r.nombreSaneado, "Radiografía #3 Velázquez.jpg");
  // El path de storage nunca lleva el nombre: solo ids saneados + epoch_uuid.ext.
  assert.ok(esPathDeRadiografia("cli_1/pat_1/1763769600000_0f8fad5b-d9cb-469f-a165-70867728950e.jpg", "cli_1", "pat_1"));
  assert.ok(!esPathDeRadiografia("cli_1/pat_1/Radiografía #3.jpg", "cli_1", "pat_1"));
});

// ── 8. HEIC en el servidor ─────────────────────────────────────────────────

function heicFalso(): Buffer {
  // Caja ftyp con marca «heic»: lo que file-type reconoce como image/heic.
  const ftyp = Buffer.alloc(24);
  ftyp.writeUInt32BE(24, 0);
  ftyp.write("ftyp", 4);
  ftyp.write("heic", 8);
  ftyp.writeUInt32BE(0, 12);
  ftyp.write("mif1", 16);
  ftyp.write("heic", 20);
  return Buffer.concat([ftyp, Buffer.alloc(4000, 7)]);
}

test("8 · FOTO_CLINICA rechaza HEIC con un mensaje que dice qué hacer (como el navegador)", async () => {
  const r = await validarArchivo({ bytes: heicFalso(), nombreOriginal: "IMG_0042.HEIC", perfil: PERFILES.FOTO_CLINICA });
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.motivo, MENSAJE_HEIC);
  assert.equal(!r.ok && r.codigo, "tipo_no_permitido");
  assert.ok(!(PERFILES.FOTO_CLINICA.mimesPermitidos as readonly string[]).includes("image/heic"));
  // Mismo consejo que el de la pestaña Fotos (src/i18n: patients.fotosTab.heicNoLegible).
  const es = JSON.parse(readFileSync("src/i18n/dictionaries/es.json", "utf8"));
  assert.match(es.patients.fotosTab.heicNoLegible, /Más compatible/);
  assert.match(MENSAJE_HEIC, /Más compatible/);
});

// ── 5. mimeType nulo ───────────────────────────────────────────────────────

test("5 · sin mimeType se decide por el nombre o el path; nunca revienta", () => {
  assert.equal(tipoVisual({ mimeType: null, name: "pano.JPG", url: "x" }), "imagen");
  assert.equal(tipoVisual({ mimeType: null, name: "velazquez arenas juan pablo_jpg", url: "" }), "imagen");
  assert.equal(tipoVisual({ mimeType: undefined, name: "sin extension", url: "https://s.test/c/p/1_u.png?token=1" }), "imagen");
  assert.equal(tipoVisual({ mimeType: "", name: "informe.pdf" }), "pdf");
  assert.equal(tipoVisual({ mimeType: "application/octet-stream", name: "rx.tiff" }), "imagen");
  assert.equal(tipoVisual({ mimeType: null, name: "notas.docx" }), "otro");
  assert.equal(tipoVisual({}), "otro");
  assert.equal(tipoVisual({ mimeType: "image/jpeg", name: "x.pdf" }), "imagen", "si hay mimeType, manda");
  assert.equal(extensionDe("a/b/c.TIF?token=1#x"), "tif");
});

// ── 2. Copia de vista ──────────────────────────────────────────────────────

test("2 · solo los TIFF necesitan copia de vista; el visor pinta la copia y descarga el original", () => {
  assert.ok(necesitaVistaPrevia({ mimeType: "image/tiff" }));
  assert.ok(necesitaVistaPrevia({ mimeType: null, name: "sensor.tif" }));
  assert.ok(!necesitaVistaPrevia({ mimeType: "image/jpeg", name: "x.tif" }));
  assert.ok(!necesitaVistaPrevia({ mimeType: "image/bmp" }), "BMP sí lo pintan los navegadores");
  assert.ok(!necesitaVistaPrevia({ mimeType: "application/pdf" }));
  assert.equal(urlParaVer({ url: "orig", previewUrl: "vista" }), "vista");
  assert.equal(urlParaVer({ url: "orig", previewUrl: "" }), "orig");
  assert.equal(urlParaVer({ url: "orig" }), "orig");
});

// ── 3. DICOM en el visor de radiografías ───────────────────────────────────

test("3 · el accept del visor y el servidor dicen lo mismo; .dcm no se ofrece y se dice dónde va", () => {
  assert.ok(!/dcm/i.test(XRAY_ACCEPT));
  for (const n of ["a.jpg", "a.jpeg", "a.png", "a.gif", "a.webp", "a.bmp", "a.tif", "a.tiff", "a.pdf"]) {
    const ext = extensionDeRadiografia(n);
    assert.ok(ext, n);
    // Lo que acepta el servidor lo ofrece el <input>: image/* o la extensión explícita.
    assert.ok(XRAY_ACCEPT.includes("image/*") && (n.endsWith(".pdf") ? XRAY_ACCEPT.includes(".pdf") : true), n);
  }
  assert.ok(XRAY_ACCEPT.includes(".tif") && XRAY_ACCEPT.includes(".tiff"));
  for (const n of ["tomo.dcm", "TOMO.DICOM", "cbct.zip"]) {
    assert.ok(esDicomPorNombre(n), n);
    assert.equal(extensionDeRadiografia(n), null);
  }
  assert.match(MENSAJE_DICOM, /Modelos 3D/);
  const visor = readFileSync("src/app/dashboard/xrays/xrays-client.tsx", "utf8");
  assert.match(visor, /accept=\{XRAY_ACCEPT\}/);
  assert.doesNotMatch(visor, /accept="image\/\*,\.dcm"/);
});

// ── 1. Helper del navegador ────────────────────────────────────────────────

function fetchFalso(respuestas: Record<string, (init: any) => Response>) {
  const llamadas: Array<{ url: string; method: string; body: any }> = [];
  const f = (async (url: string, init: any = {}) => {
    llamadas.push({ url, method: init.method ?? "GET", body: init.body });
    const clave = Object.keys(respuestas).find((k) => url.startsWith(k));
    if (!clave) throw new Error(`sin respuesta para ${url}`);
    return respuestas[clave](init);
  }) as unknown as typeof fetch;
  return { f, llamadas };
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

function formCon(bytes: number, nombre: string): FormData {
  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], nombre, { type: "image/jpeg" }));
  form.append("patientId", "pat_1");
  form.append("category", "XRAY_PANORAMIC");
  return form;
}

test("1 · ≤ 4 MB: el multipart de siempre", async () => {
  const { f, llamadas } = fetchFalso({ "/api/xrays": () => json({ id: "f1" }, 201) });
  const r = await fetchSubidaRadiografia(formCon(1000, "rx.jpg"), { fetchImpl: f });
  assert.equal(r.status, 201);
  assert.deepEqual(llamadas.map((l) => `${l.method} ${l.url}`), ["POST /api/xrays"]);
});

test("1 · > 4 MB: sign → PUT directo al bucket → confirm, con categoría y nombre", async () => {
  const { f, llamadas } = fetchFalso({
    "/api/xrays/sign": () => json({ path: "c/p/1_u.jpg", signedUrl: "https://bucket.test/subir", contentType: "image/jpeg" }),
    "https://bucket.test/": () => new Response("{}", { status: 200 }),
    "/api/xrays/confirm": () => json({ id: "f2", name: "Radiografía #3.jpg" }, 201),
  });
  const r = await fetchSubidaRadiografia(formCon(XRAY_MULTIPART_MAX_BYTES + 1, "Radiografía #3.jpg"), { fetchImpl: f });
  assert.equal(r.status, 201);
  assert.deepEqual(llamadas.map((l) => `${l.method} ${l.url.split("?")[0]}`), [
    "POST /api/xrays/sign",
    "PUT https://bucket.test/subir",
    "POST /api/xrays/confirm",
  ]);
  const confirm = JSON.parse(llamadas[2].body);
  assert.equal(confirm.category, "XRAY_PANORAMIC");
  assert.equal(confirm.name, "Radiografía #3.jpg");
  assert.equal(confirm.path, "c/p/1_u.jpg");
});

test("1 · si el PUT falla se limpia el objeto y se devuelve un error legible", async () => {
  const { f, llamadas } = fetchFalso({
    "/api/xrays/sign": () => json({ path: "c/p/1_u.jpg", signedUrl: "https://bucket.test/subir", contentType: "image/jpeg" }),
    "https://bucket.test/": () => new Response("", { status: 503 }),
    "/api/xrays/abort": () => json({ ok: true }),
  });
  const r = await fetchSubidaRadiografia(formCon(XRAY_MULTIPART_MAX_BYTES + 1, "rx.jpg"), { fetchImpl: f });
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /interrumpió/);
  assert.equal(llamadas.at(-1)!.url, "/api/xrays/abort");
});

test("1 · el sign que rebota (cuota, 413) llega tal cual; .dcm no sale a la red", async () => {
  const { f } = fetchFalso({ "/api/xrays/sign": () => json({ error: "Sin espacio", code: "PLAN_LIMIT_STORAGE" }, 402) });
  const r = await fetchSubidaRadiografia(formCon(XRAY_MULTIPART_MAX_BYTES + 1, "rx.jpg"), { fetchImpl: f });
  assert.equal(r.status, 402);
  const sinRed = fetchFalso({});
  const dcm = await fetchSubidaRadiografia(formCon(10, "tomo.dcm"), { fetchImpl: sinRed.f });
  assert.equal(dcm.status, 400);
  assert.equal(sinRed.llamadas.length, 0);
});

// ── 6. URLs firmadas ───────────────────────────────────────────────────────

test("6 · se renuevan antes de caducar (TTL 5 min) y con tope tras un error de carga", () => {
  const t0 = 1_000_000;
  assert.ok(!urlsPorCaducar(t0, t0 + URL_REFRESCO_MS - 1));
  assert.ok(urlsPorCaducar(t0, t0 + URL_REFRESCO_MS));
  assert.ok(URL_REFRESCO_MS < 300_000, "antes de los 5 min del TTL");
  assert.ok(!puedeRefrescarPorError(t0, t0 + 5_000));
  assert.ok(puedeRefrescarPorError(t0, t0 + 25_000));
});

test("6 · la lista fresca conserva paciente y análisis IA, y no toca otros pacientes", () => {
  const pac = { id: "p1" };
  const prev = [
    { id: "a", url: "vieja", patient: pac, xrayAnalysis: { summary: "hallazgos" } },
    { id: "b", url: "otra", patient: { id: "p2" }, xrayAnalysis: null },
  ];
  const frescos = [{ id: "a", url: "nueva", patient: undefined as any, xrayAnalysis: undefined }];
  const r = fusionarArchivosFrescos(prev as any[], frescos as any[], "p1");
  assert.equal(r[0].url, "nueva");
  assert.equal(r[0].patient, pac);
  assert.deepEqual(r[0].xrayAnalysis, { summary: "hallazgos" });
  assert.equal(r[1].id, "b");
});

test("6 · la página del paciente ya no pinta el path pelado en el primer render", () => {
  const pagina = readFileSync("src/app/dashboard/xrays/[patientId]/page.tsx", "utf8");
  assert.doesNotMatch(pagina, /toPublicFileUrl\(/);
  assert.match(pagina, /signMaybeUrls\(paths\)/);
  assert.match(pagina, /soloDeSuClinica/);
});

// ── 7. Importación masiva ──────────────────────────────────────────────────

test("7 · la importación masiva acepta .tif y .tiff como image/tiff", () => {
  assert.ok((BULK_FILE_EXT as readonly string[]).includes("tif"));
  for (const e of ["tif", "TIF", "tiff"]) assert.ok(isBulkFileExt(e), e);
  assert.equal(mimeForBulkFileExt("tif"), "image/tiff");
  assert.ok(necesitaVistaPrevia({ mimeType: mimeForBulkFileExt("tif") }), "y el visor le genera su copia de vista");
});
