// ws6-t5 · M1 (Grave 4) — el cobro REAL de Caja con la opción del descuento.
//
//   · corte $200 + cera $300, −$100 «Sobre el precio final» (por defecto)
//     → línea «Descuento · sobre el precio final», base $160, comisión $80;
//   · lo mismo «No afecta al barbero» → base $200, comisión $100, y el
//     ticket cobra lo mismo ($400);
//   · con % de productos, la parte de servicios sale igual;
//   · Comisiones y el recibo traen el desglose («parte del servicio −$40»).
//
//   DATABASE_URL=postgresql://…local… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/descuento-comision-integration.test.ts
//
// Sin DATABASE_URL local se SALTA. JAMÁS apuntarla a producción: crea barberías.
import "./_sin-server-only";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { BarberContext } from "@/lib/barber-auth";
import { FALLBACK_BARBER_PLAN_CONFIG } from "@/lib/barber/plan-shared";
import { BarberCajaError, currentPeriodKey, getCommissionEntries, getCommissionReceipt } from "@/lib/barber/commissions";
import { createSale, openCashSession } from "@/lib/barber/cash";
import { productCommissionReady, saveProductPct } from "@/lib/barber/comision-productos";
import { BASE_LOCAL as HAS_DB, skip } from "./_base-local";

const RUN = `dc${Date.now().toString(36)}`;
const FEATURES = FALLBACK_BARBER_PLAN_CONFIG.PROFESIONAL.features;
const TZ = "America/Mexico_City";
const PERIOD = currentPeriodKey(TZ);

let ctx: BarberContext;
let shopId: string;
let uno: string; // comisión 50 %
let dos: string; // comisión 50 % + 0 % de productos
let corte: string; // $200
let cera: string; // $300 (producto)

const entryOf = (saleId: string) => prisma.barberCommissionEntry.findFirstOrThrow({ where: { saleId } });
const venta = (barberId: string, extra: Record<string, unknown> = {}) =>
  createSale(
    ctx,
    { barberId, items: [{ kind: "service", id: corte }, { kind: "product", id: cera }], discount: 100, paymentMethod: "CASH", ...extra },
    FEATURES,
  );

before(async () => {
  if (!HAS_DB) return;
  const shop = await prisma.barbershop.create({
    data: { name: "Barbería Descuentos", slug: `${RUN}-a`, plan: "PROFESIONAL", subscriptionStatus: "active", timezone: TZ },
  });
  const user = await prisma.barberUser.create({
    data: { barbershopId: shop.id, supabaseId: `${RUN}-owner`, email: `${RUN}@test.local`, firstName: "Dueña", lastName: "D", role: "OWNER" },
  });
  shopId = shop.id;
  ctx = { barberUserId: user.id, barbershopId: shop.id, barbershop: shop, user, barber: null, role: "OWNER" };
  uno = (await prisma.barber.create({ data: { barbershopId: shopId, name: "Uno", commissionType: "COMMISSION", commissionPct: new Prisma.Decimal(50) } })).id;
  dos = (await prisma.barber.create({ data: { barbershopId: shopId, name: "Dos", commissionType: "COMMISSION", commissionPct: new Prisma.Decimal(50) } })).id;
  corte = (await prisma.barberService.create({ data: { barbershopId: shopId, name: "Corte", durationMin: 30, price: new Prisma.Decimal(200) } })).id;
  cera = (await prisma.barberProduct.create({ data: { barbershopId: shopId, name: "Cera", price: new Prisma.Decimal(300), stock: 20 } })).id;
  await openCashSession(ctx, { openingAmount: 0 });
});

after(async () => {
  if (!HAS_DB) return;
  await prisma.$executeRawUnsafe(`DELETE FROM "barber_commission_entries" WHERE "barbershopId" = $1`, shopId);
  await prisma.barberSaleItem.deleteMany({ where: { sale: { barbershopId: shopId } } });
  await prisma.barberStockMovement.deleteMany({ where: { barbershopId: shopId } });
  await prisma.barberSale.deleteMany({ where: { barbershopId: shopId } });
  await prisma.barberCashSession.deleteMany({ where: { barbershopId: shopId } });
  await prisma.barberProduct.deleteMany({ where: { barbershopId: shopId } });
  await prisma.barbershop.deleteMany({ where: { id: shopId } });
  await prisma.$disconnect();
});

