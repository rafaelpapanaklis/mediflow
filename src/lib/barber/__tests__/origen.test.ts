// ws6-t5 — origen de anuncio de la barbería: captura de la primera visita,
// elección en el alta, guardado tolerante sin tabla y etiqueta de /admin.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import {
  BARBER_ORIGEN_STORAGE_KEY,
  dtoOrigenAnuncio,
  elegirOrigenDeAlta,
  esRutaDeOrigenBarber,
  limpiarPrimeraVisita,
  primeraVisitaParaGuardar,
} from "../origen-core";
import { apuntarPrimeraVisitaBarber, leerPrimeraVisitaBarber, type AlmacenOrigen } from "../origen-navegador";
import { cargarOrigenAnuncioBarberia, conTope, guardarOrigenDeAlta, olvidarTablaOrigen, type DbOrigen } from "../origen-store";
import { empaquetarUtm } from "@/lib/ads/utm";
import { empaquetarMeta } from "@/lib/ads/meta-click";
import { empaquetarClick } from "@/lib/ads/click-ids";

const AHORA = Date.UTC(2026, 10, 29, 22, 0, 0);
const DIA = 24 * 60 * 60 * 1000;
const FBCLID = "IwAR0abcdefghijKLMNOP";
const GCLID = "Cj0KCQiA_abcdefghij";
const RAIZ = join(__dirname, "..", "..", "..", "..");

function memoria(): AlmacenOrigen & { datos: Map<string, string> } {
  const datos = new Map<string, string>();
  return { datos, getItem: (k) => datos.get(k) ?? null, setItem: (k, v) => void datos.set(k, v) };
}

const ANUNCIO = "?utm_source=facebook&utm_medium=paid_social&utm_campaign=Barber%20Nov&utm_content=video-1&fbclid=" + FBCLID;

// ── Captura en el navegador ────────────────────────────────────────────────

test("rutas que miden: landing, blog, comparar y registro; nada del panel ni del dental", () => {
  for (const r of ["/barberias", "/barberias/blog/x", "/barberias/comparar", "/barber/registro"]) {
    assert.equal(esRutaDeOrigenBarber(r), true, r);
  }
  for (const r of ["/", "/barber/agenda", "/barber/entrar", "/b/la-navaja", "/barberiasx", "/registro"]) {
    assert.equal(esRutaDeOrigenBarber(r), false, r);
  }
});

test("la PRIMERA visita con anuncio se guarda y la segunda NO la pisa", () => {
  const s = memoria();
  assert.equal(apuntarPrimeraVisitaBarber("/barberias", ANUNCIO, s, AHORA), true);
  // Días después llega por Google: no se toca.
  assert.equal(apuntarPrimeraVisitaBarber("/barber/registro", "?gclid=" + GCLID + "&utm_campaign=otra", s, AHORA + 3 * DIA), false);
  const p = leerPrimeraVisitaBarber(s, AHORA + 3 * DIA);
  assert.ok(p);
  assert.equal(p.utm_campaign, "Barber Nov");
  assert.equal(p.utm_content, "video-1");
  assert.equal(p.fbclid, FBCLID);
  assert.equal(p.gclid, undefined);
  assert.equal(p.path, "/barberias");
  assert.equal(p.at, AHORA);
});

test("contraprueba: una visita SIN parámetros no ocupa el lugar de la primera", () => {
  const s = memoria();
  assert.equal(apuntarPrimeraVisitaBarber("/barberias", "", s, AHORA), false);
  assert.equal(apuntarPrimeraVisitaBarber("/barberias", "?ref=algo", s, AHORA), false);
  assert.equal(s.datos.size, 0);
  assert.equal(apuntarPrimeraVisitaBarber("/barberias/blog/post", ANUNCIO, s, AHORA + DIA), true);
  assert.equal(leerPrimeraVisitaBarber(s, AHORA + DIA)?.path, "/barberias/blog/post");
});

