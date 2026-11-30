/**
 * ws1-t1 · Centro de Ayuda DaleControl — reglas puras, SEO y generador de SQL.
 *
 * Run: npm run test:ayuda
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  agruparPorCapitulo,
  aArticulo,
  coincide,
  compararArticulos,
  esSlugAyuda,
  ligaInterna,
  vecinos,
  type AyudaTarjeta,
} from "@/lib/ayuda/tipos";
import { extraerPasos, extraerPreguntas, idDeYoutube, primeraImagen, textoPlano } from "@/lib/ayuda/contenido";
import { breadcrumbArticuloLd, faqLd, howToLd, metadataArticulo, metadataIndice, techArticleLd, tituloSeo } from "@/lib/ayuda/seo";
import { etiquetaDolar, importarArticulo, separarFrontmatter, sqlDeArticulo, sqlDeArticulos } from "@/lib/ayuda/importar";
import { AyudaMarkdown } from "@/components/ayuda/markdown";

const IMG = "https://nyvcwjdpwxzqlwjwjimv.supabase.co/storage/v1/object/public/blog/ayuda/agenda-nueva-cita.webp";

// Un .md con el formato EXACTO del contrato (CONTRATO-ARTICULOS.md).
const MD = `---
numero: "1.2"                 # texto; orden = capítulo y punto
capitulo: 1
capituloTitulo: "Bienvenida y primeros pasos"
slug: "agendar-tu-primera-cita"
titulo: "Agenda tu primera cita"
metaTitle: "Cómo agendar una cita en el software dental DaleControl"
metaDescription: "Aprende a agendar tu primera cita en DaleControl, el software para clínicas dentales: elige paciente, doctor y horario en menos de un minuto."
keywords: ["agenda dental", "agendar cita dentista", "software para clínicas dentales", "DaleControl"]
resumen: "Agenda una cita en tres pasos: paciente, doctor y horario."
video: "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
actualizado: "2026-11-24"
---

Con la agenda organizas el día de tu clínica.

## Pasos

1. Abre **Agenda** en el menú.
   ![Botón Nueva cita en la agenda del software dental](${IMG})
2. Pulsa [Nueva cita](/ayuda/agenda) y elige al paciente.
3. Elige doctor y horario y guarda.

> **Consejo:** arrastra la cita para moverla de hora.

> Una cita normal, sin aviso.

## Preguntas frecuentes

### ¿Puedo agendar dos citas a la misma hora?
Sí, si son con doctores distintos.

### ¿Se le avisa al paciente?
Sí, por WhatsApp, si tienes los recordatorios encendidos.
`;

function tarjeta(p: Partial<AyudaTarjeta> & { slug: string; numero: string }): AyudaTarjeta {
  const [c, o] = p.numero.split(".").map(Number);
  return {
    capitulo: c,
    capituloTitulo: `Capítulo ${c}`,
    titulo: p.slug,
    resumen: "",
    keywords: [],
    orden: o,
    conVideo: false,
    updatedAt: "2026-11-24T00:00:00.000Z",
    ...p,
  };
}

// ── Orden, capítulos y vecinos ──────────────────────────────────────────

test("orden de lectura: 1.9 antes que 1.10 (no es decimal) y por capítulo", () => {
  const t = [tarjeta({ slug: "b", numero: "1.10" }), tarjeta({ slug: "c", numero: "2.0" }), tarjeta({ slug: "a", numero: "1.9" }), tarjeta({ slug: "z", numero: "1.0" })];
  const orden = t.slice().sort(compararArticulos).map((x) => x.numero);
  assert.deepEqual(orden, ["1.0", "1.9", "1.10", "2.0"]);
  const caps = agruparPorCapitulo(t);
  assert.deepEqual(caps.map((c) => [c.capitulo, c.articulos.map((a) => a.numero)]), [[1, ["1.0", "1.9", "1.10"]], [2, ["2.0"]]]);
  assert.equal(vecinos(t, "b").anterior?.slug, "a");
  assert.equal(vecinos(t, "b").siguiente?.slug, "c", "el siguiente cruza de capítulo");
  assert.equal(vecinos(t, "z").anterior, null);
  assert.equal(vecinos(t, "no-existe").siguiente, null);
});

test("buscador: sin acentos, por palabras, en título/resumen/keywords/número", () => {
  const t = tarjeta({ slug: "x", numero: "3.1", titulo: "Configuración de la clínica", resumen: "Logo y horarios", keywords: ["CFDI"] });
  assert.ok(coincide(t, "configuracion"));
  assert.ok(coincide(t, "HORARIOS logo"));
  assert.ok(coincide(t, "cfdi"));
  assert.ok(coincide(t, "3.1"));
  assert.ok(coincide(t, "   "), "consulta vacía = todo");
  assert.equal(coincide(t, "whatsapp"), false);
});

test("slugs: misma regla que el CHECK de la tabla", () => {
  assert.ok(esSlugAyuda("agendar-tu-primera-cita"));
  for (const malo of ["", "Con-Mayus", "-guion", "doble--guion", "acentuación", "a/b", "x".repeat(91), 7 as unknown as string]) {
    assert.equal(esSlugAyuda(malo), false, String(malo));
  }
});

test("dentro del panel las ligas /ayuda/<slug> se quedan en el panel", () => {
  assert.equal(ligaInterna("/ayuda/agenda", "/dashboard/ayuda"), "/dashboard/ayuda/agenda");
  assert.equal(ligaInterna("/ayuda", "/dashboard/ayuda"), "/dashboard/ayuda");
  assert.equal(ligaInterna("/ayuda#capitulo-2", "/dashboard/ayuda"), "/dashboard/ayuda#capitulo-2");
  assert.equal(ligaInterna("/ayudante", "/dashboard/ayuda"), "/ayudante", "no confunde prefijos");
  assert.equal(ligaInterna("/ayuda/agenda", "/ayuda"), "/ayuda/agenda");
});

// ── Cuerpo: video, pasos, preguntas ─────────────────────────────────────

test("video: watch, youtu.be, shorts y embed; nada que no sea YouTube", () => {
  assert.equal(idDeYoutube("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10"), "dQw4w9WgXcQ");
  assert.equal(idDeYoutube("https://youtu.be/dQw4w9WgXcQ?si=abc"), "dQw4w9WgXcQ");
  assert.equal(idDeYoutube("https://youtube.com/shorts/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(idDeYoutube("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(idDeYoutube("https://vimeo.com/123"), null);
  assert.equal(idDeYoutube("javascript:alert(1)"), null);
  assert.equal(idDeYoutube("https://www.youtube.com/watch?v=<script>"), null);
  assert.equal(idDeYoutube(""), null);
});

test("pasos: la lista numerada de «## Pasos», con la imagen de cada paso", () => {
  const { cuerpo } = separarFrontmatter(MD);
  const pasos = extraerPasos(cuerpo);
  assert.equal(pasos.length, 3);
  assert.equal(pasos[0].texto, "Abre Agenda en el menú.");
  assert.equal(pasos[0].imagen, IMG);
  assert.equal(pasos[1].texto, "Pulsa Nueva cita y elige al paciente.");
  assert.equal(pasos[1].imagen, null);
  assert.equal(pasos[2].posicion, 3);
  // «Cómo …» también cuenta; una sección sin lista numerada, no.
  assert.equal(extraerPasos("## Cómo cobrar\n\n1. Abre Caja.\n2. Cobra.").length, 2);
  assert.deepEqual(extraerPasos("## Pasos\n\n- uno\n- dos"), []);
  assert.deepEqual(extraerPasos("Sin secciones.\n\n1. suelto"), []);
  // Una lista dentro de un bloque de código no son pasos.
  assert.deepEqual(extraerPasos("## Pasos\n\n```\n1. no\n```"), []);
});

test("preguntas frecuentes: cada ### con su respuesta", () => {
  const { cuerpo } = separarFrontmatter(MD);
  const faq = extraerPreguntas(cuerpo);
  assert.deepEqual(faq, [
    { pregunta: "¿Puedo agendar dos citas a la misma hora?", respuesta: "Sí, si son con doctores distintos." },
    { pregunta: "¿Se le avisa al paciente?", respuesta: "Sí, por WhatsApp, si tienes los recordatorios encendidos." },
  ]);
  assert.deepEqual(extraerPreguntas("## Preguntas frecuentes\n\n### ¿Sin respuesta?\n"), []);
  assert.deepEqual(extraerPreguntas("## Otra cosa\n\n### ¿x?\nsí"), []);
  assert.equal(textoPlano("**Hola** [liga](/x) `c` ![i](y)"), "Hola liga c");
  assert.equal(primeraImagen(cuerpo), IMG);
});

// ── SEO ─────────────────────────────────────────────────────────────────

function articuloDe(md: string) {
  const r = importarArticulo(md, "prueba.md");
  assert.deepEqual(r.errores, []);
  const a = r.articulo!;
  return aArticulo({
    ...a,
    createdAt: new Date("2026-11-24T10:00:00Z"),
    updatedAt: new Date("2026-11-25T10:00:00Z"),
  });
}

test("metadata del artículo: title ≤ 60 SIN la plantilla del layout, canonical, OG y keywords", () => {
  const a = articuloDe(MD);
  const m = metadataArticulo(a);
  assert.deepEqual(m.title, { absolute: "Cómo agendar una cita en el software dental DaleControl" });
  assert.ok((m.title as { absolute: string }).absolute.length <= 60);
  assert.equal(m.alternates?.canonical, "https://www.dalecontrol.com/ayuda/agendar-tu-primera-cita");
  assert.equal(m.description, a.metaDescription);
  assert.deepEqual(m.keywords, a.keywords);
  assert.equal((m.openGraph as { locale: string }).locale, "es_MX");
  assert.equal((m.openGraph as { type: string }).type, "article");
  assert.deepEqual(m.robots, { index: true, follow: true });
  // Un metaTitle largo se recorta sin partir palabras.
  assert.ok(tituloSeo({ metaTitle: "palabra ".repeat(20), titulo: "x" }).length <= 60);
  const i = metadataIndice();
  assert.equal(i.alternates?.canonical, "https://www.dalecontrol.com/ayuda");
  assert.ok((i.title as { absolute: string }).absolute.length <= 60);
});

test("JSON-LD: TechArticle + BreadcrumbList siempre; HowTo y FAQPage solo si el cuerpo los trae", () => {
  const a = articuloDe(MD);
  const art = techArticleLd(a);
  assert.equal(art["@type"], "TechArticle");
  assert.equal(art.inLanguage, "es-MX");
  assert.equal(art.datePublished, "2026-11-24T10:00:00.000Z");
  assert.equal(art.dateModified, "2026-11-25T10:00:00.000Z");
  assert.deepEqual(art.image, [IMG]);
  assert.equal("video" in art, false, "sin VideoObject incompleto (Google pide uploadDate)");

  const migas = breadcrumbArticuloLd(a);
  assert.deepEqual(migas.itemListElement.map((x) => x.name), ["Centro de Ayuda", "Bienvenida y primeros pasos", "Agenda tu primera cita"]);
  assert.deepEqual(migas.itemListElement.map((x) => x.position), [1, 2, 3]);
  // La miga del capítulo regresa a su CATEGORÍA (rediseño por categorías).
  assert.equal(migas.itemListElement[1].item, "https://www.dalecontrol.com/ayuda/c/bienvenida-y-primeros-pasos");

  const how = howToLd(a)!;
  assert.equal(how["@type"], "HowTo");
  assert.equal(how.step.length, 3);
  assert.equal(how.step[0].url, "https://www.dalecontrol.com/ayuda/agendar-tu-primera-cita#paso-1");
  assert.equal((how.step[0] as { image?: string }).image, IMG);

  const faq = faqLd(a)!;
  assert.equal(faq["@type"], "FAQPage");
  assert.equal(faq.mainEntity.length, 2);
  assert.equal(faq.mainEntity[0].acceptedAnswer.text, "Sí, si son con doctores distintos.");

  const simple = articuloDe(MD.replace(/## Pasos[\s\S]*$/, "Nada más.\n"));
  assert.equal(howToLd(simple), null);
  assert.equal(faqLd(simple), null);
});

// ── Render del markdown (servidor) ──────────────────────────────────────

test("el markdown se pinta en el servidor: anclas de pasos, aviso, sin HTML crudo", () => {
  const { cuerpo } = separarFrontmatter(MD);
  const html = renderToStaticMarkup(createElement(AyudaMarkdown, { content: cuerpo + "\n<script>alert(1)</script>\n", base: "/ayuda" }));
  assert.match(html, /<h2 id="pasos">Pasos<\/h2>/);
  assert.match(html, /<li id="paso-1">/);
  assert.match(html, /<li id="paso-3">/);
  assert.match(html, /<h2 id="preguntas-frecuentes">/);
  assert.match(html, /class="cda-aviso cda-aviso--consejo"/);
  assert.equal((html.match(/cda-aviso--/g) ?? []).length, 1, "la cita sin «Consejo:» no es aviso");
  assert.match(html, /<img src="https:\/\/nyvcwjdpwxzqlwjwjimv[^"]+" alt="Botón Nueva cita[^"]*" loading="lazy"/);
  assert.equal(html.includes("<script"), false);
  assert.match(html, /href="\/ayuda\/agenda"/);

  const panel = renderToStaticMarkup(createElement(AyudaMarkdown, { content: cuerpo, base: "/dashboard/ayuda" }));
  assert.match(panel, /href="\/dashboard\/ayuda\/agenda"/);
});

// ── Generador de SQL ────────────────────────────────────────────────────

test("importar: el .md del contrato pasa; errores claros cuando no", () => {
  const r = importarArticulo(MD, "1-2.md");
  assert.deepEqual(r.errores, []);
  assert.equal(r.articulo!.numero, "1.2");
  assert.equal(r.articulo!.orden, 2);
  assert.equal(r.articulo!.status, "published");
  assert.equal(r.articulo!.muestra, false);
  assert.deepEqual(r.articulo!.keywords.length, 4);
  assert.equal(r.articulo!.contentMd.startsWith("Con la agenda"), true);

  const malo = importarArticulo(MD.replace('slug: "agendar-tu-primera-cita"', 'slug: "Con Espacios"').replace('capitulo: 1', 'capitulo: 2'), "malo.md");
  assert.equal(malo.articulo, null);
  assert.ok(malo.errores.some((e) => e.includes("slug")));
  assert.ok(malo.errores.some((e) => e.includes("no coincide")));
  const largo = importarArticulo(MD.replace(/metaTitle: ".*"/, `metaTitle: "${"x".repeat(61)}"`), "largo.md");
  assert.ok(largo.errores.some((e) => e.includes("metaTitle")));
  const video = importarArticulo(MD.replace(/video: ".*"/, 'video: "https://vimeo.com/1"'), "v.md");
  assert.ok(video.errores.some((e) => e.includes("video")));
  assert.deepEqual(importarArticulo(MD.replace(/video: ".*"/, 'video: ""'), "sin.md").articulo!.video, null);
  assert.ok(importarArticulo("sin frontmatter", "x.md").errores[0].includes("frontmatter"));
  const muestra = importarArticulo(MD.replace("---\n\n", 'muestra: true\nstatus: "draft"\n---\n\n'), "m.md");
  assert.equal(muestra.articulo!.muestra, true);
  assert.equal(muestra.articulo!.status, "draft");
});

test("SQL: dollar-quoting con etiqueta que no aparece en el contenido, ON CONFLICT por slug", () => {
  const a = importarArticulo(MD, "1-2.md").articulo!;
  const sql = sqlDeArticulo(a);
  const tag = /\$ayuda_[0-9a-f]{8}\$/.exec(sql)![0];
  assert.ok(sql.includes(`${tag}agendar-tu-primera-cita${tag}`));
  assert.match(sql, /ON CONFLICT \("slug"\) DO UPDATE SET/);
  assert.match(sql, /ARRAY\[\$ayuda_[0-9a-f]{8}\$agenda dental\$ayuda_[0-9a-f]{8}\$, /);
  assert.equal(sql, sqlDeArticulo(a), "determinista: el mismo .md da el mismo SQL");
  // El contenido no puede cerrar el literal.
  const tramposo = { ...a, contentMd: `texto con ${tag} dentro` };
  const otro = sqlDeArticulo(tramposo);
  const tag2 = /\$ayuda_[0-9a-f]{8}\$/.exec(otro.slice(otro.indexOf("VALUES")))![0];
  assert.notEqual(tag2, tag);
  assert.equal(etiquetaDolar(["sin nada"]).startsWith("$ayuda_"), true);
  // Script entero: transacción y slugs repetidos rechazados.
  const todo = sqlDeArticulos([a], "prueba");
  assert.match(todo, /^-- ═/);
  assert.match(todo, /\nBEGIN;\n[\s\S]*\nCOMMIT;\n/);
  assert.throws(() => sqlDeArticulos([a, a], "x"), /repetidos/);
});
