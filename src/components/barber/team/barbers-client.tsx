"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, CalendarClock, Contact, Info, KeyRound, Pencil, Plus, Trash2, Upload } from "lucide-react";
// El mismo color con que la Agenda pinta a cada barbero (punto y tarjeta).
import { barberColor } from "@/components/barber/agenda/agenda-ui";
import Link from "next/link";
import type { BarberCommissionType } from "@/lib/barber/types";
import { esFotoSubida } from "@/lib/barber/barber-photo";
import { prepararFoto } from "@/components/barber/landing/imagen";
import type { BarberProfileRow, BarberSeatLimit } from "@/lib/barber/team";
import { BARBER_SALARY_PERIODS, parseSalaryInput, type BarberSalaryPeriod } from "@/lib/barber/sueldo-core";
import { salaryLabel } from "@/lib/barber/sueldo-texto";
import { formatoPesos } from "@/lib/barber/pesos";
import { parseProductPctInput } from "@/lib/barber/comision-productos-core";
import type { AdminBranchOption } from "./admin-nav";
import {
  adminStyles as s,
  apiCall,
  Avatar,
  Banner,
  Btn,
  Chip,
  EmptyState,
  ErrorText,
  Field,
  Modal,
  Segmented,
  Select,
  SwitchRow,
  TextArea,
  TextInput,
  useSaving,
  useT,
} from "./admin-ui";
import { EliminarBarberoDialog } from "./eliminar-barbero-dialog";

// ═══════════════════════════════════════════════════════════════════════
// /barber/barberos — la ficha del profesional.
//
// Administra los campos que consumen las otras terminales (agenda, caja,
// comisiones, mini-web). NO calcula pagos: eso es de la ola de caja; aquí
// solo se guardan commissionType / commissionPct / chairRent.
// ═══════════════════════════════════════════════════════════════════════

type FormState = {
  id: string | null;
  name: string;
  nickname: string;
  photoUrl: string;
  bio: string;
  commissionType: BarberCommissionType;
  commissionPct: string;
  chairRent: string;
  isActive: boolean;
  barbershopId: string;
  /** Sueldo opcional (ws6-t6): vacío = sin sueldo, como hasta hoy. */
  salaryAmount: string;
  salaryPeriod: BarberSalaryPeriod | "";
  /** % de productos (idea 25): vacío = como hoy, los productos no dan comisión. */
  productPct: string;
};

function emptyForm(barbershopId: string): FormState {
  return {
    id: null,
    name: "",
    nickname: "",
    photoUrl: "",
    bio: "",
    commissionType: "COMMISSION",
    commissionPct: "50",
    chairRent: "",
    isActive: true,
    barbershopId,
    salaryAmount: "",
    salaryPeriod: "",
    productPct: "",
  };
}

function toForm(b: BarberProfileRow): FormState {
  return {
    id: b.id,
    name: b.name,
    nickname: b.nickname ?? "",
    photoUrl: b.photoUrl ?? "",
    bio: b.bio ?? "",
    commissionType: b.commissionType,
    commissionPct: b.commissionPct === null ? "" : String(b.commissionPct),
    chairRent: b.chairRent === null ? "" : String(b.chairRent),
    isActive: b.isActive,
    barbershopId: b.barbershopId,
    salaryAmount: b.salaryAmount === null ? "" : String(b.salaryAmount),
    salaryPeriod: b.salaryPeriod ?? "",
    productPct: b.productCommissionPct == null ? "" : String(b.productCommissionPct),
  };
}

