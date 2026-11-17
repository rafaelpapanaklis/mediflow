"use client";

import { useState } from "react";
import toast from "react-hot-toast";
import { AlertTriangle, Star } from "lucide-react";
import type { Dictionary } from "@/i18n/t";
import { Banner, Btn, ErrorText, Field, Modal, SwitchRow, TextInput, apiCall, useSaving } from "@/components/barber/team/admin-ui";
import { cleanGoogleReviewUrl } from "@/lib/barber/automaticos-core";
import { useAutoT } from "@/components/barber/campanas/automaticas-panel";
import s from "./configuracion.module.css";

// ═══════════════════════════════════════════════════════════════════════
// Configuración → «Reseña en Google» (ws6-t4 automáticos, 17-nov-2026).
//
// La liga de reseñas de Google de la barbería y el interruptor del mensaje
// que la pide sola 2 h después de cada visita cobrada (nace APAGADO). No se
// puede encender sin la liga. Al encender se confirma con lo que cuesta: cada
// mensaje lo paga la barbería a Meta. El mismo interruptor está en Campañas →
// Automáticas, con lo que ya salió.
//
// i18n: recibe el diccionario COMPLETO y pide barber.automaticos.* entero.
// ═══════════════════════════════════════════════════════════════════════

export interface ResenaGoogleInitial {
  enabled: boolean;
  url: string | null;
  /** false = falta pegar sql/barber_automaticos.sql. */
  persisted: boolean;
  /** El plan trae los mensajes automáticos (Avanzado / Profesional). */
  inPlan: boolean;
  /** Tiene campaigns.auto (Dueño / Encargado). */
  canEdit: boolean;
  sqlFile: string;
  /** Precio por mensaje de marketing (USD), para el aviso de costo. */
  unitUsd: number;
}

export function ResenaGoogleCard({ dict, initial }: { dict: Dictionary; initial: ResenaGoogleInitial }) {
  const k = useAutoT(dict);
  const [saved, setSaved] = useState({ enabled: initial.enabled, url: initial.url ?? "" });
  const [url, setUrl] = useState(initial.url ?? "");
  const [askOn, setAskOn] = useState(false);
  const { saving, error, run } = useSaving();

  const locked = !initial.persisted || !initial.inPlan || !initial.canEdit;
  const urlTrim = url.trim();
  const urlClean = urlTrim ? cleanGoogleReviewUrl(urlTrim) : null;
  const urlBad = urlTrim !== "" && urlClean === null;
  const urlDirty = (urlClean ?? urlTrim) !== saved.url;
  const price = `${initial.unitUsd.toFixed(4)} USD`;

  async function patch(body: { enabled?: boolean; url?: string }) {
    const done = await run(async () => {
      const r = await apiCall<{ settings: { review: { enabled: boolean; url: string | null } } }>(
        "/api/barber/campaigns/automaticas",
        { method: "PATCH", json: { section: "review", ...body } },
      );
      const next = { enabled: r.settings.review.enabled, url: r.settings.review.url ?? "" };
      setSaved(next);
      setUrl(next.url);
    });
    if (done) toast.success(k("saved"));
    setAskOn(false);
  }

  return (
    <section id="resena-google" className={s.card} aria-label={k("review.card")} data-resena-google>
      <div className={s.cardHead}>
        <div className={s.cardIcon}>
          <Star size={18} />
        </div>
        <div style={{ minWidth: 0 }}>
          <h2 className={s.cardTitle}>{k("review.card")}</h2>
          <p className={s.cardSub}>{k("review.cardSub")}</p>
        </div>
      </div>
      <div className={s.cardBody}>
        {!initial.persisted ? (
          <Banner icon={<AlertTriangle size={16} />}>{k("sqlPending", { file: initial.sqlFile })}</Banner>
        ) : !initial.inPlan ? (
          <Banner>{k("noPlan")}</Banner>
        ) : !initial.canEdit ? (
          <Banner>{k("noEdit")}</Banner>
        ) : null}

        <Field label={k("review.url")} hint={urlBad ? k("review.urlBad") : k("review.urlHint")}>
          {(id) => (
            <TextInput
              id={id}
              type="url"
              inputMode="url"
              autoComplete="off"
              maxLength={500}
              value={url}
              disabled={locked || saving}
              aria-invalid={urlBad ? true : undefined}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://g.page/r/…/review"
              data-resena-liga
            />
          )}
        </Field>

        <SwitchRow
          title={k("review.toggle")}
          hint={saved.url ? k("review.what") : k("review.needUrl")}
          checked={saved.enabled}
          // Encender pide confirmar con el costo; apagar es inmediato.
          onChange={(next) => (next ? setAskOn(true) : void patch({ enabled: false }))}
          disabled={locked || saving || (!saved.enabled && !saved.url)}
        />
        <p className={s.summary} role="note" data-resena-costo>
          {k("cost", { price })} {k("quiet")}
        </p>
        <p className={s.hint}>
          <a href="/barber/campanas" style={{ fontWeight: 700, color: "var(--brand-ink)" }}>
            {k("review.seeHistory")}
          </a>
        </p>
      </div>
      <div className={s.cardFoot}>
        <ErrorText>{error}</ErrorText>
        <Btn
          variant="primary"
          onClick={() => void patch({ url: urlClean ?? "" })}
          disabled={locked || saving || urlBad || !urlDirty}
        >
          {k("review.save")}
        </Btn>
      </div>

      {askOn ? (
        <Modal
          title={k("confirm.title", { name: k("review.name") })}
          onClose={() => setAskOn(false)}
          footer={
            <>
              <Btn variant="ghost" onClick={() => setAskOn(false)} disabled={saving}>
                {k("confirm.cancel")}
              </Btn>
              <Btn variant="primary" onClick={() => void patch({ enabled: true })} disabled={saving}>
                {k("confirm.ok")}
              </Btn>
            </>
          }
        >
          <p className={s.hint}>{k("confirm.body")}</p>
          <p className={s.summary}>{k("cost", { price })}</p>
          <p className={s.hint}>{k("template", { name: "dc_barber_resena_google" })}</p>
        </Modal>
      ) : null}
    </section>
  );
}
