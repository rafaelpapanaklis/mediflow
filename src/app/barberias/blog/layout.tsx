import { inter, sign } from "@/fonts/barber";
import { getBarberDict } from "@/i18n/dictionaries/barber";
import { makeBarberT } from "@/lib/barber/i18n";
import { BARBER_LANDING_PATH } from "@/lib/barber/marketing";
import { BarberLandingNav } from "@/components/public/barberias/nav";
import { BarberFooter } from "@/components/public/barberias/footer";
import { BarberWhatsappFloat } from "@/components/public/barberias/contact-whatsapp";
import "@/components/public/barberias/barberias.css";
import "@/components/public/barberias/blog/blog.css";

/* ═══════════════════════════════════════════════════════════════════════
   Armazón de /barberias/blog/**: la misma barra, el mismo pie y el mismo
   botón flotante de WhatsApp que la landing, con las anclas apuntando a
   /barberias#… (base). Inter + Bebas como la landing, autoalojadas.

   La barra fija de celular de la landing NO va aquí: se enciende cuando la
   portada (.dcbl-hero) sale de pantalla y el blog no tiene portada. En el
   artículo los anuncios ya llevan «Ver planes» y «Escríbenos».
   ═══════════════════════════════════════════════════════════════════════ */

export default function BarberBlogLayout({ children }: { children: React.ReactNode }) {
  const t = makeBarberT(getBarberDict("es"), "barber.landing");
  return (
    <>
      <div className={`dcbl dcbb ${inter.variable} ${sign.variable}`}>
        <BarberLandingNav t={t} base={BARBER_LANDING_PATH} />
        {children}
        <BarberFooter t={t} year={new Date().getFullYear()} base={BARBER_LANDING_PATH} />
      </div>
      {/* Fuera de .dcbl: su container-type atraparía el position: fixed. */}
      <BarberWhatsappFloat t={t} className={inter.variable} />
    </>
  );
}
