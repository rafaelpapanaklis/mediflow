/**
 * ws1-t1 · Centro de Ayuda: lecturas con caché y tabla que todavía no existe.
 *
 * Run: npm run test:ayuda
 *
 * Con las consultas REALES de @/lib/ayuda/consultas, una caché de datos de
 * mentira con la semántica de unstable_cache y un prisma de mentira que cuenta:
 *   · sin tabla: el índice sale vacío, el artículo da null y la tabla NUNCA se
 *     consulta (solo la pregunta a to_regclass, recordada en globalThis);
 *   · con tabla: repetir la misma lectura no vuelve a la base;
 *   · todo where lleva status = 'published';
 *   · un slug sin forma de slug ni llega a la base;
 *   · la base caída: el índice no lanza (ok=false), el artículo sí lanza y no
 *     se cachea el error.
 */
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

const cache = new Map<string, string>();
mock.module("next/cache", {
  namedExports: {
    unstable_cache:
      (fn: (...a: unknown[]) => Promise<unknown>, partes: string[], opts: { tags?: string[]; revalidate?: number }) =>
      async (...args: unknown[]) => {
        assert.ok(opts.tags?.includes("ayuda-publica"), "toda lectura lleva la etiqueta de la ayuda");
        assert.ok(typeof opts.revalidate === "number" && opts.revalidate <= 300, "5 min como mucho");
        const llave = JSON.stringify([partes, args]);
        const hay = cache.get(llave);
        if (hay !== undefined) return JSON.parse(hay);
        const valor = await fn(...args);
        cache.set(llave, JSON.stringify(valor));
        return JSON.parse(JSON.stringify(valor));
      },
    revalidateTag: () => {},
    revalidatePath: () => {},
  },
});

let tablaExiste = false;
let baseCaida = false;
let sondas = 0;
let lecturasTabla = 0;
const wheres: unknown[] = [];

const fila = {
  id: "h1", slug: "bienvenida-a-dalecontrol", numero: "1.0", capitulo: 1, capituloTitulo: "Bienvenida",
  titulo: "Bienvenida a DaleControl", metaTitle: "Bienvenida", metaDescription: "d", keywords: ["a"],
  resumen: "r", video: null, contentMd: "Hola", orden: 0, status: "published",
  createdAt: new Date("2026-11-24T00:00:00Z"), updatedAt: new Date("2026-11-25T00:00:00Z"),
};

function caida() {
  if (baseCaida) throw Object.assign(new Error("FATAL: (EMAXCONN) max client connections reached"), { code: "P1001" });
}

mock.module("@/lib/prisma", {
  namedExports: {
    prisma: {
      $queryRaw: async (partes: TemplateStringsArray) => {
        caida();
        sondas++;
        assert.match(partes.join(""), /to_regclass\('public\.help_articles'\)/);
        return [{ existe: tablaExiste }];
      },
      helpArticle: {
        findMany: async ({ where, select }: any) => {
          caida();
          lecturasTabla++;
          wheres.push(where);
          // El índice de búsqueda pide SOLO slug + markdown; la lista, nunca el markdown.
          if (select.contentMd) {
            assert.deepEqual(Object.keys(select).sort(), ["contentMd", "slug"]);
            return [{ slug: fila.slug, contentMd: "Abre **Configuración** y pulsa Guardar." }];
          }
          return [fila];
        },
        findFirst: async ({ where }: any) => {
          caida();
          lecturasTabla++;
          wheres.push(where);
          return where.slug === fila.slug ? fila : null;
        },
      },
    },
  },
});

const q = () => import("@/lib/ayuda/consultas");

beforeEach(async () => {
  cache.clear();
  (await q())._olvidarSondaAyuda();
  tablaExiste = false;
  baseCaida = false;
  sondas = 0;
  lecturasTabla = 0;
  wheres.length = 0;
});