let finalSale: string;
let shopSale: string;

test("por defecto «Sobre el precio final»: base del corte $160, comisión $80; la línea dice su opción", { skip }, async () => {
  const sale = await venta(uno);
  finalSale = sale.id;
  assert.equal(sale.subtotal, 400);
  assert.deepEqual(sale.items.map((i) => [i.description, i.unitPrice]), [["Corte", 200], ["Cera", 300], ["Descuento · sobre el precio final", -100]]);
  const e = await entryOf(sale.id);
  assert.equal(e.base.toFixed(2), "160.00");
  assert.equal(e.amount.toFixed(2), "80.00");
  // Contraprueba: la regla de antes daba base $100 / comisión $50.
  assert.notEqual(e.amount.toFixed(2), "50.00");
});

test("«No afecta al barbero»: base $200, comisión $100; el cliente paga lo mismo", { skip }, async () => {
  const sale = await venta(uno, { discountCommission: "SHOP_ABSORBS" });
  shopSale = sale.id;
  assert.equal(sale.subtotal, 400);
  assert.equal(sale.items[2].description, "Descuento · no afecta al barbero");
  const e = await entryOf(sale.id);
  assert.equal(e.base.toFixed(2), "200.00");
  assert.equal(e.amount.toFixed(2), "100.00");
});

test("en %: la misma línea con su opción", { skip }, async () => {
  const sale = await createSale(
    ctx,
    { barberId: uno, items: [{ kind: "service", id: corte }], discountPct: "50", discountCommission: "SHOP_ABSORBS", paymentMethod: "CASH" },
    FEATURES,
  );
  assert.equal(sale.subtotal, 100);
  assert.equal((await entryOf(sale.id)).base.toFixed(2), "200.00");
});

test("opción inválida → 400, sin ticket", { skip }, async () => {
  const antes = await prisma.barberSale.count({ where: { barbershopId: shopId } });
  await assert.rejects(venta(uno, { discountCommission: "BARBERO" }), (e: unknown) => e instanceof BarberCajaError && e.status === 400);
  assert.equal(await prisma.barberSale.count({ where: { barbershopId: shopId } }), antes);
});

test("con % de productos (0 %) la parte de servicios es la misma", { skip }, async (t) => {
  if (!(await productCommissionReady(prisma))) {
    t.skip("sin sql/barber_comision_productos.sql");
    return;
  }
  await saveProductPct(prisma, dos, 0);
  const a = await entryOf((await venta(dos)).id);
  assert.equal(a.base.toFixed(2), "400.00", "servicios 160 + productos 240");
  assert.equal(a.amount.toFixed(2), "80.00", "la misma comisión de servicios que sin % de productos");
  const b = await entryOf((await venta(dos, { discountCommission: "SHOP_ABSORBS" })).id);
  assert.equal(b.amount.toFixed(2), "100.00");
});

test("Comisiones y el recibo traen el desglose del descuento", { skip }, async () => {
  const entries = await getCommissionEntries(ctx, { barberId: uno, periodKey: PERIOD });
  const f = entries.find((e) => e.saleId === finalSale)!;
  const s = entries.find((e) => e.saleId === shopSale)!;
  assert.deepEqual(f.ticketDiscount, { mode: "FINAL_PRICE", amount: 100, serviceShare: 40 });
  assert.deepEqual(s.ticketDiscount, { mode: "SHOP_ABSORBS", amount: 100, serviceShare: 0 });
  assert.match(f.itemsSummary ?? "", /Descuento · sobre el precio final/);
  const receipt = await getCommissionReceipt(ctx, { barberId: uno, periodKey: PERIOD });
  assert.deepEqual(receipt!.entries.find((e) => e.saleId === shopSale)!.ticketDiscount, s.ticketDiscount);
});
