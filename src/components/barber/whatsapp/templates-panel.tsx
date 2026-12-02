"use client";

import { useState } from "react";
import { AlertTriangle, Info, RefreshCw } from "lucide-react";
import { apiCall, Banner, Btn, Chip, ErrorText, useSaving } from "../team/admin-ui";
import type { BarberWaKind } from "@/lib/barber/whatsapp-core";
import { useWaT } from "./ui";
import {
  BARBER_TEMPLATE_KNOWN_STATUSES,
  barberTemplateRejection,
  barberTemplateRejectionKey,
  barberTemplateUsable,
  explainBarberTemplateFailure,
  isBarberTemplateAccountLimit,
  shownBarberTemplateCategory,
  type BarberTemplateFailure,
} from "@/lib/barber/wa-plantillas-core";

/** Lo que se enseña de una plantilla que Meta no dejó dar de alta. */
interface ShownFailure {
  kind: BarberWaKind;
  key: string;
  raw: string;
  /** Meta no la habilita todavía en esa cuenta: se dice, pero no es un fallo. */
  limit: boolean;
}
import s from "./whatsapp.module.css";

export interface TemplateRow {
  kind: BarberWaKind;
  name: string;
  category: string;
  /** La que le puso Meta. */
  metaCategory?: string | null;
  status: string;
  reason: string | null;
  optional: boolean;
  language?: string | null;
  otherLanguage?: boolean;
}

/**
 * Plantillas de la barbería DENTRO de su propia cuenta de WhatsApp.
 *
 * El estado se lee de Meta EN VIVO (no se guarda en ningún lado): así nunca
 * se queda desfasado, que es justo lo que le pasa al dental cuando se pierde
 * el webhook de revisión.
 *
 * Las de PROMOCIÓN son opcionales y se activan con una casilla explícita:
 * cuestan ~4x que un recordatorio y el cliente puede bloquearlas.
 */
