"use client";

// Apunta en el navegador la PRIMERA visita a /barberias (landing, blog,
// comparar) que trae UTM, fbclid o gclid (ws6-t5). No pinta nada. El alta de
// barbería la manda al servidor. Ver @/lib/barber/origen-core.

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { apuntarPrimeraVisitaBarber } from "@/lib/barber/origen-navegador";

export function BarberOrigenCaptura() {
  const pathname = usePathname();
  useEffect(() => {
    if (pathname) apuntarPrimeraVisitaBarber(pathname, window.location.search);
  }, [pathname]);
  return null;
}