test("fuera de las rutas de barber no se apunta nada", () => {
  const s = memoria();
  assert.equal(apuntarPrimeraVisitaBarber("/", ANUNCIO, s, AHORA), false);
  assert.equal(s.datos.size, 0);
});

test("a los 90 días caduca y la siguiente visita con anuncio pasa a ser la primera", () => {
  const s = memoria();
  apuntarPrimeraVisitaBarber("/barberias", ANUNCIO, s, AHORA);
  const despues = AHORA + 91 * DIA;
  assert.equal(leerPrimeraVisitaBarber(s, despues), null);
  assert.ok(primeraVisitaParaGuardar(s.datos.get(BARBER_ORIGEN_STORAGE_KEY), "/barberias", new URLSearchParams("?utm_source=google"), despues));
});

test("sin storage (bloqueado) no lanza", () => {
  const roto: AlmacenOrigen = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("x"); } };
  assert.equal(apuntarPrimeraVisitaBarber("/barberias", ANUNCIO, roto, AHORA), false);
  assert.equal(leerPrimeraVisitaBarber(roto, AHORA), null);
  assert.equal(apuntarPrimeraVisitaBarber("/barberias", ANUNCIO, null, AHORA), false);
});

// ── Lo que llega en el cuerpo del alta ─────────────────────────────────────

test("el cuerpo se limpia: ids con forma inválida fuera, texto acotado, ruta sin query", () => {
  const p = limpiarPrimeraVisita({
    v: 1, at: AHORA, path: "/barberias?x=1\u0000",
    utm_source: "  meta\u0007 ", utm_campaign: "x".repeat(500),
    fbclid: "corto", gclid: "<script>alert(1)</script>", otra: "no",
  }, AHORA);
  assert.ok(p);
  assert.equal(p.utm_source, "meta");
  assert.equal(p.utm_campaign?.length, 120);
  assert.equal(p.fbclid, undefined);
  assert.equal(p.gclid, undefined);
  assert.equal(p.path, "/barberias");
  assert.equal((p as unknown as Record<string, unknown>).otra, undefined);
});

test("cuerpos basura → null (nunca lanza)", () => {
  for (const c of [null, undefined, "x", 3, [], {}, { v: 2, at: AHORA, utm_source: "a" }, { v: 1, at: "hoy", utm_source: "a" },
    { v: 1, at: AHORA + 5 * DIA, utm_source: "a" }, { v: 1, at: AHORA - 100 * DIA, utm_source: "a" }, { v: 1, at: AHORA, path: "/barberias" }]) {
    assert.equal(limpiarPrimeraVisita(c, AHORA), null, JSON.stringify(c));
  }
});

// ── Elección en el alta ────────────────────────────────────────────────────

function cookies(mapa: Record<string, string | null>) {
  return (n: string) => mapa[n] ?? undefined;
}

test("manda la primera visita del navegador, ENTERA, aunque las cookies digan otra cosa", () => {
  const cuerpo = { v: 1, at: AHORA - 5 * DIA, path: "/barberias", utm_source: "facebook", utm_campaign: "A", utm_content: "ad1", fbclid: FBCLID };
  const leer = cookies({
    dc_utm1: empaquetarUtm({ utm: { source: "google", campaign: "B" }, at: AHORA - DIA }),
    dc_ads: empaquetarClick({ ids: { gclid: GCLID }, at: AHORA - DIA }),
  });
  const f = elegirOrigenDeAlta(cuerpo, leer, AHORA);
  assert.equal(f.fuente, "navegador");
  assert.equal(f.utmCampaign, "A");
  assert.equal(f.utmContent, "ad1");
  assert.equal(f.fbclid, FBCLID);
  assert.equal(f.gclid, null, "no se mezclan fuentes");
  assert.equal(f.firstSeenAt?.getTime(), AHORA - 5 * DIA);
});

