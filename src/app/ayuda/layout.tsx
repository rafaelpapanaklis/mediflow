import { inter } from "@/fonts/inter-400-700";
import { SalesNavSession } from "@/components/public/landing/nav-session";
import { SalesFooter } from "@/components/public/landing/sales";
import { WhatsappWidget } from "@/components/public/landing/sales/v2/whatsapp-widget";
import "@/components/public/landing/sales/sales.css";
import "@/components/ayuda/ayuda.css";

// /ayuda — la cara PÚBLICA e indexable del Centro de Ayuda DaleControl.
// Mismo marco que el blog (nav, footer y botón de WhatsApp de la portada,
// Inter). `lang="es-MX"` en la raíz de la sección: el <html> del layout raíz
// dice «es» para todo el sitio y no es de esta tarea cambiarlo.
// Sin sesión: el middleware no corre en /ayuda (su matcher no la incluye).
export default function AyudaPublicaLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`mfh ${inter.variable}`} lang="es-MX" style={{ minHeight: "100dvh" }}>
      <SalesNavSession />
      <main className="cda cda--publico">{children}</main>
      <SalesFooter />
      <WhatsappWidget />
    </div>
  );
}
