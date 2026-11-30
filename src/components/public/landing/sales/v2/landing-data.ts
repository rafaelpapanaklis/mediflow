/**
 * DaleControl — Landing page (v4): copy y datos estáticos.
 *
 * ⚠️ AQUÍ NO VIVE NINGÚN PRECIO. Los importes, cupos y límites de plan salen de
 * `plan_configs` (editable en /admin sin redeploy) vía `getResolvedPlans()` y se
 * arman en `buildPlanCards()` (plan-cards.ts). Si vuelves a escribir "$419" o
 * "500 pacientes" a mano en un .tsx de la landing, está mal.
 *
 * Fuente de verdad del diseño: disenos-landing/Landing-DaleControl.dc.html.
 */

import { PRODUCTO_MODULES, PRODUCTO_SLUGS } from '@/lib/producto/data';
import type { OrigenBoton } from '@/lib/analytics/embudo';
import type { ProductoSlug } from '@/lib/producto/types';

export const NAV = {
  links: [
    { label: 'Funciones', href: '#funciones' },
    { label: 'El panel', href: '#panel' },
    { label: 'Precios', href: '#precios' },
    { label: 'Comparativa', href: '#comparativa' },
    { label: 'FAQ', href: '#faq' },
    // Ruta real, no ancla: los consumidores normalizan con navHref().
    { label: 'Blog', href: '/blog' },
  ],
  login: 'Iniciar sesión',
  signup: 'Crear cuenta',
};

/**
 * Menú de la BARRA en la portada (ajuste 7, Rafael), en este orden exacto.
 * «Inicio» sube arriba del todo; Precios y FAQ son secciones de la portada;
 * Blog es la única ruta (vuelve al menú a petición de Rafael; el pie de la
 * portada sigue sin él). Fuera: Funciones, El panel y Comparativa.
 */
export const NAV_PORTADA: { label: string; href: string }[] = [
  { label: 'Inicio', href: '#inicio' },
  { label: 'Precios', href: '#precios' },
  { label: 'Blog', href: '/blog' },
  { label: 'FAQ', href: '#faq' },
];

/**
 * NAV.links mezcla anclas de la landing ("#precios") con rutas ("/blog").
 * Las anclas se sirven desde cualquier ruta como "/#precios"; las rutas van tal
 * cual — prefijarlas daría "//blog", que el navegador lee como URL
 * protocol-relative y manda a otro host.
 */
export function navHref(href: string): string {
  if (href.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(href)) return href;
  return `/${href}`;
}

export const HERO = {
  badge: 'Datos cifrados y respaldos diarios',
  titleLead: 'El control total de tu clínica dental,',
  titleAccent: 'en un solo lugar',
  // La IA analiza radiografías 2D; el CBCT 3D es visor. No volver a juntarlos.
  subtitle:
    'Agenda, cobros, WhatsApp, CBCT 3D y análisis de radiografías con IA — todo desde tu navegador, en español y en pesos.',
  ctaPrimary: 'Empieza hoy',
  ctaSecondary: 'Ver precios',
  /** El 1.º lleva el precio del primer mes y se inyecta en el componente. */
  bullets: ['Sin permanencia', 'Sin instalar nada'],
  /**
   * Pie del prisma. Cabe SIEMPRE en una línea (antes eran 2-3), así que el <p>
   * de hero.tsx ya no reserva alto para varias — ver el comentario de ahí.
   */
  caption: 'El mejor y más avanzado ',
  captionAccent: 'panel en 2026',
};

/** Banda de prueba social: contadores que suben al entrar en pantalla. */
export const STATS: { to: number; format: 'plus-suffix' | 'plus-thousands' | 'plus-millions'; label: string }[] = [
  { to: 350, format: 'plus-suffix', label: 'clínicas nuevas en solo este mes' },
  { to: 500_000, format: 'plus-thousands', label: 'pacientes gestionados' },
  { to: 10, format: 'plus-millions', label: 'tokens de IA utilizados' },
];

