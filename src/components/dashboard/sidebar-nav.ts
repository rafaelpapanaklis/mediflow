// Lista de opciones del menú del panel y el filtro de quién ve cada una.
//
// Vive aparte de `sidebar.tsx` para que la compartan los DOS menús —el de
// siempre y el de dos niveles (`menu-dos-niveles/`)— y así el nuevo enseñe
// exactamente lo que enseñaría el viejo a cada persona: mismo permiso, mismo
// plan, mismas banderas. El código de abajo se movió tal cual desde
// `sidebar.tsx`; ningún criterio cambió al moverlo.

import type { Role } from "@prisma/client";
import {
  Home, Calendar, Users, MessageCircle, Inbox as InboxIcon,
  Sparkles, Bot, Camera, FlaskConical, Dumbbell, Footprints,
  Activity, Gift, DoorOpen, Package, Building2,
  CreditCard, Wallet, PiggyBank, BarChart3, Monitor, UserCog, Globe, ClipboardList, Settings,
  ShoppingBag, Baby, Zap, Smile, Anchor, Truck, ShoppingCart,
  LifeBuoy, Star, ScrollText, FileText, BookOpen, type LucideIcon,
} from "lucide-react";
import { hasPermission, type PermissionKey } from "@/lib/auth/permissions";
import { TEMPLATES_WRITE_PERMISSION } from "@/lib/document-templates/permissions";
import { PEDIATRICS_MODULE_KEY } from "@/lib/pediatrics/permissions";
import { IMPLANTS_MODULE_KEY } from "@/lib/implants/permissions";
import {
  ENDODONTICS_MODULE_KEY,
  PERIODONTICS_MODULE_KEY,
  ORTHODONTICS_MODULE_KEY,
} from "@/lib/specialties/keys";
import { HIDE_SUPPLY_MODULES, SUPPLY_NAV_IDS } from "@/lib/hidden-modules";
import { RUTA_CONTRATAR_ORTODONCIA } from "@/lib/orthodontics/contratar";

// ═══════════════════════════════════════════════════════════════════
// Tipos
// ═══════════════════════════════════════════════════════════════════

export type UserRole =
  | "SUPER_ADMIN"
  | "ADMIN"
  | "DOCTOR"
  | "RECEPTIONIST"
  | "READONLY"
  | "ACCOUNTANT";

export type ClinicCategory =
  | "DENTAL" | "MEDICINE" | "NUTRITION" | "PSYCHOLOGY"
  | "DERMATOLOGY" | "AESTHETIC_MEDICINE" | "HAIR_RESTORATION"
  | "BEAUTY_CENTER" | "BROW_LASH" | "HAIR_SALON"
  | "MASSAGE" | "SPA" | "LASER_HAIR_REMOVAL"
  | "NAIL_SALON" | "PHYSIOTHERAPY" | "PODIATRY"
  | "ALTERNATIVE_MEDICINE" | "OTHER";

export type ClinicPlan = "BASIC" | "PRO" | "CLINIC";

// Shape compatible con el layout actual del repo
export interface SidebarUser {
  firstName: string;
  lastName: string;
  email: string;
  role: UserRole;
  color?: string;
  id?: string;
  avatarUrl?: string | null;
  // Override granular del set default del role. Si vacío se usan los
  // defaults; si tiene keys, esas reemplazan al default. El sidebar lo
  // pasa a hasPermission(user, item.permission) para filtrar dinámicamente.
  permissionsOverride?: string[];
}
// ═══════════════════════════════════════════════════════════════════
// Nav items
// ═══════════════════════════════════════════════════════════════════
export type Section = "workspace" | "clinico" | "catalogo" | "specialties" | "admin";

// Secciones con título colapsable (todas menos "workspace", que no lleva
// encabezado). El orden define el render en el nav.
export const COLLAPSIBLE_SECTIONS = ["clinico", "catalogo", "specialties", "admin"] as const;
export type CollapsibleSectionId = (typeof COLLAPSIBLE_SECTIONS)[number];

