"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useState } from "react";
import {
  Activity,
  Armchair,
  Banknote,
  Building2,
  Calendar,
  ChevronDown,
  ClipboardList,
  Contact,
  FolderOpen,
  Gauge,
  GraduationCap,
  Home,
  Layers,
  LayoutGrid,
  ListChecks,
  Menu,
  MessageCircle,
  Receipt,
  Ruler,
  ScrollText,
  BookImage,
  Sparkles,
  Stamp,
  Sun,
  Tags,
  UserCheck,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import type { EduNavItem, EduNavSection } from "@/lib/edu/types";
import type { EduCampusOption } from "@/lib/edu/campus-core";
import { EduSedeSelector } from "@/components/edu/sedes/sede-selector";
import {
  EduAvisosHoja,
  EduCampana,
  useEduAvisos,
  type EduAvisosConfig,
} from "@/components/edu/avisos/edu-avisos";
import { EduContadoresContext } from "@/components/edu/avisos/contadores-contexto";
import { eduAvisosCifra } from "@/lib/edu/avisos-core";
import { eduNavDestino } from "@/lib/edu/por-calificar-core";

/**
 * Chrome del panel de DaleControl Institucional.
 *
 * MÓVIL PRIMERO: el menú es un CAJÓN. Quien usa esto es un docente o un
 * alumno de pie en el piso clínico, con el teléfono en una mano — no un
 * escritorio encogido. En ≥1024 px el mismo <aside> se vuelve columna fija
 * (todo el cambio vive en edu-theme.css, aquí no hay un solo `if` de
 * tamaño).
 *
 * El filtrado por permiso ya se hizo en el layout (server). Este componente
 * SOLO pinta: si decide algo por su cuenta, deja de haber un punto único.
 *
 * `children` llega como slot desde un Server Component, así que las
 * pantallas del panel siguen siendo server y no se arrastran al bundle del
 * navegador por vivir dentro de este cliente.
 *
 * ── DISEÑO A «ORDENADO» · LOS GRUPOS SE PLIEGAN ─────────────────────────
 * El título de cada grupo es un botón. «Administración» llega PLEGADA
 * cuando trae muchas opciones (dirección ve diez): así el menú cabe sin
 * scroll en una laptop, y un clic lo abre. Plegado enseña cuántas guarda.
 * Lo que la persona elige se RECUERDA en su navegador (localStorage), por
 * grupo. Y el grupo donde está la pantalla abierta nunca se queda cerrado
 * al llegar: un menú que esconde dónde estás no orienta.
 *
 * Plegar NO es un permiso ni cambia el menú: son las mismas opciones, las
 * mismas rutas y el mismo orden que resolvió el layout.
 */

/** A partir de cuántas opciones un grupo plegable llega cerrado. */
const PLEGADO_DESDE = 5;
/** Los grupos que pueden llegar plegados. Operación y Académico, nunca. */
const GRUPOS_QUE_PLIEGAN: readonly string[] = ["administracion"];
const CLAVE_GRUPOS = "edu-menu-grupos";

/** Lo que la persona eligió para cada grupo: true = abierto. */
type Elegidos = Record<string, boolean>;

function leerElegidos(): Elegidos {
  try {
    const crudo = window.localStorage.getItem(CLAVE_GRUPOS);
    if (!crudo) return {};
    const dato: unknown = JSON.parse(crudo);
    if (!dato || typeof dato !== "object" || Array.isArray(dato)) return {};
    const out: Elegidos = {};
    for (const [k, v] of Object.entries(dato as Record<string, unknown>)) {
      if (typeof v === "boolean") out[k] = v;
    }
    return out;
  } catch {
    // Navegación privada o almacenamiento lleno: el menú funciona igual,
    // solo que no recuerda.
    return {};
  }
}

function guardarElegidos(e: Elegidos) {
  try {
    window.localStorage.setItem(CLAVE_GRUPOS, JSON.stringify(e));
  } catch {
    // Ver leerElegidos.
  }
}

// En el servidor no hay maquetación que esperar; en el navegador lo
// guardado se aplica ANTES de pintar para que el grupo no parpadee.
const useAntesDePintar = typeof window === "undefined" ? useEffect : useLayoutEffect;

// Mapa icono-por-nombre: el layout manda items SERIALIZABLES (un string) y
// aquí se resuelve el componente lucide.
// ⚠️ Un nombre que no esté en este mapa cae al fallback EN SILENCIO. Si una
// ola agrega un item con icono nuevo, tiene que agregarlo aquí también.
const ICONS: Record<string, React.ComponentType<{ size?: number | string }>> = {
  home: Home,
  users: Users,
  layers: Layers,
  "user-check": UserCheck,
  // Ola 2 — el piso clínico.
  sun: Sun,
  calendar: Calendar,
  contact: Contact,
  chair: Armchair,
  // Ola de Casos — la pantalla global de casos.
  "folder-open": FolderOpen,
  // Ola 5 — tarifarios y caja.
  banknote: Banknote,
  tags: Tags,
  "clipboard-list": ClipboardList,
  // Ola 1B — el equipo.
  "user-plus": UserPlus,
  // Ola 4 — el gate de autorización.
  stamp: Stamp,
  // Ola 7 — el panel de dirección.
  activity: Activity,
  // Ola 6 — evaluación académica.
  gauge: Gauge,
  ruler: Ruler,
  "list-checks": ListChecks,
  // Ola 11 — las sedes.
  building: Building2,
  // Ola 8 - la cartera de IA.
  sparkles: Sparkles,
  // Ola 9 — WhatsApp y recordatorios.
  "message-circle": MessageCircle,
  // Ola 10 — facturación CFDI.
  receipt: Receipt,
  // Ola de la Clínica en vivo — la rejilla de sillones del piso.
  "layout-grid": LayoutGrid,
  // Ola C·2 — la bitácora del instituto (NOM-024). Un rollo escrito, que
  // es lo que es: el libro de quién hizo qué.
  "scroll-text": ScrollText,
  "book-image": BookImage,
};

export interface EduShellProps {
  institutionName: string;
  /**
   * Ola 11 · LAS SEDES. Ya resueltas por el servidor: qué sedes puede
   * elegir esta persona, cuál está viendo y si el selector se pinta.
   *
   * 🔴 `showCampusPicker` viene decidido de fuera (campus-core.ts) y no se
   * calcula aquí: con UNA sola sede no se pinta nada, y esa regla no puede
   * vivir en dos sitios.
   */
  campusOptions: EduCampusOption[];
  campusActiveId: string | null;
  campusAllLabel: string;
  showCampusPicker: boolean;
  brandName: string;
  brandSub: string;
  userName: string;
  userInitials: string;
  roleLabel: string;
  /**
   * `count` (EduNavItem.count) es el contador de un ítem («Autorizaciones
   * 7»). El layout NO lo calcula —correría en cada pantalla—: lo llena este
   * armazón con lo que contesta GET /api/instituto/avisos (ver `avisos`).
   */
  items: EduNavItem[];
  /**
   * AVISOS: la campana y los contadores. `null` = esta persona no tiene
   * nada que recibir (caja) y el armazón ni pregunta. Lo decide el layout
   * (avisos.ts → eduAvisosAlcanceDeSesion).
   */
  avisos?: EduAvisosConfig | null;
  sectionOrder: EduNavSection[];
  sectionLabels: Record<string, string>;
  children: React.ReactNode;
}

export function EduShell({
  institutionName,
  campusOptions,
  campusActiveId,
  campusAllLabel,
  showCampusPicker,
  brandName,
  brandSub,
  userName,
  userInitials,
  roleLabel,
  items,
  sectionOrder,
  sectionLabels,
  avisos: avisosConfig = null,
  children,
}: EduShellProps) {
  const pathname = usePathname();
  const avisos = useEduAvisos(avisosConfig, pathname);
  const contadores = avisos.datos?.contadores;
  const itemsConCuenta: EduNavItem[] = contadores
    ? items.map((i) => (contadores[i.key] ? { ...i, count: contadores[i.key] } : i))
    : items;
  const conCampana = avisosConfig?.campana === true;
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  // Lo que la persona eligió para cada grupo (y se recuerda).
  const [elegidos, setElegidos] = useState<Elegidos>({});
  // El grupo de la pantalla abierta se puede plegar a mano, pero solo
  // mientras se siga en ESA pantalla: al cambiar de ítem vuelve a abrirse.
  const [cerradoCon, setCerradoCon] = useState<string | null>(null);

  useAntesDePintar(() => {
    setElegidos(leerElegidos());
  }, []);

  // Escape cierra el cajón. Sin esto, en un teclado no hay forma de salir
  // del menú sin hacer clic en la cortina.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // Con el cajón abierto, el fondo NO se desplaza (si no, el dedo arrastra
  // la página de atrás y el menú parece pegado).
  useEffect(() => {
    if (!open) return;
    const previo = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previo;
    };
  }, [open]);

  /**
   * Se enciende UN item: el que COINCIDE MÁS.
   *
   * 🔴 Con la regla ingenua (`empieza por el href`), estar en
   * /instituto/padron/estructura encendía "Padrón" Y "Programas y
   * generaciones" a la vez, porque el href del primero es prefijo del
   * segundo. Dos items activos no es un detalle estético: le dice a la
   * persona que está en dos sitios. Gana el href más largo que coincide.
   *
   * Y una ruta puede pertenecer a una sección sin colgar de su href: la
   * ficha de un estudiante (/instituto/estudiantes/{id}) es padrón, pero
   * empieza por otra cosa y dejaría el menú entero apagado. Eso lo dicen
   * los `matchPrefixes` del item, que compiten con la MISMA regla: gana el
   * texto más largo que coincide, venga del href o de un prefijo.
   */
  const activeKey = (() => {
    if (!pathname) return null;
    const coincide = (ruta: string): boolean =>
      pathname === ruta || pathname.startsWith(ruta + "/");

    let mejor: { key: string; largo: number } | null = null;
    for (const item of items) {
      const candidatos = [item.href, ...(item.matchPrefixes ?? [])];
      for (const ruta of candidatos) {
        if (!coincide(ruta)) continue;
        if (!mejor || ruta.length > mejor.largo) mejor = { key: item.key, largo: ruta.length };
      }
    }
    return mejor?.key ?? null;
  })();

  async function handleLogout() {
    if (leaving) return;
    setLeaving(true);
    try {
      await fetch("/api/instituto/auth/logout", { method: "POST" });
    } catch {
      // Aunque el POST falle, sacamos a la persona de la pantalla: el
      // destino es el login del vertical, que sin sesión válida no deja
      // pasar de todos modos.
    } finally {
      // Navegación dura: garantiza un único montaje del layout del panel.
      window.location.href = "/instituto/login";
    }
  }

  // Las secciones sin items no se pintan: un encabezado "Académico" vacío
  // le dice a un alumno que le falta algo que en realidad no existe.
  const sections = sectionOrder
    .map((section) => {
      const suyos = itemsConCuenta.filter((i) => i.section === section);
      const tieneActivo = suyos.some((i) => i.key === activeKey);
      const porDefecto = !(GRUPOS_QUE_PLIEGAN.includes(section) && suyos.length >= PLEGADO_DESDE);
      // Con la pantalla abierta dentro, el grupo está abierto salvo que se
      // haya plegado a mano estando en ella. Sin ella, manda lo recordado
      // y, si no hay nada recordado, cómo llega por defecto.
      const abierto = tieneActivo
        ? cerradoCon !== `${section}:${activeKey}`
        : (elegidos[section] ?? porDefecto);
      return {
        section,
        label: sectionLabels[section] ?? section,
        items: suyos,
        tieneActivo,
        abierto,
      };
    })
    .filter((s) => s.items.length > 0);

  function alternarGrupo(section: string, abierto: boolean, tieneActivo: boolean) {
    const sigue = !abierto;
    const nuevos = { ...elegidos, [section]: sigue };
    setElegidos(nuevos);
    guardarElegidos(nuevos);
    if (tieneActivo) setCerradoCon(sigue ? null : `${section}:${activeKey}`);
  }

  return (
    <div className="edu-shell">
      {open && (
        <button
          type="button"
          className="edu-scrim"
          onClick={() => setOpen(false)}
          aria-label="Cerrar menú"
        />
      )}

      <aside
        id="edu-menu"
        className="edu-sidebar"
        data-open={open ? "true" : "false"}
        aria-label="Menú del instituto"
      >
        <div className="edu-sidebar__brand">
          <div className="edu-sidebar__logo" aria-hidden="true">
            <GraduationCap size={19} />
          </div>
          <div className="edu-sidebar__brandtext">
            <div className="edu-sidebar__brandname">{brandName}</div>
            <div className="edu-sidebar__brandsub">{brandSub}</div>
          </div>
          {conCampana && (
            <EduCampana
              slot="lateral"
              nuevos={avisos.nuevos}
              abierta={avisos.abierta}
              onClick={avisos.abrir}
            />
          )}
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="edu-iconbtn edu-only-mobile"
            aria-label="Cerrar menú"
          >
            <X size={20} />
          </button>
        </div>

        {/* El nombre de la escuela es lo primero que se lee al entrar, y una
            escuela se llama como se llama: cabe en dos renglones cortando
            por palabra (.edu-sidebar__school) y solo después se trunca — con
            el nombre completo siempre en el title. Antes era un renglón con
            ellipsis y "Institute Odontológico de Esp…" no se podía leer. */}
        <div className="edu-sidebar__school" title={institutionName}>
          {institutionName}
        </div>

        {/* 🔴 EL SELECTOR SE PINTA DOS VECES, Y NO ES UN DESCUIDO. En
            escritorio la barra superior NO EXISTE (edu-theme.css la esconde
            en ≥1024 px: el cajón se vuelve columna fija), así que un
            selector que solo viviera arriba desaparecería justo en la
            pantalla donde se administra la escuela. Y uno que solo viviera
            en el cajón estaría escondido detrás del botón de menú en el
            teléfono, que es donde se trabaja de pie. Cada copia se esconde
            en el otro tamaño con .edu-sedeslot--*, y las dos escriben la
            MISMA cookie. */}
        {showCampusPicker && (
          <div className="edu-sedeslot edu-sedeslot--side">
            <EduSedeSelector
              options={campusOptions}
              activeId={campusActiveId}
              allLabel={campusAllLabel}
              slot="lateral"
            />
          </div>
        )}

        <nav className="edu-nav" aria-label="Secciones">
          {sections.map((s) => {
            const listaId = `edu-menu-grupo-${s.section}`;
            return (
              <div key={s.section}>
                <button
                  type="button"
                  className="edu-nav__group"
                  aria-expanded={s.abierto}
                  aria-controls={listaId}
                  onClick={() => alternarGrupo(s.section, s.abierto, s.tieneActivo)}
                >
                  <span className="edu-nav__grouplabel">{s.label}</span>
                  {/* Solo se ve plegado (lo decide el CSS): dice cuántas
                      opciones hay detrás del clic. */}
                  <span className="edu-nav__groupcount" aria-hidden="true">
                    {s.items.length}
                  </span>
                  <ChevronDown size={15} className="edu-nav__chev" aria-hidden="true" />
                </button>
                <div id={listaId} className="edu-nav__list" hidden={!s.abierto}>
                  {s.items.map((item) => {
                    const active = item.key === activeKey;
                    const Icon = ICONS[item.icon] ?? Home;
                    return (
                      <Link
                        key={item.key}
                        // Con contador encendido, a lo que cuenta (ver eduNavDestino).
                        href={eduNavDestino(item)}
                        onClick={() => setOpen(false)}
                        aria-current={active ? "page" : undefined}
                        className={`edu-nav__item ${active ? "edu-nav__item--active" : ""}`}
                        title={item.label}
                      >
                        <Icon size={18} />
                        <span className="edu-nav__label">{item.label}</span>
                        {typeof item.count === "number" && item.count > 0 && (
                          <>
                            <span className="edu-nav__count" aria-hidden="true">
                              {eduAvisosCifra(item.count)}
                            </span>
                            <span className="edu-sr-only">
                              {item.count === 1 ? ", 1 pendiente" : `, ${item.count} pendientes`}
                            </span>
                          </>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        <div className="edu-sidebar__foot">
          <div className="edu-whoami">
            <div className="edu-whoami__avatar" aria-hidden="true">
              {userInitials}
            </div>
            <div className="edu-whoami__text">
              <div className="edu-whoami__name" title={userName}>
                {userName}
              </div>
              <div className="edu-whoami__role">{roleLabel}</div>
            </div>
          </div>
          {/* P2-9: hasta la ola de cierre no había forma de cambiar la
              contraseña desde el producto — quien te daba de alta se
              quedaba con la temporal para siempre. La pantalla vive FUERA
              del grupo (panel) porque el layout redirige ahí a quien trae
              la marca mustChangePassword, y dentro del grupo sería un
              bucle. */}
          <div className="edu-sidebar__acts">
            <Link
              href="/instituto/cambiar-contrasena"
              className="edu-btn edu-btn--quiet edu-btn--sm"
            >
              Cambiar contraseña
            </Link>
            <button
              type="button"
              onClick={handleLogout}
              disabled={leaving}
              className="edu-btn edu-btn--danger edu-btn--sm"
            >
              {leaving ? "Cerrando sesión…" : "Cerrar sesión"}
            </button>
          </div>
        </div>
      </aside>

      <div className="edu-body">
        <header className="edu-topbar">
          <button
            type="button"
            className="edu-iconbtn"
            onClick={() => setOpen(true)}
            aria-label="Abrir menú"
            aria-expanded={open}
            aria-controls="edu-menu"
          >
            <Menu size={22} />
          </button>
          <div className="edu-topbar__title">
            <span className="edu-topbar__sub">{brandSub}</span>
            <span className="edu-topbar__name" title={institutionName}>
              {institutionName}
            </span>
          </div>
          {showCampusPicker && (
            <div className="edu-sedeslot edu-sedeslot--top">
              <EduSedeSelector
                options={campusOptions}
                activeId={campusActiveId}
                allLabel={campusAllLabel}
                slot="barra"
              />
            </div>
          )}
          {conCampana && (
            <EduCampana
              slot="barra"
              nuevos={avisos.nuevos}
              abierta={avisos.abierta}
              onClick={avisos.abrir}
            />
          )}
        </header>

        <main id="main-content" tabIndex={-1} className="edu-main">
          {/* Las pantallas leen los contadores que el armazón ya pidió. */}
          <EduContadoresContext.Provider value={contadores ?? null}>
            {children}
          </EduContadoresContext.Provider>
        </main>
      </div>

      {conCampana && avisos.abierta && avisosConfig && (
        <EduAvisosHoja avisos={avisos} vacio={avisosConfig.vacio} onClose={avisos.cerrar} />
      )}
    </div>
  );
}