export const FUNCIONES_HEADER = {
  eyebrow: 'Funciones',
  title: 'El software de clínicas más completo del mundo',
  subtitle: 'No te lo contamos: míralo. Así se ve el panel real de DaleControl por dentro.',
};

export type FuncionMockup =
  | 'agenda'
  | 'pacientes'
  | 'presupuesto'
  | 'cbct'
  | 'importar'
  | 'inbox';

export interface Funcion {
  id: string;
  /** Tarjeta con fondo oscuro (#0b1220) en vez del degradado claro. */
  dark: boolean;
  title: string;
  desc: string;
  /** Página de producto por módulo (las 8 rutas reales). */
  href: string;
  note?: string;
  mockup: FuncionMockup;
}

export const FUNCIONES: Funcion[] = [
  {
    id: 'agenda',
    dark: false,
    title: 'Agenda inteligente',
    desc: 'Llena tu agenda y olvídate de las citas perdidas: recordatorios por WhatsApp que tus pacientes sí leen.',
    href: '/software-agenda-dental',
    mockup: 'agenda',
  },
  {
    id: 'pacientes',
    dark: true,
    title: 'Pacientes y expedientes',
    desc: 'Todos tus pacientes, con su saldo a la vista y filtros listos para cobrar lo olvidado.',
    href: '/expediente-clinico-dental',
    mockup: 'pacientes',
  },
  {
    id: 'finanzas',
    dark: false,
    title: 'Finanzas completas',
    desc: 'Del presupuesto a la factura en un clic, con la firma del paciente y su estado de cuenta al día.',
    href: '/caja-y-cobros-clinica-dental',
    mockup: 'presupuesto',
  },
  {
    id: 'cbct',
    dark: true,
    title: 'Radiografías CBCT y modelos 3D',
    desc: 'Sube el DICOM de tu tomógrafo o el STL de tu escáner y míralos desde cualquier dispositivo.',
    href: '/radiografias-3d-cbct-dental',
    note: 'La IA asiste; la lectura y el diagnóstico los decide el doctor.',
    mockup: 'cbct',
  },
  {
    id: 'importar',
    dark: false,
    title: 'Importa tu clínica en 1 clic',
    desc: 'Desde Excel o tu panel anterior, con migración asistida gratis por nuestro equipo.',
    href: '/expediente-clinico-dental',
    mockup: 'importar',
  },
  {
    id: 'whatsapp-ia',
    dark: true,
    title: 'WhatsApp + Asistente IA',
    desc: 'Un bot que agenda citas 24/7 y una IA que redacta notas mientras tú atiendes.',
    href: '/software-agenda-dental',
    note: 'Las sugerencias de la IA no reemplazan el criterio clínico.',
    mockup: 'inbox',
  },
];

export const PRICING_COPY = {
  eyebrow: 'Precios',
  title: 'Un precio transparente y sin contratos',
  toggleMonthly: 'Mensual',
  toggleYearly: 'Anual',
  noContract: 'Sin permanencia · cancela cuando quieras',
  cta: '¡Contratar ahora!',
};

/**
 * Franja de seguridad bajo los precios (franja-seguridad.tsx; 4-oct-2026,
 * ws1-t10). Sustituye a la fila de píldoras con palomita.
 *
 * Redacción aprobada por Rafael: NO cambiarla por algo que no podamos probar.
 * Cada sello se lee de corrido («antes» + «clave») y dice exactamente eso.
 * SOC 2 e ISO 27001 son de la INFRAESTRUCTURA donde corre DaleControl, nunca
 * certificados de DaleControl: la palabra «Infraestructura» no se quita.
 * Todo en español; solo quedan tal cual los nombres propios (AES-256, SOC 2,
 * ISO 27001, LFPDPPP).
 *
 * `descripcion` es lo que aparece al pasar el ratón (o tocar, o enfocar con el
 * teclado) cada sello: una o dos frases para un dentista, sin tecnicismos y
 * VERDADERAS. Lo que afirman tiene que seguir siendo cierto en el producto: la
 * bitácora de lecturas es `logRead` (src/lib/audit.ts) y la verificación en
 * dos pasos se activa en /dashboard/2fa. No prometer «nunca» ni «nadie».
 */
