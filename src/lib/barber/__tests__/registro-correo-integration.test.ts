// Revisión de seguridad 28-nov-2026, m3, con las rutas REALES y Postgres local:
//   · el alta con un correo ajeno NO activa la barbería ni le manda recibos a
//     ese correo hasta que se confirme (marca en app_metadata + liga de un uso;
//     el checkout no abre mientras tanto);
//   · «ese correo ya existe» responde EXACTAMENTE lo mismo que un alta buena;
//     las instrucciones van al buzón.
//
// Qué es real y qué no:
//   · REAL → las rutas (registro, checkout, confirmar-correo), getBarberContext,
//     la base, el freno de failban (en memoria) y el captcha (sin llaves = pasa).
//   · DOBLE → Supabase Auth (usuarios en memoria, generateLink/verifyOtp) y el
//     envío de correo (se apunta qué sale y a quién). Nada sale a la red.
//
// 🔴 Crea y borra barberías: solo corre con DATABASE_URL local (ver _wa-arnes.ts).
import "./_sin-server-only";
import Module from "node:module";
import path from "node:path";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma, skip, BASE_LOCAL } from "./_wa-arnes";
import { BARBER_EMAIL_PENDING_KEY, BARBER_REGISTER_OK_MESSAGE } from "../correo-confirmacion-core";

/* ═══════════════ Dobles ═══════════════ */

interface Usuario {
  id: string;
  email: string;
  app_metadata: Record<string, unknown>;
}
const usuarios = new Map<string, Usuario>(); // por id
const tokens = new Map<string, string>(); // token_hash → userId (un solo uso)
const correos: Array<{ to: string; subject: string; html: string; text?: string }> = [];
const llamadas = { createUser: [] as any[], updateUserById: [] as any[] };
let sesion: string | null = null;
let seq = 0;

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://proyecto-de-prueba.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "llave-de-prueba";
delete process.env.BARBER_STRIPE_SECRET_KEY;
delete process.env.STRIPE_SECRET_KEY;
// El correo va por el doble; la llave solo le dice al alta que SÍ hay proveedor.
process.env.RESEND_API_KEY = "re_prueba_no_sale";
delete process.env.TURNSTILE_SECRET_KEY;
delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

const porCorreo = (email: string) => [...usuarios.values()].find((u) => u.email === email) ?? null;

const supabaseJsDoble = {
  createClient: () => ({
    auth: {
      admin: {
        createUser: async (args: any) => {
          llamadas.createUser.push(args);
          if (porCorreo(args.email)) {
            return {
              data: { user: null },
              error: { message: "A user with this email address has already been registered", code: "email_exists", status: 422 },
            };
          }
          const u: Usuario = { id: `sb-reg-${Date.now()}-${++seq}`, email: args.email, app_metadata: { provider: "email", ...(args.app_metadata ?? {}) } };
          usuarios.set(u.id, u);
          return { data: { user: { ...u } }, error: null };
        },
        deleteUser: async (id: string) => {
          usuarios.delete(id);
          return { data: {}, error: null };
        },
        generateLink: async (args: any) => {
          const u = porCorreo(args.email);
          if (!u || args.type !== "magiclink") return { data: null, error: { message: "no" } };
          const hash = `h${Date.now().toString(16)}${(++seq).toString(16).padStart(8, "0")}abcdef`;
          tokens.set(hash, u.id);
          return { data: { properties: { hashed_token: hash, verification_type: "magiclink" } }, error: null };
        },
        updateUserById: async (id: string, attrs: any) => {
          llamadas.updateUserById.push({ id, attrs });
          const u = usuarios.get(id);
          if (!u) return { data: null, error: { message: "no existe" } };
          u.app_metadata = { ...u.app_metadata, ...(attrs.app_metadata ?? {}) };
          return { data: { user: { ...u } }, error: null };
        },
      },
    },
  }),
};

