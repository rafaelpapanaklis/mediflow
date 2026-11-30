"use client";

import Link from "next/link";
import { useEduContadores } from "@/components/edu/avisos/contadores-contexto";
import { EDU_HREF_POR_CALIFICAR } from "@/lib/edu/por-calificar-core";

/**
 * Arriba de Evaluación: «Estudiantes» (el avance, la pantalla de siempre) o
 * «Por calificar (N)». Son enlaces: el filtro vive en la URL.
 *
 * El N: con el filtro puesto es el `total` que contó el servidor; sin él, el
 * del contador del menú (misma regla). Quien no lleva contador (dirección)
 * lo ve sin número hasta que entra.
 */
export function EduEvaluacionFiltro({
  activo,
  total,
  conCuenta,
}: {
  activo: boolean;
  total: number | null;
  conCuenta: boolean;
}) {
  const contadores = useEduContadores();
  const n = total ?? (conCuenta && contadores ? (contadores.evaluacion ?? 0) : null);
  return (
    <nav className="edu-seg edu-pend-seg" aria-label="Qué ver en Evaluación">
      <Link
        href="/instituto/evaluacion"
        className={`edu-seg__btn ${activo ? "" : "edu-seg__btn--on"}`}
        aria-current={activo ? undefined : "page"}
      >
        Estudiantes
      </Link>
      <Link
        href={EDU_HREF_POR_CALIFICAR}
        className={`edu-seg__btn ${activo ? "edu-seg__btn--on" : ""}`}
        aria-current={activo ? "page" : undefined}
      >
        {n === null ? "Por calificar" : `Por calificar (${n})`}
      </Link>
    </nav>
  );
}
