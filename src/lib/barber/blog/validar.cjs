#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════════════
   VALIDADOR de los artículos del blog de /barberias.

   Uso (desde la raíz del repo):
     node src/lib/barber/blog/validar.cjs                 # todos los posts/
     node src/lib/barber/blog/validar.cjs mi-slug.json    # solo esos
     node src/lib/barber/blog/validar.cjs --estricto      # avisos = errores

   Exit 0 → sin errores (puede haber avisos). Exit 1 → algún error.

   ERRORES (siempre): JSON roto, campo que falta o con tipo equivocado,
   slug con formato malo / reservado / distinto del nombre del archivo /
   repetido, metaTitle > 60, metaDescription fuera de 140–155, category
   que no es una de las 7, publishAt que no es ISO 8601 con zona, HTML
   crudo o un H1 en contentMd, menos de 4 secciones `##`, faq fuera de 3–5,
   related que no son 3 slugs válidos o que se apuntan a sí mismos.

   AVISOS (errores con --estricto): related o enlaces internos
   /barberias/blog/<slug> que aún no existen en posts/ (la redacción va en
   paralelo y el artículo vecino puede no estar escrito todavía; en el
   sitio se saltan solos), palabras fuera de 1,100–1,800, la keyword que no
   aparece en la metaDescription, «DaleControl Barber» más de 2 veces, y el
   índice generado desactualizado (→ correr generar-indice.cjs).

   Sin dependencias: solo fs + path. Exporta `validarPosts` para las pruebas.
   ═══════════════════════════════════════════════════════════════════════ */
"use strict";

const fs = require("fs");
const path = require("path");

const DIR = __dirname;
const POSTS_DIR = path.join(DIR, "posts");
const CATEGORIAS = require("./categorias.json").map((c) => c.slug);
const RESERVADOS = ["categoria", "pagina", "rss.xml", "opengraph-image", "twitter-image"];

