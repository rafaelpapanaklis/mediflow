import { ImageResponse } from "next/og";
import landingEs from "@/i18n/dictionaries/barber/landing.es.json";
import { BarberOgArtwork } from "@/components/public/barberias/og-artwork";

/* Imagen social del índice y las categorías del blog (1200×630). */
export const runtime = "edge";
export const alt = "Blog de DaleControl Barber";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function Image() {
  return new ImageResponse(
    (
      <BarberOgArtwork
        brand={landingEs.nav.brand}
        vertical={`${landingEs.nav.vertical} · Blog`}
        title="Ideas para que tu barbería funcione mejor"
        sub="Clientes, precios, comisiones y marketing, en pesos"
        footer="dalecontrol.com/barberias/blog"
      />
    ),
    { ...size },
  );
}