export type SelloSeguridadIcono = 'candado' | 'dos-pasos' | 'respaldo' | 'bitacora' | 'ley' | 'servidor' | 'certificado';

export const SEGURIDAD: {
  eyebrow: string;
  titleLead: string;
  titleAccent: string;
  subtitle: string;
  listLabel: string;
  sellos: { icono: SelloSeguridadIcono; antes: string; clave: string; descripcion: string }[];
} = {
  eyebrow: 'Seguridad',
  titleLead: 'Tus pacientes,',
  titleAccent: 'protegidos',
  subtitle:
    'La información clínica de tu consultorio se guarda cifrada, con respaldos y registro de accesos, sobre infraestructura certificada.',
  listLabel: 'Medidas de seguridad',
  sellos: [
    {
      icono: 'candado', antes: 'Cifrado', clave: 'AES-256',
      descripcion: 'Tus expedientes y radiografías se guardan cifrados, con el mismo estándar que usan los bancos.',
    },
    {
      icono: 'dos-pasos', antes: 'Verificación en', clave: 'dos pasos',
      descripcion: 'Activa un código en tu celular además de la contraseña: aunque alguien la sepa, no podrá entrar.',
    },
    {
      icono: 'respaldo', antes: 'Respaldos', clave: 'cifrados',
      descripcion: 'Copias automáticas y cifradas de tu información, para recuperarla si algo llega a fallar.',
    },
    {
      icono: 'bitacora', antes: 'Bitácora', clave: 'de accesos',
      descripcion: 'Queda registrado quién abre cada expediente y cuándo.',
    },
    {
      icono: 'ley', antes: 'Cumple', clave: 'LFPDPPP',
      descripcion: 'Tratamos los datos de tus pacientes conforme a la ley mexicana de protección de datos personales.',
    },
    {
      icono: 'servidor', antes: 'Infraestructura con certificación', clave: 'SOC 2',
      descripcion: 'Nuestros servidores y base de datos están en proveedores auditados bajo SOC 2, un estándar internacional de seguridad.',
    },
    {
      icono: 'certificado', antes: 'Infraestructura certificada', clave: 'ISO 27001',
      descripcion: 'La infraestructura donde corre DaleControl está certificada en ISO 27001, la norma internacional de seguridad de la información.',
    },
  ],
};

/**
 * WhatsApp de ventas: el ÚNICO sitio con el número (11-oct-2026, ws1-t4, punto
 * 1 del encargo de ws7). Lo usan el hero, cada tarjeta de precio, la barra fija
 * de móvil, la banda de contacto (whatsapp-cta.tsx) y el footer. Rafael lo
 * cambiará por uno de WhatsApp Business: se cambia AQUÍ y en ningún otro lado.
 *
 * `numberE164` va SIN "+" porque es lo que espera wa.me (misma convención que
 * account-manager-card.tsx y los templates de mini-web); `numberDisplay` es el
 * mismo número ya formateado para leerlo (lo usa el footer; la banda de
 * contacto ya no lo enseña desde el 7-oct-2026, pedido de Rafael).
 *
 * `mensajes`: texto precargado DISTINTO por botón, para que quien contesta
 * sepa de dónde viene el chat sin preguntar. El de `precio` lleva el nombre
 * del plan (enlaceWhatsapp lo inyecta). Las claves son los orígenes del embudo
 * (`OrigenBoton` de @/lib/analytics/embudo): el mismo valor viaja a GA4/Meta.
 *
 * El copy no promete tiempos de respuesta: del otro lado contesta una persona
 * en horario de oficina, no un bot.
 */
