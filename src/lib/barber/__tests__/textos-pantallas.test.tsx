// ═══════════════════════════════════════════════════════════════════════
// Arreglos de textos y pantallas (ws6-t4, 28-nov-2026), la parte que se
// prueba sin base. Fuente: REPORTE-ws6-t1-uso.md, tabla MENORES.
//
//   npx tsx --tsconfig tsconfig.test.json --test src/lib/barber/__tests__/textos-pantallas.test.tsx
//
// m2 fila sin espera · m6 «Mi cuenta» sin WhatsApp · m7 % y horas muertas ·
// m8 plurales · m9 un solo formateador de dinero · m11 base partida y texto ·
// m14 404 en un idioma · m16 hora de cara al cliente e IVA del anual.
// (m1, m7 y m11 contra Postgres: textos-pantallas-integration.test.ts;
//  m15: sucursales-encontrar.test.ts.)
// ═══════════════════════════════════════════════════════════════════════
import Module from "node:module";
import path from "node:path";
import fs from "node:fs";
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { Prisma } from "@prisma/client";

const RAIZ = path.resolve(__dirname, "../../../..");
const SRC = path.join(RAIZ, "src");
const leer = (rel: string) => fs.readFileSync(path.join(RAIZ, rel), "utf8");

// ── Dobles por ruta resuelta (sin flags): «Mi cuenta» y la 404 ──────────
let waConectado = false;
/** ws6-t2 (1-dic): ¿Meta aprobó la plantilla del código? */
let codigoAprobado = true;
/** ws6-t2: ¿ya se pegó el SQL de la contraseña de «Mi cuenta»? */
let contrasenasListas = false;
const SHOP = { id: "s1", name: "Barbería Uno", slug: "uno", phone: null, address: null, city: "CDMX", state: null, timezone: "America/Mexico_City", locale: "es", logoUrl: null, branchName: null };
const dobles = new Map<string, unknown>([
  [path.join(SRC, "lib/barber/client-portal.ts"), {
    __esModule: true,
    PORTAL_CODE_TTL_MIN: 10,
    resolvePortalShop: async () => SHOP,
    getPortalSession: async () => null,
    // ws6-t2: la página pregunta el estado completo (temporal pendiente) y si el portal tiene llave.
    getPortalSessionState: async () => null,
    portalAbierto: () => true,
    loadPortalData: async () => null,
  }],
  [path.join(SRC, "lib/barber/portal-password.ts"), {
    __esModule: true,
    portalPasswordReady: async () => contrasenasListas,
    readPortalPasswordById: async () => null,
  }],
  [path.join(SRC, "components/barber/portal/portal-cambiar-contrasena.tsx"), { __esModule: true, PortalCambiarContrasena: () => "CAMBIAR-CONTRASENA" }],
  [path.join(SRC, "lib/barber/whatsapp.ts"), { __esModule: true, barberiaPuedeMandarCodigoPortal: async () => waConectado, barberiaTieneCodigoPortalAprobado: async () => codigoAprobado }],
  [path.join(SRC, "components/barber/portal/portal-login.tsx"), {
    __esModule: true,
    PortalLogin: (p: { passwordEnabled?: boolean; codeEnabled?: boolean }) =>
      p.passwordEnabled ? `LOGIN-CON-CONTRASENA codigo=${p.codeEnabled ? "si" : "no"}` : "LOGIN-POR-WHATSAPP",
  }],
  [path.join(SRC, "components/barber/portal/portal-client.tsx"), { __esModule: true, PortalClient: () => "PORTAL" }],
  [path.join(SRC, "lib/barber/captcha.ts"), { __esModule: true, barberCaptchaSiteKey: () => null }],
]);
const M = Module as unknown as {
  _load: (r: string, p: unknown, m: boolean) => unknown;
  _resolveFilename: (r: string, p: unknown, m: boolean) => string;
};
const original = M._load;
M._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === "server-only" || request === "client-only") return {};
  if (request.endsWith(".css")) return {};
  if (request === "next/navigation") {
    return { __esModule: true, usePathname: () => "/barber/inicio", useRouter: () => ({ push() {}, refresh() {}, replace() {} }) };
  }
  if (request === "next/headers") {
    // La 404 de /b NO debe leer encabezados (rompe el ISR de /b/<slug>): si alguien lo hace, truena aquí.
    const prohibido = async () => {
      throw new Error("next/headers en la 404 pública de /b: vuelve dinámica cada página ISR de /b/<slug>");
    };
    return { __esModule: true, headers: prohibido, cookies: prohibido };
  }
  try {
    const file = M._resolveFilename(request, parent, isMain);
    if (dobles.has(file)) return dobles.get(file);
  } catch {
    /* lo resuelve el cargador normal */
  }
  return original.call(this, request, parent, isMain);
};

