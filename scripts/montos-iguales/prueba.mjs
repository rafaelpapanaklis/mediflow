// «Montos iguales en toda pantalla» (ws1-t11, 28-nov-2026) — prueba de navegador contra `next dev` LOCAL.
//
// Rafael: «No importa si abres tablet, teléfono o computadora: no debe cambiar los datos, números, facturas
// ni nada». En panel.108 la cabecera de la ficha decía «Cobrar $25,000» o «Cobrar $5,000» según CUÁNDO se
// mirara: mientras llegaba «lo que aún no se debe» la ficha pintaba el saldo entero.
//
// Qué comprueba, con el rediseño apagado y encendido, a 390 / 768 / 1024 / 1440 / 1920 px:
//  1. Ficha (Resumen y Facturación), detalle de factura con su cobro, Caja, Finanzas (Resumen y Saldos),
//     Inicio, Agenda y Pacientes: los montos visibles de cada pantalla. Un ancho angosto puede ESCONDER
//     montos (se listan como «ocultos»), pero no puede enseñar uno que el ancho de escritorio no tenga.
//  2. Ficha: «Cobrar $X» de la cabecera y «Saldo pendiente» valen lo que se debe ($5,000) en todos los
//     anchos, y DESDE QUE APARECEN: mientras la cifra carga (se retrasa a propósito 1.5 s) nunca se ve otra.
//
// Necesita (todo local; nada de producción):
//   · Postgres local con el esquema + sql/factura-condiciones-pago.sql, sembrado con sembrar.mjs;
//   · node scripts/montos-iguales/supabase-falso.mjs (127.0.0.1:54329);
//   · next dev en este worktree con DATABASE_URL local, NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54329,
//     NEXT_PUBLIC_SUPABASE_ANON_KEY/SUPABASE_SERVICE_ROLE_KEY de mentira y CRON_SECRET de 32+ caracteres.
//   MONTOS_PG_URL=postgresql://…@127.0.0.1:…/montos MONTOS_BASE_URL=http://127.0.0.1:3517 \
//   [MONTOS_CHROMIUM=/ruta/a/chrome] [MONTOS_CAPTURAS=/carpeta] [MONTOS_ANCHOS=390,1440] [MONTOS_DISENOS=clasico] \
//   [MONTOS_PANTALLAS=ficha-resumen,caja] \
//     node scripts/montos-iguales/prueba.mjs
// Sale con 1 si algún monto cambia con el ancho o si la cabecera enseña una cifra que luego cambia.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { QA, clientePrisma, ponerRediseno, sembrar } from "./sembrar.mjs";
import { cookieDeSesion } from "./supabase-falso.mjs";

const require = createRequire(process.cwd() + "/package.json");
const { chromium } = require("playwright");

const BASE = process.env.MONTOS_BASE_URL ?? "http://127.0.0.1:3517";
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) throw new Error("montos-iguales: MONTOS_BASE_URL solo puede ser local.");
const SUPABASE = process.env.MONTOS_SUPABASE_URL ?? "http://127.0.0.1:54329";
const ANCHOS = (process.env.MONTOS_ANCHOS ?? "390,768,1024,1440,1920").split(",").map(Number);
const DISENOS = (process.env.MONTOS_DISENOS ?? "clasico,rediseno").split(",");
const CAPTURAS = process.env.MONTOS_CAPTURAS ?? null;
const RETRASO_MS = 1500;
const ESCRITORIO = ANCHOS.filter((a) => a >= 1440);
const SOLO = process.env.MONTOS_PANTALLAS ? new Set(process.env.MONTOS_PANTALLAS.split(",")) : null;

const FICHA = `/dashboard/patients/${QA.pac}`;
const PANTALLAS = [
  { id: "ficha-resumen", url: `${FICHA}?tab=resumen`, ficha: true },
  { id: "ficha-facturacion", url: `${FICHA}?tab=facturacion`, ficha: true },
  { id: "factura-detalle-cobro", url: `${FICHA}?tab=facturacion`, ficha: true, abrir: "factura" },
  { id: "caja", url: "/dashboard/caja" },
  { id: "finanzas-resumen", url: "/dashboard/finanzas" },
  { id: "finanzas-saldos", url: "/dashboard/finanzas", abrir: "saldos" },
  { id: "inicio", url: "/dashboard" },
  { id: "agenda", url: "/dashboard/agenda" },
  { id: "pacientes", url: "/dashboard/patients" },
];

