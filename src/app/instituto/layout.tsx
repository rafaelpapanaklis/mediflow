import { instrumentEdu } from "./fuente";
import "./edu-theme.css";

/**
 * Envoltorio de TODO /instituto: el panel, el login, el cambio de
 * contraseña, las páginas públicas (consentimiento, presupuesto) y las de
 * error.
 *
 * Hace UNA cosa: poner la variable de la letra (`--font-edu`) por encima de
 * `.edu-shell` y `.edu-auth`, que es donde `edu-theme.css` la lee. No
 * comprueba sesión ni permisos —eso es del layout de `(panel)`, que sigue
 * siendo el gate autoritativo— y no pinta nada: `.edu-fuente` es
 * `display: contents`.
 */
export default function InstitutoLayout({ children }: { children: React.ReactNode }) {
  return <div className={`edu-fuente ${instrumentEdu.variable}`}>{children}</div>;
}
