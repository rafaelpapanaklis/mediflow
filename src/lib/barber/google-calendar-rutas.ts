// DaleControl BARBER — Google Calendar por barbero (ws6-t1 · idea 14):
// rutas y motivos. SIN imports a propósito: lo usa también la tarjeta del
// navegador (google-calendar-card.tsx), que no puede cargar `crypto`.

export const BARBER_GOOGLE_API_BASE = "/api/barber/google";
export const BARBER_GOOGLE_CONNECT_PATH = `${BARBER_GOOGLE_API_BASE}/conectar`;
/** ⚠️ La redirect URI que se registra en Google Cloud es el dominio + esta ruta. */
export const BARBER_GOOGLE_CALLBACK_PATH = `${BARBER_GOOGLE_API_BASE}/callback`;
export const BARBER_GOOGLE_DISCONNECT_PATH = `${BARBER_GOOGLE_API_BASE}/desconectar`;
/** Donde vive la tarjeta (y a donde vuelve el OAuth, con `?google=…#google-calendar`). */
export const BARBER_GOOGLE_SETTINGS_PATH = "/barber/configuracion";
export const BARBER_GOOGLE_ANCHOR = "google-calendar";

/** Motivos con los que el OAuth vuelve a la pantalla (`?google=error&motivo=…`). */
export const MOTIVOS_GOOGLE = [
  "estado",
  "sesion",
  "permiso",
  "plataforma",
  "canje",
  "alcance",
  "guardar",
  "sin_barbero",
  "ver_como",
] as const;
export type MotivoGoogle = (typeof MOTIVOS_GOOGLE)[number];