// ── En la página ──────────────────────────────────────────────────────────
/** Montos visibles («$1,234.56», «−$20»), con el texto que los rodea. Ámbito: un selector o todo el body. */
function montosVisibles(ambito) {
  const raiz = (ambito && document.querySelector(ambito)) || document.body;
  const re = /([−-]?)\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/g;
  const salida = [];
  const recorrer = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT);
  for (let n = recorrer.nextNode(); n; n = recorrer.nextNode()) {
    const el = n.parentElement;
    if (!el || !n.textContent || !n.textContent.includes("$")) continue;
    if (el.closest("script,style,noscript,template,[aria-hidden='true']")) continue;
    if (typeof el.checkVisibility === "function" && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    for (const m of n.textContent.matchAll(re)) {
      const valor = Number(m[2].replace(/,/g, "")) * (m[1] ? -1 : 1);
      const etiqueta = (el.closest("button,li,tr,[class*='Row'],[class*='row'],div")?.innerText ?? "").replace(/\s+/g, " ").slice(0, 90);
      salida.push({ valor, etiqueta });
    }
  }
  return salida;
}
/**
 * Cabecera de la ficha: el botón «Cobrar …» y las cifras de «Saldo pendiente» que se vean. Con el arreglo,
 * cada «Saldo pendiente» lleva `data-saldo-pendiente` (Resumen y lateral pueden verse a la vez); sin él
 * (el código de antes) se busca la cifra que sigue al rótulo.
 */
function cifrasDeLaFicha() {
  const boton = [...document.querySelectorAll("button")].map((b) => b.innerText.trim()).find((t) => /^Cobrar(\s|$)/.test(t) && t !== "Cobrar hoy" && t !== "Cobrar") ?? null;
  const cifra = /([−-]?\$[\d,]+(?:\.\d{2})?|…)/;
  const marcados = [...document.querySelectorAll("[data-saldo-pendiente]")].filter((el) => el.getBoundingClientRect().height > 0);
  let saldos;
  if (marcados.length) saldos = marcados.map((el) => (el.innerText.match(cifra) ?? [null, null])[1]).filter(Boolean);
  else {
    const m = (document.body?.innerText ?? "").match(/Saldo pendiente\s*\n?\s*([−-]?\$[\d,]+(?:\.\d{2})?|…)/);
    saldos = m ? [m[1]] : [];
  }
  return { boton, saldo: saldos.join(" / ") || null, saldos };
}
/** ¿Queda algo cargando a la vista? (esqueletos, `animate-pulse`, `aria-busy`). */
function cargandoAlgo() {
  return [...document.querySelectorAll("[aria-busy='true'], .animate-pulse, [class*='skeleton' i], [class*='esqueleto' i]")]
    .some((el) => el.getBoundingClientRect().height > 0 && (typeof el.checkVisibility !== "function" || el.checkVisibility({ checkVisibilityCSS: true })));
}
/**
 * Espera a que no quede nada cargando y a que los montos del ámbito dejen de cambiar (2 s iguales; máx.
 * 60 s): hay tarjetas que llegan solas, y medir un esqueleto daría «montos ocultos» que no lo están.
 */
async function esperarQuieto(page, ambito) {
  const t0 = Date.now();
  let antes = "";
  let iguales = 0;
  while (Date.now() - t0 < 60_000) {
    const ocupado = await page.evaluate(cargandoAlgo).catch(() => true);
    const ahora = JSON.stringify(await page.evaluate(montosVisibles, ambito).catch(() => null));
    iguales = !ocupado && ahora === antes ? iguales + 1 : 0;
    antes = ahora;
    if (iguales >= 7) return;
    await page.waitForTimeout(300);
  }
}
const pesos = (t) => (t && /\$/.test(t) ? Number(t.replace(/[^\d.]/g, "")) : null);