type Mods = {
  t: (locale: string) => (k: string, v?: Record<string, string | number>) => string;
  espera: typeof import("@/lib/barber/fila-espera");
  stats: typeof import("@/lib/barber/stats");
  pesos: typeof import("@/lib/barber/pesos");
  agenda: typeof import("@/lib/barber/agenda");
  sueldo: typeof import("@/lib/barber/sueldo-texto");
  bases: typeof import("@/lib/barber/comisiones-bases-core");
  idioma: typeof import("@/lib/barber/idioma-navegador");
  hora: typeof import("@/lib/barber/hora-cliente");
  landing: typeof import("@/lib/barber/landing");
};
let x: Mods;

before(async () => {
  const dicts = await import("@/i18n/dictionaries/barber");
  x = {
    t: (locale) => dicts.getBarberT(locale),
    espera: await import("@/lib/barber/fila-espera"),
    stats: await import("@/lib/barber/stats"),
    pesos: await import("@/lib/barber/pesos"),
    agenda: await import("@/lib/barber/agenda"),
    sueldo: await import("@/lib/barber/sueldo-texto"),
    bases: await import("@/lib/barber/comisiones-bases-core"),
    idioma: await import("@/lib/barber/idioma-navegador"),
    hora: await import("@/lib/barber/hora-cliente"),
    landing: await import("@/lib/barber/landing"),
  };
});

// ── m2 ──────────────────────────────────────────────────────────────────