const supabaseServerDoble = {
  createClient: async () => ({
    auth: {
      getUser: async () => {
        const u = sesion ? usuarios.get(sesion) : null;
        return { data: { user: u ? { ...u, app_metadata: { ...u.app_metadata } } : null } };
      },
      verifyOtp: async ({ type, token_hash }: { type: string; token_hash: string }) => {
        const id = type === "magiclink" ? tokens.get(token_hash) : undefined;
        if (!id) return { data: { user: null, session: null }, error: { message: "Token has expired or is invalid" } };
        tokens.delete(token_hash);
        sesion = id;
        const u = usuarios.get(id)!;
        return { data: { user: { ...u, app_metadata: { ...u.app_metadata } }, session: null }, error: null };
      },
    },
  }),
};

const emailDoble = {
  sendEmail: async (p: { to: string; subject: string; html: string; text?: string }) => {
    correos.push(p);
    return { delivered: true };
  },
};

const SRC = path.resolve(__dirname, "../../..");
const dobles = new Map<string, unknown>([
  [path.join(SRC, "lib/supabase/server.ts"), supabaseServerDoble],
  [path.join(SRC, "lib/email.ts"), emailDoble],
]);
const M = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown, isMain: boolean) => string;
};
const cargaOriginal = M._load;
M._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === "@supabase/supabase-js") return supabaseJsDoble;
  try {
    const resuelto = M._resolveFilename(request, parent, isMain);
    if (dobles.has(resuelto)) return dobles.get(resuelto);
  } catch {
    // no resoluble aquí: que lo intente el cargador normal
  }
  return cargaOriginal.call(this, request, parent, isMain);
};

/* ═══════════════ Rutas bajo prueba ═══════════════ */

let registrar: typeof import("@/app/api/barber/auth/register/route")["POST"];
let checkout: typeof import("@/app/api/barber/billing/checkout/route")["POST"];
let confirmar: typeof import("@/app/api/barber/auth/confirmar-correo/route")["GET"];

const RUN = `reg${Date.now().toString(36)}`;
let ip = 0;
const correoDe = (n: string) => `${RUN}-${n}@prueba.local`;
const tiendasCreadas = new Set<string>();

function post(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `10.9.${Math.floor(++ip / 250)}.${ip % 250}` },
    body: JSON.stringify(body),
  });
}
function alta(email: string, extra: Record<string, unknown> = {}) {
  return {
    shopName: "Barbería <b>Promo</b> visita evil.example",
    firstName: "Gana",
    lastName: "Premio",
    email,
    password: "Una-clave-larga-123",
    phone: "5512345678",
    country: "MX",
    ...extra,
  };
}
async function registra(email: string, extra: Record<string, unknown> = {}) {
  const res = await registrar(post("http://localhost/api/barber/auth/register", alta(email, extra)));
  return { status: res.status, body: await res.json() };
}
async function pagar() {
  const res = await checkout(post("http://localhost/api/barber/billing/checkout", { plan: "BASICO", interval: "month" }));
  return { status: res.status, body: await res.json() };
}
async function abrirLiga(url: string) {
  const res = await confirmar(new NextRequest(url));
  return { status: res.status, location: res.headers.get("location") ?? "" };
}
const ligaDe = (html: string) => {
  const m = html.match(/href="(http[^"]*\/api\/barber\/auth\/confirmar-correo\?token_hash=[^"]+)"/);
  return m ? m[1].replace(/&amp;/g, "&") : null;
};
async function tiendaDe(email: string) {
  const s = await prisma.barbershop.findFirst({ where: { email }, select: { id: true, subscriptionStatus: true, stripeCustomerId: true } });
  if (s) tiendasCreadas.add(s.id);
  return s;
}

before(async () => {
  if (!BASE_LOCAL) return;
  ({ POST: registrar } = await import("@/app/api/barber/auth/register/route"));
  ({ POST: checkout } = await import("@/app/api/barber/billing/checkout/route"));
  ({ GET: confirmar } = await import("@/app/api/barber/auth/confirmar-correo/route"));
});

after(async () => {
  if (!BASE_LOCAL) return;
  for (const id of tiendasCreadas) {
    await prisma.barberService.deleteMany({ where: { barbershopId: id } });
    await prisma.barberUser.deleteMany({ where: { barbershopId: id } });
    await prisma.barbershop.deleteMany({ where: { id } });
  }
});

beforeEach(() => {
  correos.length = 0;
  sesion = null;
});

/* ═══════════════ Pruebas ═══════════════ */