test("sin la tabla: índice vacío, artículo null, CERO consultas a la tabla y una sola sonda", async () => {
  const { listarArticulosAyuda, obtenerArticuloAyuda, tablaAyudaExiste } = await q();
  assert.deepEqual(await listarArticulosAyuda(), { articulos: [], ok: true });
  assert.equal(await obtenerArticuloAyuda("bienvenida-a-dalecontrol"), null);
  // Más visitas (sin caché de datos, como un next dev que recarga): la sonda
  // queda recordada en globalThis.
  cache.clear();
  for (let i = 0; i < 20; i++) await obtenerArticuloAyuda("bienvenida-a-dalecontrol");
  assert.equal(lecturasTabla, 0, "nunca se consulta una tabla que no existe (logs de Postgres limpios)");
  assert.equal(sondas, 1, "una sola pregunta a to_regclass");
  // A los 10 min vuelve a preguntar.
  tablaExiste = true;
  assert.equal(await tablaAyudaExiste(Date.now() + 11 * 60 * 1000), true);
  assert.equal(sondas, 2);
});

test("con la tabla: lee solo publicados y la caché evita volver a la base", async () => {
  tablaExiste = true;
  const { listarArticulosAyuda, obtenerArticuloAyuda } = await q();
  const l1 = await listarArticulosAyuda();
  assert.equal(l1.ok, true);
  assert.deepEqual(l1.articulos.map((a) => [a.numero, a.slug, a.updatedAt]), [["1.0", "bienvenida-a-dalecontrol", "2026-11-25T00:00:00.000Z"]]);
  await listarArticulosAyuda();
  const a = await obtenerArticuloAyuda("bienvenida-a-dalecontrol");
  assert.equal(a?.contentMd, "Hola");
  await obtenerArticuloAyuda("bienvenida-a-dalecontrol");
  assert.equal(lecturasTabla, 2, "una lectura por llave");
  for (const w of wheres) assert.equal((w as { status: string }).status, "published");
  assert.equal(await obtenerArticuloAyuda("no-existe"), null);
  // Sitemap: el artículo y SOLO la categoría que tiene artículos (sin otra consulta).
  const { listarAyudaParaSitemap } = await q();
  const sm = await listarAyudaParaSitemap();
  assert.deepEqual(sm.articulos.map((x) => x.slug), ["bienvenida-a-dalecontrol"]);
  assert.deepEqual(sm.categorias.map((x) => x.slug), ["bienvenida-y-primeros-pasos"]);
  assert.equal(lecturasTabla, 3, "2 de arriba + la de «no-existe»; el sitemap sale de la lista ya en caché");
});

test("un slug sin forma de slug no llega a la base", async () => {
  tablaExiste = true;
  const { obtenerArticuloAyuda } = await q();
  for (const s of ["../etc", "Mayus", "a b", "x".repeat(200), "' OR 1=1 --"]) {
    assert.equal(await obtenerArticuloAyuda(s), null);
  }
  assert.equal(sondas + lecturasTabla, 0);
});

test("base caída: el índice no lanza; el artículo lanza y el error no queda en caché", async () => {
  tablaExiste = true;
  const { listarArticulosAyuda, obtenerArticuloAyuda } = await q();
  baseCaida = true;
  assert.deepEqual(await listarArticulosAyuda(), { articulos: [], ok: false });
  await assert.rejects(() => obtenerArticuloAyuda("bienvenida-a-dalecontrol"), /EMAXCONN/);
  baseCaida = false;
  assert.equal((await obtenerArticuloAyuda("bienvenida-a-dalecontrol"))?.slug, "bienvenida-a-dalecontrol");
  assert.equal((await listarArticulosAyuda()).articulos.length, 1);
});

test("índice de búsqueda del texto: sin tabla → {} sin tocarla; con tabla → palabras por slug, en caché", async () => {
  const { indiceDeBusquedaAyuda } = await q();
  assert.deepEqual(await indiceDeBusquedaAyuda(), {});
  assert.equal(lecturasTabla, 0);
  tablaExiste = true;
  (await q())._olvidarSondaAyuda();
  cache.clear();
  const i = await indiceDeBusquedaAyuda();
  assert.deepEqual(Object.keys(i), ["bienvenida-a-dalecontrol"]);
  assert.ok(i["bienvenida-a-dalecontrol"].split(" ").includes("configuracion"));
  await indiceDeBusquedaAyuda();
  assert.equal(lecturasTabla, 1, "una lectura por 5 min");
  for (const w of wheres) assert.equal((w as { status: string }).status, "published");
  baseCaida = true;
  cache.clear();
  assert.deepEqual(await indiceDeBusquedaAyuda(), {}, "la base caída no lanza");
});
