"use client";

import { HelpCircle } from "lucide-react";
import { usePathname } from "next/navigation";
import { useT } from "@/i18n/i18n-provider";
import { ligaAyudaDePantalla } from "@/lib/ayuda/mapa-pantallas";
import type { AparienciaTopbar } from "@/components/dashboard/topbar-rediseno/apariencia";
import c from "@/components/dashboard/topbar-rediseno/piezas-topbar.module.css";

// Botón «?» de la barra superior del panel (Centro de Ayuda, ws1-t1): abre el
// artículo de la pantalla en la que estás, o la portada del Centro de Ayuda si
// esa pantalla todavía no tiene uno. Qué artículo corresponde a cada pantalla
// vive en src/lib/ayuda/mapa-pantallas.ts; la decisión final (¿está
// publicado?) la toma /dashboard/ayuda/ir, así que nunca lleva a un 404.
//
// Misma ropa que la campana (`apariencia`): la barra nueva usa el botón de
// piezas-topbar; la de siempre, `icon-btn-new`.
export function BotonAyudaPantalla({ apariencia }: { apariencia?: AparienciaTopbar }) {
  const t = useT();
  const pathname = usePathname() ?? "/dashboard";
  const nueva = apariencia === "nueva";
  const etiqueta = t("shell.ayudaPantalla");
  return (
    <a
      href={ligaAyudaDePantalla(pathname)}
      // La pestaña (?tab=) se lee al pulsar: cambiar de pestaña no cambia el pathname.
      onClick={(e) => {
        e.currentTarget.href = ligaAyudaDePantalla(window.location.pathname + window.location.search);
      }}
      className={nueva ? c.botonIcono : "icon-btn-new"}
      aria-label={etiqueta}
      title={etiqueta}
      data-ayuda-pantalla=""
    >
      <HelpCircle size={nueva ? 17 : 14} aria-hidden="true" />
    </a>
  );
}
