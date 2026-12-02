"use client";

import { useLayoutEffect } from "react";
import { isPortalLinkPath, stashPortalLinkToken } from "./portal-liga-token";

/**
 * Quita la liga de la dirección pase lo que pase en la página (ws6-t2, vuelta
 * 2): en `useLayoutEffect`, que corre antes que los `useEffect` de medición
 * (GA4 y el píxel leen location). Fuera de la página de la liga no hace nada.
 */
export function PortalLigaLimpia() {
  useLayoutEffect(() => {
    if (isPortalLinkPath(window.location.pathname)) stashPortalLinkToken();
  }, []);
  return null;
}