export interface NavItemDef {
  id: string;
  section: Section;
  label: string;
  href: string;
  icon: LucideIcon;
  categories?: ClinicCategory[];
  adminOnly?: boolean;
  countKey?: "messagesUnread" | "clinicalDrafts" | "xraysUnanalyzed" | "inboxUnread";
  matchExact?: boolean;
  // Permiso UI requerido para que el item aparezca. Si está vacío, el item
  // se muestra siempre (asumiendo que pasa `categories` y `adminOnly`).
  // Cuando está, se evalúa con hasPermission(user, permission) — el set
  // efectivo viene de role default + permissionsOverride.
  permission?: PermissionKey;
  // Module key del marketplace que controla la visibilidad del item. Si
  // está, el item solo aparece cuando la key está en `clinicModuleKeys`
  // del SidebarProps. Items sin moduleKey no se gatean por marketplace
  // (área "core" del producto). Se usa hoy para los items de
  // "Especialidades" y se puede extender a otras áreas modulares.
  moduleKey?: string;
  // Candado (ws1-t3, 28-sep-2026): el módulo de esta opción NO está contratado.
  // No lo escribe nadie en NAV_ITEMS: lo pone `conCandados` sobre una COPIA de
  // la opción, junto con el `href` de la página donde se contrata. El menú la
  // pinta con candado y, en vez de abrir el módulo, lleva a esa página.
  locked?: boolean;
  // "Próximamente": si es true el item se muestra pero NO navega (sin Link).
  // renderItem lo pinta como <div> deshabilitado con badge "Próximamente".
  comingSoon?: boolean;
  // Exclusivo del menú reducido de clínica suspendida (isExpired). shouldShowItem
  // lo oculta SIEMPRE en el flujo normal; el sidebar lo renderiza sólo cuando
  // isExpired vía SUSPENDED_NAV_IDS. Se usa para "Facturación".
  suspendedOnly?: boolean;
  // Color propio del ICONO (solo el icono; la etiqueta sigue el tratamiento
  // normal). Debe ser un token del sistema, nunca un hex crudo. Al ir en el
  // <svg> gana sobre el `color` heredado del item, así que se mantiene igual
  // en reposo, hover y activo. Hoy solo lo usa "Soporte Técnico" para
  // destacarlo del gris del resto.
  iconColor?: string;
  // Solo en el menú de dos niveles (rediseño): el menú de siempre no la pinta, así una clínica sin
  // el rediseño ve su barra exactamente como hoy. Hoy solo «Planes de tratamiento» (ws1-t5, P10).
  soloMenuNuevo?: boolean;
}

