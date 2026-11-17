// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — ETIQUETAS DE CLIENTE, núcleo puro (ws6-t5 · idea 18).
// Sin prisma: lo usan el servidor (etiquetas.ts) y las pantallas.
// ═══════════════════════════════════════════════════════════════════════

export interface ClientTag {
  id: string;
  name: string;
  color: string;
}

export interface ClientTagWithCount extends ClientTag {
  /** Clientes de la sede con esta etiqueta. */
  clients: number;
}

/** Paleta fija: se distinguen entre sí y se leen sobre fondo claro y oscuro. */
export const TAG_COLORS = [
  "#2563eb", // azul
  "#16a34a", // verde
  "#dc2626", // rojo
  "#d97706", // ámbar
  "#7c3aed", // morado
  "#db2777", // rosa
  "#0891b2", // turquesa
  "#4b5563", // gris
] as const;

export const TAG_NAME_MAX = 30;
/** Tope por sede: más que esto deja de ser una etiqueta y se vuelve ruido. */
export const TAG_MAX_PER_SHOP = 50;
/** Tope por cliente. */
export const TAG_MAX_PER_CLIENT = 10;

export function isTagColor(v: unknown): v is string {
  return typeof v === "string" && (TAG_COLORS as readonly string[]).includes(v.toLowerCase());
}

export type TagNameError = "empty" | "long";

/** Nombre limpio (espacios colapsados) o el porqué no sirve. */
export function cleanTagName(raw: unknown): { ok: boolean; name?: string; error?: TagNameError } {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!name) return { ok: false, error: "empty" };
  if (name.length > TAG_NAME_MAX) return { ok: false, error: "long" };
  return { ok: true, name };
}

/** Misma etiqueta = mismo nombre sin importar mayúsculas ni espacios (como el índice único del SQL). */
export function sameTagName(a: string, b: string): boolean {
  return a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Color para una etiqueta nueva: el primero de la paleta que aún no se usa (o rota). */
export function nextTagColor(used: string[]): string {
  const taken = new Set(used.map((c) => c.toLowerCase()));
  return TAG_COLORS.find((c) => !taken.has(c)) ?? TAG_COLORS[used.length % TAG_COLORS.length];
}

/**
 * Lista de ids de etiqueta que manda el navegador para UN cliente: solo
 * strings, sin repetidos, solo de las que existen en la sede, con tope.
 * Lo que no exista se descarta (no se crea nada por aquí).
 */
export function cleanTagIds(raw: unknown, existing: Iterable<string>): string[] {
  if (!Array.isArray(raw)) return [];
  const ok = new Set(existing);
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string" || !ok.has(v) || out.includes(v)) continue;
    out.push(v);
    if (out.length >= TAG_MAX_PER_CLIENT) break;
  }
  return out;
}

/** Texto legible sobre el color de la etiqueta (blanco o casi negro). */
export function tagTextColor(hex: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return "#ffffff";
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16) / 255);
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return lum > 0.45 ? "#111827" : "#ffffff";
}
