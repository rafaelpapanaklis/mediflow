import { PortalLigaLimpia } from "@/components/barber/portal/portal-liga-limpia";
import { PORTAL_LIGA_SCRIPT } from "@/components/barber/portal/portal-liga-token";

/**
 * Lo PRIMERO que sale en la página de la liga, en todos sus casos (también con
 * la barbería suspendida): el script que quita el token de la dirección. Si la
 * página truena y la pinta ../../error.tsx, la limpia PortalLigaLimpia.
 */
export default function PortalLigaLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: PORTAL_LIGA_SCRIPT }} />
      <PortalLigaLimpia />
      {children}
    </>
  );
}
