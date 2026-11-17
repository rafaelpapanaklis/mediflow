"use client";

import { useState } from "react";
import { Check, Pencil, Plus, Tag, Trash2, X } from "lucide-react";
import type { TFunction } from "@/i18n/t";
import { TAG_COLORS, TAG_NAME_MAX, tagTextColor, type ClientTag, type ClientTagWithCount } from "@/lib/barber/etiquetas-core";
import { BarberModal } from "@/components/barber/cash/modal";

// ═══════════════════════════════════════════════════════════════════════
// Etiquetas de cliente (ws6-t5 · idea 18): el chip de color, la línea de
// etiquetas de la ficha (con su editor) y el administrador del catálogo
// que se abre desde Clientes. Todo habla con /api/barber/clients/tags y
// /api/barber/clients/[id]/tags; el servidor valida sede y permisos.
// ═══════════════════════════════════════════════════════════════════════

export function TagChip({ tag, small }: { tag: ClientTag; small?: boolean }) {
  return (
    <span
      data-etiqueta={tag.id}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: small ? "1px 7px" : "2px 9px",
        borderRadius: 999,
        background: tag.color,
        color: tagTextColor(tag.color),
        fontSize: small ? 11 : 12,
        fontWeight: 600,
        lineHeight: 1.5,
        whiteSpace: "nowrap",
        maxWidth: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
      }}
    >
      {tag.name}
    </span>
  );
}

// Sin unión discriminada: con "strict": false, tsc no estrecha por `ok`.
type CallResult<T> = { ok: boolean; data: T; error: string | null };

async function call<T>(url: string, init: RequestInit): Promise<CallResult<T>> {
  try {
    const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json" } });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    return { ok: res.ok, data, error: res.ok ? null : data.error ?? null };
  } catch {
    return { ok: false, data: {} as T, error: null };
  }
}

