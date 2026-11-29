// ws6-t5 · m1 (+ idea 1) y m2.
//
// m1: las crons de barber que fallan avisan a DaleControl (correo) y devuelven
//     sus fallos en la respuesta. r1 m3: uno por hora por TIPO de fallo, uno
//     por día por barbería sin despachar; sin la tabla, solo el log.
// m2: con BARBER_WA_PLATFORM_SENDER encendida, el despacho también ve las
//     barberías que mandan por el número de la plataforma; apagada (hoy), la
//     consulta es la de siempre.
//
//   npx tsx --test src/lib/barber/__tests__/cron-avisos.test.ts
import "./_sin-server-only";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  __olvidarAvisosCron,
  avisarFalloCron,
  avisoDeDispatch,
  avisoDeSaldoIa,
  claveDeFallo,
  claveDeTienda,
  componerCorreo,
  destinoAvisoCron,
  mensajeDeError,
} from "../cron-avisos";
import { dispatchShopsWhere } from "../whatsapp";

const LIMPIO = { corteFallo: null, tiendasConError: [], despachoFallo: null };
const HORA = new Date("2026-11-28T09:12:00.000Z");

beforeEach(() => __olvidarAvisosCron());

function correoFalso() {
  const enviados: Array<{ to: string; subject: string; text: string }> = [];
  return { enviados, enviar: async (m: { to: string; subject: string; text: string }) => void enviados.push(m) };
}

test("pasada limpia: no hay aviso", async () => {
  assert.equal(avisoDeDispatch(LIMPIO), null);
  const c = correoFalso();
  assert.equal(await avisarFalloCron(avisoDeDispatch(LIMPIO), { db: null, enviar: c.enviar, ahora: () => HORA }), false);
  assert.equal(c.enviados.length, 0);
});

test("corte de vencidas que falla + 3 barberías sin despachar → una línea clara («dispatch: …»)", () => {
  const a = avisoDeDispatch({
    corteFallo: "timeout",
    despachoFallo: null,
    tiendasConError: [
      { id: "b1", error: "token roto" },
      { id: "b2", error: "x" },
      { id: "b3", error: "y" },
    ],
  });
  assert.ok(a);
  const c = componerCorreo(a);
  assert.ok(c);
  assert.equal(c.asunto, "[DaleControl Barber] dispatch: corte de vencidas falló, 3 barbería(s) sin despachar");
  assert.match(c.lineas.join("\n"), /vencidas siguen abiertas/);
  assert.match(c.lineas.join("\n"), /b1: token roto/);
});

/** Base falsa CON la tabla: el candado es la fila (INSERT … unnest … RETURNING). */
function baseConTabla() {
  const filas = new Set<string>();
  const db = {
    $queryRaw: (async (q: TemplateStringsArray, ...v: unknown[]) => {
      const sql = q.join("?");
      if (sql.includes("to_regclass")) return [{ ok: true }];
      const claves = v.find(Array.isArray) as string[];
      const ganadas = claves.filter((k) => !filas.has(k));
      for (const k of ganadas) filas.add(k);
      return ganadas.map((key) => ({ key }));
    }) as never,
  };
  return { db, filas };
}