export const NAV_ITEMS: NavItemDef[] = [
  { id: "home",         section: "workspace", label: "Hoy",         href: "/dashboard",               icon: Home,          matchExact: true, permission: "today.view" },
  { id: "appointments", section: "workspace", label: "Agenda",      href: "/dashboard/agenda",        icon: Calendar,      permission: "agenda.view" },
  { id: "patients",     section: "workspace", label: "Pacientes",   href: "/dashboard/patients",      icon: Users,         permission: "patients.view" },
  { id: "inbox",        section: "workspace", label: "Mensajes",    href: "/dashboard/inbox",         icon: InboxIcon,     countKey: "inboxUnread",   permission: "inbox.view", moduleKey: "inbox" },
  { id: "messages",     section: "workspace", label: "Whatsapp / Bot",    href: "/dashboard/whatsapp",      icon: MessageCircle, countKey: "messagesUnread", permission: "whatsapp.view", moduleKey: "whatsapp" },
  // Ortodoncia, en el MENÚ PRINCIPAL (decisión de Rafael del 27-sep-2026, H17
  // de la QA en vivo): antes vivía en la sección "specialties", que en el menú
  // de dos niveles cae al fondo de Administración. Tiene módulo real
  // (/dashboard/orthodontics, con submenú propio). moduleKey sigue siendo
  // ORTHODONTICS_MODULE_KEY, pero OJO: quien arma `clinicModuleKeys`
  // (dashboard/layout.tsx) tiene que meter esa key SOLO cuando
  // hasActiveOrthodonticsModule(clinicId) es true — NUNCA el atajo de trial de
  // getActiveClinicModuleKeys/canAccessModule, que abre todas las
  // especialidades durante el periodo de prueba de la clínica.
  // Sin el módulo, la opción NO se esconde: sale con candado y lleva a la
  // página de contratar (ver `conCandados`, más abajo).
  { id: "orthodontics", section: "workspace", label: "Ortodoncia", href: "/dashboard/orthodontics",
    icon: Smile,
    categories: ["DENTAL"],
    permission: "specialties.orthodontics",
    moduleKey: ORTHODONTICS_MODULE_KEY },
  { id: "marketplace",  section: "workspace", label: "Marketplace", href: "/dashboard/marketplace",   icon: ShoppingBag,   permission: "marketplace.view", moduleKey: "marketplace", comingSoon: true },

  { id: "ai",           section: "clinico", label: "IA asistente", href: "/dashboard/ai-assistant", icon: Sparkles, moduleKey: "ai-assistant" },
  // Sabina vive JUNTO al Asistente IA, no lo sustituye (CONTRATO.md de
  // 20260910-1338-construir-sabina-la-capa-de-herramientas). Sin moduleKey:
  // es área core, igual que "ai" — no se gatea por marketplace.
  { id: "sabina",       section: "clinico", label: "Sabina",       href: "/dashboard/sabina",       icon: Bot },
  // Inventario vive en CLÍNICO, justo debajo de "IA asistente": al ocultar
  // Proveedores/Laboratorios (ver HIDE_SUPPLY_MODULES) era el único superviviente
  // de "Catálogo" y no ameritaba sección propia. Los filtros por `categories`,
  // `adminOnly` y `permission` siguen aplicando igual que en su sección anterior.
  { id: "inventory",    section: "clinico", label: "Inventario",   href: "/dashboard/inventory",
    icon: Package, adminOnly: true,
    categories: ["DENTAL", "MEDICINE", "PODIATRY", "DERMATOLOGY", "AESTHETIC_MEDICINE"],
    permission: "inventory.view" },
  { id: "before-after", section: "clinico", label: "Antes y Después", href: "/dashboard/before-after",
    icon: Camera,
    // DENTAL (decisión de Rafael, 28-sep-2026, ws1-t4 ronda 6): la página
    // se queda para dental; antes solo se llegaba escribiendo la dirección.
    // En el menú de dos niveles cae sola en Administración → Clínica.
    categories: ["DENTAL", "DERMATOLOGY", "AESTHETIC_MEDICINE", "BEAUTY_CENTER", "HAIR_RESTORATION", "LASER_HAIR_REMOVAL"],
    // La misma key que exige la página: quien no puede abrirla no la ve.
    permission: "xrays.view" },
  { id: "formulas",     section: "clinico", label: "Fórmulas",      href: "/dashboard/formulas",
    icon: FlaskConical,
    categories: ["BROW_LASH", "HAIR_SALON", "ALTERNATIVE_MEDICINE"] },
  { id: "exercises",    section: "clinico", label: "Ejercicios",    href: "/dashboard/exercises",
    icon: Dumbbell,
    categories: ["PHYSIOTHERAPY", "PODIATRY"] },
  { id: "orthotics",    section: "clinico", label: "Ortesis",       href: "/dashboard/orthotics",
    icon: Footprints,
    categories: ["PODIATRY"] },

  // Especialidades — sub-items por módulo del marketplace. Cada item
  // exige su `moduleKey` activo (o trial vigente) en `clinicModuleKeys`,
  // determinado server-side en el layout vía getActiveClinicModuleKeys().
  // Si ningún item pasa el filtro la sección entera se oculta.
  // Categorías: solo DENTAL/MEDICINE pueden tener pacientes pediátricos.
  { id: "pediatrics",   section: "specialties", label: "Odontopediatría", href: "/dashboard/specialties/pediatrics",
    icon: Baby,
    categories: ["DENTAL", "MEDICINE"],
    permission: "specialties.pediatrics",
    moduleKey: PEDIATRICS_MODULE_KEY, comingSoon: true },
  { id: "endodontics",  section: "specialties", label: "Endodoncia", href: "/dashboard/specialties/endodontics",
    icon: Zap,
    categories: ["DENTAL"],
    permission: "specialties.endodontics",
    moduleKey: ENDODONTICS_MODULE_KEY, comingSoon: true },
  { id: "periodontics", section: "specialties", label: "Periodoncia", href: "/dashboard/specialties/periodontics",
    icon: Activity,
    categories: ["DENTAL"],
    permission: "specialties.periodontics",
    moduleKey: PERIODONTICS_MODULE_KEY, comingSoon: true },
  // Ortodoncia ya no está aquí: subió al MENÚ PRINCIPAL (sección "workspace",
  // más arriba) el 28-sep-2026.
  { id: "implants",     section: "specialties", label: "Implantología", href: "/dashboard/specialties/implants",
    icon: Anchor,
    categories: ["DENTAL"],
    permission: "specialties.implants",
    moduleKey: IMPLANTS_MODULE_KEY, comingSoon: true },

  { id: "packages",     section: "catalogo", label: "Paquetes",     href: "/dashboard/packages",
    icon: Gift, adminOnly: true,
    categories: ["AESTHETIC_MEDICINE", "BEAUTY_CENTER", "DERMATOLOGY", "HAIR_RESTORATION",
                 "LASER_HAIR_REMOVAL", "SPA", "MASSAGE", "BROW_LASH", "HAIR_SALON"] },
  // Proveedores / Mis compras / Laboratorios / Mis órdenes de laboratorio:
  // OCULTOS mientras HIDE_SUPPLY_MODULES sea true (src/lib/hidden-modules.ts).
  // Se dejan aquí, no se borran — volverlos a mostrar es apagar esa bandera.
  { id: "suppliers",    section: "catalogo", label: "Proveedores", href: "/dashboard/suppliers",
    icon: Truck, permission: "suppliers.view" },
  { id: "compras",      section: "catalogo", label: "Mis compras", href: "/dashboard/compras",
    icon: ShoppingCart, permission: "suppliers.view" },
  { id: "laboratorios",   section: "catalogo", label: "Laboratorios", href: "/dashboard/laboratorios",
    icon: FlaskConical, permission: "suppliers.view" },
  { id: "ordenes-laboratorio", section: "catalogo", label: "Mis órdenes de laboratorio", href: "/dashboard/ordenes-laboratorio",
    icon: ClipboardList, permission: "suppliers.view" },

  { id: "billing",        section: "admin", label: "Caja",              href: "/dashboard/caja",          icon: Wallet,         permission: "billing.view" },
  { id: "finanzas",       section: "admin", label: "Finanzas",          href: "/dashboard/finanzas",      icon: PiggyBank, adminOnly: true, permission: "analytics.view" },
  { id: "analytics",      section: "admin", label: "Analytics",         href: "/dashboard/analytics",     icon: BarChart3, adminOnly: true, permission: "analytics.view", moduleKey: "analytics" },
  // Saldo IA: el monedero prepago que gastan Sabina y el bot de WhatsApp
  // (/dashboard/whatsapp/bot/saldo). Es dinero, así que vive con Finanzas y
  // Analítica: `adminOnly` como ellas, y `permission` la MISMA que exige la
  // pantalla (`requirePermissionOrRedirect(user, "whatsapp.view")`), para que
  // nadie vea una opción que le rebote. Sin `moduleKey`: Sabina es área core
  // y consume este saldo aunque la clínica no tenga el módulo de WhatsApp.
  { id: "saldo-ia",       section: "admin", label: "Saldo IA",          href: "/dashboard/whatsapp/bot/saldo", icon: Wallet, adminOnly: true, permission: "whatsapp.view" },
  { id: "tv-modes",       section: "admin", label: "Pantallas TV",      href: "/dashboard/tv-modes",      icon: Monitor, adminOnly: true, permission: "tvModes.view", moduleKey: "tv-modes" },
  { id: "reports",        section: "admin", label: "Reportes",          href: "/dashboard/reports",       icon: BarChart3,     permission: "reports.view", moduleKey: "reports" },
  // Recursos (sillones / consultorios): vive en ADMINISTRACIÓN, justo arriba de
  // Equipo — es configuración de la clínica, no catálogo comercial. El filtro
  // por `categories` y `adminOnly` siguen aplicando igual que en su sección
  // anterior; sólo cambió dónde se pinta.
  { id: "resources",      section: "admin", label: "Recursos",          href: "/dashboard/resources",
    icon: DoorOpen, adminOnly: true,
    categories: ["SPA", "MASSAGE", "BEAUTY_CENTER", "DENTAL", "MEDICINE",
                 "AESTHETIC_MEDICINE", "PHYSIOTHERAPY"],
    permission: "resources.view" },
  { id: "team",           section: "admin", label: "Equipo",            href: "/dashboard/team",          icon: UserCog,        permission: "team.view" },
  { id: "landing",        section: "admin", label: "Página web",        href: "/dashboard/landing",       icon: Globe,          permission: "landing.view", moduleKey: "landing" },
  { id: "procedures",     section: "admin", label: "Procedimientos",    href: "/dashboard/procedures",    icon: ClipboardList,  permission: "procedures.view" },
  // Planes de tratamiento de TODA la clínica (ws1-t5, P10): activos, atrasados, en riesgo y
  // «Registrar sesión». Hasta aquí no tenía enlace en ningún menú (solo por URL). Mismo permiso
  // que la página y que GET /api/treatments. Solo en el menú nuevo (`soloMenuNuevo`).
  { id: "treatments",     section: "admin", label: "Planes de tratamiento", href: "/dashboard/treatments", icon: ClipboardList, permission: "treatments.view", soloMenuNuevo: true },
  // Plantillas de nota de evolución y de consentimiento (WS1-T1). El permiso es
  // el de quien las escribe — doctor o (super)admin —, el mismo que exige la API:
  // ver src/lib/document-templates/permissions.ts.
  { id: "plantillas",     section: "admin", label: "Plantillas",        href: "/dashboard/plantillas",    icon: FileText,       permission: TEMPLATES_WRITE_PERMISSION },
  { id: "clinic-layout",  section: "admin", label: "Mi Clínica Visual", href: "/dashboard/clinic-layout", icon: Building2, adminOnly: true, permission: "clinicLayout.view" },
  // Soporte Técnico: sin `permission` a propósito — cualquier usuario de la
  // clínica puede levantar tickets hacia DaleControl. Va JUSTO ARRIBA de
  // Configuración (y con `iconColor`) porque ahí vive el acceso directo al
  // Manager de cuenta por WhatsApp: tiene que encontrarse de un vistazo.
  // Centro de Ayuda (ws1-t1): para TODOS los roles, sin `permission` ni
  // adminOnly, igual que Soporte. Va justo encima de Soporte: primero se lee
  // la guía y, si no se resolvió, se abre un ticket.
  { id: "ayuda",          section: "admin", label: "Centro de Ayuda",   href: "/dashboard/ayuda",         icon: BookOpen },
  { id: "soporte",        section: "admin", label: "Soporte Técnico",   href: "/dashboard/soporte",       icon: LifeBuoy, iconColor: "var(--success-strong)" },
  { id: "settings",       section: "admin", label: "Configuración",     href: "/dashboard/settings",      icon: Settings,       permission: "settings.view" },
  // Bitácora/Actividad: auditoría de la clínica. Solo ADMIN/dueño (adminOnly).
  { id: "auditoria",      section: "admin", label: "Bitácora",          href: "/dashboard/auditoria",     icon: ScrollText, adminOnly: true },
  // Facturación: EXCLUSIVA del menú reducido de clínica suspendida (suspendedOnly
  // → shouldShowItem la oculta en el flujo normal). Lleva a la pantalla de pago /
  // activación. Sin `permission`: cualquier rol la ve, igual que Soporte.
  { id: "facturacion",    section: "admin", label: "Facturación",       href: "/dashboard/suspended",     icon: CreditCard, suspendedOnly: true },
  { id: "resenas",        section: "admin", label: "Reseñas",           href: "/dashboard/resenas",       icon: Star, adminOnly: true },
];