export const WHATSAPP_CTA = {
  eyebrow: 'Habla con nosotros',
  title: '¿Tienes dudas? Escríbenos por WhatsApp',
  subtitle: 'Cuéntanos de tu clínica y te ayudamos a decidir si DaleControl es para ti. Sin compromiso.',
  button: 'Chatear por WhatsApp',
  /** Secundario del hero (sustituye a «Ver precios», que iba al mismo ancla que el principal). */
  heroButton: 'Escríbenos por WhatsApp',
  /** Enlace bajo el botón de contratar de cada tarjeta de precio. */
  priceLink: '¿Dudas? Pregúntanos por WhatsApp',
  /** Barra fija de móvil: dos botones cortos. */
  barStart: 'Empezar',
  barWhatsapp: 'WhatsApp',
  // La banda de contacto ya NO lo enseña (7-oct-2026, pedido de Rafael); lo
  // sigue usando el footer (`contact`, abajo).
  numberDisplay: '+52 999 438 7769',
  numberE164: '529994387769',
  mensajes: {
    hero: 'Hola, estoy viendo DaleControl y quiero saber más para mi clínica dental.',
    precio: 'Hola, estoy viendo los planes de DaleControl y tengo una duda sobre el plan {plan}.',
    barra_movil: 'Hola, me interesa DaleControl para mi clínica dental. ¿Me pueden orientar?',
    banda: 'Hola, me interesa DaleControl para mi clínica dental. ¿Me pueden dar más información?',
  } satisfies Record<OrigenBoton, string>,
};

/**
 * Link de wa.me con el mensaje precargado del origen. Puro: lo prueban los
 * tests sin navegador. En `precio` sin plan se quita el «del plan {plan}» para
 * no mandar un hueco.
 */
export function enlaceWhatsapp(origen: OrigenBoton, plan?: string): string {
  let texto: string = WHATSAPP_CTA.mensajes[origen];
  if (origen === 'precio') {
    texto = plan ? texto.replace('{plan}', plan) : texto.replace(' sobre el plan {plan}', '');
  }
  return `https://wa.me/${WHATSAPP_CTA.numberE164}?text=${encodeURIComponent(texto)}`;
}

export const MODULES_TRIO = {
  title: 'Y también dominas los números, tu equipo y tu presencia en línea',
  subtitle: 'Tres módulos más, directo del panel.',
  items: [
    {
      id: 'analytics',
      title: 'Analytics que hablan claro',
      desc: 'Ocupación, doctores, procedimientos, no-shows, costos y margen — por día, mes, trimestre o año.',
    },
    {
      id: 'equipo',
      title: 'Tu equipo, con roles y permisos',
      desc: 'Invita doctores y admins, controla qué ve cada quien y mide citas e ingresos por doctor.',
    },
    {
      id: 'web',
      title: 'Tu página web, lista en minutos',
      desc: 'Elige entre 8 plantillas, publica con un clic y capta pacientes con tu link propio y reseñas post-cita.',
    },
  ],
};

export const GRID_TITLE = 'Y todo lo demás, incluido';

export const GRID_FEATURES: { glyph: string; title: string; desc: string; warm?: boolean }[] = [
  { glyph: '♯', title: 'Expediente + odontograma', desc: 'Historia clínica completa con odontograma interactivo.' },
  { glyph: '▥', title: 'Portal del paciente', desc: 'Agenda, paga, chatea y descarga sus documentos.' },
  { glyph: '℞', title: 'Recetas digitales', desc: 'Recetas listas para imprimir o enviar al paciente.' },
  { glyph: '✎', title: 'Consentimientos firmados', desc: 'Firma digital de consentimientos informados.' },
  { glyph: '◈', title: 'Módulos por especialidad', desc: 'Ortodoncia, endodoncia, periodoncia, implantes y pediatría.' },
  { glyph: '★', title: 'Directorio + reseñas', desc: 'Perfil público para captar pacientes y reseñas post-cita.' },
  { glyph: '▶', title: 'TV para sala de espera', desc: 'Pantalla con turnos y contenido de tu clínica.' },
  { glyph: '⧉', title: 'Multi-sucursal', desc: 'Varias clínicas administradas desde una sola cuenta.' },
  { glyph: '⇅', title: 'Importa tus datos', desc: 'Migración asistida desde tu sistema anterior o Excel.' },
  { glyph: '🔒', title: 'Seguridad de verdad', desc: '2FA para tu staff, bitácora de auditoría y respaldos diarios.', warm: true },
  { glyph: '¢', title: 'Pagos en línea', desc: 'Tus pacientes pagan desde su celular, tú lo ves al momento.' },
  { glyph: '▣', title: 'Inventario e insumos', desc: 'Controla existencias y recibe alertas de stock bajo.' },
  { glyph: '⇄', title: 'Proveedores y compras', desc: 'Proveedores, órdenes y compras de tu clínica en un solo módulo.' },
  { glyph: '⚗', title: 'Laboratorios y órdenes', desc: 'Envía y da seguimiento a tus órdenes de laboratorio.' },
  { glyph: '⌘', title: 'Rápido de usar', desc: 'Búsqueda global Ctrl+K para ejecutar todo al instante. Con modo oscuro.' },
  { glyph: '◷', title: 'Reservas en línea 24/7', desc: 'Tus pacientes agendan solos desde tu página, a cualquier hora.' },
];