test("con la tabla: un fallo cada 5 min = UN correo por hora y por tipo; otro tipo en la misma hora SÍ avisa", async () => {
  const c = correoFalso();
  const { db } = baseConTabla();
  const aviso = avisoDeDispatch({ ...LIMPIO, corteFallo: "boom" });
  for (let m = 0; m < 60; m += 5) {
    await avisarFalloCron(aviso, { db, enviar: c.enviar, ahora: () => new Date(HORA.getTime() + m * 60_000 - 12 * 60_000) });
  }
  assert.equal(c.enviados.length, 1, "12 pasadas en la misma hora → 1 correo");
  await avisarFalloCron(aviso, { db, enviar: c.enviar, ahora: () => new Date("2026-11-28T10:00:00.000Z") });
  assert.equal(c.enviados.length, 2, "la hora siguiente vuelve a avisar");
  // r1 m3: con la clave «cron + hora» un fallo NUEVO en la misma hora se perdía.
  await avisarFalloCron(avisoDeDispatch({ ...LIMPIO, corteFallo: "boom", despachoFallo: "pooler" }), { db, enviar: c.enviar, ahora: () => new Date("2026-11-28T10:20:00.000Z") });
  assert.equal(c.enviados.length, 3, "el despacho entero caído avisa aunque el corte ya avisó esta hora");
  assert.equal(c.enviados[2].subject, "[DaleControl Barber] dispatch: despacho falló", "y solo trae lo nuevo");
  await avisarFalloCron(avisoDeSaldoIa("boom"), { db, enviar: c.enviar, ahora: () => new Date("2026-11-28T10:30:00.000Z") });
  assert.equal(c.enviados.length, 4, "otro cron tiene su propio candado");
  assert.equal(c.enviados[0].to, destinoAvisoCron());
});

test("r1 m3 · una barbería con el token roto avisa UNA vez al día (no 24); una barbería nueva que falla sí avisa", async () => {
  const c = correoFalso();
  const { db } = baseConTabla();
  const rota = avisoDeDispatch({ ...LIMPIO, tiendasConError: [{ id: "b1", error: "token roto" }] });
  for (let h = 0; h < 24; h++) {
    for (let m = 0; m < 60; m += 5) {
      await avisarFalloCron(rota, { db, enviar: c.enviar, ahora: () => new Date(Date.UTC(2026, 10, 28, h, m)) });
    }
  }
  assert.equal(c.enviados.length, 1, "288 pasadas del mismo día → 1 correo");
  await avisarFalloCron(avisoDeDispatch({ ...LIMPIO, tiendasConError: [{ id: "b1", error: "token roto" }, { id: "b2", error: "x" }] }), {
    db,
    enviar: c.enviar,
    ahora: () => new Date("2026-11-28T23:58:00.000Z"),
  });
  assert.equal(c.enviados.length, 2);
  assert.equal(c.enviados[1].subject, "[DaleControl Barber] dispatch: 1 barbería(s) sin despachar");
  assert.match(c.enviados[1].text, /b2: x/);
  assert.doesNotMatch(c.enviados[1].text, /b1/, "la de ayer-hoy ya avisada no se repite");
  await avisarFalloCron(rota, { db, enviar: c.enviar, ahora: () => new Date("2026-11-29T00:03:00.000Z") });
  assert.equal(c.enviados.length, 3, "al día siguiente, sí");
});

test("r1 m3 · SIN la tabla no sale correo (solo el log): sin candado compartido serían 12 por hora", async () => {
  const c = correoFalso();
  const db = { $queryRaw: (async (q: TemplateStringsArray) => (q.join("?").includes("to_regclass") ? [{ ok: false }] : assert.fail("no inserta"))) as never };
  for (let m = 0; m < 60; m += 5) {
    __olvidarAvisosCron(); // cada pasada en otra instancia de Vercel
    assert.equal(await avisarFalloCron(avisoDeSaldoIa("boom"), { db, enviar: c.enviar, ahora: () => new Date(HORA.getTime() + m * 60_000) }), false);
  }
  assert.equal(c.enviados.length, 0);
});

test("r1 m3 · la base no contesta: candado en memoria POR DÍA (avisa, pero no uno cada 5 min)", async () => {
  const c = correoFalso();
  const dbMala = { $queryRaw: (async () => { throw new Error("pooler"); }) as never };
  for (let h = 0; h < 24; h++) {
    await avisarFalloCron(avisoDeSaldoIa("boom"), { db: dbMala, enviar: c.enviar, ahora: () => new Date(Date.UTC(2026, 10, 28, h, 7)) });
  }
  assert.equal(c.enviados.length, 1, "misma instancia, todo el día → 1");
  await avisarFalloCron(avisoDeDispatch({ ...LIMPIO, corteFallo: "boom" }), { db: dbMala, enviar: c.enviar, ahora: () => new Date("2026-11-28T15:00:00Z") });
  assert.equal(c.enviados.length, 2, "otro tipo sí");
});