// IDs (en orden de render) de los únicos items visibles cuando la clínica está
// suspendida: Facturación primero (acción principal), Soporte después. El
// sidebar los saca de NAV_ITEMS por id cuando isExpired; el resto del menú se
// oculta porque el layout ya rebota toda otra navegación a /dashboard/suspended.
export const SUSPENDED_NAV_IDS = ["facturacion", "soporte"] as const;
export function isActivePath(pathname: string | null, href: string, matchExact?: boolean): boolean {
  if (!pathname) return false;
  if (matchExact) return pathname === href;
  return pathname === href || pathname.startsWith(href + "/");
}

// TEMPORAL: ocultar la sección "Especialidades" (Odontopediatría, Endodoncia,
// Periodoncia, Ortodoncia, Implantología) mientras se terminan de desarrollar.
// Hoy son stubs "Próximamente" sin funcionalidad. Poner en false para re-mostrarlas.
export const HIDE_SPECIALTIES = true;

/**
 * A dónde lleva una opción con candado: la página donde se contrata su módulo.
 * Un módulo que no esté aquí no puede salir con candado (no habría a dónde ir).
 */
export const RUTA_CONTRATAR_POR_MODULO: Readonly<Record<string, string>> = {
  [ORTHODONTICS_MODULE_KEY]: RUTA_CONTRATAR_ORTODONCIA,
};

