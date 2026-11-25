/**
 * ws1-t9 · El botón flotante de Sabina no tapa controles.
 *
 * Run: npm run test:layout-rediseno
 *
 * t12 (24-nov-2026, capturas 07 y 20 del odontograma, 01 y 09d de la Agenda):
 * el botón morado tapaba «Cerrar» del panel del diente, el diente 38 en el
 * iPad (1366×1024) y la etiqueta de estado de la cita en la Agenda. Ahora,
 * si en su esquina hay algo que leer o pulsar, se aparta a una pestaña en el
 * borde (`esquina-fab.ts`).
 *
 * Aquí se mide en Chromium de verdad (elementsFromPoint, getClientRects y
 * getComputedStyle no existen en node): páginas mínimas que reproducen las
 * tres pantallas, y las que NO deben apartarlo (esquina vacía, fondo de una
 * tarjeta, texto lejos de la esquina, el propio botón).
 *
 * Playwright no es dependencia del repo: se busca en NAVEGADOR_DIR (o
 * ~/navegador). Sin él, la prueba se SALTA diciéndolo.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const RAIZ = process.cwd();

async function empaquetar(): Promise<string> {
  const esbuild = await import("esbuild");
  const r = await esbuild.build({
    entryPoints: [join(RAIZ, "src/components/dashboard/sabina/esquina-fab.ts")],
    bundle: true, write: false, format: "iife", globalName: "esquina", platform: "browser", target: "es2022",
    logLevel: "silent",
  });
  return r.outputFiles[0]!.text;
}

async function cargarChromium(): Promise<null | { launch(o?: any): Promise<any> }> {
  const dir = process.env.NAVEGADOR_DIR ?? join(homedir(), "navegador");
  const ruta = join(dir, "node_modules/playwright/index.mjs");
  if (!existsSync(ruta)) return null;
  const { chromium } = await import(pathToFileURL(ruta).href);
  const libs = process.env.NAVEGADOR_LIBS ?? join(homedir(), ".cache/pw-syslibs");
  const l = join(libs, "usr/lib/x86_64-linux-gnu");
  const env = existsSync(l)
    ? { ...process.env, LD_LIBRARY_PATH: [l, join(l, "nss"), join(l, "pulseaudio"), process.env.LD_LIBRARY_PATH].filter(Boolean).join(":"), FONTCONFIG_PATH: join(libs, "etc/fonts") }
    : { ...process.env };
  return { launch: (o: any = {}) => chromium.launch({ ...o, env }) };
}

let navegador: any = null;
let paquete = "";
let saltar: string | false = false;

before(async () => {
  const ch = await cargarChromium();
  if (!ch) { saltar = "sin Playwright en NAVEGADOR_DIR / ~/navegador"; return; }
  paquete = await empaquetar();
  navegador = await ch.launch();
});
after(async () => { await navegador?.close(); });

/** El botón redondo tal cual (52×52, a 20 px del borde derecho y 24 px del de abajo). */
const FAB = `<button id="fab" aria-label="Sabina" style="position:fixed;right:20px;bottom:24px;width:52px;height:52px;border-radius:50%;border:0;background:#6d28d9;z-index:58"></button>`;

/**
 * Abre una página con `cuerpo` y pregunta si la esquina del botón está ocupada.
 * Lo que devuelve es lo que haría el panel: `esquinaOcupada` saltándose el propio botón.
 */
