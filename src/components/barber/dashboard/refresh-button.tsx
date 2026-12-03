"use client";

import { RefreshCw } from "lucide-react";

/** Vuelve a pedir el resumen al servidor (router.refresh en InicioAcciones: sin perder scroll). */
export function RefreshButton({
  label,
  busyLabel,
  pending,
  onRefresh,
}: {
  label: string;
  busyLabel: string;
  pending: boolean;
  onRefresh: () => void;
}) {
  return (
    <button
      type="button"
      className="btn-new btn-new--secondary btn-new--sm bdash-btn-icon"
      onClick={onRefresh}
      disabled={pending}
      aria-live="polite"
    >
      <RefreshCw size={14} className={pending ? "bdash-spin" : undefined} aria-hidden />
      {pending ? busyLabel : label}
    </button>
  );
}
