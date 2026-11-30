// ═══════════════════════════════════════════════════════════════════════
// Arnés de «Mi cuenta» con contraseña (ws6-t2): dobla SOLO lo que no es de
// la app — next/headers (un frasco de cookies que la prueba llena y vacía) y
// la sesión de Supabase del panel (quién está «logueado» en /barber). Todo
// lo demás es real: rutas, getPortalSession, getBarberContext y Postgres.
//
// ⚠️ Importa este archivo ANTES de cualquier ruta o módulo con prisma: el
// parche de Module._load tiene que estar puesto cuando se cargan.
// ═══════════════════════════════════════════════════════════════════════
import path from "node:path";
import Module from "node:module";

/** Las cookies que «manda el navegador» en la siguiente petición. */
export const frasco = new Map<string, string>();
/** supabaseId del usuario del panel «logueado»; null = sin sesión. */
export const panel: { supabaseId: string | null } = { supabaseId: null };

const SRC = path.resolve(__dirname, "../../..");

const headersDoble = {
  __esModule: true,
  cookies: async () => ({
    get: (name: string) => (frasco.has(name) ? { name, value: frasco.get(name) as string } : undefined),
    getAll: () => [...frasco].map(([name, value]) => ({ name, value })),
    has: (name: string) => frasco.has(name),
    set: () => undefined,
    delete: () => undefined,
  }),
  headers: async () => new Headers(),
};

const supabaseServerDoble = {
  __esModule: true,
  createClient: async () => ({
    auth: {
      getUser: async () => ({
        data: { user: panel.supabaseId ? { id: panel.supabaseId, app_metadata: {}, last_sign_in_at: null } : null },
        error: null,
      }),
    },
  }),
};

const M = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown) => string;
};
const cargaOriginal = M._load;
const SUPABASE_SERVER = path.join(SRC, "lib/supabase/server.ts");
M._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === "server-only" || request === "client-only") return {};
  if (request === "next/headers") return headersDoble;
  try {
    if (M._resolveFilename(request, parent) === SUPABASE_SERVER) return supabaseServerDoble;
  } catch {
    /* que lo resuelva el cargador original */
  }
  return cargaOriginal.call(this, request, parent, isMain);
};

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://supabase.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "llave-de-mentira";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "llave-de-mentira";
// Sin llave el portal queda CERRADO (revisión 28-nov, m2): la prueba trae la suya.
process.env.BARBER_PORTAL_SECRET ??= "llave-de-prueba-del-portal-barber";

/** El valor de una cookie que puso una respuesta (o null si no puso). */
export function cookieDe(res: Response, name: string): string | null {
  const all = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  for (const line of all) {
    const [pair] = line.split(";");
    const idx = pair.indexOf("=");
    if (pair.slice(0, idx).trim() === name) return decodeURIComponent(pair.slice(idx + 1));
  }
  return null;
}