test("m2: fila vacía = «sin espera», no la duración del servicio", () => {
  assert.deepEqual(x.espera.esperaDeLaFila({ enFila: 0, sillas: 2, avgServiceMin: 32 }), { tipo: "sinEspera" });
  // 3 personas, 2 sillas, 32 min → 48 → bloques de 5 = 50 min (la cuenta del celular del cliente).
  const r = x.espera.esperaDeLaFila({ enFila: 3, sillas: 2, avgServiceMin: 32 });
  assert.equal(r.tipo, "minutos");
  assert.equal(r.tipo === "minutos" ? r.texto : "", "50 min");
  assert.equal(x.t("es")("barber.agenda.queue.noWait"), "sin espera");
  // Contraprueba sobre la pantalla: ya no pinta el promedio pelón.
  const panel = leer("src/components/barber/walkin/walkin-panel.tsx");
  assert.doesNotMatch(panel, /queue\.eta"\)\} \$\{data\.avgServiceMin\} min/);
  assert.match(panel, /esperaDeLaFila\(/);
});

// ── m6 ──────────────────────────────────────────────────────────────────

async function pintarMiCuenta(): Promise<string> {
  const { default: Page } = await import("@/app/b/[slug]/mi-cuenta/page");
  return renderToStaticMarkup(await Page({ params: Promise.resolve({ slug: "uno" }) }));
}

test("m6: «Mi cuenta» sin WhatsApp conectado no promete un código: dice que no hay portal y manda a reservar", async () => {
  waConectado = false;
  const html = await pintarMiCuenta();
  assert.ok(html.includes("Esta barbería todavía no tiene portal"), html);
  assert.ok(html.includes('href="/b/uno/reservar"'));
  assert.ok(!html.includes("LOGIN-POR-WHATSAPP"), "no ofrece «mándame el código»");
});

test("m6: con WhatsApp conectado sigue la entrada por código (control)", async () => {
  waConectado = true;
  const html = await pintarMiCuenta();
  assert.ok(html.includes("LOGIN-POR-WHATSAPP"));
  assert.ok(!html.includes("todavía no tiene portal"));
});

test("ws6-t2 (1-dic): con WhatsApp pero sin el código aprobado por Meta no se promete un código", async () => {
  waConectado = true;
  codigoAprobado = false;
  try {
    assert.ok((await pintarMiCuenta()).includes("todavía no tiene portal"), "sin contraseñas: como sin WhatsApp");
    contrasenasListas = true;
    assert.ok((await pintarMiCuenta()).includes("LOGIN-CON-CONTRASENA codigo=no"));
    codigoAprobado = true;
    assert.ok((await pintarMiCuenta()).includes("LOGIN-CON-CONTRASENA codigo=si"), "contraprueba");
  } finally {
    codigoAprobado = true;
    contrasenasListas = false;
  }
});

test("ws6-t2: con las contraseñas listas se entra aunque no haya WhatsApp (sin «olvidé» por código)", async () => {
  contrasenasListas = true;
  try {
    waConectado = false;
    const sin = await pintarMiCuenta();
    assert.ok(sin.includes("LOGIN-CON-CONTRASENA codigo=no"), sin);
    assert.ok(!sin.includes("todavía no tiene portal"));
    waConectado = true;
    assert.ok((await pintarMiCuenta()).includes("LOGIN-CON-CONTRASENA codigo=si"));
  } finally {
    contrasenasListas = false;
  }
});

// ── m7 ──────────────────────────────────────────────────────────────────

test("m7: sin % contra una base ≤ 0 (antes «+493.3 %» contra −$150)", () => {
  const D = (n: number) => new Prisma.Decimal(n);
  assert.equal(x.stats.pctChange(D(590), D(-150)), null);
  assert.equal(x.stats.pctChange(D(590), D(0)), null);
  assert.equal(x.stats.pctChange(D(150), D(100)), 50, "con base positiva, como siempre");
  const src = leer("src/lib/barber/stats.ts");
  assert.match(src, /p\.profit === null \|\| p\.profit <= 0 \? null : cambioPct/, "la ganancia anterior ≤ 0 tampoco da %");
});

test("m7: horas muertas solo hasta ahora", () => {
  const hoy = 20_000; // un día cualquiera (días UTC desde epoch)
  const dowHoy = new Date(hoy * 86_400_000).getUTCDay();
  // «Hoy» a la 1:40 a. m.: solo la hora 0 ya cerró.
  assert.deepEqual([...x.stats.horasYaPasadasPorDia({ fromDays: hoy, days: 1, todayDays: hoy, nowHour: 1 })], [[dowHoy, 1]]);
  // Semana que empieza ayer: ayer completo, hoy hasta las 15, los 5 que faltan no cuentan.
  const sem = x.stats.horasYaPasadasPorDia({ fromDays: hoy - 1, days: 7, todayDays: hoy, nowHour: 15 });
  assert.equal(sem.size, 2);
  assert.equal(sem.get((dowHoy + 6) % 7), 24);
  assert.equal(sem.get(dowHoy), 15);
  // Un mes ya pasado: todos los días completos.
  const mes = x.stats.horasYaPasadasPorDia({ fromDays: hoy - 40, days: 30, todayDays: hoy, nowHour: 3 });
  assert.equal(mes.size, 7);
  assert.ok([...mes.values()].every((h) => h === 24));
  // Un mes que incluye hoy: el día de la semana de hoy ya ocurrió antes completo → 24.
  const esteMes = x.stats.horasYaPasadasPorDia({ fromDays: hoy - 10, days: 30, todayDays: hoy, nowHour: 3 });
  assert.equal(esteMes.get(dowHoy), 24);
  assert.equal(x.t("es")("barber.reportes.occupancy.noneYet") !== "barber.reportes.occupancy.noneYet", true);
});

// ── m8 ──────────────────────────────────────────────────────────────────

test("m8: «1 ticket», «1 barbero», «1 persona» — y el plural con 3", () => {
  for (const [locale, uno, varios] of [
    ["es", ["1 ticket", "1 barbero", "1 persona en el panel"], ["3 tickets", "3 barberos", "3 personas en el panel"]],
    ["en", ["1 ticket", "1 barber", "1 person in the panel"], ["3 tickets", "3 barbers", "3 people in the panel"]],
  ] as const) {
    const t = x.t(locale);
    const keys = ["barber.reportes.payments.ticketsCount", "barber.admin.branches.barbersCount", "barber.admin.branches.peopleCount"];
    keys.forEach((k, i) => {
      assert.equal(t(k, { count: 1, n: "1" }), uno[i], `[${locale}] ${k}`);
      assert.equal(t(k, { count: 3, n: "3" }), varios[i], `[${locale}] ${k}`);
    });
  }
  // La línea de «Toda la cadena» arma sus partes con plural.
  const src = leer("src/components/barber/branches/branches-client.tsx");
  assert.match(src, /barbers: t\("branches\.barbersCount", \{ count: totals\.barbers \}\)/);
  assert.match(leer("src/components/barber/dashboard/reportes-view.tsx"), /payments\.ticketsCount/);
});

test("m8: ningún texto de barber dice «{count} <algo en plural>» sin forma de uno (barrido)", () => {
  // Los que quedan pelones: el número nunca es 1 en la práctica o no es un conteo de cosas.
  const PERMITIDOS = new Set([
    "admin.branch.consolidatedHint", // «Estás viendo {count} sedes juntas»: solo con 2 o más
    "agenda.card.moreServices", // «+{count} más»
    "agendaplus.grupo.juntosNo", // «Para {n} … {n} barberos»: grupo de 2+
    "ajustes.servicios.empty.seed",
    "ajustes.configuracion.loyalty.summary", // umbral de sellos ≥ 2
    "campanas.audiences.noShow.hint", // umbral de faltas ≥ 2
    "caja.ticket.loyaltyRedeem", // umbral de sellos ≥ 2
    "comparar.escenarios.nBarberos", // escenarios fijos de la página de comparar (2+)
    "estrellas.bonos.max",
    "landing.features.groups.llenar.items.web.body", // número de plantillas (10)
    "landing.features.groups.llenar.items.web.extra", // ws6-t5: BARBER_WEB_TEMPLATE_COUNT (3), nunca 1
    "landing.pricing.features.miniWebEditor", // ídem
    "membresias.clientes.cutsUnlimited",
    "reserva.fecha.libres", // sin uso
    "reserva.solicitudes.clienteVisitas", // zona de t6 (solicitudes): queda para la unión
    "saldoia.autoStopped", // se detiene a las 3 fallas
    "shell.unreadChats", // la barra lateral ya tiene su versión de uno
    "shell.pendingOrders", // ídem
    "shell.supportReplies", // ídem (r1 m1: con «supportReply» aparte)
    "shell.suscripcion.nBarbers", // con «oneBarber» aparte
    "suscripcion.alerts.overLimitBarbers", // siempre más que el tope (≥ 2)
    "suscripcion.alerts.overLimitBranches",
    "suscripcion.plans.messages", // cupos de cientos
    "bot.faq.max",
  ]);
  const dir = path.join(SRC, "i18n/dictionaries/barber");
  const malos: string[] = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".es.json"))) {
    const base = f.replace(".es.json", "");
    const walk = (o: unknown, p: string) => {
      if (o && typeof o === "object") {
        if ("one" in (o as object) && "other" in (o as object)) return;
        for (const [k, v] of Object.entries(o as object)) walk(v, p ? `${p}.${k}` : k);
      } else if (typeof o === "string" && /\{(count|n)\}\s+[a-záéíóúñ]+s\b/i.test(o) && !PERMITIDOS.has(`${base}.${p}`)) {
        malos.push(`${base}.${p} = ${o}`);
      }
    };
    walk(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")), "");
  }
  assert.deepEqual(malos, []);
});