test("sin navegador: las cookies del dental (primer UTM + fbclid + gclid), fecha la más vieja", () => {
  const leer = cookies({
    dc_utm1: empaquetarUtm({ utm: { source: "facebook", campaign: "Primera", content: "c1" }, at: AHORA - 10 * DIA }),
    dc_utm2: empaquetarUtm({ utm: { source: "facebook", campaign: "Ultima" }, at: AHORA - DIA }),
    dc_meta: empaquetarMeta({ fbclid: FBCLID, at: AHORA - 2 * DIA }),
  });
  const f = elegirOrigenDeAlta(null, leer, AHORA);
  assert.equal(f.fuente, "cookies");
  assert.equal(f.utmCampaign, "Primera");
  assert.equal(f.utmContent, "c1");
  assert.equal(f.fbclid, FBCLID);
  assert.equal(f.gclid, null);
  assert.equal(f.firstSeenAt?.getTime(), AHORA - 10 * DIA);
});

test("ni navegador ni cookies → «ninguna» (orgánico); un cuerpo inválido cae a las cookies", () => {
  const vacia = elegirOrigenDeAlta(undefined, cookies({}), AHORA);
  assert.equal(vacia.fuente, "ninguna");
  assert.equal(vacia.utmSource, null);
  const conCookie = elegirOrigenDeAlta({ v: 1, at: "x" }, cookies({ dc_ads: empaquetarClick({ ids: { gclid: GCLID }, at: AHORA - DIA }) }), AHORA);
  assert.equal(conCookie.fuente, "cookies");
  assert.equal(conCookie.gclid, GCLID);
});

// ── Guardado (base falsa) ──────────────────────────────────────────────────

function textoSql(q: Prisma.Sql): string {
  return q.strings.join("?");
}

function dbFalsa(opts: { existe: boolean; filas?: unknown[]; insertLanza?: boolean }) {
  const consultas: string[] = [];
  const inserts: unknown[][] = [];
  const db: DbOrigen = {
    async $queryRaw<T>(q: Prisma.Sql): Promise<T> {
      const t = textoSql(q);
      consultas.push(t);
      if (t.includes("to_regclass")) return [{ existe: opts.existe }] as T;
      if (!opts.existe) throw Object.assign(new Error('relation "barber_origen" does not exist'), { code: "P2010", meta: { code: "42P01" } });
      return (opts.filas ?? []) as T;
    },
    async $executeRaw(q: Prisma.Sql): Promise<number> {
      consultas.push(textoSql(q));
      if (!opts.existe) throw new Error('relation "barber_origen" does not exist');
      if (opts.insertLanza) throw new Error("se cayó la base");
      inserts.push(q.values);
      return 1;
    },
  };
  return { db, consultas, inserts };
}

beforeEach(() => olvidarTablaOrigen());

test("guarda con el id que creó el servidor y ON CONFLICT DO NOTHING (la primera gana)", async () => {
  const { db, consultas, inserts } = dbFalsa({ existe: true });
  const cuerpo = { v: 1, at: AHORA - DIA, path: "/barberias", utm_source: "facebook", utm_campaign: "A", fbclid: FBCLID };
  const r = await guardarOrigenDeAlta(db, "shop_1", cuerpo, cookies({}), AHORA);
  assert.deepEqual(r, { resultado: "guardado", fuente: "navegador" });
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0][0], "shop_1");
  assert.ok(inserts[0].includes(FBCLID));
  assert.match(consultas.find((c) => c.includes("INSERT")) ?? "", /ON CONFLICT \("barbershopId"\) DO NOTHING/);
});

test("contraprueba: SIN la tabla no se intenta el INSERT, el alta no lanza y se pregunta UNA vez", async () => {
  const { db, consultas } = dbFalsa({ existe: false });
  for (let i = 0; i < 5; i++) {
    const r = await guardarOrigenDeAlta(db, `shop_${i}`, { v: 1, at: AHORA, utm_source: "x" }, cookies({}), AHORA + i * 1000);
    assert.equal(r.resultado, "sin-tabla");
  }
  assert.equal(consultas.filter((c) => c.includes("barber_origen") && !c.includes("to_regclass")).length, 0);
  assert.equal(consultas.filter((c) => c.includes("to_regclass")).length, 1);
});

