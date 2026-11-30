import Link from "next/link";
import { PenLine } from "lucide-react";
import { serverTForLocale } from "@/i18n/server";

// Aviso en Hoy (28-nov-2026): «Tienes N notas pendientes de tu firma» → la
// bandeja. Solo sale con N > 0 y solo a quien atiende. Server component: la
// cuenta la lanza la página EN PARALELO con sus datos (como el aviso de caja).
export async function AvisoPendientesFirma({ cuantos, locale }: { cuantos: Promise<number> | number; locale: string }) {
  const n = await cuantos;
  if (!n || n <= 0) return null;
  const { t } = serverTForLocale(locale);
  return (
    <Link
      href="/dashboard/pendientes-de-firma"
      data-aviso-pendientes-firma=""
      className="mb-4 flex flex-wrap items-center gap-3 rounded-xl px-4 py-3 no-underline"
      style={{
        background: "var(--bg-elev)",
        border: "1px solid var(--border-brand)",
        borderLeft: "3px solid var(--brand)",
        color: "var(--text-1)",
      }}
    >
      <PenLine size={16} aria-hidden style={{ color: "var(--brand)" }} />
      <span className="min-w-0 flex-1 text-sm font-semibold">
        {n === 1 ? t("pendientesFirma.bannerOne") : t("pendientesFirma.banner", { count: n })}
      </span>
      <span className="text-sm font-semibold" style={{ color: "var(--brand)" }}>
        {t("pendientesFirma.bannerCta")} →
      </span>
    </Link>
  );
}