export function BarbersClient({
  initialBarbers,
  seat,
  branches,
  activeBranchId,
  isConsolidated,
  salaryReady = false,
  productPctReady = false,
  canManageTeam = false,
}: {
  initialBarbers: BarberProfileRow[];
  seat: BarberSeatLimit;
  branches: AdminBranchOption[];
  activeBranchId: string | null;
  isConsolidated: boolean;
  /** ¿Ya se pegó sql/barber_sueldo.sql? Si no, «Sueldo» se ve como hoy. */
  salaryReady?: boolean;
  /** ¿Ya se pegó sql/barber_comision_productos.sql? Si no, no hay % de productos (idea 25). */
  productPctReady?: boolean;
  /** ¿Puede dar de alta cuentas (team.manage)? Enseña «Darle acceso al panel». */
  canManageTeam?: boolean;
}) {
  const t = useT();
  const [barbers, setBarbers] = useState(initialBarbers);
  const [form, setForm] = useState<FormState | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  // «Eliminar barbero» (ws6-t1): a quién se está por borrar y el aviso de después.
  const [borrando, setBorrando] = useState<{ id: string; name: string } | null>(null);
  const [aviso, setAviso] = useState<{ text: string; agenda: boolean; horarioDe?: string } | null>(null);
  const { saving, error, setError, run } = useSaving();

  const branchLabelById = useMemo(
    () => new Map(branches.map((b) => [b.id, b.label])),
    [branches],
  );

  // El contador es el del servidor (toda la cadena) CORREGIDO por lo que pasó
  // en esta pantalla: dar de alta, dar de baja o reactivar a un barbero mueve
  // el número y el tope sin recargar. Se parte del dato del servidor y se le
  // suma la diferencia de barberos ACTIVOS desde que cargó la página.
  const activeNow = barbers.filter((b) => b.isActive).length;
  const activeAtLoad = useMemo(
    () => initialBarbers.filter((b) => b.isActive).length,
    [initialBarbers],
  );
  const used = Math.max(0, seat.used + (activeNow - activeAtLoad));
  const seatCanCreate = seat.unlimited || used < seat.max;

  const planText = seat.unlimited
    ? t("barbers.seatUnlimited", { used, plan: seat.planName })
    : t("barbers.seat", { used, max: seat.max, plan: seat.planName });
  // En una sede, primero los de ESA sede; el tope del plan va aparte y dice que es de toda la cadena.
  const seatText = isConsolidated ? planText : `${t("barbers.seatHere", { here: activeNow })} · ${planText}`;

  // Alta por defecto en la sede que se ve, salvo que esté cerrada: entonces la
  // primera abierta (una sede cerrada no recibe altas).
  const openBranches = branches.filter((b) => b.isActive);
  const writeBranchId =
    (activeBranchId && openBranches.some((b) => b.id === activeBranchId) ? activeBranchId : openBranches[0]?.id) ?? activeBranchId ?? branches[0]?.id ?? "";
  const canCreate = seatCanCreate && !isConsolidated;

  function patch(next: Partial<FormState>) {
    setForm((f) => (f ? { ...f, ...next } : f));
  }

  // ── Foto subida desde el teléfono ────────────────────────────────────
  // La foto se elige y se COMPRIME ya (un celular da 8–15 MB y el servidor
  // corta en 4), pero se sube al GUARDAR: así un barbero nuevo ya tiene id
  // para su carpeta y la ficha y la foto se guardan con un solo botón.
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  // «Quitar foto» en un barbero que ya existe: al guardar, el servidor borra
  // también el archivo del bucket (no basta con vaciar la liga de la ficha).
  const [photoRemoved, setPhotoRemoved] = useState(false);

  // La vista previa es una URL de objeto: se suelta al cambiarla y al salir.
  useEffect(() => {
    return () => {
      if (photoPreview) URL.revokeObjectURL(photoPreview);
    };
  }, [photoPreview]);

  function openForm(next: FormState | null) {
    setPhotoFile(null);
    setPhotoPreview(null);
    setPhotoRemoved(false);
    setForm(next);
  }

  async function pickPhoto(file: File) {
    setError(null);
    try {
      const listo = await prepararFoto(file);
      setPhotoFile(listo);
      setPhotoPreview(URL.createObjectURL(listo));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.genericError"));
    }
  }

  function removePhoto() {
    setPhotoFile(null);
    setPhotoPreview(null);
    if (form?.id && form.photoUrl) setPhotoRemoved(true);
    patch({ photoUrl: "" });
  }

  async function save() {
    if (!form) return;
    const payload = {
      name: form.name,
      nickname: form.nickname,
      photoUrl: form.photoUrl,
      bio: form.bio,
      commissionType: form.commissionType,
      commissionPct: form.commissionType === "COMMISSION" ? form.commissionPct : null,
      chairRent: form.commissionType === "CHAIR_RENT" ? form.chairRent : null,
      isActive: form.isActive,
      barbershopId: form.barbershopId,
      // Sueldo (ws6-t6): solo viaja cobrando por Sueldo; en Comisión o Renta
      // no se toca y se conserva para cuando vuelva.
      ...(salaryReady && form.commissionType === "SALARY"
        ? { salaryAmount: form.salaryAmount, salaryPeriod: form.salaryPeriod || null }
        : {}),
      // % de productos (idea 25): solo cobrando por Comisión; en Renta o
      // Sueldo no se toca y se conserva.
      ...(productPctReady && form.commissionType === "COMMISSION" ? { productCommissionPct: form.productPct } : {}),
    };
    const ok = await run(async () => {
      let saved: BarberProfileRow;
      // Primero se borra el archivo (el servidor lo lee de la ficha): si se
      // vaciara photoUrl antes, ya no sabría cuál objeto quitar del bucket.
      if (form.id && photoRemoved) {
        const res = await fetch(`/api/barber/team/barbers/${form.id}/photo`, { method: "DELETE" });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error || t("common.genericError"));
        }
        setPhotoRemoved(false);
      }
      if (form.id) {
        const { barber } = await apiCall<{ barber: BarberProfileRow }>(
          `/api/barber/team/barbers/${form.id}`,
          { method: "PATCH", json: payload },
        );
        saved = barber;
        // Se cambió de sede (L3 ronda 2): en la vista de UNA sede deja de estar aquí.
        setBarbers((list) =>
          !isConsolidated && activeBranchId && barber.barbershopId !== activeBranchId
            ? list.filter((b) => b.id !== barber.id)
            : list.map((b) => (b.id === barber.id ? barber : b)),
        );
      } else {
        const { barber } = await apiCall<{ barber: BarberProfileRow }>(
          "/api/barber/team/barbers",
          { method: "POST", json: payload },
        );
        saved = barber;
        setBarbers((list) => [...list, barber]);
        // m1 (ws6-t1): heredó un horario al nacer; que el dueño sepa cuál y lo revise.
        if (barber.inheritedSchedule) {
          setAviso({
            text: t(
              barber.inheritedSchedule === "local" ? "barbers.inheritedSchedule.local" : "barbers.inheritedSchedule.barber",
              { name: barber.name },
            ),
            agenda: false,
            horarioDe: barber.id,
          });
        }
        // Ya existe: si la foto falla, reintentar NO debe crear otro barbero.
        patch({ id: barber.id });
      }

      if (photoFile) {
        const body = new FormData();
        body.append("file", photoFile);
        const res = await fetch(`/api/barber/team/barbers/${saved.id}/photo`, { method: "POST", body });
        const data = (await res.json().catch(() => ({}))) as { photoUrl?: string; error?: string };
        if (!res.ok || !data.photoUrl) {
          throw new Error(
            t("barbers.photoSavedNoUpload", { error: data.error || t("common.genericError") }),
          );
        }
        const photoUrl = data.photoUrl;
        setBarbers((list) => list.map((b) => (b.id === saved.id ? { ...b, photoUrl } : b)));
      }
    });
    if (ok) openForm(null);
  }

  async function move(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= barbers.length) return;
    const next = barbers.slice();
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setBarbers(next);
    setListError(null);
    try {
      await apiCall("/api/barber/team/barbers/reorder", {
        method: "POST",
        json: { barbershopId: writeBranchId, ids: next.map((b) => b.id) },
      });
    } catch (err) {
      setBarbers(barbers);
      setListError(err instanceof Error ? err.message : t("common.genericError"));
    }
  }

  // Validación del sueldo mientras se teclea: el «Guardar» se apaga y dice por qué junto al campo.
  const salaryCheck =
    form && salaryReady && form.commissionType === "SALARY"
      ? parseSalaryInput(form.salaryAmount, form.salaryPeriod || null)
      : null;
  const salaryError = salaryCheck && !salaryCheck.ok ? t(`barbers.salaryErr_${salaryCheck.error}`) : null;
  // % de productos (idea 25): mismo aviso junto al campo y «Guardar» apagado.
  const productCheck =
    form && productPctReady && form.commissionType === "COMMISSION" ? parseProductPctInput(form.productPct) : null;
  const productError = productCheck && !productCheck.ok ? t(`barbers.productPctErr_${productCheck.error}`) : null;

  function payChip(b: BarberProfileRow) {
    if (b.commissionType === "COMMISSION") {
      const base = `${t("barbers.payCommission")} · ${b.commissionPct ?? 0}%`;
      return b.productCommissionPct != null ? `${base} · ${t("barbers.payChipProducts", { pct: b.productCommissionPct })}` : base;
    }
    if (b.commissionType === "CHAIR_RENT") {
      return `${t("barbers.payChairRent")} · ${formatoPesos(b.chairRent ?? 0)} ${t("barbers.perMonth")}`;
    }
    // «Sueldo · $3,000 semanal» si lo tiene capturado.
    if (b.salaryAmount != null && b.salaryPeriod) {
      return `${t("barbers.paySalary")} · ${salaryLabel(b.salaryAmount, b.salaryPeriod, t)}`;
    }
    return t("barbers.paySalary");
  }

  return (
    <>
      <header className={s.header}>
        <div className={s.headerText}>
          <h1 className={s.title}>{t("barbers.title")}</h1>
          <p className={s.subtitle}>{t("barbers.subtitle")}</p>
          {/* Barberos ≠ Equipo (16-nov): las fichas aquí; las cuentas del panel allá. */}
          <p className={s.subtitle}>
            {t("barbers.subtitleOther")}{" "}
            <Link href="/barber/equipo" style={{ color: "var(--brand)", fontWeight: 600 }}>
              {t("nav.equipo")}
            </Link>
            .
          </p>
        </div>
        <div className={s.headerActions}>
          <Chip tone={seatCanCreate ? undefined : "warn"}>{seatText}</Chip>
          <Btn
            variant="primary"
            onClick={() => openForm(emptyForm(writeBranchId))}
            disabled={!canCreate}
          >
            <Plus size={15} />
            {t("barbers.new")}
          </Btn>
        </div>
      </header>

      {isConsolidated ? (
        <Banner icon={<Contact size={16} />}>
          {t("branch.consolidatedHint", { count: branches.length })}
        </Banner>
      ) : null}

      {!seatCanCreate && !isConsolidated ? (
        <Banner tone="danger">{t("barbers.seatFull", { plan: seat.planName })}</Banner>
      ) : null}

      {listError ? <ErrorText>{listError}</ErrorText> : null}

      {aviso ? (
        <Banner
          icon={<Info size={16} />}
          action={
            aviso.agenda ? (
              <Link href="/barber/agenda" className={s.btn}>
                {t("barbers.delete.goAgenda")}
              </Link>
            ) : aviso.horarioDe ? (
              <Link href={`/barber/agenda/horarios?barbero=${encodeURIComponent(aviso.horarioDe)}`} className={s.btn}>
                {t("barbers.inheritedSchedule.review")}
              </Link>
            ) : undefined
          }
        >
          <span role="status">{aviso.text}</span>
        </Banner>
      ) : null}

      {barbers.length === 0 ? (
        <div className={s.card}>
          <EmptyState
            icon={<Contact size={22} />}
            title={t("barbers.empty")}
            action={
              canCreate ? (
                <Btn variant="primary" onClick={() => openForm(emptyForm(writeBranchId))}>
                  <Plus size={15} />
                  {t("barbers.emptyCta")}
                </Btn>
              ) : undefined
            }
          />
        </div>
      ) : (
        // Rediseño D (punto 19): una LISTA en orden dentro de una tarjeta, no
        // tarjetas sueltas con una huérfana. El número es el lugar en la agenda
        // y en la página pública («el orden manda»); en la vista de toda la
        // cadena no hay un orden único, así que ahí no se numera ni se mueve.
        <section className={[s.card, s.teamCard].join(" ")}>
          <ol className={s.team}>
            {barbers.map((b, i) => (
              <li
                key={b.id}
                className={[s.member, isConsolidated ? s.memberNoOrder : "", b.isActive ? "" : s.rowCardMuted]
                  .filter(Boolean)
                  .join(" ")}
              >
                {!isConsolidated ? (
                  <span className={s.memberPos} aria-hidden="true">
                    {i + 1}
                  </span>
                ) : null}
                <Avatar name={b.name} url={b.photoUrl} color={barberColor(b.id)} />
                <div className={s.memberWho}>
                  <div className={s.memberName}>
                    <span className={s.truncate}>{b.name}</span>
                  </div>
                  {b.nickname ? <div className={s.memberNick}>{b.nickname}</div> : null}
                  {b.bio ? (
                    <p className={s.hint} style={{ marginTop: 2 }}>
                      {b.bio.length > 120 ? `${b.bio.slice(0, 120)}...` : b.bio}
                    </p>
                  ) : null}
                </div>
                <div className={s.memberPay}>
                  <Chip tone="brand">{payChip(b)}</Chip>
                  {!b.isActive ? <Chip tone="muted">{t("common.inactive")}</Chip> : null}
                  {b.noSchedule ? (
                    // Lleva directo al horario de ESE barbero: el aviso es la tarea pendiente.
                    <Link href={`/barber/agenda/horarios?barbero=${encodeURIComponent(b.id)}`} title={t("team.noScheduleAction")}>
                      <Chip tone="warn">{t("team.noScheduleWarn")} →</Chip>
                    </Link>
                  ) : null}
                  {isConsolidated ? (
                    <Chip tone="muted">{branchLabelById.get(b.barbershopId) ?? ""}</Chip>
                  ) : null}
                </div>
                {!isConsolidated ? (
                  <div className={s.memberOrder}>
                    <Btn
                      size="sm"
                      variant="ghost"
                      aria-label={t("common.moveUp")}
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp size={14} />
                    </Btn>
                    <Btn
                      size="sm"
                      variant="ghost"
                      aria-label={t("common.moveDown")}
                      disabled={i === barbers.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown size={14} />
                    </Btn>
                  </div>
                ) : null}
                <div className={s.memberEdit}>
                  {/* Ficha activa sin cuenta: atajo a Equipo con esta ficha ya elegida. */}
                  {canManageTeam && b.isActive && b.linkedUserIds.length === 0 ? (
                    <Link
                      href={`/barber/equipo?alta=${encodeURIComponent(b.id)}`}
                      className={[s.btn, s.btnSm].join(" ")}
                      title={t("barbers.giveAccessHint")}
                    >
                      <KeyRound size={13} />
                      {t("barbers.giveAccess")}
                    </Link>
                  ) : null}
                  <Btn size="sm" onClick={() => openForm(toForm(b))}>
                    <Pencil size={13} />
                    {t("common.edit")}
                  </Btn>
                </div>
              </li>
            ))}
          </ol>
          <p className={s.teamHint}>
            <Info size={14} aria-hidden />
            {t("barbers.orderHint")}
          </p>
        </section>
      )}

      <Banner
        title={t("barbers.scheduleTitle")}
        icon={<CalendarClock size={16} />}
        action={
          <Link href="/barber/agenda/horarios" className={[s.btn, s.btnSm].join(" ")}>
            {t("barbers.scheduleLink")}
          </Link>
        }
      >
        {t("barbers.scheduleBody")}
      </Banner>

      {form ? (
        <Modal
          title={form.id ? t("barbers.formEdit") : t("barbers.formNew")}
          onClose={() => {
            openForm(null);
            setError(null);
          }}
          footer={
            // Eliminar a la izquierda; Cancelar + Guardar juntos a la derecha
            // (a 390 px bajan JUNTOS al renglón de abajo, r1 m9).
            <div className={`${s.modalFootSpread} ${s.deleteFoot}`}>
              {form.id ? (
                // Rojo y a la izquierda, lejos de «Guardar»: borrar no es guardar.
                <span>
                  <Btn
                    variant="danger"
                    title={t("barbers.delete.buttonHint")}
                    data-accion="eliminar-barbero"
                    disabled={saving}
                    onClick={() => {
                      const id = form.id as string;
                      setBorrando({ id, name: form.name.trim() || (barbers.find((b) => b.id === id)?.name ?? "") });
                      openForm(null);
                      setError(null);
                    }}
                  >
                    <Trash2 size={15} aria-hidden />
                    {t("barbers.delete.button")}
                  </Btn>
                </span>
              ) : null}
              <div className={s.deleteFootActions}>
                <Btn variant="ghost" onClick={() => openForm(null)} disabled={saving}>
                  {t("common.cancel")}
                </Btn>
                <Btn variant="primary" onClick={save} disabled={saving || Boolean(salaryError) || Boolean(productError)}>
                  {saving ? t("common.saving") : t("common.save")}
                </Btn>
              </div>
            </div>
          }
        >
          <ErrorText>{error}</ErrorText>

          <div className={s.formGrid}>
            <Field label={t("barbers.name")}>
              {(id) => (
                <TextInput
                  id={id}
                  value={form.name}
                  maxLength={80}
                  placeholder={t("barbers.namePlaceholder")}
                  onChange={(e) => patch({ name: e.target.value })}
                />
              )}
            </Field>
            <Field label={t("barbers.nickname")}>
              {(id) => (
                <TextInput
                  id={id}
                  value={form.nickname}
                  maxLength={40}
                  placeholder={t("barbers.nicknamePlaceholder")}
                  onChange={(e) => patch({ nickname: e.target.value })}
                />
              )}
            </Field>
            <Field label={t("barbers.photo")} hint={t("barbers.photoHint")} full>
              {() => {
                const shown = photoPreview ?? (form.photoUrl || null);
                return (
                  <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                    <Avatar name={form.name || "?"} url={shown} />
                    {/* image/* en el celular ofrece la cámara y la galería. */}
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/*"
                      style={{ display: "none" }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f) void pickPhoto(f);
                      }}
                    />
                    <Btn size="sm" onClick={() => fileRef.current?.click()} disabled={saving}>
                      <Upload size={13} />
                      {shown ? t("barbers.photoChange") : t("barbers.photoUpload")}
                    </Btn>
                    {shown ? (
                      <Btn size="sm" variant="danger" onClick={removePhoto} disabled={saving}>
                        <Trash2 size={13} />
                        {t("barbers.photoRemove")}
                      </Btn>
                    ) : null}
                  </div>
                );
              }}
            </Field>
            {/* La liga solo se ofrece a quien YA tenía una pegada: se respeta y se
                puede editar, pero la forma de poner una foto nueva es subirla. */}
            {form.photoUrl && !photoFile && !esFotoSubida(form.photoUrl) ? (
              <Field label={t("barbers.photoLink")} hint={t("barbers.photoLinkHint")} full>
                {(id) => (
                  <TextInput
                    id={id}
                    value={form.photoUrl}
                    inputMode="url"
                    placeholder={t("barbers.photoPlaceholder")}
                    onChange={(e) => patch({ photoUrl: e.target.value })}
                  />
                )}
              </Field>
            ) : null}
            <Field label={t("barbers.bio")} hint={t("barbers.bioHint")} full>
              {(id) => (
                <TextArea
                  id={id}
                  value={form.bio}
                  maxLength={1000}
                  placeholder={t("barbers.bioPlaceholder")}
                  onChange={(e) => patch({ bio: e.target.value })}
                />
              )}
            </Field>
          </div>

          <div className={s.field}>
            <span className={s.label}>{t("barbers.pay")}</span>
            <Segmented<BarberCommissionType>
              value={form.commissionType}
              onChange={(v) => patch({ commissionType: v })}
              options={[
                { value: "COMMISSION", label: t("barbers.payCommission") },
                { value: "CHAIR_RENT", label: t("barbers.payChairRent") },
                { value: "SALARY", label: t("barbers.paySalary") },
              ]}
            />
            <p className={s.hint}>{t("barbers.payHint")}</p>
          </div>

          {form.commissionType === "COMMISSION" ? (
            <Field label={productPctReady ? t("barbers.commissionPctServices") : t("barbers.commissionPct")}>
              {(id) => (
                <TextInput
                  id={id}
                  value={form.commissionPct}
                  inputMode="decimal"
                  onChange={(e) => patch({ commissionPct: e.target.value })}
                />
              )}
            </Field>
          ) : null}

          {/* % de productos (idea 25). Vacío = como hoy: los productos no le dan comisión. */}
          {form.commissionType === "COMMISSION" && productPctReady ? (
            <div className={s.field} data-pct-productos>
              <Field label={t("barbers.productPct")}>
                {(id) => (
                  <TextInput
                    id={id}
                    value={form.productPct}
                    inputMode="decimal"
                    placeholder={t("barbers.productPctPlaceholder")}
                    aria-invalid={productError ? true : undefined}
                    onChange={(e) => patch({ productPct: e.target.value })}
                  />
                )}
              </Field>
              {form.commissionPct.trim() !== "" && form.productPct.trim() !== form.commissionPct.trim() ? (
                <div>
                  <Btn size="sm" variant="ghost" onClick={() => patch({ productPct: form.commissionPct.trim() })}>
                    {t("barbers.productPctSameAsServices", { pct: form.commissionPct.trim() })}
                  </Btn>
                </div>
              ) : null}
              {productError ? (
                <p className={s.hint} role="alert" style={{ color: "var(--danger)" }}>
                  {productError}
                </p>
              ) : (
                <p className={s.hint}>{t("barbers.productPctHint")}</p>
              )}
            </div>
          ) : null}

          {form.commissionType === "CHAIR_RENT" ? (
            <Field label={t("barbers.chairRent")} hint={t("barbers.chairRentHint")}>
              {(id) => (
                <TextInput
                  id={id}
                  value={form.chairRent}
                  inputMode="decimal"
                  onChange={(e) => patch({ chairRent: e.target.value })}
                />
              )}
            </Field>
          ) : null}

          {form.commissionType === "SALARY" ? (
            salaryReady ? (
              <>
                <Field
                  label={t("barbers.salaryAmount")}
                  hint={t("barbers.salaryAmountHint")}
                >
                  {(id) => (
                    <TextInput
                      id={id}
                      value={form.salaryAmount}
                      inputMode="decimal"
                      placeholder="0.00"
                      aria-invalid={salaryCheck && !salaryCheck.ok && salaryCheck.error !== "periodMissing" ? true : undefined}
                      onChange={(e) => patch({ salaryAmount: e.target.value })}
                    />
                  )}
                </Field>
                <Field label={t("barbers.salaryPeriod")}>
                  {(id) => (
                    <Select
                      id={id}
                      value={form.salaryPeriod}
                      aria-invalid={salaryCheck && !salaryCheck.ok && salaryCheck.error === "periodMissing" ? true : undefined}
                      onChange={(e) => patch({ salaryPeriod: e.target.value as BarberSalaryPeriod | "" })}
                    >
                      <option value="">{t("barbers.salaryPeriodNone")}</option>
                      {BARBER_SALARY_PERIODS.map((p) => (
                        <option key={p} value={p}>
                          {t(`barbers.period_${p}`)}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                {salaryError ? (
                  <p className={s.hint} role="alert" style={{ color: "var(--danger)" }}>
                    {salaryError}
                  </p>
                ) : (
                  <p className={s.hint}>{t("barbers.salaryHintWithAmount")}</p>
                )}
              </>
            ) : (
              <p className={s.hint}>{t("barbers.salaryHint")}</p>
            )
          ) : form.salaryAmount && form.salaryPeriod ? (
            // Cobra por Comisión o Renta con un sueldo guardado: se ve apagado y no cuenta.
            <p className={s.hint} style={{ opacity: 0.7 }}>
              {t("barbers.salarySavedOff", {
                salary: salaryLabel(Number(form.salaryAmount), form.salaryPeriod, t),
              })}
            </p>
          ) : null}

          {branches.length > 1 ? (
            <Field label={t("branch.label")} hint={form.id ? t("barbers.moveBranchHint") : undefined}>
              {(id) => (
                <Select
                  id={id}
                  value={form.barbershopId}
                  onChange={(e) => patch({ barbershopId: e.target.value })}
                >
                  {branches.map((b) => (
                    // Una sede cerrada no recibe altas (el servidor responde 409):
                    // se ve, marcada, pero no se puede elegir (QA B, 15-nov).
                    <option key={b.id} value={b.id} disabled={!b.isActive && b.id !== form.barbershopId}>
                      {b.isActive ? b.label : `${b.label} (${t("branch.closed").toLowerCase()})`}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : null}

          <SwitchRow
            title={t("barbers.activeLabel")}
            hint={form.isActive ? undefined : t("barbers.inactiveNote")}
            checked={form.isActive}
            onChange={(v) => patch({ isActive: v })}
          />
        </Modal>
      ) : null}

      {borrando ? (
        <EliminarBarberoDialog
          barberId={borrando.id}
          barberName={borrando.name}
          t={t}
          onClose={() => setBorrando(null)}
          onDeleted={(hecho) => {
            setBarbers((prev) => prev.filter((b) => b.id !== hecho.id));
            setBorrando(null);
            setAviso({
              text:
                hecho.citasProximas > 0
                  ? t("barbers.delete.doneWithUpcoming", { name: hecho.name, count: hecho.citasProximas })
                  : t("barbers.delete.done", { name: hecho.name }),
              agenda: hecho.citasProximas > 0,
            });
          }}
        />
      ) : null}
    </>
  );
}
