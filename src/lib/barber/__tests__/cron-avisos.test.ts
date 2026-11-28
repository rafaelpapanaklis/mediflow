// ws6-t5 · m1 (+ idea 1) y m2.
//
// m1: las crons de barber que fallan avisan a DaleControl (correo, uno por
//     hora y por cron) y devuelven sus fallos en la respuesta.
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
  claveDeAviso,
  destinoAvisoCron,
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
  assert.equal(a.asunto, "[DaleControl Barber] dispatch: corte de vencidas falló, 3 barbería(s) sin despachar");
  assert.match(a.lineas.join("\n"), /vencidas siguen abiertas/);
  assert.match(a.lineas.join("\n"), /b1: token roto/);
});

test("un fallo cada 5 min = UN correo por hora y por cron (candado en memoria sin la tabla)", async () => {
  const c = correoFalso();
  const aviso = avisoDeDispatch({ ...LIMPIO, corteFallo: "boom" });
  const deps = { db: null, enviar: c.enviar };
  for (let m = 0; m < 60; m += 5) {
    await avisarFalloCron(aviso, { ...deps, ahora: () => new Date(HORA.getTime() + m * 60_000 - 12 * 60_000) });
  }
  assert.equal(c.enviados.length, 1, "12 pasadas en la misma hora → 1 correo");
  await avisarFalloCron(aviso, { ...deps, ahora: () => new Date("2026-11-28T10:00:00.000Z") });
  assert.equal(c.enviados.length, 2, "la hora siguiente vuelve a avisar");
  await avisarFalloCron(avisoDeSaldoIa("boom"), { ...deps, ahora: () => new Date("2026-11-28T10:30:00.000Z") });
  assert.equal(c.enviados.length, 3, "otro cron tiene su propio candado");
  assert.equal(c.enviados[0].to, destinoAvisoCron());
});

test("destino: ADMIN_NOTIFY_EMAIL o el buzón de siempre", () => {
  assert.equal(destinoAvisoCron({ ADMIN_NOTIFY_EMAIL: " ops@x.com " }), "ops@x.com");
  assert.equal(destinoAvisoCron({}), "hola@dalecontrol.com");
  assert.equal(claveDeAviso("dispatch", HORA), "dispatch:2026-11-28T09");
});

test("con la tabla, el candado es la fila (dos instancias a la vez: un correo)", async () => {
  const filas = new Set<string>();
  const db = {
    $queryRaw: (async (q: TemplateStringsArray, ...v: unknown[]) => {
      const sql = q.join("?");
      if (sql.includes("to_regclass")) return [{ ok: true }];
      const key = String(v[0]);
      if (filas.has(key)) return [];
      filas.add(key);
      return [{ key }];
    }) as never,
  };
  const c = correoFalso();
  const aviso = avisoDeSaldoIa("boom");
  const rs = await Promise.all([1, 2, 3].map(() => avisarFalloCron(aviso, { db, enviar: c.enviar, ahora: () => HORA })));
  assert.equal(rs.filter(Boolean).length, 1);
  assert.equal(c.enviados.length, 1);
});

test("nunca lanza: correo que truena o base que truena", async () => {
  const aviso = avisoDeSaldoIa("boom");
  const truena = async () => {
    throw new Error("resend caído");
  };
  assert.equal(await avisarFalloCron(aviso, { db: null, enviar: truena, ahora: () => HORA }), false);
  const dbMala = { $queryRaw: (async () => { throw new Error("pooler"); }) as never };
  const c = correoFalso();
  assert.equal(await avisarFalloCron(aviso, { db: dbMala, enviar: c.enviar, ahora: () => new Date("2026-11-28T11:00:00Z") }), true, "sin base, cae al candado en memoria");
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