async function ocupada(cuerpo: string, viewport = { width: 1440, height: 900 }, desdeAbajo = 24): Promise<boolean> {
  const ctx = await navegador.newContext({ viewport });
  try {
    const page = await ctx.newPage();
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"></head>
      <body style="margin:0;font:14px/1.3 sans-serif;background:#f5f5f7">${cuerpo}${FAB}</body></html>`);
    await page.addScriptTag({ content: paquete });
    return await page.evaluate(`(() => {
      const e = window.esquina;
      const caja = e.cajaDelFab(innerWidth, innerHeight, ${desdeAbajo}, matchMedia(e.CONSULTA_MOVIL).matches);
      const fab = document.getElementById("fab");
      return e.esquinaOcupada(document, caja, (el) => fab.contains(el));
    })()`);
  } finally { await ctx.close(); }
}

test("cajaDelFab: el sitio del botón redondo, en escritorio y en el teléfono", async () => {
  const { cajaDelFab, puntosDeMuestra } = await import("../esquina-fab");
  assert.deepEqual(cajaDelFab(1440, 900, 24, false), { left: 1368, top: 824, right: 1420, bottom: 876 });
  assert.deepEqual(cajaDelFab(390, 844, 24, true), { left: 326, top: 772, right: 374, bottom: 820 });
  const p = puntosDeMuestra({ left: 0, top: 0, right: 52, bottom: 52 });
  assert.equal(p.length, 25);
  assert.ok(p.every(([x, y]) => x >= 1 && x <= 51 && y >= 1 && y <= 51), "todos los puntos caen dentro");
  assert.ok(p.some(([x]) => x === 1) && p.some(([x]) => x === 51), "y llegan a los bordes");
});

test("t12 · panel del diente: «Cerrar» abajo a la derecha → el botón se aparta", async (t) => {
  if (saltar) return t.skip(saltar);
  const panel = `<aside style="position:fixed;top:0;right:0;bottom:0;width:440px;background:#fff;z-index:50">
    <div style="position:absolute;left:20px;right:20px;bottom:20px;display:flex;gap:8px">
      <button style="flex:1;height:40px">Limpiar diente</button><button style="flex:1;height:40px">Cerrar</button>
    </div></aside>`;
  assert.equal(await ocupada(panel), true);
});

test("t12 · Agenda: la etiqueta «Agendada» de la cita (texto, sin ser botón) → se aparta", async (t) => {
  if (saltar) return t.skip(saltar);
  const agenda = `<div style="position:absolute;left:250px;right:22px;top:80px;bottom:22px;background:#fff">
    <div style="position:absolute;left:620px;right:16px;bottom:20px;height:28px;display:flex;justify-content:space-between;align-items:center">
      <span>Mariana López Ruiz</span><span><span>18:45–19:00</span> <span style="padding:2px 6px;background:#eee;border-radius:6px">Agendada</span></span>
    </div></div>`;
  assert.equal(await ocupada(agenda), true);
});

test("t12 · iPad 1366×1024: el diente 38 (SVG) en la esquina → se aparta", async (t) => {
  if (saltar) return t.skip(saltar);
  // la columna del 38 llega al borde de la tarjeta, bajo el botón (1294–1346 × 948–1000)
  const odontograma = `<div style="position:absolute;left:110px;right:10px;top:0;bottom:0;background:#fff">
    <svg style="position:absolute;right:14px;bottom:20px" width="62" height="62" viewBox="0 0 100 100">
      <circle cx="50" cy="50" r="46" fill="#fff" stroke="#cfd6e0"/></svg></div>`;
  assert.equal(await ocupada(odontograma, { width: 1366, height: 1024 }), true);
});

test("QA 24-nov · un botón que solo asoma 4 px por el borde izquierdo del sitio → se aparta", async (t) => {
  if (saltar) return t.skip(saltar);
  // el sitio va de x=1368 a 1420: el chip acaba en 1372
  const chip = `<button style="position:fixed;left:1270px;width:102px;top:840px;height:60px">Desplazado</button>`;
  assert.equal(await ocupada(chip), true);
});

test("un fondo que se pulsa (el velo de un panel que se cierra al tocarlo) → se aparta", async (t) => {
  if (saltar) return t.skip(saltar);
  assert.equal(await ocupada(`<div style="position:fixed;inset:0;cursor:pointer;background:rgba(0,0,0,.1)"></div>`), true);
});

test("esquina vacía, fondo de una tarjeta o texto lejos → el botón se queda redondo", async (t) => {
  if (saltar) return t.skip(saltar);
  assert.equal(await ocupada(""), false, "página vacía");
  const tarjeta = `<div style="position:absolute;left:200px;right:40px;top:40px;bottom:10px;background:#fff;border-radius:16px">
    <p style="margin:24px">Odontograma · Registro clínico completo</p><button style="margin:24px">Limpiar todo</button></div>`;
  assert.equal(await ocupada(tarjeta), false, "el fondo de la tarjeta no cuenta; su texto y su botón están lejos");
  // un párrafo cuyo bloque llega a la esquina pero cuyo texto no
  const parrafo = `<div style="position:absolute;left:0;right:0;bottom:0;height:200px">texto arriba a la izquierda</div>`;
  assert.equal(await ocupada(parrafo), false, "cuenta el texto, no la caja que lo contiene");
});

test("subido para no tapar otro botón (ALTURA_FAB 92): mira su propio sitio", async (t) => {
  if (saltar) return t.skip(saltar);
  const abajo = `<button style="position:fixed;right:20px;bottom:20px;width:52px;height:52px">chat</button>`;
  assert.equal(await ocupada(abajo, undefined, 92), false, "el botón de abajo no está en SU sitio");
  assert.equal(await ocupada(abajo, undefined, 24), true);
});

/** La postura entera (redondo / pestaña / escondido), como la calcula el panel. */
async function postura(cuerpo: string, viewport = { width: 1440, height: 900 }): Promise<string> {
  const ctx = await navegador.newContext({ viewport });
  try {
    const page = await ctx.newPage();
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"></head>
      <body style="margin:0;font:14px/1.3 sans-serif;background:#f5f5f7">${cuerpo}${FAB}</body></html>`);
    await page.addScriptTag({ content: paquete });
    return await page.evaluate(`(() => {
      const e = window.esquina; const fab = document.getElementById("fab");
      return e.posturaDelFab(document, { ancho: innerWidth, alto: innerHeight, desdeAbajo: 24, movil: false }, (el) => fab.contains(el));
    })()`);
  } finally { await ctx.close(); }
}

test("QA 24-nov · postura: redondo con la esquina libre, pestaña si solo el borde está libre, escondido si ni eso", async (t) => {
  if (saltar) return t.skip(saltar);
  assert.equal(await postura(""), "redondo");
  // Agenda: la cita llega hasta 22 px del borde → el borde está libre
  assert.equal(await postura(`<button style="position:fixed;right:22px;bottom:24px;width:300px;height:30px">Mariana · Salió</button>`), "pestana");
  // panel del 38 en el iPad: el micrófono llega al borde de la ventana
  assert.equal(await postura(`<button style="position:fixed;right:0;bottom:20px;width:60px;height:40px" aria-label="Dictar por voz"></button>`, { width: 1366, height: 1024 }), "escondido");
});
