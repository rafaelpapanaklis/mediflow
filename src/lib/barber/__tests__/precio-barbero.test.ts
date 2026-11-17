/**
 * Precio y duración por barbero (idea 9, ws6-t8).
 *
 * Correr:
 *   npx tsx --test src/lib/barber/__tests__/precio-barbero.test.ts
 *
 * Lo que se afirma:
 *  · SIN ajustes todo sale igual que antes (precio y minutos del catálogo);
 *  · con ajuste, el precio y los minutos del barbero; sin barbero, el catálogo;
 *  · «cualquiera» enseña «desde» solo si no todos cobran igual;
 *  · lo que escribe el dueño se valida igual en pantalla y servidor;
 *  · los huecos de cada barbero se miden con LO QUE ÉL TARDA (choques reales,
 *    zona horaria de México);
 *  · sin la tabla nadie consulta la tabla (degradación).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AJUSTES_VACIOS,
  duracionConBarbero,
  duracionPorBarbero,
  duracionTotalConBarbero,
  indexarAjustes,
  isAjusteEntradaError,
  leerAjusteEntrada,
  precioConBarbero,
  rangoDePrecio,
  tienePrecioPropio,
  totalConBarbero,
} from "../precio-barbero-core";
import {
  barberTzLocalToUtc,
  computeFreeBarbersForDay,
  toPublicSlots,
  type AvailabilityData,
} from "../booking-core";
import { listarAjustes, resetAjustesReadyCache } from "../precio-barbero";

const corte = { id: "s-corte", price: 150, durationMin: 30 };
const barba = { id: "s-barba", price: 99.99, durationMin: 20 };

const ajustes = indexarAjustes([
  { serviceId: "s-corte", barberId: "b-juan", price: 200, durationMin: 45 },
  { serviceId: "s-corte", barberId: "b-ana", price: null, durationMin: 25 },
  { serviceId: "s-barba", barberId: "b-ana", price: 80, durationMin: null },
  // Renglón vacío: no cuenta.
  { serviceId: "s-barba", barberId: "b-juan", price: null, durationMin: null },
]);

test("sin ajustes: precio y minutos del catálogo, tal cual", () => {
  assert.equal(precioConBarbero(corte, "b-juan", AJUSTES_VACIOS), 150);
  assert.equal(duracionConBarbero(corte, "b-juan", AJUSTES_VACIOS), 30);
  assert.equal(totalConBarbero([corte, barba], "b-juan", AJUSTES_VACIOS), 249.99);
  assert.equal(duracionTotalConBarbero([corte, barba], null, AJUSTES_VACIOS), 50);
  assert.equal(duracionPorBarbero([corte, barba], AJUSTES_VACIOS).size, 0);
  const r = rangoDePrecio([corte], ["b-juan", "b-ana"], AJUSTES_VACIOS);
  assert.deepEqual(r, { min: 150, max: 150, varia: false });
  // Un Decimal de Prisma (o cualquier objeto) regresa intacto: nadie lo redondea.
  const decimal = { toString: () => "150.00" };
  assert.equal(precioConBarbero({ id: "x", price: decimal }, "b-juan", AJUSTES_VACIOS), decimal);
});

test("con ajuste: lo del barbero; sin barbero o sin ajuste, lo del servicio", () => {
  assert.equal(precioConBarbero(corte, "b-juan", ajustes), 200);
  assert.equal(precioConBarbero(corte, "b-ana", ajustes), 150, "Ana solo cambia minutos en el corte");
  assert.equal(precioConBarbero(corte, null, ajustes), 150);
  assert.equal(precioConBarbero(corte, "b-otro", ajustes), 150);
  assert.equal(duracionConBarbero(corte, "b-juan", ajustes), 45);
  assert.equal(duracionConBarbero(corte, "b-ana", ajustes), 25);
  assert.equal(duracionConBarbero(barba, "b-ana", ajustes), 20, "Ana solo cambia precio en la barba");
  assert.equal(totalConBarbero([corte, barba], "b-ana", ajustes), 230);
  assert.equal(totalConBarbero([corte, barba], "b-juan", ajustes), 299.99);
  assert.equal(tienePrecioPropio("s-corte", "b-juan", ajustes), true);
  assert.equal(tienePrecioPropio("s-corte", "b-ana", ajustes), false);
  assert.equal(tienePrecioPropio("s-barba", "b-juan", ajustes), false, "renglón vacío = sin ajuste");
});

test("minutos por barbero: solo aparecen los que tardan distinto", () => {
  const m = duracionPorBarbero([corte, barba], ajustes);
  assert.deepEqual(Object.fromEntries(m), { "b-juan": 65, "b-ana": 45 });
  // Solo la barba: nadie tiene minutos propios en ella.
  assert.equal(duracionPorBarbero([barba], ajustes).size, 0);
});

test("«cualquiera»: «desde» solo si no todos cobran igual", () => {
  const r = rangoDePrecio([corte], ["b-juan", "b-ana", "b-luis"], ajustes);
  assert.deepEqual(r, { min: 150, max: 200, varia: true });
  const igual = rangoDePrecio([corte], ["b-ana", "b-luis"], ajustes);
  assert.equal(igual.varia, false);
  assert.equal(igual.min, 150);
  // Sin barberos a la vista, el del catálogo.
  assert.deepEqual(rangoDePrecio([barba], [], ajustes), { min: 99.99, max: 99.99, varia: false });
});

test("lo que escribe el dueño: vacío = catálogo, igual al catálogo = vacío", () => {
  const ok = (r: ReturnType<typeof leerAjusteEntrada>) => {
    assert.ok(!isAjusteEntradaError(r));
    return r as { price: number | null; durationMin: number | null };
  };
  assert.deepEqual(ok(leerAjusteEntrada({ price: "", durationMin: "" }, corte)), { ok: true, price: null, durationMin: null });
  assert.deepEqual(ok(leerAjusteEntrada({ price: "$1,200.5", durationMin: "45" }, corte)), {
    ok: true,
    price: 1200.5,
    durationMin: 45,
  });
  assert.deepEqual(ok(leerAjusteEntrada({ price: "150.00", durationMin: 30 }, corte)), {
    ok: true,
    price: null,
    durationMin: null,
  });
  assert.equal(ok(leerAjusteEntrada({ price: 0 }, corte)).price, 0, "$0 se vale (cortesía del barbero)");
  for (const price of ["-5", "abc", "10.555", "100000", 12.345]) {
    const r = leerAjusteEntrada({ price }, corte);
    assert.ok(isAjusteEntradaError(r) && r.error === "price", `precio ${price}`);
  }
  for (const durationMin of ["7", "0", "485", "30.5", -10]) {
    const r = leerAjusteEntrada({ durationMin }, corte);
    assert.ok(isAjusteEntradaError(r) && r.error === "duration", `minutos ${durationMin}`);
  }
});

// ── Huecos con minutos por barbero (choques reales) ─────────────────────

const TZ = "America/Mexico_City";
/** Lunes 23 de noviembre de 2026 (dayOfWeek 1), sin horario de verano en México. */
const LUNES = "2026-11-23";
const ANTES = new Date("2026-11-20T12:00:00Z");

