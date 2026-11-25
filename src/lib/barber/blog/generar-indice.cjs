#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════════════
   GENERADOR del índice del blog de /barberias.

   Uso (desde la raíz del repo):
     node src/lib/barber/blog/generar-indice.cjs

   Lee posts/*.json, los valida (validar.cjs, modo normal) y, si no hay
   errores, reescribe:
     · indice.generado.ts  → un import estático por JSON (artículo completo)
     · resumen.generado.ts → los mismos SIN contentMd ni faq, en línea

   Con un error no escribe nada y sale con exit 1: un JSON roto nunca llega
   al sitio. Salida determinista (orden por slug): dos ramas que añaden
   artículos distintos chocan en estos archivos al unirse, y el arreglo NO
   es resolver el conflicto a mano sino volver a correr este script.
   ═══════════════════════════════════════════════════════════════════════ */
"use strict";

const fs = require("fs");
const path = require("path");
const { validarPosts, leerPosts } = require("./validar.cjs");

const DIR = __dirname;

const CABECERA = [
  "// ═══════════════════════════════════════════════════════════════════════",
  "// GENERADO por src/lib/barber/blog/generar-indice.cjs — NO EDITAR A MANO.",
  "// Para añadir un artículo: crea posts/<slug>.json, corre",
  "//   node src/lib/barber/blog/validar.cjs && node src/lib/barber/blog/generar-indice.cjs",
  "// ═══════════════════════════════════════════════════════════════════════",
];

const CAMPOS_RESUMEN = [
  "slug",
  "title",
  "metaTitle",
  "metaDescription",
  "excerpt",
  "keyword",
  "keywords",
  "category",
  "cluster",
  "publishAt",
  "readingMinutes",
  "related",
];

function generar() {
  const entradas = leerPosts([]);
  const res = validarPosts(entradas);
  const conError = res.filter((r) => r.errores.length);
  if (conError.length) {
    for (const r of conError) {
      console.error(`\n${path.relative(process.cwd(), r.archivo)}`);
      for (const e of r.errores) console.error(`  ✗ ${e}`);
    }
    console.error(`\nNo se escribió el índice: ${conError.length} artículo(s) con errores.`);
    return 1;
  }

  const posts = entradas.map((e) => e.post).sort((a, b) => a.slug.localeCompare(b.slug));

  const imports = posts.map((p, i) => `import p${i} from "./posts/${p.slug}.json";`);
  const indice = [
    ...CABECERA,
    'import type { BarberBlogPost } from "./tipos";',
    ...imports,
    "",
    "/** Todos los artículos (publicados y programados), orden por slug. */",
    `export const BARBER_BLOG_POSTS: readonly BarberBlogPost[] = [${posts.map((_, i) => `p${i}`).join(", ")}] as unknown as readonly BarberBlogPost[];`,
    "",
  ].join("\n");

  const resumenes = posts.map((p) => {
    const r = {};
    for (const c of CAMPOS_RESUMEN) r[c] = p[c];
    return `  ${JSON.stringify(r)},`;
  });
  const resumen = [
    ...CABECERA,
    'import type { BarberBlogResumen } from "./tipos";',
    "",
    "/** Lo mismo que indice.generado.ts sin contentMd ni faq (listado, RSS, sitemap, OG). */",
    "export const BARBER_BLOG_RESUMENES: readonly BarberBlogResumen[] = [",
    ...resumenes,
    "];",
    "",
  ].join("\n");

  fs.writeFileSync(path.join(DIR, "indice.generado.ts"), indice);
  fs.writeFileSync(path.join(DIR, "resumen.generado.ts"), resumen);
  console.log(`Índice del blog: ${posts.length} artículo(s).`);
  return 0;
}

module.exports = { generar };

if (require.main === module) process.exit(generar());
