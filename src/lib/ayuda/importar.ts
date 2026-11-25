// .md del contrato (CONTRATO-ARTICULOS.md) → SQL de INSERT … ON CONFLICT.
//
// Funciones PURAS: las usa scripts/ayuda-articulos-a-sql.ts y las prueban los
// tests en node. El SQL lo pega Rafael a mano; la app nunca lo ejecuta.
//
// El frontmatter es un YAML MUY acotado (el del contrato): `clave: valor` con
// valores entre comillas, números, booleanos o listas `["a", "b"]`, y
// comentarios con `#`. No se añade una dependencia de YAML para eso: lo que no
// tenga esa forma es un error y se dice cuál.

import { createHash } from "node:crypto";
import { idDeYoutube } from "./contenido";
import { esSlugAyuda, partesDelNumero, type AyudaStatus } from "./tipos";

export type ValorFm = string | number | boolean | string[];

export interface ArticuloImportado {
  numero: string;
  capitulo: number;
  capituloTitulo: string;
  slug: string;
  titulo: string;
  metaTitle: string;
  metaDescription: string;
  keywords: string[];
  resumen: string;
  video: string | null;
  orden: number;
  status: AyudaStatus;
  /** Artículo de MUESTRA (pruebas de t1): el generador lo rechaza salvo que se pida. */
  muestra: boolean;
  contentMd: string;
}

export interface ResultadoImportar {
  articulo: ArticuloImportado | null;
  errores: string[];
  avisos: string[];
}

/** Lee un valor escalar o lista del frontmatter. */
function leerValor(crudo: string): ValorFm {
  const s = crudo.trim();
  if (s === "") return "";
  if (s.startsWith("[")) {
    if (!s.endsWith("]")) throw new Error(`lista sin cerrar: ${s}`);
    const dentro = s.slice(1, -1).trim();
    if (!dentro) return [];
    const out: string[] = [];
    // Elementos entre comillas dobles o simples, separados por comas.
    const re = /\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'])*)')\s*(,|$)/gy;
    let m: RegExpExecArray | null;
    let pos = 0;
    while (pos < dentro.length && (m = re.exec(dentro))) {
      out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2]);
      pos = re.lastIndex;
      if (m[3] === "") break;
    }
    if (pos < dentro.length) throw new Error(`lista con elementos sin comillas: ${s}`);
    return out;
  }
  if (s.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"\s*(#.*)?$/.exec(s);
    if (!m) throw new Error(`comillas sin cerrar: ${s}`);
    return m[1].replace(/\\(.)/g, "$1");
  }
  if (s.startsWith("'")) {
    const m = /^'([^']*)'\s*(#.*)?$/.exec(s);
    if (!m) throw new Error(`comillas sin cerrar: ${s}`);
    return m[1];
  }
  const sinComentario = s.replace(/\s+#.*$/, "").trim();
  if (/^-?\d+$/.test(sinComentario)) return Number(sinComentario);
  if (sinComentario === "true") return true;
  if (sinComentario === "false") return false;
  return sinComentario;
}

