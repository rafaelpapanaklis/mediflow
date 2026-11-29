import { PublicaNoEncontrada } from "@/components/barber/publica-no-encontrada";

/**
 * 404 de las páginas públicas de barbería (`/b/<slug>…`).
 *
 * Antes caía en el 404 de la raíz, que es el del dental: un hospital 🏥 y
 * «Volver al inicio» llevando a otro producto. Aquí el cliente de una barbería
 * que ya no existe (o cuya página se apagó) lee algo que sí le sirve.
 *
 * ⛔ Sin `headers()` ni `cookies()` aquí: esta 404 entra en el árbol de cada
 * página ISR de /b/<slug> (`revalidate = 300`) y una API dinámica la rompe en
 * tiempo de ejecución («Page changed from static to dynamic at runtime …
 * reason: headers» → 500 en la página pública de TODA barbería; unión push10,
 * 28-nov). El idioma lo elige el navegador (PublicaNoEncontrada).
 */
export default function BarberPublicNotFound() {
  return <PublicaNoEncontrada />;
}
