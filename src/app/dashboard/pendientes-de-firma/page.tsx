import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { FileText, Stethoscope } from "lucide-react";
import { getCurrentUser } from "@/lib/auth";
import { localeFromClinic, serverTForLocale } from "@/i18n/server";
import { CardNew } from "@/components/ui/design-system/card-new";
import { pendientesDeFirmaDe } from "@/lib/clinical/pendientes-de-firma.server";

export const metadata: Metadata = { title: "Pendientes de mi firma — DaleControl" };
export const dynamic = "force-dynamic";

// «Pendientes de mi firma» (28-nov-2026, caso White Smile): las notas que otra
// persona capturó a nombre de ESTE doctor. Abrir → la ficha del paciente con la
// nota abierta → revisar → Firmar. Solo lo suyo (doctorId = la sesión) y solo
// pacientes que puede ver. Lista sencilla que se lee bien en el celular.
export default async function PendientesDeFirmaPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { t } = serverTForLocale(localeFromClinic(user.clinic));
  let items: Awaited<ReturnType<typeof pendientesDeFirmaDe>> | null = null;
  try {
    items = await pendientesDeFirmaDe({ id: user.id, role: user.role, clinicId: user.clinicId });
  } catch (err) {
    console.error("Pendientes de mi firma:", err);
  }
  const zona = (user.clinic as { timezone?: string | null } | null)?.timezone || "America/Mexico_City";
  const fecha = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: zona });

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <CardNew title={t("pendientesFirma.title")} sub={t("pendientesFirma.subtitle")}>
        {items === null ? (
          <p className="py-6 text-center text-sm" style={{ color: "var(--text-2)" }}>{t("pendientesFirma.error")}</p>
        ) : items.length === 0 ? (
          <p className="py-6 text-center text-sm" style={{ color: "var(--text-3)" }} data-bandeja-vacia="">
            {t("pendientesFirma.empty")}
          </p>
        ) : (
          <ul data-bandeja-firma="">
            {items.map((p, i) => (
              <li key={`${p.tipo}-${p.id}`} style={i ? { borderTop: "1px solid var(--border-soft)" } : undefined}>
                <Link
                  href={p.href}
                  className="flex min-h-[56px] items-center gap-3 py-3 no-underline hover:opacity-80"
                  style={{ color: "var(--text-1)" }}
                >
                  {p.tipo === "nota" ? (
                    <FileText size={18} aria-hidden style={{ color: "var(--text-3)" }} className="flex-shrink-0" />
                  ) : (
                    <Stethoscope size={18} aria-hidden style={{ color: "var(--text-3)" }} className="flex-shrink-0" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{p.pacienteNombre || "—"}</span>
                    <span className="block truncate text-xs" style={{ color: "var(--text-3)" }}>
                      {t(p.tipo === "nota" ? "pendientesFirma.kindNote" : "pendientesFirma.kindConsult")}
                      {" · "}
                      {fecha.format(new Date(p.creada))}
                      {p.capturoNombre ? ` · ${t("pendientesFirma.capturedBy", { name: p.capturoNombre })}` : ""}
                    </span>
                  </span>
                  <span className="flex-shrink-0 text-sm font-semibold" style={{ color: "var(--brand)" }}>
                    {t("pendientesFirma.open")} →
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </CardNew>
    </div>
  );
}
