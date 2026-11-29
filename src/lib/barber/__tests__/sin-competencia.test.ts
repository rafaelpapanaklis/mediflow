/* ═══════════════════════════════════════════════════════════════════════
   GUARDIA: Barber NO nombra a la competencia ante clientes.

   Regla de Rafael (28-nov-2026): ninguna página, diccionario, plantilla,
   correo, mensaje de WhatsApp o respuesta del bot de barber nombra ni
   promociona otro sistema. /barberias/comparar y /barberias/comparar/*
   (que estaban en producción desde el 24-ago) se retiraron: redirigen 308
   a /barberias y salieron del sitemap.

   Sus archivos viejos se quedaron SIN USO para que Rafael decida (no se
   borra nada): comparativas.ts, comparar-ui.tsx, comparar.css y
   comparar.{es,en}.json. Esta prueba los excluye del barrido, y a cambio
   exige que NADIE los importe.

   Correr:  npx tsx --test src/lib/barber/__tests__/sin-competencia.test.ts
   ═══════════════════════════════════════════════════════════════════════ */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { getBarberDict } from "@/i18n/dictionaries/barber";

const RAIZ = join(__dirname, "..", "..", "..", "..");

/** Los nombres de otros sistemas de agenda/barbería. Con \b: «refreshAll» no es Fresha. */
const COMPETENCIA =
  /\b(booksy|fresha|agenda ?pro|vagaro|squire|amyra|barber ?lab|setmore|simplybook|treatwell|styleseat|glossgenius|planity)\b/i;

/** Todo lo de barber que llega (o puede llegar) a un cliente o a una barbería. */
const RAICES = [
  "src/app/barberias",
  "src/app/b",
  "src/app/barber",
  "src/components/public/barberias",
  "src/components/barber",
  "src/lib/barber",
  "src/i18n/dictionaries/barber",
];

/** Los archivos retirados que se quedaron sin uso (decide Rafael). */
const SIN_USO = new Set([
  "src/lib/barber/comparativas.ts",
  "src/components/public/barberias/comparar/comparar-ui.tsx",
  "src/components/public/barberias/comparar/comparar.css",
  "src/i18n/dictionaries/barber/comparar.es.json",
  "src/i18n/dictionaries/barber/comparar.en.json",
]);

function rel(p: string): string {
  return relative(RAIZ, p).split(sep).join("/");
}

function recorrer(dir: string, out: string[] = []): string[] {
  for (const entrada of readdirSync(dir)) {
    const p = join(dir, entrada);
    if (statSync(p).isDirectory()) {
      if (entrada === "__tests__" || entrada === "node_modules") continue;
      recorrer(p, out);
    } else if (/\.(tsx?|json|css|md|txt)$/.test(entrada)) {
      out.push(p);
    }
  }
  return out;
}

const ARCHIVOS = RAICES.flatMap((d) => recorrer(join(RAIZ, d))).filter((p) => !SIN_USO.has(rel(p)));

test("el patrón caza los nombres y no los falsos positivos", () => {
  for (const si of ["Booksy", "alternativa a Fresha", "AgendaPro", "Agenda Pro", "Squire", "Amyra", "BarberLab"]) {
    assert.match(si, COMPETENCIA, si);
  }
  for (const no of ["refreshAll", "onRefresh", "agenda profesional", "agendaProps", "barbería", "laboral"]) {
    assert.doesNotMatch(no, COMPETENCIA, no);
  }
});

test("ninguna página, componente, librería ni diccionario de barber nombra a la competencia", () => {
  assert.ok(ARCHIVOS.length > 300, `se esperaban cientos de archivos, hay ${ARCHIVOS.length}`);
  const culpables: string[] = [];
  for (const p of ARCHIVOS) {
    const lineas = readFileSync(p, "utf8").split("\n");
    lineas.forEach((l, i) => {
      const m = l.match(COMPETENCIA);
      if (m) culpables.push(`${rel(p)}:${i + 1} «${m[0]}»`);
    });
  }
  assert.deepEqual(culpables, [], `nombran a la competencia:\n${culpables.join("\n")}`);
});

test("el diccionario de barber que llega al navegador no nombra a nadie (es y en)", () => {
  for (const locale of ["es", "en"] as const) {
    const json = JSON.stringify(getBarberDict(locale));
    assert.doesNotMatch(json, COMPETENCIA, locale);
    assert.ok(!("comparar" in (getBarberDict(locale).barber as object)), `${locale}: comparar.*.json ya no entra`);
  }
});

test("nadie importa los archivos retirados de las comparativas", () => {
  const IMPORTA =
    /from\s+["'][^"']*(lib\/barber\/comparativas|barberias\/comparar\/comparar-ui|comparar\.css|comparar\.(es|en)\.json)["']|import\s+["'][^"']*comparar\.css["']/;
  const todos = recorrer(join(RAIZ, "src")).filter((p) => /\.tsx?$/.test(p) && !SIN_USO.has(rel(p)));
  const culpables = todos.filter((p) => IMPORTA.test(readFileSync(p, "utf8"))).map(rel);
  assert.deepEqual(culpables, []);
});

test("/barberias/comparar y /barberias/comparar/<cualquiera> redirigen 308 a /barberias y no pintan nada", async () => {
  const paginas = ["src/app/barberias/comparar/page.tsx", "src/app/barberias/comparar/[competidor]/page.tsx"];
  for (const ruta of paginas) {
    const mod = (await import(join(RAIZ, ruta))) as Record<string, unknown>;
    assert.equal(mod.generateStaticParams, undefined, `${ruta}: no prerenderiza a nadie`);
    assert.equal(mod.dynamicParams, undefined, `${ruta}: cualquier segmento redirige (no 404)`);
    assert.equal(mod.dynamic, "force-dynamic");
    assert.equal(mod.metadata, undefined, `${ruta}: sin título ni palabras clave`);
    const Pagina = mod.default as () => unknown;
    // permanentRedirect de Next lanza un error con digest «NEXT_REDIRECT;<tipo>;<url>;<status>;».
    let digest = "";
    try {
      Pagina();
      assert.fail(`${ruta} pintó algo en vez de redirigir`);
    } catch (e) {
      digest = String((e as { digest?: string }).digest ?? "");
    }
    assert.match(digest, /^NEXT_REDIRECT;[a-z]+;\/barberias;308;/, `${ruta}: ${digest}`);
  }
  const layout = readFileSync(join(RAIZ, "src/app/barberias/comparar/layout.tsx"), "utf8");
  assert.doesNotMatch(layout, /^import /m, "el armazón ya no carga piel, barra, pie ni flotante");
});

test("el sitemap del vertical ya no anuncia /barberias/comparar", async () => {
  const { barberStaticSitemapPaths, barberBlogSitemapPaths } = await import("@/lib/barber/seo");
  // En panel/barber-push8 el sitemap trae además el blog publicado (ws6-t6, al unir).
  const ahora = new Date();
  const rutas = barberStaticSitemapPaths(ahora).map((r) => r.path);
  assert.deepEqual(rutas, ["/barberias", ...barberBlogSitemapPaths(ahora).map((r) => r.path)]);
  assert.ok(rutas.every((r) => !r.includes("/comparar")), "nada de /barberias/comparar en el sitemap");
  const seo = readFileSync(join(RAIZ, "src/lib/barber/seo.ts"), "utf8");
  assert.doesNotMatch(seo, /comparativas"/, "seo.ts ya no importa comparativas.ts");
});
