/**
 * ws1-t1 · Centro de Ayuda: portada por CATEGORÍAS (rediseño pedido por
 * Rafael el 25-nov-2026: «pon las categorías, que seleccionen una y luego se
 * abran sus posts»).
 *
 * Run: npm run test:ayuda
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CAPITULOS_AYUDA,
  agruparEnCategorias,
  buscarEnCategorias,
  capituloPorSlug,
  categoriaActiva,
  categoriasParaSitemap,
  rutaCategoria,
  slugDeCategoria,
} from "@/lib/ayuda/capitulos";
import { esSlugAyuda, type AyudaTarjeta } from "@/lib/ayuda/tipos";
import { breadcrumbCategoriaLd, collectionPageLd, metadataCategoria, tituloCategoria } from "@/lib/ayuda/seo";
import { AyudaIndice } from "@/components/ayuda/indice";

const RAIZ = join(__dirname, "..", "..", "..", "..");
const leer = (rel: string) => readFileSync(join(RAIZ, rel), "utf8");

function t(numero: string, slug: string, extra: Partial<AyudaTarjeta> = {}): AyudaTarjeta {
  const [c, o] = numero.split(".").map(Number);
  return {
    slug, numero, capitulo: c, orden: o, capituloTitulo: `Título de la base ${c}`, titulo: `Artículo ${numero}`,
    resumen: `Resumen ${numero}`, keywords: [], conVideo: false, updatedAt: "2026-11-24T00:00:00.000Z", ...extra,
  };
}

const ARTICULOS = [
  t("1.2", "configurar-tu-clinica", { titulo: "Configurar tu clínica", resumen: "Horarios y logo", updatedAt: "2026-11-25T10:00:00.000Z" }),
  t("1.0", "bienvenida-a-dalecontrol", { titulo: "Bienvenida" }),
  t("1.1", "primeros-pasos", { titulo: "Primeros pasos", resumen: "Doctor, horario y paciente" }),
  t("3.0", "registrar-un-paciente", { titulo: "Registrar un paciente", resumen: "Alta y expediente" }),
];

test("los 10 capítulos: números 1–10, slugs válidos y únicos, una línea de descripción", () => {
  assert.equal(CAPITULOS_AYUDA.length, 10);
  assert.deepEqual(CAPITULOS_AYUDA.map((c) => c.numero), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(
    CAPITULOS_AYUDA.map((c) => c.nombre),
    [
      "Bienvenida y primeros pasos", "Agenda y citas", "Pacientes y expediente clínico",
      "Planes de tratamiento y presupuestos", "Cobros, caja y facturación (CFDI)",
      "WhatsApp, recordatorios y mensajes", "Sabina e inteligencia artificial", "Reportes",
      "Especialidades (ortodoncia y más)", "Tu cuenta, suscripción y seguridad",
    ],
  );
  assert.equal(new Set(CAPITULOS_AYUDA.map((c) => c.slug)).size, 10);
  for (const c of CAPITULOS_AYUDA) {
    assert.ok(esSlugAyuda(c.slug), c.slug);
    assert.ok(c.descripcion.length > 30 && c.descripcion.length <= 110 && !c.descripcion.includes("\n"), c.slug);
    assert.ok(tituloCategoria(c).length <= 60, `title ≤ 60: ${tituloCategoria(c)}`);
  }
});

test("agrupación: los 10 siempre, en orden; artículos por su número de capítulo y en orden de lectura", () => {
  const cats = agruparEnCategorias(ARTICULOS);
  assert.equal(cats.length, 10);
  assert.deepEqual(cats[0].articulos.map((a) => a.numero), ["1.0", "1.1", "1.2"]);
  assert.deepEqual(cats[2].articulos.map((a) => a.slug), ["registrar-un-paciente"]);
  assert.deepEqual(cats.filter((c) => c.activa).map((c) => c.numero), [1, 3]);
  // El nombre lo pone la lista del código, no el capituloTitulo de la base.
  assert.equal(cats[0].nombre, "Bienvenida y primeros pasos");
  assert.equal(slugDeCategoria(ARTICULOS[0]), "bienvenida-y-primeros-pasos");
  // Un capítulo que no está en la lista no se pierde: categoría de respaldo.
  const con11 = agruparEnCategorias([...ARTICULOS, t("11.0", "extra", { capituloTitulo: "Inventario" })]);
  assert.equal(con11.length, 11);
  assert.deepEqual([con11[10].numero, con11[10].nombre, con11[10].slug, con11[10].activa], [11, "Inventario", "capitulo-11", true]);
});

test("«Próximamente»: categoría sin artículos = sin liga en la portada y 404 en su página", () => {
  const html = renderToStaticMarkup(createElement(AyudaIndice, { categorias: agruparEnCategorias(ARTICULOS), base: "/ayuda" }));
  assert.match(html, /href="\/ayuda\/c\/bienvenida-y-primeros-pasos"/);
  assert.match(html, /href="\/ayuda\/c\/pacientes-y-expediente-clinico"/);
  assert.doesNotMatch(html, /href="\/ayuda\/c\/agenda-y-citas"/, "la vacía no liga");
  assert.equal((html.match(/Próximamente/g) ?? []).length, 8);
  assert.equal((html.match(/cda-categoria--pronto/g) ?? []).length, 8);
  assert.match(html, /3 artículos/);
  assert.match(html, /1 artículo</);
  // Con la caja vacía no se listan artículos sueltos: solo categorías.
  assert.doesNotMatch(html, /href="\/ayuda\/primeros-pasos"/);
  // Página: la vacía y la inexistente dan null → notFound().
  assert.equal(categoriaActiva(ARTICULOS, "agenda-y-citas"), null);
  assert.equal(categoriaActiva(ARTICULOS, "no-existe"), null);
  assert.equal(categoriaActiva([], "bienvenida-y-primeros-pasos"), null);
  assert.equal(categoriaActiva(ARTICULOS, "bienvenida-y-primeros-pasos")?.articulos.length, 3);
  for (const rel of ["src/app/ayuda/c/[categoria]/page.tsx", "src/app/dashboard/ayuda/c/[categoria]/page.tsx"]) {
    assert.match(leer(rel), /if \(!c\) notFound\(\);/, rel);
  }
  // Dentro del panel las ligas son del panel.
  const panel = renderToStaticMarkup(createElement(AyudaIndice, { categorias: agruparEnCategorias(ARTICULOS), base: "/dashboard/ayuda" }));
  assert.match(panel, /href="\/dashboard\/ayuda\/c\/bienvenida-y-primeros-pasos"/);
  // Se activa sola: en cuanto entra un artículo del capítulo 2.
  assert.ok(categoriaActiva([...ARTICULOS, t("2.0", "agendar-una-cita")], "agenda-y-citas"));
});

test("sitemap: solo categorías con artículos, con la fecha del más reciente", () => {
  const s = categoriasParaSitemap(ARTICULOS);
  assert.deepEqual(s.map((x) => x.slug), ["bienvenida-y-primeros-pasos", "pacientes-y-expediente-clinico"]);
  assert.equal(s[0].lastModified.toISOString(), "2026-11-25T10:00:00.000Z");
  assert.deepEqual(categoriasParaSitemap([]), []);
  const sitemap = leer("src/app/sitemap.ts");
  assert.match(sitemap, /\$\{SITE_URL\}\/ayuda\/c\/\$\{c\.slug\}`/);
});

test("buscador: busca en TODOS los artículos y devuelve cada uno con su categoría", () => {
  const cats = agruparEnCategorias(ARTICULOS);
  assert.deepEqual(buscarEnCategorias(cats, ""), [], "caja vacía = rejilla");
  const r = buscarEnCategorias(cats, "paciente");
  assert.deepEqual(r.map((x) => [x.articulo.numero, x.categoria.nombre]), [
    ["1.1", "Bienvenida y primeros pasos"],
    ["3.0", "Pacientes y expediente clínico"],
  ]);
  assert.deepEqual(buscarEnCategorias(cats, "HORARIO").map((x) => x.articulo.slug), ["primeros-pasos", "configurar-tu-clinica"]);
  assert.deepEqual(buscarEnCategorias(cats, "xyzzy"), []);
});

test("SEO de la categoría: title/description propios, canonical, BreadcrumbList + CollectionPage con su ItemList", () => {
  const c = categoriaActiva(ARTICULOS, "bienvenida-y-primeros-pasos")!;
  const m = metadataCategoria(c);
  assert.deepEqual(m.title, { absolute: "Bienvenida y primeros pasos · Centro de Ayuda DaleControl" });
  assert.equal(m.alternates?.canonical, "https://www.dalecontrol.com/ayuda/c/bienvenida-y-primeros-pasos");
  assert.ok(String(m.description).startsWith(c.descripcion));
  assert.deepEqual(m.robots, { index: true, follow: true });
  const migas = breadcrumbCategoriaLd(c);
  assert.deepEqual(migas.itemListElement.map((x) => x.item), [
    "https://www.dalecontrol.com/ayuda",
    "https://www.dalecontrol.com/ayuda/c/bienvenida-y-primeros-pasos",
  ]);
  const col = collectionPageLd(c);
  assert.equal(col["@type"], "CollectionPage");
  assert.equal(col.mainEntity["@type"], "ItemList");
  assert.equal(col.mainEntity.numberOfItems, 3);
  assert.deepEqual(col.mainEntity.itemListElement.map((x) => [x.position, x.url]), [
    [1, "https://www.dalecontrol.com/ayuda/bienvenida-a-dalecontrol"],
    [2, "https://www.dalecontrol.com/ayuda/primeros-pasos"],
    [3, "https://www.dalecontrol.com/ayuda/configurar-tu-clinica"],
  ]);
  assert.equal(rutaCategoria("/dashboard/ayuda", "reportes"), "/dashboard/ayuda/c/reportes");
  assert.equal(capituloPorSlug("reportes")?.numero, 8);
});