test("🔴 alta nueva: cuenta con la marca, barbería sin activar y la liga al correo (sin textos del formulario)", { skip }, async () => {
  const email = correoDe("nueva");
  const r = await registra(email);
  assert.equal(r.status, 201);
  assert.deepEqual(r.body, { ok: true, message: BARBER_REGISTER_OK_MESSAGE });

  const pedido = llamadas.createUser.at(-1);
  assert.equal(pedido.email_confirm, true, "entra con su contraseña como siempre");
  assert.equal(pedido.app_metadata?.[BARBER_EMAIL_PENDING_KEY], true, "nace con el correo por confirmar");

  const shop = await tiendaDe(email);
  assert.ok(shop);
  assert.equal(shop.subscriptionStatus, "pending_payment");

  assert.equal(correos.length, 1);
  assert.equal(correos[0].to, email);
  assert.match(correos[0].subject, /Confirma tu correo/);
  assert.ok(ligaDe(correos[0].html), "lleva la liga de confirmación");
  // Lo que escribió quien llenó el formulario NO viaja al buzón ajeno.
  for (const ajeno of ["Promo", "evil.example", "Gana", "Premio"]) {
    assert.ok(!correos[0].html.includes(ajeno) && !String(correos[0].text).includes(ajeno), `el correo lleva «${ajeno}»`);
  }
});

test("🔴 correo que ya existe: la respuesta es IDÉNTICA y las instrucciones van al buzón", { skip }, async () => {
  const email = correoDe("repetido");
  const primera = await registra(email);
  correos.length = 0;
  const otra = await registra(email, { shopName: "Otra barbería" });
  assert.deepEqual(otra, primera, "mismo status y mismo cuerpo exista o no el correo");
  assert.ok(!JSON.stringify(otra.body).includes("EMAIL_TAKEN"));
  assert.equal(await prisma.barbershop.count({ where: { email } }), 1, "no se creó otra barbería");

  assert.equal(correos.length, 1);
  assert.equal(correos[0].to, email);
  assert.match(correos[0].subject, /Ya tienes cuenta/);
  assert.match(correos[0].text ?? "", /\/barber\/entrar/);
  assert.match(correos[0].text ?? "", /\/barber\/recuperar/);
  assert.equal(ligaDe(correos[0].html), null, "al dueño real no se le manda una liga de confirmar");
});

test("🔴 sin confirmar, el checkout NO abre (no se activa ni hay cliente de Stripe) y reenvía la liga", { skip }, async () => {
  const email = correoDe("sinconfirmar");
  await registra(email);
  correos.length = 0;
  sesion = porCorreo(email)!.id;

  const r = await pagar();
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "EMAIL_NOT_CONFIRMED");
  assert.match(r.body.error, /confirma tu correo/i);
  assert.equal(correos.length, 1, "se le vuelve a mandar la liga");
  assert.equal(correos[0].to, email);
  assert.ok(ligaDe(correos[0].html));

  const shop = await tiendaDe(email);
  assert.equal(shop?.subscriptionStatus, "pending_payment");
  assert.equal(shop?.stripeCustomerId, null);
});

test("la liga: mala o vencida no confirma; la buena quita la marca, deja pagar y no sirve dos veces", { skip }, async () => {
  const email = correoDe("confirma");
  await registra(email);
  const liga = ligaDe(correos[0].html)!;
  const u = porCorreo(email)!;

  const mala = await abrirLiga(liga.replace(/token_hash=[^&]+/, "token_hash=ffffffffffffffffffffffff"));
  assert.equal(mala.status, 307);
  assert.match(mala.location, /\/barber\/suscripcion\?correo=liga_vencida$/);
  assert.equal(u.app_metadata[BARBER_EMAIL_PENDING_KEY], true);
  const basura = await abrirLiga("http://localhost/api/barber/auth/confirmar-correo?token_hash=%3Cscript%3E");
  assert.match(basura.location, /correo=liga_vencida$/);

  const buena = await abrirLiga(liga);
  assert.match(buena.location, /\/barber\/suscripcion\?correo=confirmado$/);
  assert.equal(u.app_metadata[BARBER_EMAIL_PENDING_KEY], false, "marca quitada");
  assert.equal(u.app_metadata.provider, "email", "no se pisa el resto de app_metadata");
  assert.equal(sesion, u.id, "queda la sesión de ESE usuario");

  // Ya pasa la puerta del correo: lo siguiente que lo frena es Stripe (aquí sin llave).
  const r = await pagar();
  assert.notEqual(r.body.code, "EMAIL_NOT_CONFIRMED");
  assert.equal(r.status, 503);

  const otraVez = await abrirLiga(liga);
  assert.match(otraVez.location, /correo=liga_vencida$/, "un solo uso");
});

