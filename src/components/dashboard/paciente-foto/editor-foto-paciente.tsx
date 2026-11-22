"use client";

/**
 * Foto de perfil del paciente (ws1-t5) — la ventana para ponerla, cambiarla o quitarla.
 *
 *   elegir ──► «Tomar foto» ──► celular/tablet: la cámara del sistema (<input capture>)
 *        │                  └─► computadora: cámara en vivo (getUserMedia) ─► Capturar / Repetir
 *        ├──► «Subir foto»  (JPG, PNG, WebP o HEIC donde el navegador la sepa leer)
 *        └──► «Quitar foto» ─► confirmar
 *   recorte: cuadrado con guía redonda, arrastrar para mover, zoom con la barra, la rueda o el pellizco.
 *   Guardar: se recorta y comprime AQUÍ a ~512×512 (WebP o JPEG) y solo eso viaja al servidor.
 *
 * Si niegan la cámara o no hay, se dice por qué y queda «Subir foto».
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type PointerEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Camera, ImagePlus, Loader2, RotateCcw, Trash2, Upload, X, ZoomIn, ZoomOut } from "lucide-react";
import toast from "react-hot-toast";
import { useT } from "@/i18n/i18n-provider";
import { CLASES_REDISENO } from "@/components/dashboard/pacientes-rediseno/raiz";
import { FotoSobreIniciales } from "./foto-sobre-iniciales";
import {
  ImagenNoLegible,
  abrirImagen,
  capturarCuadro,
  esDispositivoTactil,
  exportarRecorte,
  motivoDeCamara,
  type ErrorDeCamara,
  type ImagenAbierta,
} from "./procesar-imagen";
import {
  ENCUADRE_INICIAL,
  ZOOM_MAX,
  ZOOM_MIN,
  escalaBase,
  limitarEncuadre,
  rectanguloFuente,
  zoomHacia,
  type Encuadre,
} from "./recorte";
import s from "./paciente-foto.module.css";

type Paso = "elegir" | "camara" | "recorte" | "quitar";

export interface EditorFotoPacienteProps {
  abierto: boolean;
  onCerrar: () => void;
  patientId: string;
  /** Nombre completo, para los textos. */
  nombre: string;
  iniciales: string;
  fotoUrl: string | null;
  onCambiada: (fotoUrl: string | null) => void;
}

const TEXTO_CAMARA: Record<ErrorDeCamara, string> = {
  permiso: "patients.foto.camaraPermiso",
  "sin-camara": "patients.foto.camaraSinCamara",
  ocupada: "patients.foto.camaraOcupada",
  "no-disponible": "patients.foto.camaraNoDisponible",
};