test("si la PRIMERA pregunta falla por red, se intenta el INSERT igual y no se recuerda «sin tabla»", async () => {
  let preguntas = 0;
  const inserts: unknown[] = [];
  const db: DbOrigen = {
    async $queryRaw<T>(): Promise<T> {
      preguntas++;
      if (preguntas === 1) throw new Error("Timed out fetching a new connection from the connection pool");
      return [{ existe: true }] as T;
    },
    async $executeRaw(q: Prisma.Sql) { inserts.push(q.values); return 1; },
  };
  const r = await guardarOrigenDeAlta(db, "shop_1", { v: 1, at: AHORA, utm_source: "facebook" }, cookies({}), AHORA);
  assert.equal(r.resultado, "guardado");
  assert.equal(inserts.length, 1);
  // La ficha, con la pregunta ya buena, lee normal (no se quedó «sin tabla» recordado).
  const o = await cargarOrigenAnuncioBarberia({ ...db, $queryRaw: (async <T,>(q: Prisma.Sql) => (textoSql(q).includes("to_regclass") ? [{ existe: true }] : []) as T) as DbOrigen["$queryRaw"] }, "shop_1");
  assert.equal(o.etiqueta, "Sin dato");
  assert.equal(preguntas, 1, "la ficha volvió a preguntar con su propia base: el fallo no quedó recordado");
});

test("conTope: una base lenta no alarga el alta más del tope; una rápida devuelve lo suyo", async () => {
  const lenta = new Promise<string>((r) => setTimeout(() => r("tarde"), 300));
  const t0 = Date.now();
  assert.equal(await conTope(lenta, 30, "tope"), "tope");
  assert.ok(Date.now() - t0 < 250);
  assert.equal(await conTope(Promise.resolve("ya"), 1000, "tope"), "ya");
});

test("si el INSERT falla, se traga el error (el alta sigue)", async () => {
  const { db } = dbFalsa({ existe: true, insertLanza: true });
  const r = await guardarOrigenDeAlta(db, "shop_1", null, cookies({}), AHORA);
  assert.equal(r.resultado, "error");
});

test("sin id de barbería no escribe nada", async () => {
  const { db, consultas } = dbFalsa({ existe: true });
  const r = await guardarOrigenDeAlta(db, "", null, cookies({}), AHORA);
  assert.equal(r.resultado, "error");
  assert.equal(consultas.length, 0);
});

// ── Ficha de /admin ────────────────────────────────────────────────────────

test("etiquetas: Meta · campaña · anuncio, Google Ads, Otro, Orgánico y Sin dato", () => {
  const base = { utmSource: null, utmMedium: null, utmCampaign: null, utmContent: null, fbclid: null, gclid: null, landingPath: null, firstSeenAt: null, fuente: "ninguna", createdAt: new Date(AHORA) };
  assert.equal(dtoOrigenAnuncio({ ...base, fuente: "navegador", utmSource: "facebook", utmCampaign: "Barber Nov", utmContent: "video-1", fbclid: FBCLID }).etiqueta, "Meta · Barber Nov · video-1");
  assert.equal(dtoOrigenAnuncio({ ...base, fbclid: FBCLID }).etiqueta, "Meta");
  assert.equal(dtoOrigenAnuncio({ ...base, gclid: GCLID }).etiqueta, "Google Ads");
  assert.equal(dtoOrigenAnuncio({ ...base, utmSource: "newsletter" }).etiqueta, "Otro · newsletter");
  const org = dtoOrigenAnuncio(base);
  assert.equal(org.etiqueta, "Orgánico");
  assert.equal(org.canal, "organico");
  const viejo = dtoOrigenAnuncio(null);
  assert.equal(viejo.etiqueta, "Sin dato");
  assert.equal(viejo.detalle, null);
});