test("una cuenta de antes (sin la marca) paga como siempre", { skip }, async () => {
  const email = correoDe("vieja");
  await registra(email);
  const u = porCorreo(email)!;
  delete u.app_metadata[BARBER_EMAIL_PENDING_KEY];
  sesion = u.id;
  correos.length = 0;
  const r = await pagar();
  assert.notEqual(r.body.code, "EMAIL_NOT_CONFIRMED");
  assert.equal(correos.length, 0);
});

test("sin proveedor de correo el alta queda como antes (sin marca): ninguna barbería se queda sin poder pagar", { skip }, async () => {
  const email = correoDe("sinresend");
  const guardada = process.env.RESEND_API_KEY;
  delete process.env.RESEND_API_KEY;
  try {
    const r = await registra(email);
    assert.deepEqual(r.body, { ok: true, message: BARBER_REGISTER_OK_MESSAGE });
    assert.equal(llamadas.createUser.at(-1).app_metadata, undefined);
    assert.equal(correos.length, 0);
    sesion = porCorreo(email)!.id;
    assert.notEqual((await pagar()).body.code, "EMAIL_NOT_CONFIRMED");
  } finally {
    process.env.RESEND_API_KEY = guardada;
  }
});

test("tope por correo: el checkout no sirve para bombardear el buzón con ligas", { skip }, async () => {
  const email = correoDe("tope");
  await registra(email); // 1.ª liga
  sesion = porCorreo(email)!.id;
  for (let i = 0; i < 4; i++) await pagar(); // 2.ª, 3.ª y luego ya no
  const ligas = correos.filter((c) => c.to === email && /Confirma tu correo/.test(c.subject));
  assert.equal(ligas.length, 3);
  const r = await pagar();
  assert.equal(r.body.code, "EMAIL_NOT_CONFIRMED", "sin liga nueva, igual no abre");
});

/* ═══════════════ Revisión r1 (m4): «Mandar otra liga» desde Suscripción ═══════════════ */

test("🔴 «Mandar otra liga»: solo a la sesión de ahora y a SU correo; confirmado o sin sesión no manda nada", { skip }, async () => {
  const { POST: reenviar } = await import("@/app/api/barber/auth/confirmar-correo/route");
  const pedir = async (body: unknown = {}) => {
    const res = await reenviar(post("http://localhost/api/barber/auth/confirmar-correo", body));
    return { status: res.status, body: await res.json() };
  };

  assert.equal((await pedir()).status, 401, "sin sesión");
  assert.equal(correos.length, 0);

  const email = correoDe("reenvia");
  await registra(email);
  correos.length = 0;
  sesion = porCorreo(email)!.id;
  // Un correo en el cuerpo NO cambia a quién va: es el de la sesión.
  const r = await pedir({ email: correoDe("victima") });
  assert.deepEqual(r.body, { ok: true, sent: true, pending: true });
  assert.deepEqual(correos.map((c) => c.to), [email]);
  assert.ok(ligaDe(correos[0].html));

  // Ya confirmado: no manda nada y lo dice.
  await abrirLiga(ligaDe(correos[0].html)!);
  correos.length = 0;
  assert.deepEqual((await pedir()).body, { ok: true, sent: false, pending: false });
  assert.equal(correos.length, 0);
});

test("«Mandar otra liga» respeta el tope por correo (3 cada 15 min, con la del alta)", { skip }, async () => {
  const { POST: reenviar } = await import("@/app/api/barber/auth/confirmar-correo/route");
  const email = correoDe("reenviatope");
  await registra(email);
  sesion = porCorreo(email)!.id;
  const sent: boolean[] = [];
  for (let i = 0; i < 3; i++) sent.push((await (await reenviar(post("http://localhost/api/barber/auth/confirmar-correo", {}))).json()).sent);
  assert.deepEqual(sent, [true, true, false]);
});