/** La línea de etiquetas de la ficha del cliente, con «Editar» si puede. */
export function ClientTagsLine({
  clientId,
  initialAll,
  initialMine,
  canEdit,
  t,
}: {
  clientId: string;
  initialAll: ClientTagWithCount[];
  initialMine: ClientTag[];
  canEdit: boolean;
  t: TFunction;
}) {
  const [all, setAll] = useState(initialAll);
  const [mine, setMine] = useState(initialMine);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (mine.length === 0 && !canEdit) return null;

  function start() {
    setPicked(new Set(mine.map((x) => x.id)));
    setNewName("");
    setError(null);
    setOpen(true);
  }

  async function addNew() {
    const name = newName.trim();
    if (!name) return;
    setBusy(true);
    const r = await call<{ tag: ClientTag }>("/api/barber/clients/tags", { method: "POST", body: JSON.stringify({ name }) });
    setBusy(false);
    if (!r.ok) {
      setError(r.error || t("tags.error"));
      return;
    }
    setAll((a) => [...a, { ...r.data.tag, clients: 0 }].sort((x, y) => x.name.localeCompare(y.name, "es")));
    setPicked((p) => new Set(p).add(r.data.tag.id));
    setNewName("");
    setError(null);
  }

  async function save() {
    setBusy(true);
    const r = await call<{ tags: ClientTag[] }>(`/api/barber/clients/${encodeURIComponent(clientId)}/tags`, {
      method: "PUT",
      body: JSON.stringify({ tagIds: Array.from(picked) }),
    });
    setBusy(false);
    if (!r.ok) {
      setError(r.error || t("tags.error"));
      return;
    }
    setMine(r.data.tags);
    setOpen(false);
  }

  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 6 }} data-etiquetas-cliente>
      {mine.map((tag) => (
        <TagChip key={tag.id} tag={tag} />
      ))}
      {canEdit ? (
        <button
          type="button"
          onClick={start}
          style={{ display: "inline-flex", alignItems: "center", gap: 4, border: "1px dashed var(--border-strong)", background: "transparent", color: "var(--text-2)", borderRadius: 999, padding: "2px 9px", fontSize: 12, cursor: "pointer" }}
          data-accion="etiquetas"
        >
          {mine.length === 0 ? <Plus size={12} /> : <Pencil size={12} />} {mine.length === 0 ? t("tags.add") : t("tags.edit")}
        </button>
      ) : null}

      <BarberModal
        open={open}
        title={t("tags.title")}
        onClose={() => setOpen(false)}
        closeLabel={t("tags.cancel")}
        footer={
          <>
            <button type="button" className="btn-new btn-new--ghost" onClick={() => setOpen(false)} disabled={busy}>
              {t("tags.cancel")}
            </button>
            <button type="button" className="btn-new barber-btn-primary" onClick={save} disabled={busy}>
              {busy ? t("tags.saving") : t("tags.save")}
            </button>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {error ? (
            <div className="bcaja-alert bcaja-alert--danger" role="alert">
              {error}
            </div>
          ) : null}
          {all.length === 0 ? <p style={{ margin: 0, fontSize: 13, color: "var(--text-3)" }}>{t("tags.noneYet")}</p> : null}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {all.map((tag) => {
              const on = picked.has(tag.id);
              return (
                <button
                  key={tag.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    setPicked((p) => {
                      const next = new Set(p);
                      if (next.has(tag.id)) next.delete(tag.id);
                      else next.add(tag.id);
                      return next;
                    })
                  }
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "6px 10px",
                    minHeight: 36,
                    borderRadius: 999,
                    border: `2px solid ${on ? tag.color : "var(--border-soft)"}`,
                    background: on ? tag.color : "transparent",
                    color: on ? tagTextColor(tag.color) : "var(--text-1)",
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {on ? <Check size={13} /> : <span style={{ width: 10, height: 10, borderRadius: 999, background: tag.color, display: "inline-block" }} />}
                  {tag.name}
                </button>
              );
            })}
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              className="input-new"
              value={newName}
              maxLength={TAG_NAME_MAX}
              placeholder={t("tags.newPlaceholder")}
              aria-label={t("tags.newPlaceholder")}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void addNew();
                }
              }}
              style={{ flex: 1, minWidth: 0 }}
            />
            <button type="button" className="btn-new btn-new--ghost" onClick={addNew} disabled={busy || !newName.trim()}>
              <Plus size={14} /> {t("tags.create")}
            </button>
          </div>
        </div>
      </BarberModal>
    </div>
  );
}