/** ¿Esta opción sale con candado? Su módulo está en la lista y tiene página de contratar. */
export function llevaCandado(item: NavItemDef, lockedModuleKeys: readonly string[]): boolean {
  return Boolean(
    item.moduleKey &&
      lockedModuleKeys.includes(item.moduleKey) &&
      RUTA_CONTRATAR_POR_MODULO[item.moduleKey],
  );
}

/**
 * Marca con candado las opciones cuyo módulo no está contratado: devuelve una
 * COPIA con `locked` y con el `href` de la página de contratar. Las demás
 * pasan tal cual (el mismo objeto). Se aplica DESPUÉS de `shouldShowItem`.
 */
export function conCandados(items: NavItemDef[], lockedModuleKeys: readonly string[]): NavItemDef[] {
  if (lockedModuleKeys.length === 0) return items;
  return items.map((item) =>
    llevaCandado(item, lockedModuleKeys)
      ? { ...item, locked: true, href: RUTA_CONTRATAR_POR_MODULO[item.moduleKey as string] }
      : item,
  );
}

export function shouldShowItem(
  item: NavItemDef,
  user: SidebarUser,
  category: ClinicCategory,
  clinicModuleKeys: string[],
  // Módulos sin contratar que se enseñan CON CANDADO (ws1-t3). Por defecto
  // ninguno: quien no pase esta lista ve exactamente lo de siempre.
  lockedModuleKeys: readonly string[] = [],
): boolean {
  // Items exclusivos del menú de suspensión (Facturación) NUNCA salen en el
  // flujo normal; el sidebar los renderiza aparte cuando isExpired.
  if (item.suspendedOnly) return false;
  // Oculta toda la sección de especialidades AÚN EN DESARROLLO. Ver
  // HIDE_SPECIALTIES. Ortodoncia no entra: ya tiene módulo real y vive en el
  // menú principal, así que su propio moduleKey/permission deciden si se ve.
  // (La excepción por id se queda por si alguien la devolviera a esta sección.)
  if (HIDE_SPECIALTIES && item.section === "specialties" && item.id !== "orthodontics") return false;
  // Oculta Proveedores / Mis compras / Laboratorios / Mis órdenes de laboratorio
  // mientras el área no sea pública. Ver HIDE_SUPPLY_MODULES.
  if (HIDE_SUPPLY_MODULES && SUPPLY_NAV_IDS.includes(item.id)) return false;
  if (item.adminOnly && user.role !== "SUPER_ADMIN" && user.role !== "ADMIN") return false;
  if (item.categories && item.categories.length > 0) {
    if (!item.categories.includes(category)) return false;
  }
  // Marketplace gating: si el item declara `moduleKey`, exigimos que la
  // clínica tenga ese módulo activo (o esté en trial). Aplica también al
  // SUPER_ADMIN — el toggle del marketplace es la fuente de verdad y un
  // admin tampoco debe ver una especialidad que no contrató.
  // Excepción (ws1-t3): un módulo sin contratar que lleva candado SÍ se
  // enseña. Lo demás —categoría, adminOnly y permiso— se le exige igual.
  if (
    item.moduleKey &&
    !clinicModuleKeys.includes(item.moduleKey) &&
    !llevaCandado(item, lockedModuleKeys)
  ) return false;
  // Permission gating: SUPER_ADMIN ve todo (mantiene el comportamiento previo).
  // Para los demás, si el item declara `permission`, exigimos que el set
  // efectivo (default del role + override) lo incluya. Items sin `permission`
  // se siguen mostrando — útil para áreas que aún no migraron al sistema.
  if (item.permission && user.role !== "SUPER_ADMIN") {
    // Convertimos a la shape que hasPermission espera para la capa 2.
    // El cast a Role coincide porque UserRole y Prisma.Role tienen los
    // mismos valores excepto ACCOUNTANT (UI-only, no en DB) que cae
    // como readonly por seguridad.
    const userForPerm = {
      role: (user.role === "ACCOUNTANT" ? "READONLY" : user.role) as Role,
      permissionsOverride: user.permissionsOverride ?? [],
    };
    if (!hasPermission(userForPerm, item.permission)) return false;
  }
  return true;
}
