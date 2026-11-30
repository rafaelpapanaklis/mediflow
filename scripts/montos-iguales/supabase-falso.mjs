// «Montos iguales en toda pantalla» (ws1-t11, 28-nov-2026) — Supabase Auth FALSO para la prueba local.
//
// La app pregunta quién es el usuario con `supabase.auth.getUser()` → GET <NEXT_PUBLIC_SUPABASE_URL>/auth/v1/user.
// Este servidor, solo en 127.0.0.1, responde siempre con el usuario de QA de `sembrar.mjs`: así `next dev`
// entra al panel con la base LOCAL sin tocar el Supabase de producción (ni sesiones, ni enlaces, ni nada).
//
//   node scripts/montos-iguales/supabase-falso.mjs          # escucha en 127.0.0.1:54329 (MONTOS_SUPABASE_PUERTO)
import http from "node:http";
import { fileURLToPath } from "node:url";

export const USUARIO_QA = {
  id: "00000000-0000-4000-8000-00000000a0a1",
  aud: "authenticated",
  role: "authenticated",
  email: "qa-montos@example.com",
  app_metadata: { provider: "email" },
  user_metadata: {},
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

/** Una sesión con forma de Supabase (el JWT no lleva firma válida: solo lo lee este servidor). */
export function sesionQa() {
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const jwt = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: USUARIO_QA.id, email: USUARIO_QA.email, role: "authenticated", aud: "authenticated", exp })}.sin-firma`;
  return { access_token: jwt, token_type: "bearer", expires_in: 12 * 3600, expires_at: exp, refresh_token: "refresco-qa", user: USUARIO_QA };
}

/** La cookie que @supabase/ssr lee para la URL dada (sb-<primer trozo del host>-auth-token). */
export function cookieDeSesion(urlSupabase, urlApp) {
  const ref = new URL(urlSupabase).hostname.split(".")[0];
  return { name: `sb-${ref}-auth-token`, value: "base64-" + Buffer.from(JSON.stringify(sesionQa())).toString("base64url"), url: urlApp };
}

export function arrancar(puerto = Number(process.env.MONTOS_SUPABASE_PUERTO ?? 54329)) {
  const srv = http.createServer((req, res) => {
    const responder = (code, cuerpo) => {
      res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "*" });
      res.end(cuerpo === undefined ? "" : JSON.stringify(cuerpo));
    };
    if (req.method === "OPTIONS") return responder(204);
    const ruta = new URL(req.url ?? "/", "http://x").pathname;
    if (ruta === "/auth/v1/user") return responder(200, USUARIO_QA);
    if (ruta === "/auth/v1/token") return responder(200, sesionQa());
    if (ruta === "/auth/v1/logout") return responder(204);
    if (ruta.startsWith("/rest/v1/")) return responder(200, []);
    return responder(200, {});
  });
  return new Promise((ok) => srv.listen(puerto, "127.0.0.1", () => ok(srv)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await arrancar();
  console.log("Supabase falso en 127.0.0.1:" + (process.env.MONTOS_SUPABASE_PUERTO ?? 54329));
}