test("destino: ADMIN_NOTIFY_EMAIL o el buzón de siempre; claves por hora (fallo) y por día (barbería)", () => {
  assert.equal(destinoAvisoCron({ ADMIN_NOTIFY_EMAIL: " ops@x.com " }), "ops@x.com");
  assert.equal(destinoAvisoCron({}), "hola@dalecontrol.com");
  assert.equal(claveDeFallo("dispatch", "corte", HORA), "dispatch:corte:2026-11-28T09");
  assert.equal(claveDeTienda("dispatch", "b1", HORA), "dispatch:tienda:b1:2026-11-28");
});

test("con la tabla, el candado es la fila (dos instancias a la vez: un correo)", async () => {
  const { db } = baseConTabla();
  const c = correoFalso();
  const aviso = avisoDeSaldoIa("boom");
  const rs = await Promise.all([1, 2, 3].map(() => avisarFalloCron(aviso, { db, enviar: c.enviar, ahora: () => HORA })));
  assert.equal(rs.filter(Boolean).length, 1);
  assert.equal(c.enviados.length, 1);
});

test("nunca lanza: correo que truena", async () => {
  const truena = async () => {
    throw new Error("resend caído");
  };
  assert.equal(await avisarFalloCron(avisoDeSaldoIa("boom"), { db: null, enviar: truena, ahora: () => HORA }), false);
});

test("r1 m3 · el error del correo no lleva correos ni teléfonos (los errores de Prisma traen valores)", () => {
  const m = mensajeDeError(new Error('Unique constraint failed: email "ana.lopez@gmail.com", phone +52 55 1234 5678 at 2026-11-28T09:00'));
  assert.doesNotMatch(m, /ana\.lopez|gmail|1234 5678/);
  assert.match(m, /\[correo\]/);
  assert.match(m, /\[número\]/);
  assert.match(m, /2026-11-28T09:00/, "las fechas se quedan");
});

test("las dos rutas de cron avisan y el despacho devuelve sus fallos", () => {
  const raiz = join(__dirname, "../../../..");
  const dispatch = readFileSync(join(raiz, "src/app/api/barber/whatsapp/dispatch/route.ts"), "utf8");
  assert.match(dispatch, /corteFallo = mensajeDeError\(err\)/, "el corte de vencidas ya no se traga el error");
  assert.match(dispatch, /avisarFalloCron\(avisoDeDispatch\(\{ corteFallo, tiendasConError: result\.tiendasConError/);
  assert.match(dispatch, /fallosCorte: corteFallo \? 1 : 0/);
  assert.match(dispatch, /ok: corteFallo === null && result\.tiendasConError\.length === 0/, "ya no responde ok: true con el corte caído");
  const saldo = readFileSync(join(raiz, "src/app/api/barber/saldo-ia/cron/route.ts"), "utf8");
  assert.match(saldo, /avisarFalloCron\(avisoDeSaldoIa\(/);
  const wa = readFileSync(join(raiz, "src/lib/barber/whatsapp.ts"), "utf8");
  assert.match(wa, /tiendasConError\.push\(\{ id: shop\.id/);
});

test("m2 · bandera apagada: la consulta del despacho es EXACTAMENTE la de antes", () => {
  assert.deepEqual(dispatchShopsWhere(undefined, false), { isActive: true, phoneNumberId: { not: null }, whatsappToken: { not: null } });
  assert.deepEqual(dispatchShopsWhere("b1", false), { isActive: true, phoneNumberId: { not: null }, whatsappToken: { not: null }, id: "b1" });
});

test("m2 · bandera encendida: también las de modo PLATFORM (sin número propio)", () => {
  const w = dispatchShopsWhere(undefined, true);
  assert.deepEqual(w, {
    isActive: true,
    OR: [{ phoneNumberId: { not: null }, whatsappToken: { not: null } }, { whatsappSenderMode: { not: "OWN_WABA" } }],
  });
  assert.equal(dispatchShopsWhere("b1", true).id, "b1", "el botón del panel sigue acotado a su sede");
});