function at(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return barberTzLocalToUtc(LUNES, h, m, TZ).getTime();
}

function tienda(busy: Record<string, [string, string][]> = {}): AvailabilityData {
  return {
    barberIds: ["b-juan", "b-ana"],
    schedules: [
      { barberId: "b-juan", dayOfWeek: 1, startMinute: 10 * 60, endMinute: 11 * 60 },
      { barberId: "b-ana", dayOfWeek: 1, startMinute: 10 * 60, endMinute: 11 * 60 },
    ],
    busyByBarber: new Map(
      ["b-juan", "b-ana"].map((id) => [id, (busy[id] ?? []).map(([a, b]) => ({ startMs: at(a), endMs: at(b) }))]),
    ),
  };
}

test("zona de México: las 10:00 de un lunes de noviembre son las 16:00 UTC", () => {
  assert.equal(new Date(at("10:00")).toISOString(), "2026-11-23T16:00:00.000Z");
});

test("cada barbero ofrece los huecos de LO QUE ÉL TARDA", () => {
  // Corte: Juan 45 min, Ana 25 min, catálogo 30.
  const durs = duracionPorBarbero([corte], ajustes);
  const free = computeFreeBarbersForDay(tienda(), LUNES, 30, TZ, ANTES, durs);
  // Juan (45) cabe de 10:00 a 10:15; Ana (25) hasta 10:30 (rejilla de 15).
  assert.deepEqual(free.get("10:15"), ["b-juan", "b-ana"]);
  assert.deepEqual(free.get("10:30"), ["b-ana"], "a las 10:30 Juan ya no termina antes de las 11:00");
  assert.equal(free.has("10:45"), false, "Ana (25) no cabe a las 10:45: terminaría 11:10");
  // Sin mapa: todos con 30 min, como antes.
  const antes = computeFreeBarbersForDay(tienda(), LUNES, 30, TZ, ANTES);
  assert.deepEqual(antes.get("10:30"), ["b-juan", "b-ana"]);
});