/** Administrar el catálogo (renombrar, color, borrar) desde Clientes. */
export function TagsManager({
  open,
  onClose,
  tags,
  onChange,
  t,
}: {
  open: boolean;
  onClose: () => void;
  tags: ClientTagWithCount[];
  onChange: (tags: ClientTagWithCount[]) => void;
  t: TFunction;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const sorted = (list: ClientTagWithCount[]) => list.slice().sort((a, b) => a.name.localeCompare(b.name, "es"));

  async function create() {
    const n = newName.trim();
    if (!n) return;
    setBusy(true);
    const r = await call<{ tag: ClientTag }>("/api/barber/clients/tags", { method: "POST", body: JSON.stringify({ name: n }) });
    setBusy(false);
    if (!r.ok) return setError(r.error || t("tags.error"));
    setError(null);
    setNewName("");
    onChange(sorted([...tags, { ...r.data.tag, clients: 0 }]));
  }

  async function patch(id: string, body: { name?: string; color?: string }) {
    setBusy(true);
    const r = await call<{ tag: ClientTag }>(`/api/barber/clients/tags/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });
    setBusy(false);
    if (!r.ok) return setError(r.error || t("tags.error"));
    setError(null);
    setEditing(null);
    onChange(sorted(tags.map((x) => (x.id === id ? { ...x, ...r.data.tag } : x))));
  }

  async function remove(id: string) {
    setBusy(true);
    const r = await call<{ ok: boolean }>(`/api/barber/clients/tags/${encodeURIComponent(id)}`, { method: "DELETE" });
    setBusy(false);
    setConfirmDelete(null);
    if (!r.ok) return setError(r.error || t("tags.error"));
    setError(null);
    onChange(tags.filter((x) => x.id !== id));
  }

  return (
    <BarberModal open={open} title={t("tags.manageTitle")} onClose={onClose} closeLabel={t("tags.close")}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }} data-etiquetas-admin>
        <p style={{ margin: 0, fontSize: 13, color: "var(--text-3)" }}>{t("tags.manageHint")}</p>
        {error ? (
          <div className="bcaja-alert bcaja-alert--danger" role="alert">
            {error}
          </div>
        ) : null}
        <div style={{ display: "flex", gap: 8 }}>
          <input
            className="input-new"
            value={newName}
            maxLength={TAG_NAME_MAX}
            placeholder={t("tags.newPlaceholder")}
            aria-label={t("tags.newPlaceholder")}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void create();
              }
            }}
            style={{ flex: 1, minWidth: 0 }}
          />
          <button type="button" className="btn-new barber-btn-primary" onClick={create} disabled={busy || !newName.trim()}>
            <Plus size={14} /> {t("tags.create")}
          </button>
        </div>
        {tags.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: "var(--text-3)" }}>
            <Tag size={13} style={{ verticalAlign: "-2px" }} /> {t("tags.noneYet")}
          </p>
        ) : (
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 10 }}>
            {tags.map((tag) => (
              <li key={tag.id} style={{ display: "flex", flexDirection: "column", gap: 6, borderBottom: "1px solid var(--border-soft)", paddingBottom: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  {editing === tag.id ? (
                    <span style={{ display: "flex", gap: 6, flex: 1, minWidth: 0 }}>
                      <input className="input-new" value={name} maxLength={TAG_NAME_MAX} onChange={(e) => setName(e.target.value)} aria-label={t("tags.rename")} style={{ flex: 1, minWidth: 0 }} />
                      <button type="button" className="btn-new btn-new--ghost" disabled={busy} onClick={() => patch(tag.id, { name })} aria-label={t("tags.save")}>
                        <Check size={14} />
                      </button>
                      <button type="button" className="btn-new btn-new--ghost" disabled={busy} onClick={() => setEditing(null)} aria-label={t("tags.cancel")}>
                        <X size={14} />
                      </button>
                    </span>
                  ) : (
                    <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <TagChip tag={tag} />
                      <span style={{ fontSize: 12, color: "var(--text-3)" }}>{t("tags.clients", { count: tag.clients })}</span>
                    </span>
                  )}
                  {editing !== tag.id ? (
                    <span style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="btn-new btn-new--ghost"
                        onClick={() => {
                          setEditing(tag.id);
                          setName(tag.name);
                        }}
                        aria-label={t("tags.rename")}
                        title={t("tags.rename")}
                      >
                        <Pencil size={14} />
                      </button>
                      {confirmDelete === tag.id ? (
                        <button type="button" className="btn-new btn-new--ghost" style={{ color: "var(--danger)" }} disabled={busy} onClick={() => remove(tag.id)}>
                          {t("tags.confirmDelete", { count: tag.clients })}
                        </button>
                      ) : (
                        <button type="button" className="btn-new btn-new--ghost" onClick={() => setConfirmDelete(tag.id)} aria-label={t("tags.delete")} title={t("tags.delete")}>
                          <Trash2 size={14} />
                        </button>
                      )}
                    </span>
                  ) : null}
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }} role="radiogroup" aria-label={t("tags.color")}>
                  {TAG_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      role="radio"
                      aria-checked={tag.color === c}
                      aria-label={c}
                      disabled={busy}
                      onClick={() => tag.color !== c && patch(tag.id, { color: c })}
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: 999,
                        background: c,
                        border: tag.color === c ? "3px solid var(--text-1)" : "2px solid transparent",
                        cursor: "pointer",
                      }}
                    />
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </BarberModal>
  );
}
