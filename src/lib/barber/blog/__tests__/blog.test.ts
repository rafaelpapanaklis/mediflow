/* Pruebas del blog de /barberias. Sin base ni red:
 *   tsx --tsconfig tsconfig.test.json --test src/lib/barber/blog/__tests__/blog.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getBarberDict } from "@/i18n/dictionaries/barber";
import { makeBarberT } from "@/lib/barber/i18n";
import { serializeBarberJsonLd } from "@/lib/barber/marketing";
import { ArticuloCuerpo } from "@/components/public/barberias/blog/cuerpo";
import { PortadaBlog } from "@/components/public/barberias/blog/portada";
import { BarberBlogMarkdown } from "@/components/public/barberias/blog/markdown";
import { BARBER_BLOG_POSTS } from "../indice.generado";
import { BARBER_BLOG_RESUMENES } from "../resumen.generado";
import {
  BARBER_BLOG_POR_PAGINA,
  buscarPublicado,
  estaPublicado,
  paginaDelListado,
  publicados,
  relacionados,
} from "../publicados";
import { idDeEncabezado, partirEnSecciones, planDeAnuncios, tablaDeContenido, textoPlano } from "../secciones";
import {
  VARIANTES_ANUNCIO,
  hashSlug,
  letraChicaAnuncio,
  tituloAnuncio,
  urlAnuncio,
  variantesParaSlug,
} from "../anuncios";
import { articuloBlogLd } from "../jsonld";
import { BARBER_BLOG_SLUGS_RESERVADOS, type BarberBlogPost, type BarberBlogResumen } from "../tipos";
import { barberBlogSitemapPaths } from "@/lib/barber/seo";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const validar = require("../validar.cjs") as {
  validarPosts: (
    e: { archivo: string; post?: unknown; errorLectura?: string }[],
    o?: { estricto?: boolean; slugsConocidos?: Set<string> },
  ) => { archivo: string; errores: string[]; avisos: string[] }[];
  leerPosts: (a: string[]) => { archivo: string; post?: unknown; errorLectura?: string }[];
  indiceAlDia: () => boolean;
  RESERVADOS: string[];
};

const POSTS_DIR = path.join(__dirname, "..", "posts");
const FIX_DIR = path.join(__dirname, "fixtures");
/** 3 artículos completos de PRUEBA (no se publican: viven fuera de posts/). */
const FIX_ENTRADAS = validar.leerPosts(
  fs.readdirSync(FIX_DIR).filter((f) => f.endsWith(".json")).sort().map((f) => path.join(FIX_DIR, f)),
);
const FIXTURES = FIX_ENTRADAS.map((e) => e.post as BarberBlogPost);

/* ── Artículo de muestra para el validador ──────────────────────────── */

function seccion(n: number): string {
  return `## Sección ${n}\n\n${"Texto de oficio para la barbería con datos en pesos. ".repeat(30)}`;
}
function muestra(extra: Partial<BarberBlogPost> = {}): BarberBlogPost {
  return {
    slug: "guia-de-prueba",
    title: "Guía de prueba para barberías",
    metaTitle: "Guía de prueba para barberías",
    metaDescription:
      "Guía de prueba para barberías: cómo ordenar la agenda, cobrar bien y cuidar a tus clientes con WhatsApp, caja y comisiones claras en pesos mexicanos.",
    excerpt: "Una guía de prueba.",
    keyword: "guia de prueba",
    keywords: ["a", "b", "c"],
    category: "negocio",
    cluster: "prueba",
    publishAt: "2026-11-26T13:00:00Z",
    readingMinutes: 6,
    contentMd: ["Respuesta directa en dos frases.", seccion(1), seccion(2), seccion(3), seccion(4)].join("\n\n"),
    faq: [
      { q: "¿Uno?", a: "Sí." },
      { q: "¿Dos?", a: "Sí." },
      { q: "¿Tres?", a: "Sí." },
    ],
    related: ["otro-a", "otro-b", "otro-c"],
    ...extra,
  };
}
function validarUno(post: unknown, opts: { estricto?: boolean; conocidos?: string[] } = {}) {
  const slug = (post as { slug?: string }).slug ?? "x";
  const conocidos = new Set([slug, ...(opts.conocidos ?? ["otro-a", "otro-b", "otro-c"])]);
  return validar.validarPosts([{ archivo: `/x/${slug}.json`, post }], {
    estricto: opts.estricto,
    slugsConocidos: conocidos,
  })[0];
}