const RE_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// ISO 8601 con fecha, hora y zona (Z o ±hh:mm): sin zona cada servidor lo
// leería en su hora local y el artículo saldría a otra hora.
const RE_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
// Cualquier etiqueta HTML (abre, cierra o autocierra) o comentario.
const RE_HTML = /<\/?[a-zA-Z][a-zA-Z0-9-]*(\s[^<>]*)?\/?>|<!--/;
const RE_H1 = /^\s{0,3}#(?!#)\s/;
const RE_H2 = /^##(?!#)\s+\S/;
const RE_VALLA = /^\s{0,3}(```|~~~)/;
const RE_ENLACE_BLOG = /\]\(\/barberias\/blog\/([a-z0-9-]+)\/?(#[^)]*)?\)/g;

const CAMPOS = {
  slug: "string",
  title: "string",
  metaTitle: "string",
  metaDescription: "string",
  excerpt: "string",
  keyword: "string",
  keywords: "array",
  category: "string",
  cluster: "string",
  publishAt: "string",
  readingMinutes: "number",
  contentMd: "string",
  faq: "array",
  related: "array",
};

function tipoDe(v) {
  if (Array.isArray(v)) return "array";
  if (v === null) return "null";
  return typeof v;
}

/** Líneas de contentMd FUERA de bloques de código. */
function lineasFueraDeCodigo(md) {
  const out = [];
  let valla = null;
  for (const linea of md.replace(/\r\n?/g, "\n").split("\n")) {
    const v = linea.match(RE_VALLA);
    if (v) {
      if (valla === null) valla = v[1];
      else if (v[1] === valla) valla = null;
      continue;
    }
    if (valla === null) out.push(linea);
  }
  return out;
}

/**
 * Palabras como las cuenta el validador del trabajo (validar-post.py,
 * `re.findall(r'\w+')`): tokens de letras/dígitos Unicode. Así los dos
 * validadores dan el mismo número para el mismo artículo.
 */
function contarPalabras(md) {
  return (md.match(/[\p{L}\p{N}_]+/gu) || []).length;
}

const VACIAS = new Set(["de", "del", "la", "las", "el", "los", "en", "para", "por", "con", "un", "una", "y", "o", "a", "al", "tu", "mi", "que", "como", "vs"]);

/**
 * ¿La metaDescription trae la keyword? Por palabras significativas, sin
 * acentos y tolerando preposiciones en medio y plural/singular: «agenda
 * online barberia» SÍ está en «Agenda online para barbería: …».
 */
function keywordEnTexto(keyword, texto) {
  const raiz = (w) => w.replace(/(es|s)$/, "");
  const palabras = new Set((sinAcentos(texto).match(/[a-z0-9ñ]+/g) || []).map(raiz));
  const clave = (sinAcentos(keyword).match(/[a-z0-9ñ]+/g) || []).filter((w) => !VACIAS.has(w)).map(raiz);
  return clave.length > 0 && clave.every((w) => palabras.has(w));
}

function sinAcentos(s) {
  return String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/**
 * Valida una lista de artículos ya leídos.
 * @param {{archivo: string, post?: any, errorLectura?: string}[]} entradas
 * @param {{estricto?: boolean, slugsConocidos?: Set<string>}} [opts]
 *   slugsConocidos: los slugs de TODOS los posts/ (para related y enlaces);
 *   por defecto, los de `entradas`.
 * @returns {{archivo: string, errores: string[], avisos: string[]}[]}
 */
function validarPosts(entradas, opts = {}) {
  const conocidos =
    opts.slugsConocidos ||
    new Set(entradas.filter((e) => e.post && typeof e.post.slug === "string").map((e) => e.post.slug));
  const vistos = new Map();
  const res = [];

  for (const e of entradas) {
    const errores = [];
    const avisos = [];
    res.push({ archivo: e.archivo, errores, avisos });
    if (e.errorLectura) {
      errores.push(`JSON ilegible: ${e.errorLectura}`);
      continue;
    }
    const p = e.post;
    if (!p || tipoDe(p) !== "object") {
      errores.push("el archivo no es un objeto JSON");
      continue;
    }

    for (const [campo, tipo] of Object.entries(CAMPOS)) {
      if (!(campo in p)) errores.push(`falta el campo "${campo}"`);
      else if (tipoDe(p[campo]) !== tipo) errores.push(`"${campo}" debe ser ${tipo} (es ${tipoDe(p[campo])})`);
    }
    for (const extra of Object.keys(p)) {
      if (!(extra in CAMPOS)) avisos.push(`campo desconocido "${extra}" (se ignora)`);
    }
    if (errores.length) continue;

    // slug
    if (!RE_SLUG.test(p.slug) || p.slug.length > 80) errores.push(`slug inválido "${p.slug}" (minúsculas, números y guiones; máx. 80)`);
    if (RESERVADOS.includes(p.slug)) errores.push(`slug reservado "${p.slug}" (lo ocupa una ruta del blog)`);
    const nombre = path.basename(e.archivo, ".json");
    if (nombre !== p.slug) errores.push(`el archivo se llama "${nombre}.json" pero el slug es "${p.slug}"`);
    if (vistos.has(p.slug)) errores.push(`slug repetido "${p.slug}" (también en ${vistos.get(p.slug)})`);
    else vistos.set(p.slug, e.archivo);

    // textos
    for (const campo of ["title", "metaTitle", "metaDescription", "excerpt", "keyword", "cluster"]) {
      if (!p[campo].trim()) errores.push(`"${campo}" está vacío`);
      if (RE_HTML.test(p[campo])) errores.push(`"${campo}" trae HTML`);
    }
    if (p.metaTitle.length > 60) errores.push(`metaTitle mide ${p.metaTitle.length} (máx. 60)`);
    const md = p.metaDescription.length;
    if (md < 140 || md > 155) errores.push(`metaDescription mide ${md} (140–155)`);
    if (p.title.length > 110) avisos.push(`title mide ${p.title.length}: Google lo corta (≤ 110 en el JSON-LD)`);
    if (!RE_SLUG.test(p.cluster)) errores.push(`cluster inválido "${p.cluster}" (mismo formato que un slug)`);
    if (p.keyword.trim() && !keywordEnTexto(p.keyword, p.metaDescription)) {
      avisos.push(`la keyword "${p.keyword}" no aparece en la metaDescription`);
    }
    if (p.keywords.length < 3 || p.keywords.length > 6 || p.keywords.some((k) => typeof k !== "string" || !k.trim())) {
      errores.push(`keywords: 3–6 textos (hay ${p.keywords.length})`);
    }

    // categoría
    if (!CATEGORIAS.includes(p.category)) errores.push(`category "${p.category}" no es una de: ${CATEGORIAS.join(" | ")}`);

    // fecha
    if (!RE_ISO.test(p.publishAt) || Number.isNaN(Date.parse(p.publishAt))) {
      errores.push(`publishAt "${p.publishAt}" no es ISO 8601 con zona (ej. 2026-11-26T13:00:00Z)`);
    }

    if (!Number.isInteger(p.readingMinutes) || p.readingMinutes < 1 || p.readingMinutes > 60) {
      errores.push(`readingMinutes debe ser entero 1–60 (es ${p.readingMinutes})`);
    }

    // contenido
    const lineas = lineasFueraDeCodigo(p.contentMd);
    const conHtml = lineas.find((l) => RE_HTML.test(l.replace(/`[^`]*`/g, "")));
    if (conHtml) errores.push(`contentMd trae HTML crudo: «${conHtml.trim().slice(0, 70)}»`);
    const h1 = lineas.find((l) => RE_H1.test(l));
    if (h1) errores.push(`contentMd trae un H1 («${h1.trim().slice(0, 60)}»): el título ya es el H1, usa ##`);
    const h2 = lineas.filter((l) => RE_H2.test(l)).length;
    if (h2 < 4) errores.push(`contentMd tiene ${h2} secciones ## (mínimo 4)`);
    if (lineas.length && RE_H2.test(lineas.find((l) => l.trim()) || "")) {
      avisos.push("contentMd arranca con ##: el primer párrafo debe responder la búsqueda");
    }
    const palabras = contarPalabras(p.contentMd);
    if (palabras < 1100 || palabras > 1800) avisos.push(`contentMd tiene ~${palabras} palabras (1,100–1,800)`);
    const marca = (p.contentMd.match(/DaleControl Barber/g) || []).length;
    if (marca > 2) avisos.push(`«DaleControl Barber» aparece ${marca} veces en el cuerpo (máx. 2)`);
    if (/\(javascript:/i.test(p.contentMd)) errores.push("contentMd trae un enlace javascript:");
    for (const m of p.contentMd.matchAll(RE_ENLACE_BLOG)) {
      const destino = m[1];
      if (destino === "categoria" || destino === "pagina") continue;
      if (!conocidos.has(destino)) avisos.push(`enlace a /barberias/blog/${destino}, que aún no existe en posts/`);
    }

    // faq
    if (p.faq.length < 3 || p.faq.length > 5) errores.push(`faq: 3–5 preguntas (hay ${p.faq.length})`);
    p.faq.forEach((f, i) => {
      if (!f || typeof f.q !== "string" || typeof f.a !== "string" || !f.q.trim() || !f.a.trim()) {
        errores.push(`faq[${i}] necesita "q" y "a" con texto`);
      } else if (RE_HTML.test(f.q) || RE_HTML.test(f.a)) {
        errores.push(`faq[${i}] trae HTML`);
      }
    });

    // related
    if (p.related.length !== 3) errores.push(`related: exactamente 3 slugs (hay ${p.related.length})`);
    for (const r of p.related) {
      if (typeof r !== "string" || !RE_SLUG.test(r)) errores.push(`related "${r}" no es un slug válido`);
      else if (r === p.slug) errores.push("related se apunta a sí mismo");
      else if (!conocidos.has(r)) avisos.push(`related "${r}" aún no existe en posts/`);
    }
    if (new Set(p.related).size !== p.related.length) errores.push("related trae slugs repetidos");
  }

  if (opts.estricto) {
    for (const r of res) {
      r.errores.push(...r.avisos.map((a) => `(estricto) ${a}`));
      r.avisos = [];
    }
  }
  return res;
}

