"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowLeft, Clock, ListPlus, MessageCircle, Phone, X } from "lucide-react";
import { formatBarberPhone, soloDigitosTelefono } from "@/lib/barber/phone-format";
import { ChatClienteLink } from "@/components/barber/wa-chat";
import { getBarberT } from "@/i18n/dictionaries/barber";
import { upperFirst } from "@/components/barber/upper-first";
import { BARBER_WA_PRICE_USD } from "@/lib/barber/whatsapp-core";
import type { WaitlistEntryDTO, WaitlistSetting } from "@/lib/barber/lista-espera";
import { barberTelHref } from "@/lib/barber/telefono-wa";

/* ═══════════════════════════════════════════════════════════════════════
   Lista de espera del panel (ws6-t4).

   · Interruptor (Dueño / Encargado): nace APAGADO. Encendido, la reserva
     pública ofrece «Apúntate» y a cada apuntado le llega un WhatsApp cuando
     se libera un lugar. Lo paga la barbería a Meta: se dice al encenderlo.
   · «Apuntar a alguien» desde el mostrador (día, nombre, WhatsApp, barbero y
     servicio opcionales).
   · La lista: quién espera, para cuándo, si AHORA hay un lugar que le sirve,
     cuántos avisos lleva, y «Quitar».
   ═══════════════════════════════════════════════════════════════════════ */