export function EditorFotoPaciente({
  abierto,
  onCerrar,
  patientId,
  nombre,
  iniciales,
  fotoUrl,
  onCambiada,
}: EditorFotoPacienteProps) {
  const t = useT();
  const [paso, setPaso] = useState<Paso>("elegir");
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<"guardando" | "quitando" | null>(null);
  const [tactil, setTactil] = useState(false);

  // Cámara en vivo (solo computadora)
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [camaraLista, setCamaraLista] = useState(false);
  const [errorCamara, setErrorCamara] = useState<ErrorDeCamara | null>(null);

  // Recorte
  const [imagen, setImagen] = useState<ImagenAbierta | null>(null);
  const [origen, setOrigen] = useState<"camara" | "archivo">("archivo");
  const [encuadre, setEncuadre] = useState<Encuadre>(ENCUADRE_INICIAL);
  const [lado, setLado] = useState(300);
  const marcoRef = useRef<HTMLDivElement | null>(null);
  const punteros = useRef(new Map<number, { x: number; y: number }>());

  const inputSubirRef = useRef<HTMLInputElement | null>(null);
  // Para no dejar la cámara encendida si cierran la ventana mientras el navegador pide permiso.
  const abiertoRef = useRef(abierto);
  abiertoRef.current = abierto;
  const inputCamaraRef = useRef<HTMLInputElement | null>(null);

  const detenerCamara = useCallback(() => {
    streamRef.current?.getTracks().forEach((tr) => tr.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCamaraLista(false);
  }, []);

  // Al abrir: paso inicial y tipo de dispositivo. Al cerrar: se apaga la cámara y se suelta la imagen.
  useEffect(() => {
    if (abierto) {
      setPaso("elegir");
      setError(null);
      setErrorCamara(null);
      setTactil(esDispositivoTactil());
      return;
    }
    detenerCamara();
    setImagen((prev) => {
      prev?.liberar();
      return null;
    });
  }, [abierto, detenerCamara]);

  // Al desmontar (la ficha monta la ventana solo mientras está abierta): cámara apagada e imagen soltada.
  const imagenRef = useRef<ImagenAbierta | null>(null);
  imagenRef.current = imagen;
  useEffect(
    () => () => {
      detenerCamara();
      imagenRef.current?.liberar();
    },
    [detenerCamara],
  );

  // ── Abrir un archivo o un cuadro de la cámara y pasar al recorte ──
  const usarImagen = useCallback(
    async (archivo: Blob & { name?: string }, de: "camara" | "archivo") => {
      setError(null);
      try {
        const abierta = await abrirImagen(archivo);
        setImagen((prev) => {
          prev?.liberar();
          return abierta;
        });
        setEncuadre(ENCUADRE_INICIAL);
        setOrigen(de);
        setPaso("recorte");
      } catch (e) {
        const motivo = e instanceof ImagenNoLegible ? e.motivo : "no-imagen";
        setError(t(motivo === "heic" ? "patients.foto.errorHeic" : "patients.foto.errorNoImagen"));
        setPaso("elegir");
      }
    },
    [t],
  );

  const alElegirArchivo = (e: ChangeEvent<HTMLInputElement>, de: "camara" | "archivo") => {
    const f = e.target.files?.[0];
    e.target.value = ""; // elegir la misma foto otra vez vuelve a disparar el cambio
    if (f) void usarImagen(f, de);
  };

  // ── Cámara en vivo ──
  const iniciarCamara = useCallback(async () => {
    setError(null);
    setErrorCamara(null);
    setCamaraLista(false);
    setPaso("camara");
    const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    if (!md?.getUserMedia) {
      setErrorCamara("no-disponible");
      return;
    }
    try {
      const stream = await md.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 1280 } },
        audio: false,
      });
      if (!abiertoRef.current) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      streamRef.current?.getTracks().forEach((tr) => tr.stop());
      streamRef.current = stream;
      const v = videoRef.current;
      if (v) {
        v.srcObject = stream;
        await v.play().catch(() => undefined);
      }
    } catch (e) {
      setErrorCamara(motivoDeCamara(e));
    }
  }, []);

  // Si el <video> se monta después de que llegó el stream.
  const alMontarVideo = useCallback((v: HTMLVideoElement | null) => {
    videoRef.current = v;
    if (v && streamRef.current && v.srcObject !== streamRef.current) {
      v.srcObject = streamRef.current;
      void v.play().catch(() => undefined);
    }
  }, []);

  const tomarFoto = () => {
    if (tactil) inputCamaraRef.current?.click();
    else void iniciarCamara();
  };

  const capturar = async () => {
    const v = videoRef.current;
    if (!v) return;
    try {
      const cuadro = await capturarCuadro(v);
      detenerCamara();
      await usarImagen(cuadro, "camara");
    } catch {
      setErrorCamara("no-disponible");
    }
  };

  const repetir = () => {
    if (origen === "camara") {
      if (tactil) inputCamaraRef.current?.click();
      else void iniciarCamara();
    } else {
      inputSubirRef.current?.click();
    }
  };

  const volverAElegir = () => {
    detenerCamara();
    setErrorCamara(null);
    setPaso("elegir");
  };

  // ── Recorte: medir el marco ──
  useLayoutEffect(() => {
    if (paso !== "recorte") return;
    const el = marcoRef.current;
    if (!el) return;
    const medir = () => setLado(Math.round(el.getBoundingClientRect().width) || 300);
    medir();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(medir);
    ro.observe(el);
    return () => ro.disconnect();
  }, [paso]);

  const ancho = imagen?.ancho ?? 1;
  const alto = imagen?.alto ?? 1;
  const limitar = useCallback((e: Encuadre) => limitarEncuadre(e, ancho, alto, lado), [ancho, alto, lado]);

  // Al cambiar el tamaño del marco, el encuadre se vuelve a acotar.
  useEffect(() => {
    setEncuadre((e) => limitar(e));
  }, [limitar]);

  const zoomEn = useCallback(
    (zoomNuevo: number, px = 0, py = 0) => setEncuadre((e) => zoomHacia(e, zoomNuevo, px, py, ancho, alto, lado)),
    [ancho, alto, lado],
  );

  // Rueda: listener nativo NO pasivo (React lo registra pasivo y no deja frenar el scroll de la ventana).
  useEffect(() => {
    if (paso !== "recorte") return;
    const el = marcoRef.current;
    if (!el) return;
    const alGirar = (ev: WheelEvent) => {
      ev.preventDefault();
      const r = el.getBoundingClientRect();
      const px = ev.clientX - r.left - r.width / 2;
      const py = ev.clientY - r.top - r.height / 2;
      setEncuadre((e) => zoomHacia(e, e.zoom * Math.exp(-ev.deltaY * 0.0015), px, py, ancho, alto, lado));
    };
    el.addEventListener("wheel", alGirar, { passive: false });
    return () => el.removeEventListener("wheel", alGirar);
  }, [paso, ancho, alto, lado]);

  const alBajar = (ev: PointerEvent<HTMLDivElement>) => {
    ev.currentTarget.setPointerCapture?.(ev.pointerId);
    punteros.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  };
  const alMover = (ev: PointerEvent<HTMLDivElement>) => {
    const mapa = punteros.current;
    const antes = mapa.get(ev.pointerId);
    if (!antes) return;
    const ahora = { x: ev.clientX, y: ev.clientY };
    if (mapa.size >= 2) {
      // Pellizco: el zoom sigue la distancia entre los dos dedos, centrado entre ellos.
      const otros = Array.from(mapa.entries()).filter(([id]) => id !== ev.pointerId);
      const otro = otros[0]?.[1];
      if (otro) {
        const dAntes = Math.hypot(antes.x - otro.x, antes.y - otro.y);
        const dAhora = Math.hypot(ahora.x - otro.x, ahora.y - otro.y);
        if (dAntes > 0) {
          const r = ev.currentTarget.getBoundingClientRect();
          const px = (ahora.x + otro.x) / 2 - r.left - r.width / 2;
          const py = (ahora.y + otro.y) / 2 - r.top - r.height / 2;
          const f = dAhora / dAntes;
          setEncuadre((e) => zoomHacia(e, e.zoom * f, px, py, ancho, alto, lado));
        }
      }
    } else {
      const dx = ahora.x - antes.x;
      const dy = ahora.y - antes.y;
      setEncuadre((e) => limitar({ ...e, x: e.x + dx, y: e.y + dy }));
    }
    mapa.set(ev.pointerId, ahora);
  };
  const alSoltar = (ev: PointerEvent<HTMLDivElement>) => {
    punteros.current.delete(ev.pointerId);
  };
  const alTeclear = (ev: KeyboardEvent<HTMLDivElement>) => {
    const paso_ = ev.shiftKey ? 40 : 10;
    const mover: Record<string, [number, number]> = {
      ArrowLeft: [paso_, 0],
      ArrowRight: [-paso_, 0],
      ArrowUp: [0, paso_],
      ArrowDown: [0, -paso_],
    };
    if (mover[ev.key]) {
      ev.preventDefault();
      const [dx, dy] = mover[ev.key];
      setEncuadre((e) => limitar({ ...e, x: e.x + dx, y: e.y + dy }));
    } else if (ev.key === "+" || ev.key === "=") {
      ev.preventDefault();
      zoomEn(encuadre.zoom * 1.1);
    } else if (ev.key === "-" || ev.key === "_") {
      ev.preventDefault();
      zoomEn(encuadre.zoom / 1.1);
    }
  };

  // ── Guardar y quitar ──
  const guardar = async () => {
    if (!imagen || ocupado) return;
    setOcupado("guardando");
    setError(null);
    try {
      const blob = await exportarRecorte(imagen.img, rectanguloFuente(encuadre, ancho, alto, lado));
      const fd = new FormData();
      fd.append("foto", blob, blob.type === "image/webp" ? "foto.webp" : "foto.jpg");
      const res = await fetch(`/api/patients/${encodeURIComponent(patientId)}/foto`, { method: "POST", body: fd });
      const j = (await res.json().catch(() => ({}))) as { fotoUrl?: string | null; error?: string };
      if (!res.ok) {
        setError(j.error || t("patients.foto.errorGuardar"));
        return;
      }
      onCambiada(j.fotoUrl ?? null);
      toast.success(t("patients.foto.guardada"));
      onCerrar();
    } catch {
      setError(t("patients.foto.errorGuardar"));
    } finally {
      setOcupado(null);
    }
  };

  const quitar = async () => {
    if (ocupado) return;
    setOcupado("quitando");
    setError(null);
    try {
      const res = await fetch(`/api/patients/${encodeURIComponent(patientId)}/foto`, { method: "DELETE" });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(j.error || t("patients.foto.errorQuitar"));
        return;
      }
      onCambiada(null);
      toast.success(t("patients.foto.quitada"));
      onCerrar();
    } catch {
      setError(t("patients.foto.errorQuitar"));
    } finally {
      setOcupado(null);
    }
  };

  const escala = escalaBase(ancho, alto, lado) * encuadre.zoom;

  return (
    <Dialog.Root
      open={abierto}
      onOpenChange={(o) => {
        if (!o && !ocupado) onCerrar();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={s.capa} />
        <Dialog.Content className={`${CLASES_REDISENO} ${s.ventana}`} data-foto-paciente={paso}>
          <div className={s.cabeza}>
            <div>
              <Dialog.Title className={s.titulo}>{t("patients.foto.titulo")}</Dialog.Title>
              <Dialog.Description className={s.descripcion}>
                {t("patients.foto.descripcion", { name: nombre })}
              </Dialog.Description>
            </div>
            <Dialog.Close className={s.cerrar} aria-label={t("patients.foto.cancelar")} disabled={!!ocupado}>
              <X size={18} aria-hidden />
            </Dialog.Close>
          </div>

          {/* Entradas ocultas: subir una foto y la cámara del sistema (celular / tablet). */}
          <input
            ref={inputSubirRef}
            type="file"
            accept="image/*,.heic,.heif"
            className={s.oculto}
            tabIndex={-1}
            aria-hidden
            onChange={(e) => alElegirArchivo(e, "archivo")}
          />
          <input
            ref={inputCamaraRef}
            type="file"
            accept="image/*"
            capture="environment"
            className={s.oculto}
            tabIndex={-1}
            aria-hidden
            onChange={(e) => alElegirArchivo(e, "camara")}
          />

          {paso === "elegir" && (
            <>
              <div className={s.actual}>
                <div className={s.actualAvatar} aria-hidden>
                  {iniciales}
                  <FotoSobreIniciales src={fotoUrl} alt="" />
                </div>
              </div>
              <div className={`${s.acciones} ${s.accionesColumna}`}>
                <button type="button" className={`${s.boton} ${s.botonPrincipal}`} onClick={tomarFoto} data-accion="tomar">
                  <Camera size={16} aria-hidden /> {t("patients.foto.tomar")}
                </button>
                <button type="button" className={s.boton} onClick={() => inputSubirRef.current?.click()} data-accion="subir">
                  <Upload size={16} aria-hidden /> {t("patients.foto.subir")}
                </button>
                {fotoUrl && (
                  <button
                    type="button"
                    className={`${s.boton} ${s.botonPeligro}`}
                    onClick={() => {
                      setError(null);
                      setPaso("quitar");
                    }}
                    data-accion="quitar"
                  >
                    <Trash2 size={16} aria-hidden /> {t("patients.foto.quitar")}
                  </button>
                )}
              </div>
            </>
          )}

          {paso === "camara" && (
            <>
              {/* Si la cámara falla, el cuadro sobra: queda el mensaje y «Subir foto». */}
              <div className={s.marco} style={{ cursor: "default", display: errorCamara ? "none" : undefined }}>
                <video
                  ref={alMontarVideo}
                  className={s.video}
                  playsInline
                  muted
                  autoPlay
                  onLoadedData={() => setCamaraLista(true)}
                />
                {!errorCamara && <div className={s.guia} aria-hidden />}
                {!camaraLista && !errorCamara && (
                  <div className={s.estadoCamara}>
                    <Loader2 size={20} className={s.girando} aria-hidden />
                    <span className={s.oculto}>{t("patients.foto.camaraIniciando")}</span>
                  </div>
                )}
              </div>
              {errorCamara && (
                <p className={s.aviso} role="alert" data-error-camara={errorCamara}>
                  {t(TEXTO_CAMARA[errorCamara])}
                </p>
              )}
              <div className={s.acciones}>
                {errorCamara ? (
                  <>
                    <button type="button" className={s.boton} onClick={volverAElegir}>
                      {t("patients.foto.cancelar")}
                    </button>
                    <button
                      type="button"
                      className={`${s.boton} ${s.botonPrincipal}`}
                      onClick={() => inputSubirRef.current?.click()}
                      data-accion="subir"
                    >
                      <Upload size={16} aria-hidden /> {t("patients.foto.subir")}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className={s.boton} onClick={volverAElegir}>
                      {t("patients.foto.cancelar")}
                    </button>
                    <button
                      type="button"
                      className={`${s.boton} ${s.botonPrincipal}`}
                      onClick={() => void capturar()}
                      disabled={!camaraLista}
                      data-accion="capturar"
                    >
                      <Camera size={16} aria-hidden /> {t("patients.foto.capturar")}
                    </button>
                  </>
                )}
              </div>
            </>
          )}

          {paso === "recorte" && imagen && (
            <>
              <div
                ref={marcoRef}
                className={s.marco}
                tabIndex={0}
                role="application"
                aria-label={t("patients.foto.encuadreAria")}
                onPointerDown={alBajar}
                onPointerMove={alMover}
                onPointerUp={alSoltar}
                onPointerCancel={alSoltar}
                onKeyDown={alTeclear}
                data-recorte
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- imagen local (object URL) del dispositivo */}
                <img
                  src={imagen.url}
                  alt=""
                  className={s.marcoImagen}
                  draggable={false}
                  style={{
                    width: ancho * escala,
                    height: alto * escala,
                    transform: `translate(calc(-50% + ${encuadre.x}px), calc(-50% + ${encuadre.y}px))`,
                  }}
                />
                <div className={s.guia} aria-hidden />
              </div>
              <div className={s.zoomFila}>
                <button
                  type="button"
                  className={s.zoomBoton}
                  onClick={() => zoomEn(encuadre.zoom / 1.2)}
                  aria-label={t("patients.foto.alejar")}
                >
                  <ZoomOut size={16} aria-hidden />
                </button>
                <input
                  type="range"
                  min={ZOOM_MIN}
                  max={ZOOM_MAX}
                  step={0.01}
                  value={encuadre.zoom}
                  onChange={(e) => zoomEn(Number(e.target.value))}
                  aria-label={t("patients.foto.zoom")}
                  data-zoom
                />
                <button
                  type="button"
                  className={s.zoomBoton}
                  onClick={() => zoomEn(encuadre.zoom * 1.2)}
                  aria-label={t("patients.foto.acercar")}
                >
                  <ZoomIn size={16} aria-hidden />
                </button>
              </div>
              <p className={s.ayuda}>{t("patients.foto.encuadrar")}</p>
              <div className={s.acciones}>
                <button type="button" className={s.boton} onClick={repetir} disabled={!!ocupado} data-accion="repetir">
                  {origen === "camara" ? (
                    <>
                      <RotateCcw size={16} aria-hidden /> {t("patients.foto.repetir")}
                    </>
                  ) : (
                    <>
                      <ImagePlus size={16} aria-hidden /> {t("patients.foto.elegirOtra")}
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className={`${s.boton} ${s.botonPrincipal}`}
                  onClick={() => void guardar()}
                  disabled={!!ocupado}
                  data-accion="guardar"
                >
                  {ocupado === "guardando" ? (
                    <>
                      <Loader2 size={16} className={s.girando} aria-hidden /> {t("patients.foto.guardando")}
                    </>
                  ) : (
                    t("patients.foto.guardar")
                  )}
                </button>
              </div>
            </>
          )}

          {paso === "quitar" && (
            <>
              <div className={s.actual}>
                <div className={s.actualAvatar} aria-hidden>
                  {iniciales}
                  <FotoSobreIniciales src={fotoUrl} alt="" />
                </div>
              </div>
              <p style={{ textAlign: "center", margin: 0 }}>{t("patients.foto.quitarPregunta", { name: nombre })}</p>
              <div className={s.acciones}>
                <button type="button" className={s.boton} onClick={() => setPaso("elegir")} disabled={!!ocupado}>
                  {t("patients.foto.cancelar")}
                </button>
                <button
                  type="button"
                  className={`${s.boton} ${s.botonPeligro}`}
                  onClick={() => void quitar()}
                  disabled={!!ocupado}
                  data-accion="quitar-si"
                >
                  {ocupado === "quitando" ? (
                    <>
                      <Loader2 size={16} className={s.girando} aria-hidden /> {t("patients.foto.quitando")}
                    </>
                  ) : (
                    t("patients.foto.quitarSi")
                  )}
                </button>
              </div>
            </>
          )}

          {error && (
            <p className={`${s.aviso} ${s.avisoPeligro}`} role="alert" data-error-foto>
              {error}
            </p>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
