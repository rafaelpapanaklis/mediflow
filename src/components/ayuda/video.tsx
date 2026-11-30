"use client";

import { useState } from "react";

// Video de YouTube del artículo, sin frenar la página:
//  · Primero solo se pinta la miniatura (una <img> con carga diferida) y un
//    botón. Ni un byte de YouTube hasta que la persona pulsa.
//  · Al pulsar se monta el <iframe> de youtube-nocookie con autoplay.
//  · Sin JavaScript, la miniatura es una liga normal al video en YouTube.
export function AyudaVideo({ id, titulo }: { id: string; titulo: string }) {
  const [activo, setActivo] = useState(false);
  const verEnYoutube = `https://www.youtube.com/watch?v=${id}`;

  if (activo) {
    return (
      <div className="cda-video">
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&modestbranding=1`}
          title={`Video: ${titulo}`}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          referrerPolicy="strict-origin-when-cross-origin"
          allowFullScreen
        />
      </div>
    );
  }

  return (
    <div className="cda-video">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        className="cda-video__portada"
        src={`https://i.ytimg.com/vi/${id}/hqdefault.jpg`}
        alt=""
        loading="lazy"
        decoding="async"
        width={480}
        height={360}
      />
      <a
        className="cda-video__boton"
        href={verEnYoutube}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Reproducir el video: ${titulo}`}
        onClick={(e) => {
          e.preventDefault();
          setActivo(true);
        }}
      >
        <span className="cda-video__play">
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
            <path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l10.6-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14Z" />
          </svg>
          Ver el video
        </span>
      </a>
    </div>
  );
}
