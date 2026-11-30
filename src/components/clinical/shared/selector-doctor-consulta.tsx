"use client";

// «Doctor que atendió» en la Nueva consulta (28-nov-2026, caso White Smile): la
// consulta es del doctor de la CITA, no de quien escribe. Arranca con el que
// propone el servidor (el de la cita en curso, el de la cita de hoy o quien
// escribe si atiende) y se cambia aquí. Si quien escribe no es ese doctor, la
// consulta se guarda PENDIENTE de su firma (lo dice debajo).
//
// Mismos datos que el selector de la nota de evolución: GET /api/patient-documents/doctores.
//
// rev1 (m4): mientras no contesta, la consulta NO se guarda (avisa con `onEstado`); si falla, ofrece
// reintentar. Antes caía en silencio al comportamiento viejo (a nombre de la sesión).

import { useEffect, useRef, useState } from "react";
import { useT } from "@/i18n/i18n-provider";

interface Respuesta {
  doctores: { id: string; nombre: string; tieneCedula: boolean }[];
  sugerido: { doctorId: string | null; fuente: string; appointmentId: string | null };
  sesionUserId: string;
}

export type EstadoSelectorDoctor = "cargando" | "listo" | "error";

export function SelectorDoctorConsulta({
  patientId, appointmentId, value, onChange, onSesion, onEstado, disabled,
}: {
  patientId: string;
  appointmentId: string | null;
  /** `undefined` = todavía no se sabe (no se manda nada: el servidor decide como antes). */
  value: string | null | undefined;
  onChange: (doctorId: string | null) => void;
  onSesion?: (sesionUserId: string) => void;
  onEstado?: (estado: EstadoSelectorDoctor) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const [datos, setDatos] = useState<Respuesta | null>(null);
  const [estado, setEstado] = useState<EstadoSelectorDoctor>("cargando");
  const [intento, setIntento] = useState(0);
  const sembrado = useRef(false);

  useEffect(() => {
    let vivo = true;
    const marcar = (e: EstadoSelectorDoctor) => {
      setEstado(e);
      onEstado?.(e);
    };
    marcar("cargando");
    const qs = new URLSearchParams({ patientId });
    if (appointmentId) qs.set("appointmentId", appointmentId);
    fetch(`/api/patient-documents/doctores?${qs.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: Respuesta | null) => {
        if (!vivo) return;
        if (!j || !Array.isArray(j.doctores)) return marcar("error");
        setDatos(j);
        onSesion?.(j.sesionUserId);
        // El sugerido se pone UNA vez; lo que elija la persona después manda.
        if (!sembrado.current) {
          sembrado.current = true;
          onChange(j.sugerido?.doctorId ?? null);
        }
        marcar("listo");
      })
      .catch(() => vivo && marcar("error"));
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patientId, appointmentId, intento]);

  if (!datos) {
    return (
      <div data-selector-doctor-consulta="" data-estado={estado} className="text-xs" style={{ color: "var(--text-3)", display: "flex", gap: 8, alignItems: "center" }}>
        {estado === "error" ? (
          <>
            <span>{t("notaEvolucionDoc.editor.doctorLoadError")}</span>
            <button type="button" className="font-semibold" style={{ color: "var(--brand)" }} onClick={() => setIntento((n) => n + 1)}>
              {t("notaEvolucionDoc.editor.doctorRetry")}
            </button>
          </>
        ) : (
          <span>{t("notaEvolucionDoc.editor.doctorLoading")}</span>
        )}
      </div>
    );
  }
  const elegido = datos.doctores.find((d) => d.id === value);
  const pendiente = Boolean(value) && value !== datos.sesionUserId;
  return (
    <div data-selector-doctor-consulta="" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <label className="text-xs font-semibold" style={{ color: "var(--text-2)" }} htmlFor="doctor-de-la-consulta">
        {t("notaEvolucionDoc.editor.doctorLabel")}
      </label>
      <select
        id="doctor-de-la-consulta"
        className="input-new"
        style={{ maxWidth: 320, borderColor: value ? undefined : "var(--brand)" }}
        value={value ?? ""}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value || null)}
      >
        {!value ? <option value="">{t("notaEvolucionDoc.editor.doctorPick")}</option> : null}
        {datos.doctores.map((d) => (
          <option key={d.id} value={d.id}>
            {d.nombre}
            {d.id === datos.sesionUserId ? ` (${t("notaEvolucionDoc.editor.doctorIsYou")})` : ""}
            {d.tieneCedula ? "" : ` · ${t("notaEvolucionDoc.editor.noLicense")}`}
          </option>
        ))}
      </select>
      {estado === "error" ? (
        // rev2 (menor 3): una SEGUNDA carga (cambió la cita) que falla deja «Guardar» en espera: se dice y se
        // ofrece reintentar, aunque la lista anterior siga a la vista.
        <p className="text-xs" style={{ color: "var(--text-3)", display: "flex", gap: 8 }} data-estado="error">
          <span>{t("notaEvolucionDoc.editor.doctorLoadError")}</span>
          <button type="button" className="font-semibold" style={{ color: "var(--brand)" }} onClick={() => setIntento((n) => n + 1)}>
            {t("notaEvolucionDoc.editor.doctorRetry")}
          </button>
        </p>
      ) : estado === "cargando" ? (
        <p className="text-xs" style={{ color: "var(--text-3)" }} data-estado="cargando">{t("notaEvolucionDoc.editor.doctorLoading")}</p>
      ) : !value ? (
        <p className="text-xs" style={{ color: "var(--text-3)" }}>{t("notaEvolucionDoc.editor.doctorRequired")}</p>
      ) : pendiente ? (
        <p className="text-xs" style={{ color: "var(--text-3)" }} data-pista-pendiente="">
          {t("notaEvolucionDoc.editor.pendingHint", { doctor: elegido?.nombre ?? "—" })}
        </p>
      ) : null}
    </div>
  );
}