test("el DTO no lleva los ids de clic completos (solo si hubo)", () => {
  const d = dtoOrigenAnuncio({ utmSource: "facebook", utmMedium: null, utmCampaign: "A", utmContent: null, fbclid: FBCLID, gclid: GCLID, landingPath: "/barberias", firstSeenAt: new Date(AHORA), fuente: "navegador", createdAt: new Date(AHORA) });
  const json = JSON.stringify(d);
  assert.ok(!json.includes(FBCLID));
  assert.ok(!json.includes(GCLID));
  assert.equal(d.detalle?.conFbclid, true);
  assert.equal(d.detalle?.conGclid, true);
  assert.equal(d.detalle?.primeraVisita, new Date(AHORA).toISOString());
});

test("lectura de /admin: sin tabla → Sin dato sin consultar la tabla; con fila → su etiqueta; una sucursal mira a su matriz", async () => {
  const sin = dbFalsa({ existe: false });
  assert.equal((await cargarOrigenAnuncioBarberia(sin.db, "shop_1")).etiqueta, "Sin dato");
  assert.equal(sin.consultas.filter((c) => !c.includes("to_regclass")).length, 0);

  olvidarTablaOrigen();
  const con = dbFalsa({ existe: true, filas: [{ utmSource: "meta", utmMedium: null, utmCampaign: "C", utmContent: "K", fbclid: null, gclid: null, landingPath: null, firstSeenAt: null, fuente: "cookies", createdAt: new Date(AHORA) }] });
  assert.equal((await cargarOrigenAnuncioBarberia(con.db, "shop_1")).etiqueta, "Meta · C · K");
  assert.match(con.consultas.at(-1) ?? "", /coalesce\(x\."parentId", x\."id"\)/);

  olvidarTablaOrigen();
  const vacia = dbFalsa({ existe: true, filas: [] });
  assert.equal((await cargarOrigenAnuncioBarberia(vacia.db, "shop_viejo")).etiqueta, "Sin dato");
});

// ── Cableado ───────────────────────────────────────────────────────────────

test("el alta guarda el origen DESPUÉS de la transacción, con shopId, en su propio try", () => {
  const src = readFileSync(join(RAIZ, "src/app/api/barber/auth/register/route.ts"), "utf8");
  const tx = src.indexOf("prisma.$transaction");
  const guardar = src.indexOf("guardarOrigenDeAlta(prisma, shopId, b.origen");
  assert.match(src, /conTope\(\s*guardarOrigenDeAlta\(/, "con tope de espera");
  const socios = src.indexOf("claimBarberReferral(shopId");
  assert.ok(tx > 0 && guardar > tx && guardar < socios, "orden: transacción → origen → socios");
  const bloque = src.slice(src.lastIndexOf("try {", guardar), guardar);
  assert.ok(bloque.length < 260, "va en su propio try");
});

test("el formulario manda la primera visita y /barberias monta la captura", () => {
  const form = readFileSync(join(RAIZ, "src/components/barber/barber-registro-form.tsx"), "utf8");
  assert.match(form, /origen: leerPrimeraVisitaBarber\(\)/);
  assert.match(form, /apuntarPrimeraVisitaBarber\(window\.location\.pathname, window\.location\.search\)/);
  const layout = readFileSync(join(RAIZ, "src/app/barberias/layout.tsx"), "utf8");
  assert.match(layout, /<BarberOrigenCaptura \/>/);
  const comp = readFileSync(join(RAIZ, "src/components/public/barberias/origen-captura.tsx"), "utf8");
  assert.ok(comp.startsWith('"use client";'));
});

test("el SQL crea la tabla con RLS, es idempotente y no borra nada", () => {
  const sql = readFileSync(join(RAIZ, "sql/barber_origen.sql"), "utf8").replace(/--[^\n]*/g, "");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS "barber_origen"/);
  assert.match(sql, /ALTER TABLE "barber_origen" ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /SET LOCAL lock_timeout/);
  assert.doesNotMatch(sql, /\bDROP\b|\bDELETE\s+FROM\b|\bTRUNCATE\b|^\s*UPDATE\b|\bALTER\s+TABLE\s+"barber_shops"/im);
});