export const MODULE_PAGES_HEADER = {
  eyebrow: 'Módulos',
  title: 'Conoce cada módulo a fondo',
  subtitle: 'Cada función tiene su propia página con el detalle completo, capturas y preguntas frecuentes.',
};

/**
 * Las 8 páginas de producto por módulo. Los slugs van tipados como
 * `ProductoSlug`, así que el type-check revienta si alguien inventa una ruta
 * que no existe en src/lib/producto/data.ts.
 */
export const MODULE_PAGES: { slug: ProductoSlug; glyph: string; color: string; title: string; desc: string }[] = [
  { slug: 'software-agenda-dental', glyph: '▦', color: '#7c3aed', title: 'Agenda y recordatorios por WhatsApp', desc: 'Citas, confirmaciones y lista de espera' },
  { slug: 'expediente-clinico-dental', glyph: '♯', color: '#1d4ed8', title: 'Expediente clínico y odontograma', desc: 'Historia completa, diente por diente' },
  { slug: 'portal-del-paciente-dental', glyph: '▥', color: '#6d28d9', title: 'Portal del paciente', desc: 'Sus citas, presupuestos y estado de cuenta' },
  { slug: 'caja-y-cobros-clinica-dental', glyph: '$', color: '#047857', title: 'Caja y cobros', desc: 'Caja con PIN, pagos y corte diario' },
  { slug: 'facturacion-dental-cfdi', glyph: '▤', color: '#4338ca', title: 'Facturación', desc: 'CFDI ligado al tratamiento y al paciente' },
  { slug: 'radiografias-3d-cbct-dental', glyph: '3D', color: '#0e7490', title: 'Radiografías y estudios 3D/CBCT', desc: 'Visor en el navegador con apoyo de IA' },
  { slug: 'reportes-clinica-dental', glyph: '▲', color: '#b45309', title: 'Reportes e indicadores', desc: 'Ingresos, ocupación y productividad' },
  { slug: 'software-multiclinica-dental', glyph: '⧉', color: '#1e3a8a', title: 'Multi-sede, roles y permisos', desc: 'Varias sucursales en una sola cuenta' },
];

/**
 * Ajuste 11 (Rafael): cuatro razones nuevas sobre la tabla, con ícono del panel
 * (Material Symbols, `IconoPanel`), título corto y una línea. SOLO hechos que la
 * portada ya afirma o que existen en el producto:
 *  - Página web: 8 plantillas = las 8 claves de TEMPLATE_MANIFESTS
 *    (src/app/[slug]/_shared/template-manifest.ts); «gratis» = módulo `landing`
 *    true en los tres planes y píldora «Página web gratuita incluida en
 *    cualquier plan»; el resto, tarjeta «Tu página web, gratis» (funciones-v3-data).
 *  - Mercado Pago: sección «WhatsApp + Mercado Pago» (whatsapp-mp-section.tsx):
 *    link desde la factura, tratamientos y mensualidades, dinero en la cuenta de la clínica.
 *  - Sabina: sección «Sabina · dentro del panel» (sabina-data.ts): lee datos
 *    reales, deudas/huecos/ingresos; se monta en todo el panel (dashboard/layout.tsx).
 *  - Importar: función «Importa tu clínica en 1 clic» (FUNCIONES) y FAQ
 *    «¿Tengo que capturar…?»; pantalla real en src/app/dashboard/import.
 * Sin cifras nuevas, sin certificaciones, sin integraciones que no existan.
 */
