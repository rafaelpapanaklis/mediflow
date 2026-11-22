"use client";

import { useState } from "react";
import s from "./paciente-foto.module.css";

/**
 * La foto de perfil ENCIMA de las iniciales (ws1-t5). Se pone dentro del avatar
 * que ya pinta las iniciales; ese avatar necesita `position: relative` (o la
 * clase `CLASE_CON_FOTO`). Sin `src`, o si la URL firmada falla o caduca, no
 * pinta nada y se siguen viendo las iniciales: nunca queda un hueco ni un icono
 * de imagen rota.
 */
export function FotoSobreIniciales({ src, alt }: { src?: string | null; alt: string }) {
  const [fallida, setFallida] = useState<string | null>(null);
  if (!src || fallida === src) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- URL firmada de Storage, de vida corta: no pasa por next/image
    <img
      src={src}
      alt={alt}
      className={s.foto}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFallida(src)}
    />
  );
}

/** Para el avatar que contiene la foto. */
export const CLASE_CON_FOTO = s.conFoto;
