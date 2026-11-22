// Cliente admin de Supabase (service role) para las rutas de subida de
// archivos clínicos. Un solo sitio, y doblable en las pruebas con
// mock.module("@/lib/uploads/supabase-admin.server").
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/** null si falta la configuración de Storage (la ruta responde 500). */
export function clienteAdminStorage(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}
