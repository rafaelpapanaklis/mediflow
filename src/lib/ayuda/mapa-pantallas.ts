// Botón «?» de la barra superior del panel: QUÉ ARTÍCULO abre cada pantalla.
//
// ── PARA COMPLETAR EL MAPA ──────────────────────────────────────────────────
// Una línea por pantalla: [ruta del panel, slug del artículo]. Gana el
// prefijo MÁS LARGO que coincida (así /dashboard/patients/<id> va a la ficha
// y /dashboard/patients a la lista). Para Configuración, la pestaña se pone
// como `?tab=<pestaña>`. Los slugs salen de INDICE-ws1-t8.md (capítulos 1–5)
// e INDICE-ws1-t12.md (6–10) en la carpeta del trabajo del 24-nov-2026.
// Un slug que todavía no esté publicado en la base NO da 404: la ruta
// /dashboard/ayuda/ir lo comprueba y manda a la portada del Centro de Ayuda.
// ────────────────────────────────────────────────────────────────────────────
//
// Puro: sin Next ni React (lo prueban los tests en node).

export const MAPA_PANTALLAS: readonly (readonly [ruta: string, slug: string])[] = [
  // Menú principal
  ["/dashboard", "pantalla-hoy"],
  ["/dashboard/agenda", "vistas-y-filtros-de-la-agenda"],
  ["/dashboard/appointments", "vistas-y-filtros-de-la-agenda"],
  ["/dashboard/patients", "lista-y-busqueda-de-pacientes"],
  ["/dashboard/patients/*", "ficha-del-paciente"],
  ["/dashboard/inbox", "inbox-de-whatsapp"],
  ["/dashboard/caja", "cobrar-en-caja"],
  ["/dashboard/billing", "facturas-y-notas-de-cobro"],
  ["/dashboard/orthodontics", "tablero-de-ortodoncia"],
  ["/dashboard/contratar/ortodoncia", "contratar-ortodoncia"],
  ["/dashboard/sabina", "que-es-sabina"],
  // Administración › Dinero
  ["/dashboard/finanzas", "finanzas-y-gastos"],
  ["/dashboard/analytics", "reportes-y-analitica"],
  ["/dashboard/whatsapp/bot/saldo", "saldo-ia"],
  ["/dashboard/reports", "reportes-de-citas-y-pacientes"],
  // Administración › Clínica
  ["/dashboard/team", "invitar-a-tu-equipo"],
  ["/dashboard/resources", "recursos-sillones-y-consultorios"],
  ["/dashboard/procedures", "catalogo-de-procedimientos"],
  ["/dashboard/treatments", "pantalla-planes-de-tratamiento"],
  ["/dashboard/plantillas", "plantillas-de-nota-y-consentimiento"],
  ["/dashboard/before-after", "fotos-clinicas-y-antes-y-despues"],
  // Administración › Pacientes
  ["/dashboard/resenas", "resenas-despues-de-la-cita"],
  ["/dashboard/tv-modes", "pantallas-de-tv-sala-de-espera"],
  ["/dashboard/whatsapp", "whatsapp-para-tu-clinica"],
  ["/dashboard/whatsapp/bot", "bot-de-whatsapp"],
  // Administración › Sistema
  ["/dashboard/settings", "configurar-tu-clinica"],
  ["/dashboard/settings?tab=clinica", "nombre-y-datos-de-tu-clinica"],
  ["/dashboard/settings?tab=subscription", "tu-suscripcion"],
  ["/dashboard/settings?tab=servicios", "servicios-y-precios"],
  ["/dashboard/settings?tab=perfil", "tu-cuenta-y-tu-perfil"],
  ["/dashboard/settings?tab=facturacion", "configurar-facturacion-cfdi"],
  ["/dashboard/settings?tab=ia", "cupo-de-ia-del-plan"],
  ["/dashboard/settings?tab=integraciones", "google-calendar"],
  ["/dashboard/settings?tab=recordatorios", "recordatorios-automaticos-de-citas"],
  ["/dashboard/settings?tab=horarios", "horarios-de-atencion"],
  ["/dashboard/settings?tab=seguridad", "seguridad-de-tu-cuenta"],
  ["/dashboard/settings/sucursales", "sucursales"],
  ["/dashboard/settings/arco-requests", "derechos-arco"],
  ["/dashboard/auditoria", "bitacora"],
  ["/dashboard/soporte", "soporte-tecnico"],
  ["/dashboard/suspended", "pago-rechazado-y-cuenta-suspendida"],
  ["/dashboard/ai-assistant", "asistente-ia"],

  // ── Mapa 25-nov-2026 (pedido de Rafael) ──────────────────────────────────
  ["/dashboard/walk-in", "fila-de-espera-sin-cita"],
  ["/dashboard/xrays", "radiografias-y-analisis-con-ia"],
  ["/dashboard/mi-perfil", "tu-cuenta-y-tu-perfil"],
  ["/dashboard/cambiar-contrasena", "tu-cuenta-y-tu-perfil"],
  ["/dashboard/2fa", "verificacion-en-dos-pasos"],
  // «Sillones y consultorios» es /dashboard/resources (arriba). Esta es la
  // pantalla vieja de reservas de esos mismos recursos: mismo artículo.
  ["/dashboard/resource-bookings", "recursos-sillones-y-consultorios"],
  // Sin artículo publicado todavía (t8/t12 los escriben): /ir manda a la portada.
  ["/dashboard/inventory", "inventario-dental"],
  ["/dashboard/compras", "compras-y-proveedores"],
  ["/dashboard/suppliers", "compras-y-proveedores"],
  ["/dashboard/proveedor-chat", "compras-y-proveedores"],
  ["/dashboard/landing", "pagina-web-de-tu-clinica"],
  // El artículo 10.8 de t12 se llama `clave-de-la-sede` (no `clave-de-sede`).
  ["/dashboard/sede-con-clave", "clave-de-la-sede"],
  // Más pantallas dentales que ya tenían artículo y no tenían liga:
  ["/dashboard/orthodontics/tablero", "tablero-de-ortodoncia"],
  ["/dashboard/orthodontics/pacientes", "abrir-un-caso-de-ortodoncia"],
  ["/dashboard/orthodontics/controles", "controles-de-ortodoncia"],
  ["/dashboard/orthodontics/cobranza", "cobranza-de-ortodoncia"],
  ["/dashboard/orthodontics/alertas", "alertas-de-ortodoncia"],
  ["/dashboard/orthodontics/configuracion", "tecnicas-y-precios-de-ortodoncia"],
  ["/dashboard/whatsapp/plantillas", "plantillas-de-whatsapp"],
  ["/dashboard/whatsapp/bot/aprende", "el-bot-aprende"],
  ["/dashboard/settings/anticipos", "anticipos-de-cita"],
  ["/dashboard/sedes", "sucursales"],
  ["/dashboard/analytics/reports", "reportes-de-citas-y-pacientes"],
  ["/dashboard/analytics/no-shows", "inasistencias-no-shows"],
  ["/dashboard/analytics/waiting-room", "analitica-sala-de-espera"],
  ["/dashboard/analytics/occupancy", "ocupacion-de-la-agenda"],
  ["/dashboard/analytics/journey", "recorrido-del-paciente"],
  ["/dashboard/analytics/doctors", "analitica-de-doctores"],
  ["/dashboard/analytics/procedures", "analitica-de-procedimientos"],
  ["/dashboard/analytics/costs", "costos-y-margen"],
  ["/dashboard/analytics/crm", "analitica-crm"],
];

