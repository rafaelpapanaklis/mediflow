// Revisión de seguridad 28-nov-2026, M1: tres tablas de barber nacieron sin
// RLS y con permiso total para la llave pública de Supabase. Esta prueba de
// FUENTE falla si un sql/barber*.sql crea una tabla sin su
// `ENABLE ROW LEVEL SECURITY` en el mismo archivo.
//
// Las 40 tablas viejas que nacían sin él quedan cerradas por sql/barber_rls.sql
// (lista CONGELADA aquí abajo: una tabla nueva no se puede «arreglar» ahí, va
// con su candado en su propio archivo).
//
// Sin base de datos: lee los archivos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const RAIZ = join(__dirname, "..", "..", "..", "..");
const SQL = join(RAIZ, "sql");
const CENTRAL = "barber_rls.sql";

/** Las tablas viejas que cierra sql/barber_rls.sql. NO agregar tablas nuevas. */
const LEGADO = [
  "barber_shops", "barber_users", "barber_barbers", "barber_clients", "barber_services",
  "barber_appointments", "barber_appointment_services", "barber_walkins", "barber_memberships",
  "barber_client_memberships", "barber_sales", "barber_sale_items", "barber_products",
  "barber_cash_sessions", "barber_commission_entries", "barber_messages", "barber_plan_configs",
  "barber_schedules", "barber_time_off", "barber_visit_photos", "barber_client_auth_tokens",
  "barber_support_tickets", "barber_support_messages", "barber_landing_configs",
  "barber_stock_movements", "barber_user_branch_access",
  "barber_affiliate_accounts", "barber_affiliate_clicks", "barber_affiliate_referrals",
  "barber_affiliate_commissions", "barber_affiliate_config",
  "barber_cash_movements",
  "barber_subscription_payments", "barber_subscriptions",
  "barber_loyalty_rewards",
  "barber_order_notices",
  "barber_sale_drafts",
  "barber_salary_payments",
  "barber_product_orders",
].sort();

