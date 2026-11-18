"use client";

// El aviso que ocupa el lugar de un archivo que no se pudo traer. Cada motivo
// se dice distinto porque lo que hay que hacer es distinto: si caducó, pedirlo
// otra vez; si falló la red, reintentar; si WhatsApp está desconectado,
// reconectarlo. Lo usan la burbuja (tono "bubble") y el visor (tono "dark").

import { CloudOff, FileX2, RefreshCw, TriangleAlert, Unplug } from "lucide-react";
import { useT } from "@/i18n/i18n-provider";
import type { MediaFailure } from "./media-items";
import css from "./media-bubble.module.css";

const ICONS = {
  expired: FileX2,
  disconnected: Unplug,
  unavailable: CloudOff,
  error: TriangleAlert,
} as const;

export function MediaNotice({
  failure,
  onRetry,
  tone = "bubble",
}: {
  failure: MediaFailure;
  /** Solo se ofrece cuando reintentar puede servir (fallo de red o de Meta). */
  onRetry?: () => void;
  tone?: "bubble" | "dark";
}) {
  const t = useT();
  const Icon = ICONS[failure];
  return (
    <div className={`${css.notice} ${tone === "dark" ? css.noticeDark : ""}`} role="status">
      <Icon size={17} strokeWidth={1.9} aria-hidden className={css.noticeIcon} />
      <div className={css.noticeText}>
        <b>{t(`inbox.media.${failure}Title`)}</b>
        <span>{t(`inbox.media.${failure}Hint`)}</span>
        {failure === "error" && onRetry && (
          <button type="button" className={css.retry} onClick={onRetry}>
            <RefreshCw size={13} strokeWidth={2.2} aria-hidden />
            {t("inbox.media.retry")}
          </button>
        )}
      </div>
    </div>
  );
}
