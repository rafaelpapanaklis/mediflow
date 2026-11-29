"use client";

// De las facturas del paciente, cuánto de su saldo aún no se debe (decisiones de Rafael, 26-oct-2026):
// lo aceptado sin hacer de sus notas de plan y lo que no vence de su ortodoncia «Precio total a
// plazos». Lo lee GET /api/patients/[id]/lo-que-aun-no-se-debe (la regla de Caja y Finanzas). La
// cabecera y «Estado de cuenta» lo restan de la suma de saldos (v7). `adelanto`: de lo por hacer de sus
// notas de plan, lo ya pagado; «Estado de cuenta» lo dice como «Pagado por adelantado: $X» (v14; antes «De lo por hacer, $X ya están pagados»),
// no como saldo a favor (v8). `cuotas`: de `total`, las cuotas de planes con cuotas acordadas que aún no
// vencen; la ficha las dice aparte y sin «ya pagados» (v12, t5 m1). Sin permiso de ver dinero: 0.
//
// ws1-t11 (montos iguales en toda pantalla, 28-nov): `listo` dice si estas cifras son las de las facturas
// de AHORA. Mientras carga (al abrir la ficha, o tras un cobro que cambió las facturas) o si la lectura
// falla, `listo` es false y la ficha NO pinta lo que se debe: antes pintaba el saldo entero ($25,000) y
// segundos después lo que se debe de verdad ($5,000), y según cuándo se mirara (en el teléfono o en la
// computadora) salía un número u otro. Rafael: «no importa si abres tablet, teléfono o computadora: no
// debe cambiar los datos, números, facturas ni nada».

import { useEffect, useState } from "react";

export interface LoQueAunNoSeDebeDelPaciente {
  total: number;
  adelanto: number;
  /** De `total`, cuotas acordadas de notas de plan que aún no vencen (v12). */
  cuotas: number;
  /** v15: lo pagado por adelantado de las notas CON cuotas (va aparte de `adelanto`, que entra en lo por hacer). */
  adelantoCuotas: number;
  /** `invoiceId` → lo que aún no se debe de su saldo (solo las que tienen algo). */
  porFactura: Record<string, number>;
  /**
   * true = las cifras son las de las facturas de ahora (o no hace falta leerlas). false = cargando o la
   * lectura falló: quien las pinta enseña «…» en vez de un número que luego cambiaría.
   */
  listo: boolean;
}

const CERO: Omit<LoQueAunNoSeDebeDelPaciente, "listo"> = { total: 0, adelanto: 0, cuotas: 0, adelantoCuotas: 0, porFactura: {} };
const pesos = (x: unknown) => {
  const n = Number(x);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
};

/** `clave` cambia cuando cambian las facturas (un cobro, una nota nueva): se relee. */
export function useLoQueAunNoSeDebe(patientId: string, activo: boolean, clave: unknown): LoQueAunNoSeDebeDelPaciente {
  // `de`: la clave (facturas) para la que se leyeron estas cifras. Solo valen para esa.
  const [leido, setLeido] = useState<{ valor: Omit<LoQueAunNoSeDebeDelPaciente, "listo">; de: string | null }>({ valor: CERO, de: null });
  const deAhora = `${patientId}|${String(clave)}`;
  const necesario = activo && !!patientId;
  useEffect(() => {
    if (!necesario) return;
    let vivo = true;
    let espera: ReturnType<typeof setTimeout> | null = null;
    const leer = (intento: number) => {
      fetch(`/api/patients/${encodeURIComponent(patientId)}/lo-que-aun-no-se-debe`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((d: { total?: unknown; adelanto?: unknown; adelantoCuotas?: unknown; porVencerCuotas?: unknown; porFactura?: unknown } | null) => {
          if (!vivo) return;
          const porFactura: Record<string, number> = {};
          if (d?.porFactura && typeof d.porFactura === "object") {
            for (const [id, monto] of Object.entries(d.porFactura as Record<string, unknown>)) if (pesos(monto) > 0) porFactura[id] = pesos(monto);
          }
          const total = pesos(d?.total);
          setLeido({ valor: { total, adelanto: pesos(d?.adelanto), cuotas: Math.min(total, pesos(d?.porVencerCuotas)), adelantoCuotas: pesos(d?.adelantoCuotas), porFactura }, de: deAhora });
        })
        // Si falla, NO se finge un 0 (eso pintaba el saldo entero como deuda): se reintenta (1 s y 3 s) y,
        // si sigue sin responder, la ficha se queda sin esa cifra («…»). Cobrar sigue a mano desde la factura.
        .catch(() => {
          if (vivo && intento < 2) espera = setTimeout(() => leer(intento + 1), intento === 0 ? 1000 : 3000);
        });
    };
    leer(0);
    return () => { vivo = false; if (espera) clearTimeout(espera); };
  }, [patientId, necesario, deAhora]);
  if (!necesario) return { ...CERO, listo: true };
  // Mientras se relee tras un cambio, las cifras viejas no se usan: serían de otras facturas.
  return leido.de === deAhora ? { ...leido.valor, listo: true } : { ...CERO, listo: false };
}