export function TemplatesPanel({
  initial,
  reason,
  canEdit,
  onChanged,
}: {
  initial: TemplateRow[];
  reason: string | null;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const t = useWaT();
  const { saving, error, run } = useSaving();
  const [includeMarketing, setIncludeMarketing] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // Por nombre de plantilla: por qué no se pudo dar de alta en el último intento.
  const [failures, setFailures] = useState<Record<string, ShownFailure>>({});

  function provision() {
    setNote(null);
    void run(async () => {
      const result = await apiCall<{
        ok: boolean;
        reason?: string;
        created: string[];
        failed: Array<BarberTemplateFailure & { error: string; kind: BarberWaKind }>;
      }>("/api/barber/whatsapp/templates", {
        method: "POST",
        json: { includeMarketing },
      });
      const next: Record<string, ShownFailure> = {};
      for (const f of result.failed) {
        const ex = explainBarberTemplateFailure(f);
        next[f.name] = { kind: f.kind, key: `templates.failure.${ex.key}`, raw: ex.raw || f.error, limit: isBarberTemplateAccountLimit(ex.key) };
      }
      setFailures(next);
      const failed = result.failed.filter((f) => !next[f.name].limit);
      if (!result.ok && result.reason) {
        setNote(result.reason);
      } else if (failed.length > 0) {
        setNote(
          t("templates.failed", {
            names: failed.map((f) => t(`templates.kind.${f.kind}`)).join(", "),
          }),
        );
      } else {
        setNote(
          result.created.length > 0
            ? t("templates.created", { count: result.created.length })
            : result.failed.length > 0
              ? t("templates.restUpToDate")
              : t("templates.noneNeeded"),
        );
      }
      onChanged();
    });
  }

  const bad = Object.entries(failures).filter(([, f]) => !f.limit);
  const limited = Object.entries(failures).filter(([, f]) => f.limit);

  return (
    <div className={s.cards}>
      <section className={[s.card, s.cardWide].join(" ")}>
        <h2 className={s.cardTitle}>{t("templates.title")}</h2>
        <p className={s.cardLead}>{t("templates.lead")}</p>

        {reason ? (
          <Banner tone="danger" icon={<AlertTriangle size={16} />}>
            {reason}
          </Banner>
        ) : null}

        <div className={s.tplList}>
          {initial.map((row) => (
            <div key={row.name} className={s.tplRow}>
              <div style={{ minWidth: 0 }}>
                <div className={s.tplName}>{t(`templates.kind.${row.kind}`)}</div>
                <div className={s.tplMeta}>
                  {row.name} · {t(`templates.category.${shownBarberTemplateCategory(row).category}`)}
                </div>
                {shownBarberTemplateCategory(row).changed ? (
                  <p className={s.tplReason}>
                    {t("templates.categoryChanged", {
                      meta: t(`templates.category.${shownBarberTemplateCategory(row).category}`),
                      ours: t(`templates.category.${row.category}`),
                    })}
                  </p>
                ) : null}
                {(() => {
                  // Solo un rechazo real, traducido (nunca «NONE» en crudo).
                  const code = barberTemplateRejection(row.status, row.reason);
                  return code ? (
                    <p className={s.tplReason}>{t(barberTemplateRejectionKey(code), { code })}</p>
                  ) : null;
                })()}
                {/* Meta la tiene, pero así no sirve para mandar: se dice por qué. */}
                {row.status !== "MISSING" && row.otherLanguage ? (
                  <p className={s.tplReason}>{t("templates.otherLanguage", { lang: row.language ?? "?" })}</p>
                ) : row.status !== "MISSING" && row.status !== "REJECTED" && !barberTemplateUsable(row) ? (
                  <p className={s.tplReason}>{t("templates.notUsable")}</p>
                ) : null}
                {/* No se pudo dar de alta: por qué, entendible, y lo que dijo Meta en pequeño. */}
                {failures[row.name] && (row.status === "MISSING" || !barberTemplateUsable(row)) ? (
                  <>
                    {/* Si Meta no la habilita en la cuenta, se explica abajo, junto al botón. */}
                    {failures[row.name].limit ? null : (
                      <p className={s.tplReason} role="alert">
                        {t(failures[row.name].key)}
                      </p>
                    )}
                    {failures[row.name].raw ? (
                      <p className={s.tplMeta} style={{ margin: "2px 0 0", overflowWrap: "anywhere" }}>
                        {t("templates.failure.metaSaid")}: {failures[row.name].raw}
                      </p>
                    ) : null}
                  </>
                ) : null}
              </div>
              <Chip
                tone={
                  row.status === "APPROVED"
                    ? "brand"
                    : row.status === "REJECTED"
                      ? "danger"
                      : row.status === "PENDING"
                        ? "warn"
                        : "muted"
                }
              >
                {(BARBER_TEMPLATE_KNOWN_STATUSES as readonly string[]).includes(row.status)
                  ? t(`templates.status.${row.status}`)
                  : row.status}
              </Chip>
            </div>
          ))}
        </div>

        {canEdit ? (
          <>
            <label
              style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13 }}
            >
              <input
                type="checkbox"
                checked={includeMarketing}
                onChange={(e) => setIncludeMarketing(e.target.checked)}
                style={{ marginTop: 3 }}
              />
              <span>
                {t("templates.includeMarketing")}
                <span className={s.tplMeta} style={{ display: "block" }}>
                  {t("templates.marketingWarn")}
                </span>
              </span>
            </label>

            <div className={s.rowActions}>
              <Btn variant="primary" onClick={provision} disabled={saving}>
                <RefreshCw size={15} />
                {saving ? t("templates.provisioning") : t("templates.provision")}
              </Btn>
              {note && bad.length === 0 ? <span className={s.tplMeta}>{note}</span> : null}
            </div>
            {/* El aviso queda JUNTO al botón, a la vista, con el motivo de cada una. */}
            {bad.length > 0 ? (
              <Banner tone="danger" icon={<AlertTriangle size={16} />}>
                <div>
                  <strong>{note}</strong>
                  <ul style={{ margin: "6px 0 0", paddingInlineStart: 18 }}>
                    {bad.map(([name, f]) => (
                      <li key={name}>
                        {t(`templates.kind.${f.kind}`)}: {t(f.key)}
                      </li>
                    ))}
                  </ul>
                </div>
              </Banner>
            ) : null}
            {/* Las que Meta no habilita en esta cuenta: aparte y sin rojo. */}
            {limited.map(([name, f]) => (
              <Banner key={name} icon={<Info size={16} />}>
                <strong>{t(`templates.kind.${f.kind}`)}:</strong> {t(f.key)}
              </Banner>
            ))}
          </>
        ) : null}

        <ErrorText>{error}</ErrorText>
      </section>
    </div>
  );
}
