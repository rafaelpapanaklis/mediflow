/**
 * Centro de Ayuda DaleControl — convierte los .md del contrato en SQL.
 *
 *   npx tsx scripts/ayuda-articulos-a-sql.ts <carpeta-o-archivos.md…> [--salida archivo.sql]
 *                                            [--borrador] [--incluir-muestras]
 *
 * Imprime (o escribe en --salida) un script INSERT … ON CONFLICT ("slug")
 * DO UPDATE para pegar a mano en el SQL editor de Supabase, DESPUÉS de
 * sql/help_articles.sql. Nunca se conecta a ninguna base.
 *
 *   --borrador          todos entran como status 'draft' (no se publican).
 *   --incluir-muestras  acepta los artículos con `muestra: true` (solo pruebas
 *                       locales; jamás para producción).
 *
 * Sale con código 1 si algún archivo tiene errores (y no imprime SQL).
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { importarArticulo, sqlDeArticulos, type ArticuloImportado } from "../src/lib/ayuda/importar";

function main(argv: string[]): number {
  const rutas: string[] = [];
  let salida: string | null = null;
  let borrador = false;
  let muestras = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--salida") salida = argv[++i] ?? null;
    else if (a === "--borrador") borrador = true;
    else if (a === "--incluir-muestras") muestras = true;
    else if (a.startsWith("--")) {
      console.error(`opción desconocida: ${a}`);
      return 1;
    } else rutas.push(a);
  }
  if (rutas.length === 0) {
    console.error("uso: npx tsx scripts/ayuda-articulos-a-sql.ts <carpeta-o-archivos.md…> [--salida x.sql] [--borrador]");
    return 1;
  }

  const archivos: string[] = [];
  for (const r of rutas) {
    const abs = resolve(r);
    if (statSync(abs).isDirectory()) {
      for (const f of readdirSync(abs).sort()) if (f.endsWith(".md")) archivos.push(join(abs, f));
    } else archivos.push(abs);
  }
  if (archivos.length === 0) {
    console.error("no hay ningún .md en esas rutas");
    return 1;
  }

  const articulos: ArticuloImportado[] = [];
  let hayErrores = false;
  for (const f of archivos) {
    const r = importarArticulo(readFileSync(f, "utf8"), f);
    for (const a of r.avisos) console.error(`aviso  ${a}`);
    for (const e of r.errores) console.error(`ERROR  ${e}`);
    if (!r.articulo) {
      hayErrores = true;
      continue;
    }
    if (r.articulo.muestra && !muestras) {
      console.error(`ERROR  ${f}: es un artículo de MUESTRA (muestra: true); no va a producción`);
      hayErrores = true;
      continue;
    }
    articulos.push(borrador ? { ...r.articulo, status: "draft" } : r.articulo);
  }
  if (hayErrores) return 1;

  let sql: string;
  try {
    sql = sqlDeArticulos(articulos, rutas.join(" "));
  } catch (e) {
    console.error(`ERROR  ${(e as Error).message}`);
    return 1;
  }
  if (salida) {
    writeFileSync(salida, sql, "utf8");
    console.error(`listo: ${articulos.length} artículo(s) → ${salida}`);
  } else {
    process.stdout.write(sql);
  }
  return 0;
}

process.exit(main(process.argv.slice(2)));