/** Lee posts/ (o los archivos dados) → entradas para validarPosts. */
function leerPosts(archivos) {
  const lista = archivos && archivos.length
    ? archivos.map((a) => (path.isAbsolute(a) || a.includes("/") ? path.resolve(a) : path.join(POSTS_DIR, a)))
    : fs.existsSync(POSTS_DIR)
      ? fs.readdirSync(POSTS_DIR).filter((f) => f.endsWith(".json")).sort().map((f) => path.join(POSTS_DIR, f))
      : [];
  return lista.map((archivo) => {
    try {
      return { archivo, post: JSON.parse(fs.readFileSync(archivo, "utf8")) };
    } catch (err) {
      return { archivo, errorLectura: err.message };
    }
  });
}

/** ¿El índice generado lista exactamente los posts/ de hoy? */
function indiceAlDia() {
  const indice = path.join(DIR, "indice.generado.ts");
  if (!fs.existsSync(indice)) return false;
  const texto = fs.readFileSync(indice, "utf8");
  const enIndice = [...texto.matchAll(/from "\.\/posts\/([^"]+)\.json"/g)].map((m) => m[1]).sort();
  const enDisco = fs.existsSync(POSTS_DIR)
    ? fs.readdirSync(POSTS_DIR).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort()
    : [];
  return JSON.stringify(enIndice) === JSON.stringify(enDisco);
}

function main(argv) {
  const estricto = argv.includes("--estricto");
  const archivos = argv.filter((a) => !a.startsWith("--"));
  const todos = leerPosts([]);
  const slugsConocidos = new Set(todos.filter((e) => e.post && typeof e.post.slug === "string").map((e) => e.post.slug));
  const entradas = archivos.length ? leerPosts(archivos) : todos;
  const res = validarPosts(entradas, { estricto, slugsConocidos });

  if (!archivos.length && !indiceAlDia()) {
    const msg = "indice.generado.ts no coincide con posts/: corre `node src/lib/barber/blog/generar-indice.cjs`";
    if (estricto) res.push({ archivo: "indice.generado.ts", errores: [msg], avisos: [] });
    else res.push({ archivo: "indice.generado.ts", errores: [], avisos: [msg] });
  }

  let nErr = 0;
  let nAv = 0;
  for (const r of res) {
    if (!r.errores.length && !r.avisos.length) continue;
    console.log(`\n${path.relative(process.cwd(), r.archivo) || r.archivo}`);
    for (const e of r.errores) console.log(`  ✗ ${e}`);
    for (const a of r.avisos) console.log(`  ! ${a}`);
    nErr += r.errores.length;
    nAv += r.avisos.length;
  }
  console.log(`\n${entradas.length} artículo(s) · ${nErr} error(es) · ${nAv} aviso(s)`);
  return nErr ? 1 : 0;
}

module.exports = { validarPosts, leerPosts, indiceAlDia, keywordEnTexto, contarPalabras, CATEGORIAS, RESERVADOS };

if (require.main === module) process.exit(main(process.argv.slice(2)));