test("choque: la cita de las 10:30 deja sin las 10:00 a quien tarda 45, no a quien tarda 25", () => {
  const durs = duracionPorBarbero([corte], ajustes);
  const ocupado = tienda({ "b-juan": [["10:30", "11:00"]], "b-ana": [["10:30", "11:00"]] });
  const free = computeFreeBarbersForDay(ocupado, LUNES, 30, TZ, ANTES, durs);
  assert.deepEqual(free.get("10:00"), ["b-ana"], "Juan (10:00–10:45) se encima con 10:30");
  assert.equal(toPublicSlots(free).length, 1);
});

// ── Degradación: sin la tabla no se consulta la tabla ───────────────────

test("sin sql/barber_precio_barbero.sql: lista vacía y ninguna consulta a la tabla", async () => {
  resetAjustesReadyCache();
  const preguntas: string[] = [];
  const db = {
    $queryRaw: ((strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      preguntas.push(sql);
      if (sql.includes("to_regclass")) return Promise.resolve([{ ok: false }]);
      return Promise.reject(new Error("no debió consultarse"));
    }) as never,
  };
  assert.deepEqual(await listarAjustes(db, "shop-1"), []);
  assert.equal(preguntas.filter((p) => p.includes("barber_service_barber_prices") && !p.includes("to_regclass")).length, 0);
  // Y si to_regclass truena (doble sin $queryRaw de verdad), tampoco.
  const roto = { $queryRaw: (() => Promise.reject(new Error("x"))) as never };
  assert.deepEqual(await listarAjustes(roto, "shop-1"), []);
  // Sin barbería: ni pregunta.
  assert.deepEqual(await listarAjustes(db, ""), []);
});

test("con la tabla: filtra por barbería y convierte los números", async () => {
  resetAjustesReadyCache();
  const vistos: unknown[][] = [];
  const db = {
    $queryRaw: ((strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes("to_regclass")) return Promise.resolve([{ ok: true }]);
      vistos.push(values);
      return Promise.resolve([{ serviceId: "s1", barberId: "b1", price: "180.50", durationMin: null }]);
    }) as never,
  };
  const rows = await listarAjustes(db, "shop-1", { serviceIds: ["s1"] });
  assert.deepEqual(rows, [{ serviceId: "s1", barberId: "b1", price: 180.5, durationMin: null }]);
  assert.equal(vistos[0][0], "shop-1", "el primer parámetro es la barbería (tenant)");
  resetAjustesReadyCache();
});
