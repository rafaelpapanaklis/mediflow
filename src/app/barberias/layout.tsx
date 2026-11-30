import { BarberOrigenCaptura } from "@/components/public/barberias/origen-captura";

/* Armazón mínimo de /barberias/** (landing, blog y comparar): solo monta la
   captura del origen de la primera visita (ws6-t5). Cada página y el layout
   del blog siguen pintando lo suyo igual que antes. */
export default function BarberiasLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <BarberOrigenCaptura />
    </>
  );
}
