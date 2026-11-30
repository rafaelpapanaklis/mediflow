/**
 * ws1-t1 · Centro de Ayuda, segunda tanda (25-nov-2026, «desarrolla todo el
 * centro de ayuda»): índice lateral fijo, botón «?» por pantalla, «Ver cómo»
 * en Primeros pasos, guía de inicio en los correos de bienvenida y búsqueda
 * dentro del texto.
 *
 * Run: npm run test:ayuda
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ARTICULO_DE_PASO_INICIO,
  MAPA_PANTALLAS,
  articuloDePantalla,
  ligaAyudaDePantalla,
  ligaAyudaSegura,
} from "@/lib/ayuda/mapa-pantallas";
import { destinoAyuda } from "@/lib/ayuda/destino";
import { palabrasDelCuerpo } from "@/lib/ayuda/busqueda";
import { agruparEnCategorias, buscarEnCategorias } from "@/lib/ayuda/capitulos";
import { esSlugAyuda, type AyudaTarjeta } from "@/lib/ayuda/tipos";
import { STEPS } from "@/components/dashboard/onboarding-steps";

const RAIZ = join(__dirname, "..", "..", "..", "..");
const leer = (rel: string) => readFileSync(join(RAIZ, rel), "utf8");

// ── Índice lateral fijo ─────────────────────────────────────────────────

test("índice lateral: sticky con el tope MEDIDO de la barra, alto limitado y scroll propio", () => {
  const css = leer("src/components/ayuda/ayuda.css");
  assert.match(css, /top: calc\(var\(--cda-tope\) \+ var\(--cda-tope-margen, 16px\)\);/);
  assert.match(css, /max-height: calc\(100vh - var\(--cda-tope\) - 2 \* var\(--cda-tope-margen, 16px\)\);/);
  assert.match(css, /overflow-y: auto;/);
  assert.doesNotMatch(css, /\.cda--panel \.cda-lateral \{ top: 16px; \}/, "el tope viejo a ojo (16 px) ya no está");
  const comp = leer("src/components/ayuda/lateral-fijo.tsx");
  assert.match(comp, /ResizeObserver/);
  assert.match(comp, /setProperty\("--cda-tope"/);
  assert.match(comp, /offsetHeight > window\.innerHeight \* 0\.35/, "una capa fija de pantalla completa no es una barra");
  assert.match(leer("src/components/ayuda/vistas.tsx"), /<LateralFijo etiqueta=/);
});

// ── Botón «?» por pantalla ──────────────────────────────────────────────

test("mapa de pantallas: el prefijo más largo gana, comodín para subrutas y pestaña de Configuración", () => {
  assert.equal(articuloDePantalla("/dashboard"), "pantalla-hoy");
  assert.equal(articuloDePantalla("/dashboard/"), "pantalla-hoy");
  assert.equal(articuloDePantalla("/dashboard/patients"), "lista-y-busqueda-de-pacientes");
  assert.equal(articuloDePantalla("/dashboard/patients/cmabc123def456ghi789?tab=soap"), "ficha-del-paciente");
  assert.equal(articuloDePantalla("/dashboard/whatsapp/bot"), "bot-de-whatsapp");
  assert.equal(articuloDePantalla("/dashboard/whatsapp/bot/saldo"), "saldo-ia");
  assert.equal(articuloDePantalla("/dashboard/whatsapp/eventos"), "whatsapp-para-tu-clinica", "subruta sin entrada propia → la de su pantalla");
  assert.equal(articuloDePantalla("/dashboard/settings?tab=horarios"), "horarios-de-atencion");
  assert.equal(articuloDePantalla("/dashboard/settings?tab=inventada"), "configurar-tu-clinica");
  assert.equal(articuloDePantalla("/dashboard/settings"), "configurar-tu-clinica");
  // /dashboard no es comodín de todo: una pantalla sin entrada → portada.
  assert.equal(articuloDePantalla("/dashboard/clinic-layout"), null);
  assert.equal(articuloDePantalla("/blog"), null);
  assert.equal(articuloDePantalla(""), null);
  for (const [ruta, slug] of MAPA_PANTALLAS) {
    assert.ok(ruta.startsWith("/dashboard"), ruta);
    assert.ok(esSlugAyuda(slug), slug);
  }
  assert.equal(ligaAyudaDePantalla("/dashboard/settings?tab=horarios"), "/dashboard/ayuda/ir?ruta=%2Fdashboard%2Fsettings%3Ftab%3Dhorarios");
  assert.equal(ligaAyudaSegura("primeros-pasos"), "/dashboard/ayuda/ir?a=primeros-pasos");
});

test("/dashboard/ayuda/ir: el artículo si está publicado; si no, la portada — nunca 404 ni redirección abierta", async () => {
  const publicados = new Set(["pantalla-hoy", "primeros-pasos"]);
  const existe = async (s: string) => publicados.has(s);
  const ir = (q: string) => destinoAyuda(new URLSearchParams(q), existe);
  assert.equal(await ir("ruta=/dashboard"), "/dashboard/ayuda/pantalla-hoy");
  assert.equal(await ir("ruta=/dashboard/agenda"), "/dashboard/ayuda", "slug del mapa aún sin publicar → portada");
  assert.equal(await ir("ruta=/dashboard/clinic-layout"), "/dashboard/ayuda", "pantalla sin artículo → portada");
  assert.equal(await ir("a=primeros-pasos"), "/dashboard/ayuda/primeros-pasos");
  assert.equal(await ir("a=no-existe"), "/dashboard/ayuda");
  assert.equal(await ir(""), "/dashboard/ayuda");
  for (const malo of ["a=//evil.com", "a=https://evil.com", "a=../../login", "a=%2F%2Fevil.com", "ruta=https://evil.com/dashboard"]) {
    assert.equal(await ir(malo), "/dashboard/ayuda", malo);
  }
  const ruta = leer("src/app/dashboard/ayuda/ir/route.ts");
  assert.match(ruta, /export async function GET/);
  assert.doesNotMatch(ruta.replace(/export async function GET/, ""), /^export /m, "route.ts sin exports extra");
  assert.match(ruta, /catch \{\s*return false;/, "la base caída también manda a la portada");
});

test("botón «?»: en las DOS barras superiores, junto a la campana, con etiqueta es/en", () => {
  for (const rel of ["src/components/dashboard/topbar.tsx", "src/components/dashboard/menu-dos-niveles/topbar-dos-niveles.tsx"]) {
    const s = leer(rel);
    assert.match(s, /<BotonAyudaPantalla( apariencia="nueva")? \/>\n\s*<NotificationsPopover/, rel);
  }
  const boton = leer("src/components/ayuda/boton-ayuda-pantalla.tsx");
  assert.match(boton, /window\.location\.pathname \+ window\.location\.search/, "la pestaña (?tab=) se lee al pulsar");
  assert.equal(JSON.parse(leer("src/i18n/dictionaries/es.json")).shell.ayudaPantalla, "Ayuda de esta pantalla");
  assert.equal(JSON.parse(leer("src/i18n/dictionaries/en.json")).shell.ayudaPantalla, "Help for this screen");
});

// ── «Ver cómo» en Primeros pasos ────────────────────────────────────────

test("Primeros pasos: cada paso de la tarjeta tiene su artículo 1.3–1.8 y su «Ver cómo» en las dos versiones", () => {
  assert.deepEqual(STEPS.map((s) => [s.id, ARTICULO_DE_PASO_INICIO[s.id]]), [
    ["doctor", "invitar-a-tu-equipo"],
    ["schedule", "horarios-de-atencion"],
    ["patient", "registrar-un-paciente"],
    ["appointment", "agendar-una-cita"],
    ["invoice", "crear-una-factura"],
    ["whatsapp", "conectar-whatsapp-en-3-pasos"],
  ]);
  for (const rel of ["src/components/dashboard/onboarding-checklist.tsx", "src/components/dashboard/bloques-rediseno/checklist.tsx"]) {
    const s = leer(rel);
    assert.match(s, /<VerComo slug=\{ARTICULO_DE_PASO_INICIO\[(step|paso)\.id\]\}/, rel);
    // Al lado de la liga del paso, nunca dentro (un <a> dentro de otro).
    assert.match(s, /<\/Link>\n\s*\{\/\* «Ver cómo»/, rel);
  }
  assert.match(leer("src/components/ayuda/ver-como.tsx"), /ligaAyudaSegura\(slug\)/, "pasa por /ir: sin publicar → portada");
  assert.equal(JSON.parse(leer("src/i18n/dictionaries/es.json")).shell.onboardingSteps.verComo, "Ver cómo");
});

// ── Guía de inicio en los correos de bienvenida ─────────────────────────

test("correos de bienvenida (registro y «Plan activado»): botón «Ver la guía de inicio» → /ayuda/primeros-pasos", () => {
  const s = leer("src/lib/email.ts");
  assert.match(s, /const GUIA_DE_INICIO_URL = `\$\{[^`]*\}\/ayuda\/primeros-pasos`;/);
  for (const fn of ["sendWelcomeEmail", "sendPlanActivatedEmail"]) {
    const i = s.indexOf(`export async function ${fn}`);
    const cuerpo = s.slice(i, s.indexOf("await sendEmail(", i));
    assert.match(cuerpo, /\$\{botonGuiaDeInicio\(\)\}/, `${fn}: HTML`);
    assert.match(cuerpo, /Guía de inicio: \$\{GUIA_DE_INICIO_URL\}/, `${fn}: texto plano`);
  }
  assert.match(s, /Ver la guía de inicio/);
});

// ── Búsqueda dentro del texto ───────────────────────────────────────────

test("índice del texto: palabras únicas normalizadas, sin código, URLs ni palabras cortas", () => {
  const p = palabrasDelCuerpo(
    "## Pasos\n\n1. Abre **Configuración → Facturación** y pulsa [Guardar](https://x.com/a).\n\n" +
    "![Pantalla de facturación](https://img/f.webp)\n\n```\nsecreto_de_codigo\n```\nAbre otra vez.",
  ).split(" ");
  assert.ok(p.includes("configuracion") && p.includes("facturacion") && p.includes("guardar") && p.includes("pantalla"));
  assert.equal(p.filter((x) => x === "abre").length, 1, "únicas");
  assert.ok(!p.includes("de") && !p.includes("y"), "menos de 3 letras fuera");
  assert.ok(!p.some((x) => x.includes("secreto") || x.includes("https") || x === "webp"), "sin código ni URLs");
});

test("buscador: encuentra por el TEXTO y lo pone después de los que coinciden por título", () => {
  const t = (numero: string, slug: string, titulo: string): AyudaTarjeta => {
    const [c, o] = numero.split(".").map(Number);
    return { slug, numero, capitulo: c, orden: o, capituloTitulo: "", titulo, resumen: "", keywords: [], conVideo: false, updatedAt: "2026-11-25T00:00:00.000Z" };
  };
  const cats = agruparEnCategorias([t("1.1", "primeros-pasos", "Primeros pasos"), t("5.5", "configurar-facturacion-cfdi", "Facturación CFDI")]);
  const cuerpos = { "primeros-pasos": palabrasDelCuerpo("Si facturas ante el SAT, llena tus datos fiscales."), "configurar-facturacion-cfdi": "" };
  assert.deepEqual(buscarEnCategorias(cats, "SAT"), [], "sin índice: solo título/resumen");
  const r = buscarEnCategorias(cats, "factur", cuerpos);
  assert.deepEqual(r.map((x) => [x.articulo.slug, x.soloEnTexto]), [
    ["configurar-facturacion-cfdi", false],
    ["primeros-pasos", true],
  ]);
  assert.deepEqual(buscarEnCategorias(cats, "datos fiscales", cuerpos).map((x) => x.articulo.slug), ["primeros-pasos"]);
  const ruta = leer("src/app/ayuda/buscar/route.ts");
  assert.match(ruta, /export const revalidate = 300;/);
  assert.match(ruta, /"X-Robots-Tag": "noindex"/);
  const indice = leer("src/components/ayuda/indice.tsx");
  assert.match(indice, /if \(!buscando \|\| pedido\.current\) return;/, "el índice se pide solo al escribir, una vez");
});

// ── Mapa 25-nov-2026 ────────────────────────────────────────────────────

test("mapa 25-nov: las pantallas pedidas por Rafael y las dentales que faltaban", async () => {
  const esperado: [string, string][] = [
    ["/dashboard/walk-in", "fila-de-espera-sin-cita"],
    ["/dashboard/xrays", "radiografias-y-analisis-con-ia"],
    ["/dashboard/mi-perfil", "tu-cuenta-y-tu-perfil"],
    ["/dashboard/2fa", "verificacion-en-dos-pasos"],
    ["/dashboard/resources", "recursos-sillones-y-consultorios"],
    ["/dashboard/resource-bookings", "recursos-sillones-y-consultorios"],
    ["/dashboard/inventory", "inventario-dental"],
    ["/dashboard/compras", "compras-y-proveedores"],
    ["/dashboard/suppliers", "compras-y-proveedores"],
    ["/dashboard/proveedor-chat", "compras-y-proveedores"],
    ["/dashboard/landing", "pagina-web-de-tu-clinica"],
    ["/dashboard/sede-con-clave", "clave-de-la-sede"],
    ["/dashboard/orthodontics/controles", "controles-de-ortodoncia"],
    ["/dashboard/orthodontics", "tablero-de-ortodoncia"],
    ["/dashboard/analytics/no-shows", "inasistencias-no-shows"],
    ["/dashboard/analytics", "reportes-y-analitica"],
    ["/dashboard/whatsapp/plantillas", "plantillas-de-whatsapp"],
    ["/dashboard/sedes/reporte", "sucursales"],
    ["/dashboard/cambiar-contrasena", "tu-cuenta-y-tu-perfil"],
  ];
  for (const [ruta, slug] of esperado) assert.equal(articuloDePantalla(ruta), slug, ruta);
  // Ninguna ruta dos veces en el mapa.
  const rutas = MAPA_PANTALLAS.map(([r]) => r);
  assert.deepEqual(rutas.filter((r, i) => rutas.indexOf(r) !== i), []);
  // Lo que NO es de dental no se liga.
  for (const fuera of ["/dashboard/exercises", "/dashboard/formulas", "/dashboard/orthotics", "/dashboard/marketplace"]) {
    assert.equal(articuloDePantalla(fuera), null, fuera);
  }
  // Un slug del mapa que aún no está en la base sigue yendo a la portada.
  assert.equal(await destinoAyuda(new URLSearchParams("ruta=/dashboard/inventory"), async () => false), "/dashboard/ayuda");
});