/**
 * «Ver cómo» de cada paso de «Primeros pasos» (pantalla Hoy): id del paso
 * (src/components/dashboard/onboarding-steps.ts) → artículo del capítulo 1
 * (INDICE-ws1-t8.md: 1.3 equipo … 1.8 WhatsApp).
 */
export const ARTICULO_DE_PASO_INICIO: Readonly<Record<string, string>> = {
  doctor: "invitar-a-tu-equipo",
  schedule: "horarios-de-atencion",
  patient: "registrar-un-paciente",
  appointment: "agendar-una-cita",
  invoice: "crear-una-factura",
  whatsapp: "conectar-whatsapp-en-3-pasos",
};

/**
 * El slug del artículo de una pantalla, o null (→ portada del Centro de Ayuda).
 * `rutaConQuery` es `location.pathname + location.search`.
 *  · `/dashboard/x/*` = cualquier subruta de /dashboard/x (no la propia).
 *  · `?tab=` solo cuenta si la pantalla tiene esa entrada; si no, vale la ruta.
 */
export function articuloDePantalla(rutaConQuery: string): string | null {
  // Solo rutas internas relativas («/dashboard/…»): nada de «https://…» ni «//…».
  if (!rutaConQuery || !rutaConQuery.startsWith("/") || rutaConQuery.startsWith("//")) return null;
  let url: URL;
  try {
    url = new URL(rutaConQuery || "/", "https://x.invalid");
  } catch {
    return null;
  }
  const ruta = url.pathname.replace(/\/+$/, "") || "/";
  if (!ruta.startsWith("/dashboard")) return null;
  const tab = url.searchParams.get("tab");
  if (tab) {
    const conTab = MAPA_PANTALLAS.find(([r]) => r === `${ruta}?tab=${tab}`);
    if (conTab) return conTab[1];
  }
  let mejor: { largo: number; slug: string } | null = null;
  for (const [r, slug] of MAPA_PANTALLAS) {
    if (r.includes("?")) continue;
    const comodin = r.endsWith("/*");
    const base = comodin ? r.slice(0, -2) : r;
    const coincide = comodin
      ? ruta.startsWith(`${base}/`)
      : ruta === base || (base !== "/dashboard" && ruta.startsWith(`${base}/`));
    // Un comodín pesa más que su ruta pelada (/patients/* > /patients).
    const largo = base.length + (comodin ? 1 : 0);
    if (coincide && (!mejor || largo > mejor.largo)) mejor = { largo, slug };
  }
  return mejor?.slug ?? null;
}

/** La liga del botón «?»: siempre a /dashboard/ayuda/ir, que decide (artículo o portada). */
export function ligaAyudaDePantalla(rutaConQuery: string): string {
  return `/dashboard/ayuda/ir?ruta=${encodeURIComponent(rutaConQuery || "/dashboard")}`;
}

/** Liga a un artículo concreto sin riesgo de 404 (si no está publicado → portada). */
export function ligaAyudaSegura(slug: string): string {
  return `/dashboard/ayuda/ir?a=${encodeURIComponent(slug)}`;
}