/** Quita comentarios `--` y `/* *\/`: un candado comentado no cuenta. */
export function sinComentarios(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

const NOMBRE = String.raw`(?:"?public"?\.)?"?([A-Za-z_][A-Za-z0-9_]*)"?`;

/** Tablas que el archivo crea (CREATE TABLE, también dentro de un EXECUTE). */
export function tablasCreadas(sql: string): string[] {
  const re = new RegExp(String.raw`\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${NOMBRE}`, "gi");
  return [...new Set([...sinComentarios(sql).matchAll(re)].map((m) => m[1].toLowerCase()))];
}

/** Tablas a las que el archivo les enciende RLS. */
export function tablasConRls(sql: string): string[] {
  const re = new RegExp(
    String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${NOMBRE}\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY`,
    "gi",
  );
  return [...new Set([...sinComentarios(sql).matchAll(re)].map((m) => m[1].toLowerCase()))];
}

/** Lo que falta: tablas creadas sin su RLS en el mismo archivo. */
export function tablasSinRls(sql: string): string[] {
  const con = new Set(tablasConRls(sql));
  return tablasCreadas(sql).filter((t) => !con.has(t));
}

/** La lista del ARRAY[...] de sql/barber_rls.sql. */
function listaCentral(): string[] {
  const sql = sinComentarios(readFileSync(join(SQL, CENTRAL), "utf8"));
  const m = sql.match(/FOREACH\s+t\s+IN\s+ARRAY\s+ARRAY\[([\s\S]*?)\]\s+LOOP/i);
  assert.ok(m, "sql/barber_rls.sql perdió su ARRAY[...] de tablas");
  return [...m[1].matchAll(/'([a-z0-9_]+)'/g)].map((x) => x[1]).sort();
}

const archivos = readdirSync(SQL)
  .filter((f) => /^barber.*\.sql$/.test(f) && f !== CENTRAL)
  .sort();

test("el detector: tabla sin candado, con candado comentado y con candado de verdad", () => {
  const sin = `CREATE TABLE IF NOT EXISTS "barber_x" ("id" TEXT);`;
  assert.deepEqual(tablasSinRls(sin), ["barber_x"]);
  const comentado = `${sin}\n-- ALTER TABLE "barber_x" ENABLE ROW LEVEL SECURITY;`;
  assert.deepEqual(tablasSinRls(comentado), ["barber_x"], "un candado comentado no cuenta");
  const bloque = `${sin}\n/* ALTER TABLE barber_x ENABLE ROW LEVEL SECURITY; */`;
  assert.deepEqual(tablasSinRls(bloque), ["barber_x"]);
  const otra = `${sin}\nALTER TABLE "barber_y" ENABLE ROW LEVEL SECURITY;`;
  assert.deepEqual(tablasSinRls(otra), ["barber_x"], "el candado de otra tabla no cuenta");
  for (const bien of [
    `${sin}\nALTER TABLE "barber_x" ENABLE ROW LEVEL SECURITY;`,
    `${sin}\nALTER TABLE public.barber_x ENABLE ROW LEVEL SECURITY;`,
    `${sin}\nalter table if exists only "public"."barber_x" enable row level security;`,
    `${sin}\nDO $$ BEGIN EXECUTE 'ALTER TABLE "barber_x" ENABLE ROW LEVEL SECURITY'; END $$;`,
  ]) {
    assert.deepEqual(tablasSinRls(bien), [], bien);
  }
  // Un comentario que diga «CREATE TABLE para…» no es una tabla.
  assert.deepEqual(tablasCreadas(`-- CREATE TABLE para guardar algo\nSELECT 1;`), []);
});

test("hay archivos que revisar (la prueba no pasa en vacío)", () => {
  assert.ok(archivos.length >= 40, `solo ${archivos.length} sql/barber*.sql`);
  const total = archivos.reduce((n, f) => n + tablasCreadas(readFileSync(join(SQL, f), "utf8")).length, 0);
  assert.ok(total >= 60, `solo ${total} CREATE TABLE`);
});

test("toda tabla que crea un sql/barber*.sql trae su ENABLE ROW LEVEL SECURITY", () => {
  const legado = new Set(LEGADO);
  const faltan: string[] = [];
  for (const f of archivos) {
    for (const t of tablasSinRls(readFileSync(join(SQL, f), "utf8"))) {
      if (!legado.has(t)) faltan.push(`sql/${f}: ${t}`);
    }
  }
  assert.deepEqual(
    faltan,
    [],
    "Tabla sin candado. Agrega al final de su archivo:\n" +
      "  ALTER TABLE public.<tabla> ENABLE ROW LEVEL SECURITY;\n" +
      "y el REVOKE ALL … FROM anon, authenticated (ver el final de sql/barber_bot.sql).",
  );
});

test("las tres tablas de la revisión (y la de eliminar barbero) se cierran en SU archivo, con REVOKE", () => {
  const casos: Array<[string, string[]]> = [
    ["barber_bot.sql", ["barber_bot_settings", "barber_bot_usage", "barber_bot_pauses"]],
    ["barber_membresias.sql", ["barber_payment_settings"]],
    ["barber_admin.sql", ["barber_admin_actions"]],
    ["barber_eliminar_barbero.sql", ["barber_deleted_barbers"]],
  ];
  for (const [f, tablas] of casos) {
    const sql = readFileSync(join(SQL, f), "utf8");
    const con = tablasConRls(sql);
    for (const t of tablas) assert.ok(con.includes(t), `${f}: ${t} sin RLS`);
    const limpio = sinComentarios(sql);
    assert.match(limpio, /REVOKE ALL ON TABLE [^']*FROM %I/, `${f}: falta el REVOKE`);
    for (const t of tablas) assert.ok(new RegExp(`REVOKE ALL ON TABLE[^']*\\b${t}\\b`).test(limpio), `${f}: el REVOKE no cubre ${t}`);
    assert.match(limpio, /SET lock_timeout/, `${f}: sin lock_timeout`);
  }
});

test("sql/barber_rls.sql cierra EXACTAMENTE la lista congelada", () => {
  assert.deepEqual(listaCentral(), LEGADO);
  const sql = sinComentarios(readFileSync(join(SQL, CENTRAL), "utf8"));
  assert.match(sql, /EXECUTE format\('ALTER TABLE public\.%I ENABLE ROW LEVEL SECURITY', t\)/);
  assert.match(sql, /EXECUTE format\('REVOKE ALL ON TABLE public\.%I FROM %I', t, r\)/);
  assert.match(sql, /to_regclass\(/, "una tabla que no existe se salta, no truena");
});

test("la lista congelada no esconde tablas ya cerradas en su archivo (se iría quedando vieja)", () => {
  const sinCandado = new Set<string>();
  for (const f of archivos) for (const t of tablasSinRls(readFileSync(join(SQL, f), "utf8"))) sinCandado.add(t);
  const sobran = LEGADO.filter((t) => !sinCandado.has(t));
  assert.deepEqual(sobran, [], "ya tienen su candado en su archivo: quítalas de LEGADO y de sql/barber_rls.sql");
});