// ── Una pantalla a un ancho ───────────────────────────────────────────────
async function medir(browser, pantalla, ancho, diseno) {
  const ctx = await browser.newContext({ viewport: { width: ancho, height: ancho < 800 ? 844 : 900 }, timezoneId: "America/Mexico_City", locale: "es-MX" });
  await ctx.addCookies([cookieDeSesion(SUPABASE, BASE)]);
  // La cifra que tarda: se retrasa a propósito para ver qué se pinta mientras llega.
  await ctx.route("**/lo-que-aun-no-se-debe", async (r) => { await new Promise((ok) => setTimeout(ok, RETRASO_MS)); await r.continue(); });
  const page = await ctx.newPage();
  const errores = [];
  page.on("pageerror", (e) => errores.push(String(e).slice(0, 200)));
  const vistos = new Set();
  await page.goto(BASE + pantalla.url, { waitUntil: "commit", timeout: 300_000 });
  // Mientras carga: todo lo que diga la cabecera de la ficha.
  const t0 = Date.now();
  let quieto = 0;
  let ultimo = "";
  while (Date.now() - t0 < 90_000) {
    const c = await page.evaluate(cifrasDeLaFicha).catch(() => null);
    if (c) {
      if (c.boton) vistos.add("boton:" + c.boton);
      for (const x of c.saldos) vistos.add("saldo:" + x);
    }
    const ocupado = await page.evaluate(() => document.readyState !== "complete" || !!document.querySelector("[aria-busy='true']")).catch(() => true);
    const firma = JSON.stringify(c);
    quieto = !ocupado && firma === ultimo ? quieto + 1 : 0;
    ultimo = firma;
    if (quieto >= 12 && Date.now() - t0 > RETRASO_MS + 1500) break;
    await page.waitForTimeout(100);
  }
  await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
  let ambito = null;
  if (pantalla.abrir === "factura") {
    const b = page.getByRole("button", { name: "Cobrar", exact: true });
    if ((await b.count()) !== 1) throw new Error(`${pantalla.id}@${ancho}: botón «Cobrar» de la factura: ${await b.count()}`);
    // Con `next dev` cargado el primer clic puede llegar antes de que el botón responda: un segundo intento.
    const dialogo = page.getByRole("dialog").last();
    // El cobro, «Editar», «Reembolsar»… del detalle salen cuando responde /permisos-cobro (arranca en «no»).
    // Se espera esa respuesta: si no, un ancho medido antes de que llegue parecería «sin cobro».
    const permisos = page.waitForResponse((r) => r.url().includes("/permisos-cobro"), { timeout: 120_000 });
    await b.click();
    if (!(await dialogo.waitFor({ timeout: 45_000 }).then(() => true, () => false))) {
      await b.click();
      await dialogo.waitFor({ timeout: 60_000 });
    }
    // Con el rediseño el cobro va dentro del detalle, pero solo cuando responde /permisos-cobro (1–5 s):
    // se espera a que salga para no medir el detalle a medias. Si no sale, es un fallo de verdad.
    const r = await permisos.catch(() => null);
    if (!r || !r.ok()) errores.push(`/permisos-cobro no respondió bien (${r ? r.status() : "sin respuesta"})`);
    await page.waitForTimeout(1500);
    await page.evaluate(() => document.querySelectorAll("[role='dialog']").forEach((d, i, todos) => { if (i === todos.length - 1) d.setAttribute("data-montos-ambito", "1"); }));
    ambito = "[data-montos-ambito]";
  } else if (pantalla.abrir === "saldos") {
    // Sin rediseño, «Saldos» es una pestaña; con rediseño Finanzas es una sola página (ya la mide «finanzas-resumen»).
    const b = page.getByRole("button", { name: "Saldos", exact: true });
    const n = await b.count();
    if (n > 1) throw new Error(`${pantalla.id}@${ancho}: pestaña «Saldos»: ${n}`);
    if (n === 1) await b.click();
    else if (diseno !== "rediseno") throw new Error(`${pantalla.id}@${ancho}: sin pestaña «Saldos»`);
  }
  await esperarQuieto(page, ambito);
  const montos = await page.evaluate(montosVisibles, ambito);
  const fin = await page.evaluate(cifrasDeLaFicha);
  const esRediseno = await page.evaluate(() => !!document.querySelector("[class*='heroRediseno'], [class*='menuFijos']"));
  if (CAPTURAS) {
    fs.mkdirSync(CAPTURAS, { recursive: true });
    await page.screenshot({ path: path.join(CAPTURAS, `${diseno}-${pantalla.id}-${ancho}.png`), fullPage: true }).catch(() => {});
  }
  await ctx.close();
  return { montos, fin, vistos: [...vistos], errores, esRediseno };
}

