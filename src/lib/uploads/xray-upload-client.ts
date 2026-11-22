/**
 * Subida de radiografías/archivos clínicos 2D desde el NAVEGADOR, sin el tope
 * de ~4.5 MB del multipart (contrato en xray-direct-upload.ts).
 *
 * Reemplazo DIRECTO de `fetch("/api/xrays", { method: "POST", body: formData })`:
 * recibe el MISMO FormData (file, patientId, category, notes, toothNumber,
 * takenAt) y devuelve un Response con el MISMO cuerpo (el PatientFile creado, o
 * `{ error }`). Así cada pantalla que sube cambia una sola llamada.
 *   · archivo ≤ 4 MB → multipart de siempre (POST /api/xrays)
 *   · archivo > 4 MB → POST /api/xrays/sign → PUT directo al bucket → POST /api/xrays/confirm
 */

import {
  MENSAJE_DICOM,
  XRAY_MAX_BYTES,
  esDicomPorNombre,
  vaPorSubidaDirecta,
} from "./xray-direct-upload";

function respuestaError(error: string, status: number, code?: string): Response {
  return new Response(JSON.stringify(code ? { error, code } : { error }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function texto(v: FormDataEntryValue | null): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

async function limpiar(f: typeof fetch, patientId: string, path: string): Promise<void> {
  try {
    await f("/api/xrays/abort", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ patientId, path }),
      keepalive: true,
    });
  } catch {
    /* best-effort */
  }
}

export async function fetchSubidaRadiografia(
  form: FormData,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<Response> {
  const f = opts.fetchImpl ?? fetch;
  const file = form.get("file");
  if (!(file instanceof Blob)) return f("/api/xrays", { method: "POST", body: form });
  const name = (file as File).name || "archivo";
  if (esDicomPorNombre(name)) return respuestaError(MENSAJE_DICOM, 400, "DICOM_EN_MODELOS_3D");
  if (!vaPorSubidaDirecta(file.size)) return f("/api/xrays", { method: "POST", body: form });
  if (file.size > XRAY_MAX_BYTES) {
    return respuestaError(`Archivo demasiado grande (máx ${Math.round(XRAY_MAX_BYTES / 1024 / 1024)} MB)`, 413);
  }

  const patientId = texto(form.get("patientId")) ?? "";
  const signRes = await f("/api/xrays/sign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ patientId, name, size: file.size }),
  });
  if (!signRes.ok) return signRes; // 400/402/413/429 con el mensaje del servidor
  const { path, signedUrl, contentType } = (await signRes.json()) as {
    path: string;
    signedUrl: string;
    contentType: string;
  };

  // PUT directo al bucket (un reintento ante corte de red o 5xx).
  let put: Response | null = null;
  for (let intento = 1; intento <= 2; intento++) {
    try {
      put = await f(signedUrl, {
        method: "PUT",
        headers: { "Content-Type": contentType || file.type || "application/octet-stream" },
        body: file,
      });
      if (put.ok || put.status < 500) break;
    } catch {
      put = null;
    }
    if (intento < 2) await new Promise((r) => setTimeout(r, 1500));
  }
  if (!put || !put.ok) {
    await limpiar(f, patientId, path);
    return respuestaError("Se interrumpió la subida. Vuelve a intentarlo.", 502);
  }

  const cuerpo = JSON.stringify({
    patientId,
    path,
    name,
    category: texto(form.get("category")),
    notes: texto(form.get("notes")),
    toothNumber: texto(form.get("toothNumber")),
    takenAt: texto(form.get("takenAt")),
  });
  // Storage puede tardar un instante en listar el objeto recién subido (409).
  let confirm: Response | null = null;
  for (let intento = 1; intento <= 3; intento++) {
    confirm = await f("/api/xrays/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: cuerpo,
    });
    if (confirm.status !== 409) break;
    if (intento < 3) await new Promise((r) => setTimeout(r, 800 * intento));
  }
  if (confirm && confirm.status === 409) await limpiar(f, patientId, path);
  return confirm!;
}