/** Separa frontmatter y cuerpo. Lanza con un mensaje claro si no hay frontmatter. */
export function separarFrontmatter(md: string): { datos: Record<string, ValorFm>; cuerpo: string } {
  const texto = String(md ?? "").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(texto);
  if (!m) throw new Error("el archivo no empieza con un frontmatter entre líneas ---");
  const datos: Record<string, ValorFm> = {};
  const lineas = m[1].split("\n");
  for (let i = 0; i < lineas.length; i++) {
    const linea = lineas[i];
    if (!linea.trim() || /^\s*#/.test(linea)) continue;
    const kv = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/.exec(linea);
    if (!kv) throw new Error(`línea ${i + 2} del frontmatter sin forma «clave: valor»: ${linea}`);
    try {
      datos[kv[1]] = leerValor(kv[2]);
    } catch (e) {
      throw new Error(`clave «${kv[1]}»: ${(e as Error).message}`);
    }
  }
  return { datos, cuerpo: texto.slice(m[0].length).replace(/^\n+/, "") };
}

const str = (v: ValorFm | undefined) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

/** Valida y normaliza un .md del contrato. */
export function importarArticulo(md: string, nombreArchivo = "(sin nombre)"): ResultadoImportar {
  const errores: string[] = [];
  const avisos: string[] = [];
  let datos: Record<string, ValorFm>;
  let cuerpo: string;
  try {
    ({ datos, cuerpo } = separarFrontmatter(md));
  } catch (e) {
    return { articulo: null, errores: [`${nombreArchivo}: ${(e as Error).message}`], avisos };
  }
  const err = (s: string) => errores.push(`${nombreArchivo}: ${s}`);
  const aviso = (s: string) => avisos.push(`${nombreArchivo}: ${s}`);

  const numero = str(datos.numero);
  const partes = partesDelNumero(numero);
  if (!partes) err(`numero «${numero}» no tiene forma «capítulo.punto» (p. ej. "1.2")`);

  const capitulo = typeof datos.capitulo === "number" ? datos.capitulo : Number(str(datos.capitulo));
  if (!Number.isInteger(capitulo) || capitulo < 0) err(`capitulo «${String(datos.capitulo)}» no es un número entero`);
  else if (partes && partes[0] !== capitulo) err(`capitulo ${capitulo} no coincide con el número ${numero}`);

  const slug = str(datos.slug);
  if (!esSlugAyuda(slug)) err(`slug «${slug}» inválido (minúsculas, números y guiones; máx. 90)`);

  const requeridos = ["capituloTitulo", "titulo", "metaTitle", "metaDescription", "resumen"] as const;
  for (const k of requeridos) if (!str(datos[k])) err(`falta «${k}»`);

  const metaTitle = str(datos.metaTitle);
  if (metaTitle.length > 60) err(`metaTitle tiene ${metaTitle.length} caracteres (máximo 60)`);
  const metaDescription = str(datos.metaDescription);
  if (metaDescription && (metaDescription.length < 120 || metaDescription.length > 160)) {
    aviso(`metaDescription tiene ${metaDescription.length} caracteres (el contrato pide 140–155)`);
  }

  let keywords: string[] = [];
  if (Array.isArray(datos.keywords)) keywords = datos.keywords.map((k) => k.trim()).filter(Boolean);
  else if (datos.keywords !== undefined && str(datos.keywords)) err("keywords tiene que ser una lista [\"…\", \"…\"]");
  if (keywords.length < 4 || keywords.length > 8) aviso(`keywords trae ${keywords.length} (el contrato pide 4–8)`);

  const videoCrudo = str(datos.video);
  let video: string | null = null;
  if (videoCrudo) {
    if (!idDeYoutube(videoCrudo)) err(`video «${videoCrudo}» no es una URL de YouTube válida`);
    else video = videoCrudo;
  }

  const statusCrudo = str(datos.status) || "published";
  if (statusCrudo !== "published" && statusCrudo !== "draft") err(`status «${statusCrudo}» (published | draft)`);
  const status = (statusCrudo === "draft" ? "draft" : "published") as AyudaStatus;

  const ordenCrudo = datos.orden;
  const orden =
    typeof ordenCrudo === "number" ? ordenCrudo : partes ? partes[1] : 0;

  if (!cuerpo.trim()) err("el cuerpo está vacío");
  if (/^#\s/m.test(cuerpo.replace(/```[\s\S]*?```/g, ""))) aviso("el cuerpo trae un H1 (#); el título ya lo pone la página");
  if (/<\s*(script|iframe|style)\b/i.test(cuerpo)) aviso("el cuerpo trae HTML crudo: no se pinta (skipHtml)");

  if (errores.length > 0) return { articulo: null, errores, avisos };
  return {
    articulo: {
      numero,
      capitulo,
      capituloTitulo: str(datos.capituloTitulo),
      slug,
      titulo: str(datos.titulo),
      metaTitle,
      metaDescription,
      keywords,
      resumen: str(datos.resumen),
      video,
      orden,
      status,
      muestra: datos.muestra === true,
      contentMd: cuerpo.replace(/\s+$/, "") + "\n",
    },
    errores,
    avisos,
  };
}

/**
 * Etiqueta de dollar-quoting que NO aparece en ningún valor del artículo:
 * `$ayuda_<8 hex>$`, derivada del contenido (el mismo .md da el mismo SQL).
 */
export function etiquetaDolar(valores: string[]): string {
  const todo = valores.join("\u0000");
  for (let intento = 0; intento < 50; intento++) {
    const h = createHash("sha256").update(`${intento}:${todo}`).digest("hex").slice(0, 8);
    const tag = `$ayuda_${h}$`;
    if (!todo.includes(tag)) return tag;
  }
  throw new Error("no se encontró una etiqueta de dollar-quoting libre");
}

/** Un artículo → una sentencia INSERT … ON CONFLICT ("slug") DO UPDATE. */
export function sqlDeArticulo(a: ArticuloImportado): string {
  const textos = [
    a.numero, a.capituloTitulo, a.slug, a.titulo, a.metaTitle, a.metaDescription,
    a.resumen, a.video ?? "", a.contentMd, ...a.keywords,
  ];
  const t = etiquetaDolar(textos);
  const q = (s: string) => `${t}${s}${t}`;
  const kw = a.keywords.length > 0 ? `ARRAY[${a.keywords.map(q).join(", ")}]::TEXT[]` : "ARRAY[]::TEXT[]";
  return [
    `-- ${a.numero} · ${a.titulo.replace(/\n/g, " ")}  (${a.status})`,
    `INSERT INTO "help_articles" ("id", "slug", "numero", "capitulo", "capituloTitulo", "titulo", "metaTitle", "metaDescription", "keywords", "resumen", "video", "contentMd", "orden", "status", "createdAt", "updatedAt")`,
    `VALUES (`,
    `  gen_random_uuid()::text,`,
    `  ${q(a.slug)},`,
    `  ${q(a.numero)},`,
    `  ${a.capitulo},`,
    `  ${q(a.capituloTitulo)},`,
    `  ${q(a.titulo)},`,
    `  ${q(a.metaTitle)},`,
    `  ${q(a.metaDescription)},`,
    `  ${kw},`,
    `  ${q(a.resumen)},`,
    `  ${a.video ? q(a.video) : "NULL"},`,
    `  ${q(a.contentMd)},`,
    `  ${a.orden},`,
    `  ${q(a.status)},`,
    `  CURRENT_TIMESTAMP,`,
    `  CURRENT_TIMESTAMP`,
    `)`,
    `ON CONFLICT ("slug") DO UPDATE SET`,
    `  "numero" = EXCLUDED."numero",`,
    `  "capitulo" = EXCLUDED."capitulo",`,
    `  "capituloTitulo" = EXCLUDED."capituloTitulo",`,
    `  "titulo" = EXCLUDED."titulo",`,
    `  "metaTitle" = EXCLUDED."metaTitle",`,
    `  "metaDescription" = EXCLUDED."metaDescription",`,
    `  "keywords" = EXCLUDED."keywords",`,
    `  "resumen" = EXCLUDED."resumen",`,
    `  "video" = EXCLUDED."video",`,
    `  "contentMd" = EXCLUDED."contentMd",`,
    `  "orden" = EXCLUDED."orden",`,
    `  "status" = EXCLUDED."status",`,
    `  "updatedAt" = CURRENT_TIMESTAMP;`,
  ].join("\n");
}

/** Varios artículos → un script entero, en una transacción, con verificación. */
export function sqlDeArticulos(articulos: ArticuloImportado[], origen: string): string {
  const slugs = articulos.map((a) => a.slug);
  const repetidos = slugs.filter((s, i) => slugs.indexOf(s) !== i);
  if (repetidos.length > 0) throw new Error(`slugs repetidos: ${Array.from(new Set(repetidos)).join(", ")}`);
  const ordenados = articulos.slice().sort((a, b) => a.capitulo - b.capitulo || a.orden - b.orden);
  return [
    "-- ═══════════════════════════════════════════════════════════════════════",
    "-- Centro de Ayuda DaleControl — artículos (generado; no editar a mano).",
    `-- Origen: ${origen}`,
    `-- Artículos: ${ordenados.map((a) => a.numero).join(", ")}`,
    "-- Requiere sql/help_articles.sql aplicado antes. IDEMPOTENTE: re-correrlo",
    "-- actualiza cada artículo por su slug (ON CONFLICT) sin duplicar.",
    "-- Los cambios se ven en /ayuda en ≤ 5 min (caché de la página).",
    "-- ═══════════════════════════════════════════════════════════════════════",
    "",
    "BEGIN;",
    "",
    ordenados.map(sqlDeArticulo).join("\n\n"),
    "",
    "COMMIT;",
    "",
    "-- Verificación:",
    `--   SELECT "numero", "slug", "status", length("contentMd") FROM "help_articles"`,
    `--     WHERE "slug" IN (${slugs.map((s) => `'${s}'`).join(", ")}) ORDER BY "capitulo", "orden";`,
    "",
  ].join("\n");
}