// ── Todo ───────────────────────────────────────────────────────────────────
const p = clientePrisma();
await sembrar(p);
const browser = await chromium.launch({ headless: true, ...(process.env.MONTOS_CHROMIUM ? { executablePath: process.env.MONTOS_CHROMIUM } : {}) });
const fallos = [];
const informe = [];
for (const diseno of DISENOS) {
  await ponerRediseno(p, diseno === "rediseno");
  console.log(`\n== ${diseno}: espero 65 s a que el panel relea el interruptor (caché de 60 s)…`);
  await new Promise((ok) => setTimeout(ok, 65_000));
  for (const pantalla of PANTALLAS.filter((x) => !SOLO || SOLO.has(x.id))) {
    const porAncho = {};
    for (const ancho of ANCHOS) porAncho[ancho] = await medir(browser, pantalla, ancho, diseno);
    // Un ancho que no coincide con los demás (o que tuvo errores) se mide OTRA vez antes de juzgarlo: con
    // `next dev` cargado, el primer ancho que se mide suele llegar antes que alguna respuesta (visto el 28-nov:
    // el que faltaba cambiaba al cambiar el orden de los anchos). Una diferencia de verdad sale las dos veces.
    const firma = (a) => JSON.stringify([...new Set(porAncho[a].montos.map((m) => m.valor))].sort((x, y) => x - y));
    const todas = ANCHOS.map(firma);
    const masComun = todas.sort((x, y) => todas.filter((z) => z === y).length - todas.filter((z) => z === x).length)[0];
    for (const ancho of ANCHOS) {
      if (firma(ancho) !== masComun || porAncho[ancho].errores.length) {
        console.log(`  ${diseno}/${pantalla.id}@${ancho}: no coincide con los demás anchos; se mide otra vez`);
        porAncho[ancho] = await medir(browser, pantalla, ancho, diseno);
      }
    }
    for (const ancho of ANCHOS) {
      const r = porAncho[ancho];
      if ((diseno === "rediseno") !== r.esRediseno && pantalla.ficha) fallos.push(`${diseno}/${pantalla.id}@${ancho}: la ficha no está en el diseño esperado`);
      if (r.errores.length) fallos.push(`${diseno}/${pantalla.id}@${ancho}: errores de página: ${r.errores.join(" | ")}`);
    }
    // 1) Un ancho angosto no enseña montos que el escritorio no tenga; el escritorio es igual entre sí.
    const conjunto = (a) => new Set(porAncho[a].montos.map((m) => m.valor));
    const ref = new Set(ESCRITORIO.flatMap((a) => [...conjunto(a)]));
    for (const a of ESCRITORIO) {
      const dif = [...ref].filter((v) => !conjunto(a).has(v));
      if (dif.length) fallos.push(`${diseno}/${pantalla.id}: a ${a} px faltan ${dif.join(", ")} que otro ancho de escritorio sí enseña`);
    }
    const fila = { diseno, pantalla: pantalla.id, montos: [...ref].sort((x, y) => x - y), ocultos: {}, ficha: {} };
    for (const a of ANCHOS) {
      const extra = [...conjunto(a)].filter((v) => !ref.has(v));
      if (extra.length) {
        const ej = porAncho[a].montos.filter((m) => extra.includes(m.valor)).map((m) => `${m.valor} («${m.etiqueta}»)`);
        fallos.push(`${diseno}/${pantalla.id}: a ${a} px sale ${ej.join("; ")}, que no sale en escritorio`);
      }
      const ocultos = [...ref].filter((v) => !conjunto(a).has(v));
      if (ocultos.length) fila.ocultos[a] = ocultos;
    }
    // 2) Ficha: la cabecera y «Saldo pendiente» valen lo que se debe, en todos los anchos y desde que aparecen.
    if (pantalla.ficha && !pantalla.abrir) {
      for (const a of ANCHOS) {
        const r = porAncho[a];
        fila.ficha[a] = { boton: r.fin.boton, saldo: r.fin.saldo, vistos: r.vistos };
        if (pesos(r.fin.boton) !== QA.debeHoy) fallos.push(`${diseno}/${pantalla.id}@${a}: la cabecera dice «${r.fin.boton}», no $${QA.debeHoy}`);
        for (const x of r.fin.saldos) if (pesos(x) !== QA.debeHoy) fallos.push(`${diseno}/${pantalla.id}@${a}: «Saldo pendiente» dice ${x}, no $${QA.debeHoy}`);
        for (const v of r.vistos) {
          const n = pesos(v.split(":").slice(1).join(":"));
          if (n !== null && n !== QA.debeHoy) fallos.push(`${diseno}/${pantalla.id}@${a}: mientras cargaba se vio «${v}» (luego cambia a $${QA.debeHoy})`);
        }
      }
    }
    informe.push(fila);
    console.log(`${diseno}/${pantalla.id}: ${fila.montos.length} montos distintos; ocultos en angosto: ${JSON.stringify(fila.ocultos)}${pantalla.ficha && !pantalla.abrir ? "; cabecera: " + ANCHOS.map((a) => `${a}=${fila.ficha[a].boton}`).join(" ") : ""}`);
  }
}
await browser.close();
await ponerRediseno(p, false);
await p.$disconnect();
if (CAPTURAS) fs.writeFileSync(path.join(CAPTURAS, "informe.json"), JSON.stringify({ anchos: ANCHOS, informe, fallos }, null, 1));
console.log(fallos.length ? `\nFALLA (${fallos.length}):\n  ` + fallos.join("\n  ") : "\nOK: los mismos montos en todos los anchos, y la cabecera nunca enseña una cifra que luego cambia.");
process.exit(fallos.length ? 1 : 0);
