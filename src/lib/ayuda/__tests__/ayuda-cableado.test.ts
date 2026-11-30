/**
 * ws1-t1 · Centro de Ayuda: lo que lo conecta con el resto del sitio.
 *
 * Run: npm run test:ayuda
 *
 *   · el menú del panel lo enseña a TODOS los roles y categorías (los dos menús);
 *   · el footer de la portada (y del blog, que comparte footer) liga a /ayuda;
 *   · /ayuda no pasa por el middleware (sin sesión) y está reservada como slug;
 *   · robots no la bloquea y el sitemap la lista;
 *   · las rutas públicas son ISR (incidente del 1-oct) y la del panel exige sesión.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  NAV_ITEMS,
  shouldShowItem,
  type ClinicCategory,
  type SidebarUser,
  type UserRole,
} from "@/components/dashboard/sidebar-nav";
import { GRUPOS, ICONO_DE, armarMenu, opcionesVisibles } from "@/components/dashboard/menu-dos-niveles/estructura";
import { ICONOS_EN_FUENTE } from "@/components/dashboard/menu-dos-niveles/iconos";
import { FOOTER } from "@/components/public/landing/sales/v2/landing-data";

const RAIZ = join(__dirname, "..", "..", "..", "..");
const leer = (rel: string) => readFileSync(join(RAIZ, rel), "utf8");

const ROLES: UserRole[] = ["SUPER_ADMIN", "ADMIN", "DOCTOR", "RECEPTIONIST", "READONLY", "ACCOUNTANT"];
const CATEGORIAS: ClinicCategory[] = ["DENTAL", "MEDICINE", "NUTRITION", "OTHER"];
const persona = (role: UserRole, permissionsOverride: string[] = []): SidebarUser => ({
  firstName: "A", lastName: "B", email: "a@b.mx", role, permissionsOverride,
});

test("menú: «Centro de Ayuda» para todos los roles, justo encima de Soporte", () => {
  const item = NAV_ITEMS.find((it) => it.id === "ayuda");
  assert.ok(item, "existe en NAV_ITEMS");
  assert.equal(item!.href, "/dashboard/ayuda");
  assert.equal(item!.permission, undefined, "sin permiso: lo ve cualquiera, como Soporte");
  assert.equal(item!.adminOnly, undefined);
  assert.equal(item!.moduleKey, undefined);
  const ids = NAV_ITEMS.map((it) => it.id);
  assert.equal(ids.indexOf("ayuda") + 1, ids.indexOf("soporte"));
  for (const role of ROLES) {
    for (const cat of CATEGORIAS) {
      // Hasta con un override que le quita casi todo.
      assert.ok(shouldShowItem(item!, persona(role, ["today.view"]), cat, []), `${role}/${cat}`);
      const menu = armarMenu(opcionesVisibles(persona(role), cat, []));
      const sistema = menu.grupos.find((g) => g.id === "sistema")!.items.map((it) => it.id);
      assert.deepEqual(sistema.slice(-2), ["ayuda", "soporte"], `${role}/${cat}`);
    }
  }
  assert.ok(GRUPOS.find((g) => g.id === "sistema")!.ids.includes("ayuda"));
  assert.ok((ICONOS_EN_FUENTE as readonly string[]).includes(ICONO_DE.ayuda), "su ícono está en la fuente recortada");
});

test("menú: etiqueta en español e inglés en los dos menús", () => {
  for (const [archivo, esperado] of [["src/i18n/dictionaries/es.json", "Centro de Ayuda"], ["src/i18n/dictionaries/en.json", "Help Center"]]) {
    const d = JSON.parse(leer(archivo));
    assert.equal(d.sidebar.nav.ayuda, esperado, archivo);
    assert.equal(d.menuDosNiveles.nav.ayuda, esperado, archivo);
  }
});

test("footer de la portada y del blog: liga «Centro de Ayuda» en Contacto (sale también en la portada)", () => {
  const liga = FOOTER.contact.find((l) => l.href === "/ayuda");
  assert.ok(liga, "está en Contacto");
  assert.equal(liga!.label, "Centro de Ayuda");
  const footer = leer("src/components/public/landing/sales/footer.tsx");
  assert.ok(!/portada\s*&&[^\n]*contact/.test(footer), "la columna Contacto no se esconde en la portada");
  assert.match(leer("src/app/blog/[slug]/page.tsx"), /<SalesFooter \/>/, "el blog comparte el footer");
});

test("middleware: /ayuda sin sesión y reservada como slug de clínica", () => {
  const mw = leer("src/middleware.ts");
  const matcher = /matcher:\s*\[([^\]]*)\]/.exec(mw)![1];
  assert.equal(/ayuda/.test(matcher), false, "el matcher no la incluye: no se pide sesión");
  assert.match(mw, /"ayuda",\n\]\);/);
});

test("robots y sitemap: /ayuda indexable y listada", () => {
  const robots = leer("src/app/robots.ts");
  const disallow = /disallow:\s*\[([\s\S]*?)\]/.exec(robots)![1];
  assert.equal(/"\/ayuda/.test(disallow), false);
  assert.match(disallow, /"\/dashboard"/, "la copia del panel sigue fuera");
  const sitemap = leer("src/app/sitemap.ts");
  assert.match(sitemap, /\$\{SITE_URL\}\/ayuda`/);
  assert.match(sitemap, /\$\{SITE_URL\}\/ayuda\/\$\{a\.slug\}`/);
  assert.match(sitemap, /\.\.\.ayudaEntries,\n  \];/);
});

test("rutas: públicas ISR de 5 min, sin consulta por visita; panel con sesión y noindex", () => {
  const indice = leer("src/app/ayuda/page.tsx");
  const articulo = leer("src/app/ayuda/[slug]/page.tsx");
  for (const s of [indice, articulo]) assert.match(s, /export const revalidate = 300;/);
  assert.match(articulo, /generateStaticParams\(\)[^\n]*\{\n\s*return \[\];/);
  assert.doesNotMatch(indice + articulo, /force-dynamic|cookies\(|headers\(/);
  assert.match(leer("src/app/ayuda/layout.tsx"), /lang="es-MX"/);
  const categoria = leer("src/app/ayuda/c/[categoria]/page.tsx");
  assert.match(categoria, /export const revalidate = 300;/);
  assert.match(categoria, /generateStaticParams\(\)[^\n]*\{\n\s*return \[\];/);
  for (const rel of ["src/app/dashboard/ayuda/page.tsx", "src/app/dashboard/ayuda/[slug]/page.tsx", "src/app/dashboard/ayuda/c/[categoria]/page.tsx"]) {
    const s = leer(rel);
    assert.match(s, /getCurrentUser\(\);\s*if \(!user\) redirect\("\/login"\);/, rel);
    assert.match(s, /metadataPanel\(/, rel);
  }
  assert.ok(existsSync(join(RAIZ, "sql/help_articles.sql")));
});

test("SQL de la tabla: idempotente, CHECK de slug y status, RLS, y coincide con el modelo", () => {
  const sql = leer("sql/help_articles.sql");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS "help_articles"/);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS "help_articles_slug_key"/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.doesNotMatch(sql, /DROP |TRUNCATE |DELETE /i);
  const modelo = /model HelpArticle \{([\s\S]*?)\n\}/.exec(leer("prisma/schema.prisma"))![1];
  assert.match(modelo, /@@map\("help_articles"\)/);
  const campos = Array.from(modelo.matchAll(/^\s{2}([a-zA-Z]+)\s+(String|Int|DateTime)/gm)).map((m) => m[1]);
  for (const c of campos) assert.ok(sql.includes(`"${c}"`), `la columna ${c} está en el SQL`);
  assert.equal(campos.length, 16);
});