// ── m9 ──────────────────────────────────────────────────────────────────

test("m9: un solo formateador — $199.50 (no $199.5), $1,500 (no $1500), $3,000", () => {
  const { formatoPesos } = x.pesos;
  assert.equal(formatoPesos(199.5), "$199.50");
  assert.equal(formatoPesos(1500), "$1,500");
  assert.equal(formatoPesos("3000"), "$3,000");
  assert.equal(formatoPesos(4500.05), "$4,500.05");
  assert.equal(formatoPesos(null), "$0");
  assert.equal(formatoPesos(1500, "en"), "$1,500", "en inglés tampoco «MX$»");
  // Los que antes tenían su propio Intl ahora pasan por él.
  assert.equal(x.agenda.formatMXN(199.5), "$199.50", "«Agregar un producto al cobro»");
  assert.equal(x.sueldo.salaryMoney(3000), "$3,000");
  const barberos = leer("src/components/barber/team/barbers-client.tsx");
  assert.doesNotMatch(barberos, /\$\$\{b\.chairRent/, "«Renta de silla · $1500» ya no se arma a mano");
  assert.match(barberos, /formatoPesos\(b\.chairRent \?\? 0\)/);
  assert.doesNotMatch(leer("src/lib/barber/agenda.ts"), /minimumFractionDigits: 0,\s*maximumFractionDigits: 2/);
  assert.doesNotMatch(leer("src/components/barber/stars/stars-card.tsx"), /maximumFractionDigits: 2,\s*minimumFractionDigits: 0/);
});

// ── m11 ─────────────────────────────────────────────────────────────────

test("m11: «Comisión, sueldo y propinas pendientes» y la base partida en servicios y productos", () => {
  assert.match(x.t("es")("barber.caja.comisiones.kpiToPayBarbersHint", { paid: "$0" }), /^Comisión, sueldo y propinas pendientes\./);
  assert.match(x.t("en")("barber.caja.comisiones.kpiToPayBarbersHint", { paid: "$0" }), /salary/);
  assert.deepEqual(x.bases.partirBase(300, 100), { servicios: 200, productos: 100 });
  assert.equal(x.bases.partirBase(300, 0), null, "sin productos, una sola base como antes");
  assert.equal(x.bases.partirBase(300, undefined), null);
  const cliente = leer("src/components/barber/commissions/comisiones-client.tsx");
  assert.match(cliente, /partirBase\(r\.commissionBase, productBases\[r\.barberId\]\)/);
  // Solo presentación: Comisiones no cambia su cálculo (commissions.ts intacto en esta rama).
  assert.doesNotMatch(leer("src/lib/barber/comisiones-bases.ts"), /UPDATE|INSERT|DELETE/);
});

// ── m14 ─────────────────────────────────────────────────────────────────

test("m14: el idioma del navegador decide; sin pista, español", () => {
  const { idiomaDelNavegador } = x.idioma;
  assert.equal(idiomaDelNavegador(null), "es");
  assert.equal(idiomaDelNavegador("es-MX,es;q=0.9,en;q=0.8"), "es");
  assert.equal(idiomaDelNavegador("en-US,en;q=0.9"), "en");
  assert.equal(idiomaDelNavegador("fr-FR,en;q=0.5,es;q=0.8"), "es", "por peso, no por orden");
  assert.equal(idiomaDelNavegador("de-DE"), "es");
});

test("m14: la 404 pública sale en UN idioma", async () => {
  const { default: NotFound } = await import("@/app/b/not-found");
  const { PublicaNoEncontrada } = await import("@/components/barber/publica-no-encontrada");
  // Del servidor sale en español (sin leer encabezados: el doble de next/headers truena si se usa).
  const es = renderToStaticMarkup(await NotFound());
  assert.ok(es.includes("No encontramos esta barbería"));
  assert.ok(!/couldn/.test(es), "antes salía también en inglés debajo");
  assert.ok(es.includes('lang="es"'));
  // En inglés, el mismo cuerpo con el idioma que elige el navegador al montar.
  const en = renderToStaticMarkup(<PublicaNoEncontrada idiomaInicial="en" />);
  assert.ok(/couldn(&#x27;|')t find this barbershop/.test(en));
  assert.ok(!en.includes("No encontramos"));
  assert.ok(en.includes('lang="en"'));
  // Lo que decide el navegador: navigator.languages (o navigator.language).
  const { idiomaDeLaListaDelNavegador } = x.idioma;
  assert.equal(idiomaDeLaListaDelNavegador(["en-US", "en", "es"]), "en");
  assert.equal(idiomaDeLaListaDelNavegador(["es-MX", "en-US"]), "es");
  assert.equal(idiomaDeLaListaDelNavegador(["fr-FR", "en"]), "en");
  assert.equal(idiomaDeLaListaDelNavegador([], "en-GB"), "en");
  assert.equal(idiomaDeLaListaDelNavegador(undefined, null), "es");
  assert.equal(idiomaDeLaListaDelNavegador(["de-DE"]), "es");
});

test("unión push10: nada en el árbol de una página ISR de /b usa headers() ni cookies()", () => {
  // Una página con `revalidate` es ISR: su layout, su not-found (y los de arriba) se pintan con
  // ella. Un headers()/cookies() ahí la vuelve dinámica EN TIEMPO DE EJECUCIÓN y Next contesta 500
  // («Page changed from static to dynamic at runtime … reason: headers»). El build no lo ve
  // (generateStaticParams = [] no prerenderiza nada) y las pruebas de render tampoco.
  const raiz = path.join(SRC, "app/b");
  const paginasIsr: string[] = [];
  const andar = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) andar(p);
      else if (e.name === "page.tsx" && /export\s+const\s+revalidate\s*=/.test(fs.readFileSync(p, "utf8"))) paginasIsr.push(p);
    }
  };
  andar(raiz);
  assert.ok(paginasIsr.some((p) => p.endsWith(path.join("b", "[slug]", "page.tsx"))), "la página pública es ISR");
  const malos: string[] = [];
  for (const pagina of paginasIsr) {
    for (let d = path.dirname(pagina); d.startsWith(raiz); d = path.dirname(d)) {
      for (const nombre of ["layout.tsx", "not-found.tsx", "template.tsx", "loading.tsx"]) {
        const f = path.join(d, nombre);
        if (!fs.existsSync(f)) continue;
        // Sin comentarios: el aviso «sin headers()» de la propia 404 no cuenta.
        const src = fs.readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
        if (/from\s+["']next\/headers["']|\b(headers|cookies)\(\)/.test(src)) malos.push(path.relative(SRC, f));
      }
    }
  }
  assert.deepEqual([...new Set(malos)], [], "usan una API dinámica en el árbol de una página ISR");
});

// ── m16 ─────────────────────────────────────────────────────────────────

test("m16: la hora de cara al cliente con la forma del panel", () => {
  // Las horas llevan espacios NO separables (no se parten en dos renglones): se comparan como texto plano.
  const sp = (v: string) => v.replace(/\u00a0/g, " ");
  const horaCliente = (h: string, l?: string) => sp(x.hora.horaCliente(h, l));
  const horaClienteDeInstante = (d: Date, tz: string) => sp(x.hora.horaClienteDeInstante(d, tz));
  const fechaHoraCliente = (d: Date, tz: string, l: string) => sp(x.hora.fechaHoraCliente(d, tz, l));
  assert.ok(!/ /.test(x.hora.horaCliente("16:00")), "sin espacios que se puedan partir");
  assert.equal(horaCliente("16:00"), "4:00 p. m.");
  assert.equal(horaCliente("07:30"), "7:30 a. m.");
  assert.equal(horaCliente("00:15"), "12:15 a. m.");
  assert.equal(horaCliente("12:00"), "12:00 p. m.");
  assert.equal(horaCliente("16:00", "en"), "4:00 PM");
  assert.equal(horaCliente("mañana"), "mañana", "lo que no es hora se deja");
  // Igual que el panel (agenda.minuteToLabel).
  for (const m of [0, 450, 720, 960, 1439]) {
    assert.equal(sp(x.hora.horaClienteDeMinuto(m)), x.agenda.minuteToLabel(m));
  }
  const instante = new Date("2026-11-28T13:30:00Z"); // 7:30 a. m. en CDMX
  assert.equal(horaClienteDeInstante(instante, "America/Mexico_City"), "7:30 a. m.");
  assert.match(fechaHoraCliente(instante, "America/Mexico_City", "es"), /28 de noviembre, 7:30 a\. m\.$/);
  // La página de la barbería (Mi web) también.
  assert.equal(sp(x.landing.horaBarberWeb("09:00")), "9:00 a. m.");
  // Reserva y confirmación pasan por aquí.
  assert.match(leer("src/components/barber/booking/booking-flow.tsx"), /\{horaCliente\(s\.time, shop\.locale\)\.replace\(NBSP, " "\)\}/);
  assert.match(leer("src/components/barber/booking/booking-done.tsx"), /fechaHoraCliente\(start, shop\.timezone, shop\.locale\)/);
  assert.doesNotMatch(leer("src/components/barber/booking/booking-done.tsx"), /hour12: true/);
});

test("m16: «Tu plan» anual sin IVA → la línea del mes tampoco dice «+ IVA»", () => {
  const src = leer("src/components/barber/billing/plan-cards.tsx");
  assert.match(src, /t\(sinIva \? "barber\.suscripcion\.plans\.yearlyEquivalentNoTax" : "barber\.suscripcion\.plans\.yearlyEquivalent"/);
  assert.equal(x.t("es")("barber.suscripcion.plans.yearlyEquivalentNoTax", { amount: "$599" }), "≈ $599 al mes");
  assert.equal(x.t("es")("barber.suscripcion.plans.yearlyEquivalent", { amount: "$599" }), "≈ $599 al mes + IVA");
});

// ── r1 m1: el contador de Soporte se pinta en el menú lateral ───────────

test("r1 m1: el menú lateral pinta el número de Soporte y lo dice al lector de pantalla", async () => {
  const React = await import("react");
  (globalThis as { React?: unknown }).React = React;
  const { BarberSidebar } = await import("@/components/barber/barber-sidebar");
  const t = x.t("es");
  const pintar = (count?: number) =>
    renderToStaticMarkup(
      React.createElement(BarberSidebar, {
        shopName: "Uno",
        items: [
          { key: "inicio", href: "/barber/inicio", icon: "home", section: "operacion", label: "Inicio" },
          { key: "soporte", href: "/barber/soporte", icon: "life-buoy", section: "cuenta", label: "Soporte", ...(count ? { count } : {}) },
        ],
        sectionLabels: { operacion: "Operación", cuenta: "Cuenta" },
        brandName: "DaleControl",
        brandSub: "Barber",
        logoutLabel: "Salir",
        navLabel: "Menú",
        unreadLabel: t("barber.shell.unreadChats"),
        unreadLabelOne: t("barber.shell.unreadChat"),
        ordersLabel: t("barber.shell.pendingOrders"),
        ordersLabelOne: t("barber.shell.pendingOrder"),
        supportLabel: t("barber.shell.supportReplies"),
        supportLabelOne: t("barber.shell.supportReply"),
        loginHref: "/barber/entrar",
      }),
    );
  assert.match(pintar(2), /data-cuenta="soporte"[^>]*>2</);
  assert.ok(pintar(2).includes("2 respuestas de soporte por leer"));
  assert.ok(pintar(1).includes("1 respuesta de soporte por leer"));
  assert.doesNotMatch(pintar(), /data-cuenta="soporte"/, "sin tickets esperando, sin número");
  assert.equal(x.t("en")("barber.shell.supportReply"), "1 support reply to read");
});