export const SWITCH_REASONS: { icono: string; tono: 'azul' | 'verde' | 'violeta' | 'ambar'; title: string; line: string }[] = [
  // 12-oct-2026 (ws7, punto 3d): era «Tu página web, gratis», el mismo h3 que la tarjeta de Funciones (encabezado duplicado).
  { icono: 'language', tono: 'azul', title: 'Página web de tu clínica, gratis', line: '8 plantillas, 100 % personalizable. La cita que piden desde tu web cae en tu agenda.' },
  { icono: 'point_of_sale', tono: 'verde', title: 'Cobra por WhatsApp con Mercado Pago', line: 'Tratamientos y mensualidades: el link sale de la factura y el dinero cae en tu cuenta.' },
  { icono: 'auto_awesome', tono: 'violeta', title: 'Sabina, tu asistente en el panel', line: 'Pregúntale por deudas, huecos o ingresos y contesta con los datos reales de tu clínica.' },
  { icono: 'folder', tono: 'ambar', title: 'Importa tu clínica en 1 clic', line: 'Desde Excel o tu panel anterior, con migración asistida gratis por nuestro equipo.' },
];

/**
 * Cierre de la comparativa (ajuste 11). El 1.º lleva el precio del primer mes,
 * que se inyecta en el componente desde plan_configs (`firstMonthFrom`); aquí
 * no se escribe ninguna cifra. «CFDI 4.0» es lo que ya dice el pie de página.
 */
export const COMPARISON_CLOSING = {
  firstMonthPrefix: 'Primer mes desde ',
  chips: ['Sin permanencia', 'Facturación CFDI 4.0', 'Precios en MXN + IVA'],
};

export const COMPARISON = {
  eyebrow: 'Comparativa',
  title: '¿Por qué cambiarte a DaleControl?',
  subtitle: 'Compara tu forma de trabajar hoy con lo que podrías tener mañana.',
  columns: ['Papel / Excel', 'Software dental tradicional', 'DaleControl'],
  rows: [
    { label: 'Agenda con recordatorios por WhatsApp', paper: '✗', traditional: 'Con costo extra' },
    { label: 'Radiografías 3D en la nube, sin instalar', paper: '✗', traditional: 'Requiere programa local' },
    { label: 'Análisis con inteligencia artificial', paper: '✗', traditional: '✗' },
    { label: 'Modelos 3D (STL/PLY/OBJ) en el navegador', paper: '✗', traditional: 'A veces' },
    { label: 'Portal del paciente', paper: '✗', traditional: 'Limitado' },
    { label: 'Tu clínica en 3D (recorrido virtual)', paper: '✗', traditional: '✗' },
    { label: 'Facturación ligada a presupuestos', paper: 'Manual', traditional: 'Módulo aparte' },
    { label: 'Precio en MXN, sin contratos anuales', paper: '—', traditional: 'USD o anualidad' },
    { label: 'Actualizaciones constantes incluidas', paper: '✗', traditional: 'Versiones de pago' },
    { label: 'Soporte en español', paper: '—', traditional: 'Variable' },
  ],
};