/* ── Validador ───────────────────────────────────────────────────────── */

test("validador: la muestra pasa sin errores", () => {
  const r = validarUno(muestra());
  assert.deepEqual(r.errores, []);
});

test("validador: los fixtures y todo lo que haya en posts/ pasan sin errores", () => {
  const res = validar.validarPosts([...FIX_ENTRADAS, ...validar.leerPosts([])]);
  assert.ok(res.length >= 3);
  for (const r of res) assert.deepEqual(r.errores, [], path.basename(r.archivo));
});

test("validador: cada regla dura da error", () => {
  const casos: [Partial<BarberBlogPost>, RegExp][] = [
    [{ metaTitle: "x".repeat(61) }, /metaTitle mide 61/],
    [{ metaDescription: "corta guia de prueba" }, /metaDescription mide/],
    [{ category: "salud" }, /category "salud"/],
    [{ publishAt: "2026-11-26 13:00" }, /publishAt/],
    [{ publishAt: "2026-11-26T13:00:00" }, /publishAt/], // sin zona
    [{ contentMd: muestra().contentMd + "\n\n<div>hola</div>" }, /HTML crudo/],
    [{ contentMd: "# Título\n\n" + muestra().contentMd }, /H1/],
    [{ contentMd: ["Intro.", seccion(1), seccion(2), seccion(3)].join("\n\n") }, /3 secciones ##/],
    [{ related: ["otro-a", "otro-b"] }, /exactamente 3/],
    [{ related: ["otro-a", "otro-b", "guia-de-prueba"] }, /sí mismo/],
    [{ faq: [{ q: "¿1?", a: "s" }] }, /faq: 3–5/],
    [{ keywords: ["solo"] }, /keywords/],
    [{ readingMinutes: 0 }, /readingMinutes/],
    [{ excerpt: "Hola <b>negritas</b>" }, /"excerpt" trae HTML/],
  ];
  for (const [cambio, re] of casos) {
    const r = validarUno(muestra(cambio));
    assert.ok(r.errores.some((e) => re.test(e)), `${JSON.stringify(cambio).slice(0, 60)} → ${r.errores.join(" | ")}`);
  }
});

test("validador: slug con formato malo, reservado, distinto del archivo o repetido", () => {
  assert.ok(validarUno(muestra({ slug: "Con-Mayus" })).errores.some((e) => /slug inválido/.test(e)));
  assert.ok(validarUno(muestra({ slug: "categoria" })).errores.some((e) => /reservado/.test(e)));
  const otro = validar.validarPosts([{ archivo: "/x/otro-nombre.json", post: muestra() }])[0];
  assert.ok(otro.errores.some((e) => /se llama "otro-nombre.json"/.test(e)));
  const dos = validar.validarPosts([
    { archivo: "/x/guia-de-prueba.json", post: muestra() },
    { archivo: "/y/guia-de-prueba.json", post: muestra() },
  ]);
  assert.ok(dos[1].errores.some((e) => /slug repetido/.test(e)));
});

test("validador: HTML dentro de un bloque de código o de `código` no cuenta", () => {
  const md = muestra().contentMd + "\n\nUsa `<br>` así.\n\n```\n<div>ejemplo</div>\n# no es h1\n```";
  assert.deepEqual(validarUno(muestra({ contentMd: md })).errores, []);
});

test("validador: related que aún no existe = aviso; con --estricto = error", () => {
  const normal = validarUno(muestra(), { conocidos: ["otro-a", "otro-b"] });
  assert.deepEqual(normal.errores, []);
  assert.ok(normal.avisos.some((a) => /otro-c/.test(a)));
  const estricto = validarUno(muestra(), { conocidos: ["otro-a", "otro-b"], estricto: true });
  assert.ok(estricto.errores.some((e) => /otro-c/.test(e)));
});

test("validador: JSON ilegible o campo con tipo equivocado", () => {
  const roto = validar.validarPosts([{ archivo: "/x/a.json", errorLectura: "Unexpected token" }])[0];
  assert.ok(roto.errores[0].startsWith("JSON ilegible"));
  const tipo = validarUno({ ...muestra(), readingMinutes: "6" });
  assert.ok(tipo.errores.some((e) => /"readingMinutes" debe ser number/.test(e)));
});

test("los slugs reservados del validador (CJS) son los de tipos.ts", () => {
  assert.deepEqual([...validar.RESERVADOS].sort(), [...BARBER_BLOG_SLUGS_RESERVADOS].sort());
});

/* ── Índice generado ─────────────────────────────────────────────────── */

test("el índice generado lista exactamente posts/ y el resumen es el mismo sin texto", () => {
  assert.ok(validar.indiceAlDia(), "corre node src/lib/barber/blog/generar-indice.cjs");
  const archivos = fs.readdirSync(POSTS_DIR).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
  assert.deepEqual(BARBER_BLOG_POSTS.map((p) => p.slug), archivos);
  assert.deepEqual(BARBER_BLOG_RESUMENES.map((p) => p.slug), archivos);
  for (const r of BARBER_BLOG_RESUMENES) {
    assert.ok(!("contentMd" in r) && !("faq" in r), `${r.slug}: el resumen no debe cargar el texto`);
    const p = BARBER_BLOG_POSTS.find((x) => x.slug === r.slug)!;
    assert.equal(r.publishAt, p.publishAt);
    assert.equal(r.title, p.title);
  }
});

/* ── Publicación programada ──────────────────────────────────────────── */

function res(slug: string, publishAt: string, extra: Partial<BarberBlogResumen> = {}): BarberBlogResumen {
  return {
    slug,
    title: slug,
    metaTitle: slug,
    metaDescription: "",
    excerpt: "",
    keyword: "",
    keywords: [],
    category: "negocio",
    cluster: "c",
    publishAt,
    readingMinutes: 5,
    related: [],
    ...extra,
  };
}

test("publishAt: solo se ve lo que ya salió; el borde exacto cuenta; una fecha ilegible nunca", () => {
  const ahora = new Date("2026-11-26T13:00:00Z");
  const posts = [
    res("pasado", "2026-11-20T13:00:00Z"),
    res("justo", "2026-11-26T13:00:00Z"),
    res("futuro", "2026-11-26T13:00:01Z"),
    res("basura", "mañana"),
  ];
  assert.deepEqual(publicados(posts, ahora).map((p) => p.slug), ["justo", "pasado"]);
  assert.equal(buscarPublicado(posts, "futuro", ahora), null, "un programado por URL directa = 404");
  assert.equal(buscarPublicado(posts, "basura", ahora), null);
  assert.equal(buscarPublicado(posts, "no-existe", ahora), null);
  assert.equal(buscarPublicado(posts, "justo", ahora)?.slug, "justo");
  assert.equal(estaPublicado(posts[2], new Date("2026-11-26T13:00:01Z")), true, "sale solo al llegar su hora");
});

test("un artículo programado a futuro no se ve antes de su hora pero sí después (página y sitemap)", () => {
  const futuro = FIXTURES.find((p) => Date.parse(p.publishAt) > Date.parse("2026-11-25T00:00:00Z"));
  assert.ok(futuro, "falta un fixture programado");
  const antes = new Date(Date.parse(futuro.publishAt) - 1000);
  const despues = new Date(Date.parse(futuro.publishAt) + 1000);
  assert.equal(buscarPublicado(FIXTURES, futuro.slug, antes), null);
  assert.equal(buscarPublicado(FIXTURES, futuro.slug, despues)?.slug, futuro.slug);
  assert.ok(!barberBlogSitemapPaths(antes, FIXTURES).some((r) => r.path.endsWith(futuro.slug)), "sitemap: futuro fuera");
  assert.ok(barberBlogSitemapPaths(despues, FIXTURES).some((r) => r.path.endsWith(futuro.slug)), "sitemap: ya publicado");
});

test("sitemap del blog: sin publicados no anuncia nada; con publicados, índice + categorías con artículos", () => {
  assert.deepEqual(barberBlogSitemapPaths(new Date("2000-01-01T00:00:00Z"), FIXTURES), []);
  const rutas = barberBlogSitemapPaths(new Date("2030-01-01T00:00:00Z"), FIXTURES).map((r) => r.path);
  assert.equal(rutas[0], "/barberias/blog");
  const cats = new Set(FIXTURES.map((p) => p.category));
  for (const c of cats) assert.ok(rutas.includes(`/barberias/blog/categoria/${c}`));
  assert.equal(rutas.filter((r) => r.startsWith("/barberias/blog/categoria/")).length, cats.size);
});

test("paginación: la 1 lleva destacado + 12; 0 artículos = página 1 vacía; fuera de rango = null", () => {
  const n = 1 + BARBER_BLOG_POR_PAGINA + 5;
  const lista = Array.from({ length: n }, (_, i) => i);
  const p1 = paginaDelListado(lista, 1)!;
  assert.equal(p1.destacado, 0);
  assert.deepEqual(p1.items, lista.slice(1, 13));
  assert.equal(p1.totalPaginas, 2);
  const p2 = paginaDelListado(lista, 2)!;
  assert.equal(p2.destacado, null);
  assert.deepEqual(p2.items, lista.slice(13));
  assert.equal(paginaDelListado(lista, 3), null);
  assert.equal(paginaDelListado(lista, 0), null);
  assert.equal(paginaDelListado(lista, 1.5), null);
  const vacia = paginaDelListado([], 1)!;
  assert.equal(vacia.destacado, null);
  assert.equal(vacia.totalPaginas, 1);
});

test("relacionados: respeta el orden de related, salta los no publicados y rellena por cluster", () => {
  const ahora = new Date("2026-11-26T00:00:00Z");
  const base = res("yo", "2026-11-01T00:00:00Z", { related: ["futuro", "b", "no-existe"], cluster: "k" });
  const posts = [
    base,
    res("b", "2026-11-02T00:00:00Z"),
    res("futuro", "2027-01-01T00:00:00Z", { cluster: "k" }),
    res("mismo-cluster", "2026-11-03T00:00:00Z", { cluster: "k" }),
    res("misma-cat", "2026-11-04T00:00:00Z", { cluster: "otro" }),
  ];
  assert.deepEqual(relacionados(base, posts, ahora).map((p) => p.slug), ["b", "mismo-cluster", "misma-cat"]);
});

/* ── Secciones y anuncios ────────────────────────────────────────────── */

test("secciones: intro + ##, ids únicos y sin acentos, y un ## dentro de código no parte", () => {
  const md = "Intro.\n\n## ¿Cuánto cobrar?\n\nA\n\n```\n## no es sección\n```\n\n### Sub\n\nB\n\n## ¿Cuánto cobrar?\n\nC";
  const s = partirEnSecciones(md);
  assert.equal(s.length, 3);
  assert.equal(s[0].titulo, null);
  assert.equal(s[1].id, "cuanto-cobrar");
  assert.equal(s[2].id, "cuanto-cobrar-2");
  assert.ok(s[1].md.includes("## no es sección"));
  assert.deepEqual(tablaDeContenido(s).map((x) => x.titulo), ["¿Cuánto cobrar?", "¿Cuánto cobrar?"]);
  assert.equal(idDeEncabezado(textoPlano("**Paso 1:** saca [tu costo](/x)")), "paso-1-saca-tu-costo");
});

test("anuncios: franja antes de la 2.ª sección ##, grande a media lectura y después", () => {
  const palabras = (n: number) => "palabra ".repeat(n);
  const md = [
    palabras(50),
    `## Uno\n\n${palabras(100)}`,
    `## Dos\n\n${palabras(100)}`,
    `## Tres\n\n${palabras(100)}`,
    `## Cuatro\n\n${palabras(100)}`,
    `## Cinco\n\n${palabras(100)}`,
    `## Seis\n\n${palabras(100)}`,
  ].join("\n\n");
  const s = partirEnSecciones(md);
  const plan = planDeAnuncios(s);
  assert.equal(s[plan.franja].titulo, "Dos");
  // 650 palabras: la mitad (325) cae donde empieza «Cuatro» (350) mejor que «Tres» (250).
  assert.equal(s[plan.grande].titulo, "Cuatro");
  assert.ok(plan.grande > plan.franja + 1, "al menos una sección entre los dos");
});

test("anuncios: artículo sin intro ni secciones suficientes → los que no caben van al final", () => {
  const una = partirEnSecciones("## Única\n\nTexto");
  assert.deepEqual(planDeAnuncios(una), { franja: una.length, grande: una.length });
  const dos = partirEnSecciones("Intro\n\n## A\n\nx\n\n## B\n\ny");
  const p = planDeAnuncios(dos);
  assert.equal(dos[p.franja].titulo, "B");
  assert.equal(p.grande, dos.length);
});

const t = makeBarberT(getBarberDict("es"), "barber.landing");

function pintar(post: BarberBlogPost, from = "$199", planDelBot: string | null = null): string {
  return renderToStaticMarkup(
    createElement(ArticuloCuerpo, {
      t,
      slug: post.slug,
      titulo: post.title,
      secciones: partirEnSecciones(post.contentMd),
      from,
      planDelBot,
    }),
  );
}

test("render: cada artículo lleva EXACTAMENTE 2 anuncios en su lugar", () => {
  for (const post of FIXTURES) {
    const html = pintar(post);
    assert.equal((html.match(/data-anuncio="/g) ?? []).length, 2, post.slug);
    const h2 = [...html.matchAll(/<h2 id="([^"]+)"/g)].map((m) => m.index!);
    const franja = html.indexOf('data-anuncio="franja"');
    const grande = html.indexOf('data-anuncio="grande"');
    assert.ok(h2.length >= 4);
    assert.ok(franja > h2[0] && franja < h2[1], `${post.slug}: franja justo antes de la 2.ª sección`);
    assert.ok(grande > h2[1], `${post.slug}: el grande va después de la 2.ª sección`);
    // Nada de HTML del texto se cuela, y el precio sale del parámetro.
    assert.ok(html.includes("Tu barbería en control desde $199 al mes"));
    assert.ok(html.includes("Más IVA"));
  }
});

test("render: sin planes el anuncio no inventa precio", () => {
  const html = pintar(FIXTURES[0], "");
  assert.ok(!/desde \$/.test(html));
  assert.ok(html.includes("Tu barbería en control"));
});

test("render: el HTML crudo de un Markdown NO se pinta", () => {
  const post = { ...FIXTURES[0], contentMd: FIXTURES[0].contentMd + "\n\n<script>alert(1)</script><img src=x onerror=alert(1)>" };
  const html = pintar(post);
  assert.ok(!html.includes("<script>alert"));
  assert.ok(!html.includes("onerror"));
});

/* ── UTM y variantes ─────────────────────────────────────────────────── */

test("utm: /barberias?utm…#precios con slug, posición y variante", () => {
  const u = urlAnuncio("como-pagar-comisiones-a-tus-barberos", "grande", "caja");
  assert.equal(
    u,
    "/barberias?utm_source=blog&utm_medium=anuncio&utm_campaign=como-pagar-comisiones-a-tus-barberos&utm_content=grande-caja#precios",
  );
  const url = new URL(u, "https://dalecontrol.com");
  assert.equal(url.pathname, "/barberias");
  assert.equal(url.hash, "#precios");
  assert.equal(url.searchParams.get("utm_source"), "blog");
  assert.equal(url.searchParams.get("utm_medium"), "anuncio");
});

test("render: los dos enlaces de anuncio llevan la utm del artículo", () => {
  const post = FIXTURES[0];
  const html = pintar(post);
  const hrefs = [...html.matchAll(/href="(\/barberias\?[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
  assert.equal(hrefs.length, 2);
  const v = variantesParaSlug(post.slug);
  assert.deepEqual(hrefs.sort(), [urlAnuncio(post.slug, "franja", v.franja.id), urlAnuncio(post.slug, "grande", v.grande.id)].sort());
  assert.ok(html.includes("https://wa.me/529994387769?text="), "WhatsApp a DaleControl");
});

test("variantes: estables por slug, distintas entre sí y las 6 se usan", () => {
  assert.ok(VARIANTES_ANUNCIO.length >= 4 && VARIANTES_ANUNCIO.length <= 6);
  const usadas = new Set<string>();
  for (let i = 0; i < 300; i++) {
    const slug = `articulo-${i}`;
    const a = variantesParaSlug(slug);
    const b = variantesParaSlug(slug);
    assert.deepEqual(a, b);
    assert.notEqual(a.franja.id, a.grande.id);
    usadas.add(a.franja.id).add(a.grande.id);
  }
  assert.equal(usadas.size, VARIANTES_ANUNCIO.length);
  assert.equal(hashSlug("abc"), hashSlug("abc"));
});

test("letra chica: + IVA y el plan del bot cuando no es el más barato", () => {
  assert.match(letraChicaAnuncio("$199", null), /IVA/);
  assert.match(letraChicaAnuncio("$199", "Pro"), /desde el plan Pro/);
  assert.equal(tituloAnuncio("$199"), "Tu barbería en control desde $199 al mes");
});

/* ── JSON-LD ─────────────────────────────────────────────────────────── */

test("JSON-LD: Article + BreadcrumbList + FAQPage con los textos del acordeón", () => {
  const post = FIXTURES[0];
  const ld = articuloBlogLd(post, { imagen: `/barberias/blog/${post.slug}/opengraph-image` }) as {
    "@graph": Record<string, unknown>[];
  };
  const tipos = ld["@graph"].map((n) => n["@type"]);
  assert.deepEqual(tipos, ["Article", "BreadcrumbList", "FAQPage"]);
  const art = ld["@graph"][0] as Record<string, unknown>;
  assert.equal(art.datePublished, post.publishAt);
  assert.equal(art.inLanguage, "es-MX");
  assert.ok(String((art.image as string[])[0]).startsWith("http"));
  const migas = (ld["@graph"][1] as { itemListElement: { position: number; item: string }[] }).itemListElement;
  assert.deepEqual(migas.map((m) => m.position), [1, 2, 3, 4]);
  assert.ok(migas[3].item.endsWith(`/barberias/blog/${post.slug}`));
  const faq = (ld["@graph"][2] as { mainEntity: { name: string; acceptedAnswer: { text: string } }[] }).mainEntity;
  assert.deepEqual(faq.map((q) => q.name), post.faq.map((f) => f.q));
  assert.deepEqual(faq.map((q) => q.acceptedAnswer.text), post.faq.map((f) => f.a));
  // Nunca un tipo médico en el vertical.
  assert.ok(!/Medical|Dentist|Physician/.test(JSON.stringify(ld)));
});

test("JSON-LD: sin preguntas no hay FAQPage, y el serializador escapa «<»", () => {
  const post = { ...FIXTURES[0], faq: [], title: "Hola </script><b>" };
  const ld = articuloBlogLd(post, { imagen: "/x" }) as { "@graph": { "@type": string }[] };
  assert.ok(!ld["@graph"].some((n) => n["@type"] === "FAQPage"));
  assert.ok(!serializeBarberJsonLd(ld).includes("</script>"));
});

/* ── Miniatura del listado ───────────────────────────────────────────── */

test("miniatura: HTML+CSS decorativo, sin imágenes, tono por categoría y patrón estable por slug", () => {
  const post = FIXTURES[0];
  const a = renderToStaticMarkup(createElement(PortadaBlog, { post }));
  const b = renderToStaticMarkup(createElement(PortadaBlog, { post }));
  assert.equal(a, b, "misma miniatura para el mismo artículo");
  assert.ok(a.includes('aria-hidden="true"'));
  assert.ok(a.includes(`data-cat="${post.category}"`));
  assert.match(a, /dcbb-cover--p[012]/);
  assert.ok(!/<img|url\(/.test(a), "ni una petición de imagen");
});

test("validador: keyword por palabras (sin acentos, con preposiciones y plural) y palabras como validar-post.py", () => {
  const v = validar as unknown as { keywordEnTexto: (k: string, t: string) => boolean; contarPalabras: (md: string) => number };
  assert.equal(v.keywordEnTexto("agenda online barberia", "Agenda online para barbería: cómo funciona."), true);
  assert.equal(v.keywordEnTexto("tijeras de barbero", "Tijera para barberos: cuál comprar."), true);
  assert.equal(v.keywordEnTexto("whatsapp api negocio", "WhatsApp API o Business para tu barbería."), false);
  assert.equal(v.contarPalabras("| Plantones | $1,600 |\n|---|---|\n¿Cuánto cuesta?"), 5);
});

test("render: una lista de tareas «- [ ]» sale como checklist sin <input>", () => {
  const html = renderToStaticMarkup(createElement(BarberBlogMarkdown, { md: "- [ ] uno\n- [x] dos" }));
  assert.ok(!html.includes("<input"));
  assert.ok(html.includes('class="contains-task-list"'));
  assert.equal((html.match(/class="task-list-item"/g) ?? []).length, 2);
});

test("render: un enlace a un artículo todavía programado sale como texto (no 404); los demás, enlace", () => {
  const md = "Lee [lo publicado](/barberias/blog/ya-salio) y [lo que viene](/barberias/blog/aun-no#x), la [categoría](/barberias/blog/categoria/negocio) y [la portada](/barberias).";
  const vivos = new Set(["ya-salio"]);
  const html = renderToStaticMarkup(createElement(BarberBlogMarkdown, { md, enlaceVivo: (s: string) => vivos.has(s) }));
  assert.ok(html.includes('<a href="/barberias/blog/ya-salio">lo publicado</a>'));
  assert.ok(!html.includes('href="/barberias/blog/aun-no'));
  assert.ok(html.includes('<span data-pronto="aun-no">lo que viene</span>'));
  assert.ok(html.includes('href="/barberias/blog/categoria/negocio"'));
  assert.ok(html.includes('href="/barberias"'));
  // Sin la función (vista previa, pruebas) todo enlace se respeta.
  assert.ok(renderToStaticMarkup(createElement(BarberBlogMarkdown, { md })).includes('href="/barberias/blog/aun-no#x"'));
});