export function EsperaClient({
  locale,
  timezone,
  ready,
  setting,
  canToggle,
  whatsappConnected,
  active,
  recent,
  services,
  barbers,
  onlyOwnBarber,
}: {
  locale: string;
  timezone: string;
  ready: boolean;
  setting: WaitlistSetting;
  canToggle: boolean;
  whatsappConnected: boolean;
  active: WaitlistEntryDTO[];
  recent: WaitlistEntryDTO[];
  services: { id: string; name: string; durationMin: number }[];
  barbers: { id: string; name: string }[];
  onlyOwnBarber: boolean;
}) {
  const t = useMemo(() => getBarberT(locale), [locale]);
  const k = (key: string, vars?: Record<string, string | number>) => t(`barber.espera.panel.${key}`, vars);
  const router = useRouter();
  const intl = locale === "en" ? "en-US" : "es-MX";
  const today = useMemo(() => new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date()), [timezone]);

  const [enabled, setEnabled] = useState(setting.enabled);
  const [confirmOn, setConfirmOn] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [tab, setTab] = useState<"active" | "recent">("active");

  const [formOpen, setFormOpen] = useState(false);
  const [date, setDate] = useState(today);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [barberId, setBarberId] = useState(onlyOwnBarber && barbers[0] ? barbers[0].id : "");
  const [serviceId, setServiceId] = useState("");
  const [notes, setNotes] = useState("");
  const [sending, setSending] = useState(false);

  const fmtDay = (iso: string) =>
    upperFirst(
      new Intl.DateTimeFormat(intl, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(
        new Date(`${iso}T12:00:00Z`),
      ),
    );

  async function toggle(next: boolean) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/barber/waitlist", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error ?? k("errorGuardar"));
        return;
      }
      setEnabled(next);
      setConfirmOn(false);
    } catch {
      setError(k("sinRed"));
    } finally {
      setSaving(false);
    }
  }

  async function add() {
    setError(null);
    setSending(true);
    try {
      const res = await fetch("/api/barber/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date,
          name: name.trim(),
          phone,
          barberId: barberId || null,
          serviceIds: serviceId ? [serviceId] : [],
          notes: notes.trim() || null,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error ?? k("errorGuardar"));
        return;
      }
      setName("");
      setPhone("");
      setNotes("");
      setFormOpen(false);
      router.refresh();
    } catch {
      setError(k("sinRed"));
    } finally {
      setSending(false);
    }
  }

  async function remove(id: string) {
    setError(null);
    setBusyId(id);
    try {
      const res = await fetch(`/api/barber/waitlist/${encodeURIComponent(id)}`, { method: "DELETE" });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error ?? k("errorGuardar"));
        return;
      }
      router.refresh();
    } catch {
      setError(k("sinRed"));
    } finally {
      setBusyId(null);
    }
  }

  const list = tab === "active" ? active : recent;
  const price = BARBER_WA_PRICE_USD.UTILITY.toFixed(3);

  return (
    <div style={{ maxWidth: 880 }} data-lista-espera>
      <p style={{ margin: "0 0 8px" }}>
        <Link href="/barber/solicitudes" style={{ fontSize: 13, color: "var(--text-3)", display: "inline-flex", gap: 6, alignItems: "center" }}>
          <ArrowLeft size={14} /> {k("volver")}
        </Link>
      </p>
      <h1 style={{ fontSize: 24, fontWeight: 700, letterSpacing: "-0.015em", margin: 0 }}>{k("titulo")}</h1>
      <p style={{ fontSize: 14, color: "var(--text-3)", margin: "6px 0 18px" }}>{k("sub")}</p>

      {!ready ? (
        <p style={{ ...CARD, ...WARN }} role="status" data-espera-sql>
          <AlertTriangle size={15} style={{ verticalAlign: "-3px" }} /> {k("sqlPendiente", { file: "sql/barber_lista_espera.sql" })}
        </p>
      ) : null}

      {/* El interruptor */}
      {ready ? (
        <div style={CARD} data-espera-interruptor>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, justifyContent: "space-between" }}>
            <div style={{ minWidth: 0, flex: "1 1 240px" }}>
              <b style={{ fontSize: 14 }}>{enabled ? k("encendida") : k("apagada")}</b>
              <p style={{ fontSize: 12.5, color: "var(--text-3)", margin: "4px 0 0" }}>
                {enabled ? k("encendidaCuerpo") : k("apagadaCuerpo")}
              </p>
            </div>
            {canToggle ? (
              <button
                type="button"
                className={enabled ? undefined : "barber-btn-primary"}
                style={enabled ? { ...SMALL_BTN, ...GHOST_BTN } : SMALL_BTN}
                disabled={saving}
                onClick={() => (enabled ? void toggle(false) : setConfirmOn(true))}
              >
                {enabled ? k("apagar") : k("encender")}
              </button>
            ) : (
              <span style={{ fontSize: 12.5, color: "var(--text-3)" }}>{k("soloDueno")}</span>
            )}
          </div>
          {confirmOn ? (
            <div role="alertdialog" aria-label={k("costoTitulo")} style={{ ...WARN, marginTop: 12, padding: "10px 12px", borderRadius: "var(--radius-md)" }}>
              <p style={{ fontSize: 13.5, fontWeight: 700, margin: 0 }}>{k("costoTitulo")}</p>
              <p style={{ fontSize: 12.5, margin: "4px 0 10px" }}>{k("costoCuerpo", { price })}</p>
              {!whatsappConnected ? <p style={{ fontSize: 12.5, margin: "0 0 10px" }}>{k("sinWhatsapp")}</p> : null}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="barber-btn-primary" style={SMALL_BTN} disabled={saving} onClick={() => void toggle(true)} data-espera-encender>
                  {k("encenderSi")}
                </button>
                <button type="button" style={{ ...SMALL_BTN, ...GHOST_BTN }} onClick={() => setConfirmOn(false)}>
                  {k("cancelar")}
                </button>
              </div>
            </div>
          ) : enabled ? (
            <p style={{ fontSize: 12, color: "var(--text-3)", margin: "10px 0 0" }}>
              {whatsappConnected ? k("costoCorto", { price }) : k("sinWhatsapp")}
            </p>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" style={{ ...CARD, color: "var(--danger)", background: "var(--danger-soft)", border: "1px solid var(--danger-border-strong)", fontSize: 13 }}>
          {error}
        </p>
      ) : null}

      {/* Apuntar a alguien */}
      {ready ? (
        formOpen ? (
          <form
            style={CARD}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
            data-espera-alta
          >
            <b style={{ fontSize: 14 }}>{k("apuntar")}</b>
            <div style={GRID}>
              <label style={FIELD}>
                <span style={LABEL}>{k("dia")}</span>
                <input type="date" style={INPUT} min={today} value={date} onChange={(e) => setDate(e.target.value)} required />
              </label>
              <label style={FIELD}>
                <span style={LABEL}>{k("nombre")}</span>
                <input type="text" style={INPUT} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} required />
              </label>
              <label style={FIELD}>
                <span style={LABEL}>{k("telefono")}</span>
                <input
                  type="tel"
                  inputMode="numeric"
                  style={INPUT}
                  maxLength={20}
                  value={phone}
                  onChange={(e) => setPhone(soloDigitosTelefono(e.target.value))}
                  required
                />
              </label>
              <label style={FIELD}>
                <span style={LABEL}>{k("barbero")}</span>
                <select style={INPUT} value={barberId} onChange={(e) => setBarberId(e.target.value)} disabled={onlyOwnBarber}>
                  {onlyOwnBarber ? null : <option value="">{k("cualquiera")}</option>}
                  {barbers.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
              <label style={FIELD}>
                <span style={LABEL}>{k("servicio")}</span>
                <select style={INPUT} value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
                  <option value="">{k("sinServicio")}</option>
                  {services.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} · {s.durationMin} min
                    </option>
                  ))}
                </select>
              </label>
              <label style={FIELD}>
                <span style={LABEL}>{k("nota")}</span>
                <input type="text" style={INPUT} maxLength={200} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </label>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
              <button type="submit" className="barber-btn-primary" style={SMALL_BTN} disabled={sending}>
                {sending ? k("guardando") : k("apuntarSi")}
              </button>
              <button type="button" style={{ ...SMALL_BTN, ...GHOST_BTN }} onClick={() => setFormOpen(false)}>
                {k("cancelar")}
              </button>
            </div>
          </form>
        ) : (
          <p style={{ margin: "0 0 14px" }}>
            <button type="button" className="barber-btn-primary" style={SMALL_BTN} onClick={() => setFormOpen(true)} data-espera-abrir-alta>
              <ListPlus size={15} /> {k("apuntar")}
            </button>
          </p>
        )
      ) : null}

      {/* Pestañas */}
      <div style={TABS}>
        {(["active", "recent"] as const).map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            onClick={() => setTab(id)}
            style={{
              ...TAB,
              borderBottomColor: tab === id ? "var(--brand)" : "transparent",
              color: tab === id ? "var(--text-1)" : "var(--text-3)",
            }}
          >
            {k(id === "active" ? "esperando" : "recientes")}
            {id === "active" && active.length > 0 ? ` (${active.length})` : ""}
          </button>
        ))}
      </div>

      {list.length === 0 ? (
        <p style={{ ...CARD, textAlign: "center", color: "var(--text-3)", fontSize: 14 }}>
          {tab === "active" ? k("vacio") : k("vacioRecientes")}
        </p>
      ) : (
        <div style={{ display: "grid", gap: 12 }}>
          {list.map((e) => (
            <article key={e.id} style={CARD} data-espera-fila={e.status}>
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>
                    {e.clientName}{" "}
                    <span style={{ ...PILL, marginLeft: 6 }}>{e.source === "PANEL" ? k("origenPanel") : k("origenWeb")}</span>
                  </p>
                  <p style={{ fontSize: 13.5, color: "var(--text-2)", margin: "4px 0 0" }}>
                    {fmtDay(e.date)} · {e.barberName ?? k("cualquiera")}
                  </p>
                  <p style={{ fontSize: 13, color: "var(--text-3)", margin: "3px 0 0" }}>
                    {e.services.length ? e.services.join(" + ") : k("sinServicio")} · {e.durationMin} min
                    {e.offers > 0 ? ` · ${k("avisos", { n: e.offers })}` : ""}
                  </p>
                  {e.notes ? <p style={{ fontSize: 12.5, color: "var(--text-3)", margin: "6px 0 0" }}>{e.notes}</p> : null}
                  {e.status === "WAITING" ? (
                    <p
                      style={{ fontSize: 12.5, fontWeight: 600, margin: "8px 0 0", color: e.freeNow ? "var(--success-strong, var(--brand-ink))" : "var(--text-3)" }}
                      data-hay-lugar={e.freeNow ? "si" : "no"}
                    >
                      <Clock size={13} style={{ verticalAlign: "-2px" }} />{" "}
                      {e.freeNow ? k("hayLugar", { time: e.freeNow }) : k("sinLugar")}
                    </p>
                  ) : (
                    <p style={{ ...PILL, display: "inline-block", marginTop: 10 }}>{k(`estado.${e.status}`)}</p>
                  )}
                  {e.status === "WAITING" && !e.canMessage ? (
                    <p style={{ fontSize: 12.5, color: "var(--warning-strong)", margin: "6px 0 0" }}>{k("sinAvisoLlamale")}</p>
                  ) : null}
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <a href={barberTelHref(e.clientPhone) ?? undefined} style={{ ...SMALL_BTN, ...GHOST_BTN }}>
                    <Phone size={14} /> {formatBarberPhone(e.clientPhone)}
                  </a>
                  <ChatClienteLink phone={e.clientPhone} style={{ ...SMALL_BTN, ...GHOST_BTN }} aria-label="WhatsApp">
                    <MessageCircle size={14} />
                  </ChatClienteLink>
                  {e.status === "WAITING" ? (
                    <button
                      type="button"
                      style={{ ...SMALL_BTN, ...GHOST_BTN }}
                      disabled={busyId === e.id}
                      onClick={() => void remove(e.id)}
                      data-espera-quitar
                    >
                      <X size={14} /> {k("quitar")}
                    </button>
                  ) : null}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

const CARD: React.CSSProperties = {
  background: "var(--bg-elev)",
  border: "1px solid var(--border-soft)",
  borderRadius: "var(--radius-lg)",
  boxShadow: "var(--shadow-1)",
  padding: 16,
  marginBottom: 14,
};

const WARN: React.CSSProperties = {
  background: "var(--warning-soft)",
  border: "1px solid var(--warning-border-strong)",
  color: "var(--text-2)",
  fontSize: 13,
};

// Mismas piezas que Solicitudes (rediseño D, tanda 3).
const TABS: React.CSSProperties = {
  display: "flex",
  gap: 2,
  margin: "0 0 16px",
  borderBottom: "1px solid var(--border-soft)",
};

const TAB: React.CSSProperties = {
  background: "transparent",
  border: 0,
  borderBottom: "2px solid transparent",
  marginBottom: -1,
  padding: "10px 14px",
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
  fontFamily: "inherit",
};

const PILL: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: "var(--text-2)",
  background: "var(--bg-elev-2)",
  borderRadius: 999,
  padding: "3px 9px",
  whiteSpace: "nowrap",
};

const SMALL_BTN: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  padding: "8px 12px",
  borderRadius: "var(--radius-md)",
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
  fontFamily: "inherit",
  textDecoration: "none",
  whiteSpace: "nowrap",
};

const GHOST_BTN: React.CSSProperties = {
  background: "transparent",
  border: "1px solid var(--border-strong)",
  color: "var(--text-1)",
};

const GRID: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
  gap: 10,
  marginTop: 10,
};

const FIELD: React.CSSProperties = { display: "grid", gap: 4, minWidth: 0 };
const LABEL: React.CSSProperties = { fontSize: 12.5, fontWeight: 600, color: "var(--text-2)" };
const INPUT: React.CSSProperties = {
  width: "100%",
  minWidth: 0,
  fontSize: 14,
  padding: "8px 10px",
  borderRadius: "var(--radius-md)",
  border: "1px solid var(--border-soft)",
  background: "var(--bg-elev)",
  color: "var(--text-1)",
};