/** Marquee infinito (46s). Las 6 tarjetas se duplican en el componente. */
export const TESTIMONIALS = {
  title: 'Doctores que ya tomaron el control',
  items: [
    { initials: 'AS', bg: '#ede9fe', fg: '#6d28d9', role: 'Dentista general', place: 'Clínica en Puebla', quote: 'El bot de WhatsApp me agenda citas hasta en domingo por la noche. Es como tener recepcionista 24/7.' },
    { initials: 'FO', bg: '#dbeafe', fg: '#1e40af', role: 'Odontóloga', place: 'Consultorio en CDMX', quote: 'La migración era lo que más miedo me daba y tardó una tarde. Mis pacientes llegaron desde Excel sin perder nada.' },
    { initials: 'RP', bg: '#dcfce7', fg: '#15803d', role: 'Dueño de clínica', place: 'Querétaro', quote: 'Con los saldos a la vista recuperé cuentas que tenía olvidadas. Solo eso ya pagó el año completo.' },
    { initials: 'PC', bg: '#fef3c7', fg: '#b45309', role: 'Ortodoncista', place: 'Tijuana', quote: 'Mis pacientes de brackets ven su avance en el portal y pagan en línea. Los no-shows bajaron a la mitad en dos meses.' },
    { initials: 'ER', bg: '#cffafe', fg: '#0e7490', role: 'Director de clínica', place: 'Mérida', quote: 'Tengo dos sucursales y por fin veo todo en una sola cuenta: ingresos por doctor, ocupación y no-shows en tiempo real.' },
    { initials: 'SI', bg: '#fce7f3', fg: '#9d174d', role: 'Odontóloga', place: 'León', quote: 'La IA me redacta las notas SOAP mientras termino con el paciente. Me ahorro una hora de papeleo todos los días.' },
  ],
};

export const FAQ_HEADER = {
  eyebrow: 'Preguntas frecuentes',
  title: 'Lo que todos preguntan antes de empezar',
};

/**
 * El texto de la 4.ª respuesta lleva el precio del primer mes: se compone en el
 * componente con `firstMonthFrom` (plan_configs), NO escrito a mano.
 * `a` puede ser función para eso.
 */
export const FAQ_ITEMS: { q: string; a: string | ((firstMonthFrom: string) => string) }[] = [
  {
    q: '¿Mis datos y los de mis pacientes están seguros?',
    a: 'Sí. Tus datos viajan y se guardan cifrados, con respaldos diarios automáticos, verificación en dos pasos (2FA) para tu equipo y bitácora de auditoría para saber quién hizo qué.',
  },
  {
    q: 'Hoy llevo todo en libreta o Excel, ¿es difícil migrar?',
    a: 'No. Con "Importar mi clínica" subes tu Excel, revisas cómo se acomodan las columnas y confirmas; también hay migración asistida desde tu sistema anterior. En el plan Clínica el onboarding y la migración son dedicados.',
  },
  {
    q: '¿Necesito instalar algo o comprar equipo especial?',
    a: 'No. Todo funciona desde el navegador de cualquier computadora, tablet o celular — incluido el visor de radiografías CBCT y los modelos 3D. Sin instalaciones ni servidores propios.',
  },
  {
    q: '¿Hay permanencia o contrato forzoso?',
    a: (first) =>
      `No. Pagas mes a mes en pesos y cancelas cuando quieras. Tu primer mes cuesta desde ${first} según el plan que elijas, y el plan anual tiene 35% de descuento si te conviene.`,
  },
  {
    q: '¿Cómo funciona el bot de WhatsApp?',
    a: 'Conectas el WhatsApp de tu clínica y el bot atiende 24/7: agenda citas en los espacios realmente libres, manda recordatorios, registra confirmaciones y hace recall de pacientes inactivos. Tú ves todo en el inbox del panel.',
  },
  {
    q: '¿Qué es Sabina y qué puede hacer?',
    a: 'Sabina es la asistente que vive dentro del panel. Responde 26 consultas de solo lectura sobre tu clínica (deudas, huecos, ausencias, ingresos por tratamiento…) con cifras reales y la lista de lo que miró, y puede proponer 7 acciones —agendar, reagendar, cancelar, registrar paciente, cobrar o crear factura, avisar un saldo por WhatsApp— que solo se ejecutan cuando tú pulsas el botón de la tarjeta. No puede más que el usuario que le escribe, no inventa cifras y se paga con Saldo de IA en todos los planes.',
  },
  {
    q: '¿Cómo funciona el anticipo por Mercado Pago?',
    a: 'Cuando un paciente pide cita por WhatsApp, el bot le manda un link de Mercado Pago con el anticipo. El hueco sigue libre hasta que el pago entra; entonces la cita queda agendada. El dinero cae en la cuenta de Mercado Pago de tu clínica, no en la de DaleControl, y el anticipo queda como saldo a favor del paciente: se descuenta solo de su factura.',
  },
  {
    q: '¿La IA hace diagnósticos por mí?',
    a: 'No. La IA asiste: resalta hallazgos en radiografías, propone diagnósticos diferenciales y redacta notas para que tú las revises. La decisión clínica siempre es del doctor.',
  },
];

export const FINAL_CTA = {
  title: 'Toma el control de tu clínica hoy mismo',
  /** El "$19" lo inyecta el componente desde plan_configs. */
  subtitleLead: 'Crea tu cuenta en minutos, importa tus pacientes y empieza a llenar tu agenda. Tu primer mes desde ',
  ctaPrimary: 'Crear mi cuenta',
  ctaSecondary: 'Ver funciones',
  bullets: '✓ Datos cifrados · ✓ Respaldos diarios · ✓ Soporte en español',
};

export const FOOTER = {
  blurb: 'El software dental más completo de México. Agenda, expediente, WhatsApp y facturación CFDI 4.0 en una sola plataforma.',
  // El footer es un superconjunto del nav, no un espejo: arranca de NAV.links
  // (anclas + Blog) y añade las rutas de SEO que a propósito NO están en el
  // menú para no alargarlo. Ambos consumidores normalizan con navHref().
  product: [
    ...NAV.links,
    { label: 'Casos de uso', href: '/casos-de-uso' },
    { label: 'Herramientas gratuitas', href: '/herramientas' },
    { label: 'Programa de afiliados', href: '/afiliados' },
  ],
  // Grupo "Funciones": las 8 páginas de producto por módulo. El nombre y el
  // slug salen de src/lib/producto/data.ts, así que no hay copia que se
  // desincronice.
  funciones: PRODUCTO_SLUGS.map((slug) => ({
    label: PRODUCTO_MODULES[slug].name,
    href: `/${slug}`,
  })),
  // «Otros productos» (ws1-t2, 28-nov, Rafael): la línea bajo el blurb que liga
  // a DaleControl Barber. Sale en TODAS las páginas con SalesFooter, portada
  // incluida (excepción pedida al ajuste 6), para que Google encuentre
  // /barberias: antes ninguna página pública la enlazaba. Enlace normal, sin
  // nofollow y en la misma pestaña.
  otrosProductos: [{ label: 'Barberías', href: '/barberias' }],
  legal: [
    { label: 'Aviso de privacidad', href: '/privacidad' },
    { label: 'Términos y condiciones', href: '/terminos' },
    { label: 'Términos del programa de afiliados', href: '/terminos-afiliados' },
  ],
  // Sólo canales que existen de verdad, nunca href="#": un ancla vacía deja al
  // usuario dando un salto al inicio de la página. Por eso Facebook sigue
  // fuera. WhatsApp SÍ entra desde que hay número real: el mismo de
  // WHATSAPP_CTA, para que el footer y la banda de contacto no se
  // desincronicen. El handle de Instagram es el mismo que ya declara
  // landing/footer.tsx.
  contact: [
    // Centro de Ayuda (ws1-t1): va en Contacto porque esa columna sale también
    // en la portada (la de Producto allí solo lleva anclas, ajuste 6).
    { label: 'Centro de Ayuda', href: '/ayuda' },
    { label: `WhatsApp ${WHATSAPP_CTA.numberDisplay}`, href: `https://wa.me/${WHATSAPP_CTA.numberE164}` },
    { label: 'hola@dalecontrol.com', href: 'mailto:hola@dalecontrol.com' },
    { label: 'soporte@dalecontrol.com', href: 'mailto:soporte@dalecontrol.com' },
    { label: 'Instagram', href: 'https://instagram.com/dalecontrol.mx' },
  ],
  copyright: '© 2026 DaleControl. Todos los derechos reservados.',
  madeIn: 'Hecho en México 🇲🇽',
};

export const fmtMXN = (n: number) => '$' + n.toLocaleString('es-MX');
