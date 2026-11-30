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
//
// arreglos1 (M1 de t12): cada lectura tiene tope (8 s; un cuelgue cuenta como fallo) y se reintenta a 1 s y
// a 3 s. Si las tres fallan, `fallo` = true: la ficha deja «Cobrar» ACTIVO sin cifra y los «Estado de
// cuenta» dicen «—» + «No se pudo calcular lo que se debe · Reintentar» (`reintentar()`). Nunca un número
// que luego cambie, y nunca el cobro gris para siempre.

import { useCallback, useEffect, useState } from "react";
import { leerConReintentos } from "@/lib/dinero/leer-con-reintentos";

/** Tope de cada lectura y esperas antes de cada reintento (ms). */
export const TOPE_LECTURA_MS = 8000;
export const ESPERAS_REINTENTO_MS = [1000, 3000];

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
  /** true = las tres lecturas de las facturas de ahora fallaron (o se colgaron). `listo` es false. */
  fallo: boolean;
  /**
   * rev2 m2 (t12): true = al menos UNA lectura de las facturas de ahora ya falló (y se sigue reintentando por
   * detrás). La cabecera suelta «Cobrar» sin cifra desde aquí; los «Estado de cuenta» siguen en «…» hasta `fallo`.
   */
  intentoFallido: boolean;
  /** Vuelve a leer (el «Reintentar» de los «Estado de cuenta»). */
  reintentar: () => void;
}

type Cifras = Omit<LoQueAunNoSeDebeDelPaciente, "listo" | "fallo" | "intentoFallido" | "reintentar">;
const CERO: Cifras = { total: 0, adelanto: 0, cuotas: 0, adelantoCuotas: 0, porFactura: {} };
const pesos = (x: unknown) => {
  const n = Number(x);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
};

/** `clave` cambia cuando cambian las facturas (un cobro, una nota nueva): se relee. */
export function useLoQueAunNoSeDebe(patientId: string, activo: boolean, clave: unknown): LoQueAunNoSeDebeDelPaciente {
  // `de`: la clave (facturas) para la que se leyeron estas cifras. Solo valen para esa.
  const [leido, setLeido] = useState<{ valor: Cifras; de: string | null }>({ valor: CERO, de: null });
  // La clave cuyas lecturas fallaron todas (null = ninguna).
  const [falloDe, setFalloDe] = useState<string | null>(null);
  // La clave de la que ya falló al menos un intento (null = ninguna).
  const [intentoFallidoDe, setIntentoFallidoDe] = useState<string | null>(null);
  const [vuelta, setVuelta] = useState(0);
  const deAhora = `${patientId}|${String(clave)}`;
  const necesario = activo && !!patientId;
  useEffect(() => {
    if (!necesario) return;
    const ctrl = new AbortController();
    setFalloDe((f) => (f === deAhora ? null : f));
    // Un «Reintentar» empieza de cero para las tarjetas («…»); la cabecera sigue con «Cobrar» sin cifra
    // (`intentoFallidoDe` se queda): de «Cobrar» a «Cobrar $X», nunca de un número a otro.
    void leerConReintentos(
      (signal) =>
        fetch(`/api/patients/${encodeURIComponent(patientId)}/lo-que-aun-no-se-debe`, { cache: "no-store", signal })
          .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))),
      { topeMs: TOPE_LECTURA_MS, esperasMs: ESPERAS_REINTENTO_MS, cancelado: ctrl.signal, alFallarIntento: () => { if (!ctrl.signal.aborted) setIntentoFallidoDe(deAhora); } },
    ).then((r) => {
      if (ctrl.signal.aborted) return;
      if (!r.ok) {
        // Si falla, NO se finge un 0 (eso pintaba el saldo entero como deuda): se dice que falló.
        if (!("cancelado" in r && r.cancelado)) setFalloDe(deAhora);
        return;
      }
      const d = r.valor as { total?: unknown; adelanto?: unknown; adelantoCuotas?: unknown; porVencerCuotas?: unknown; porFactura?: unknown } | null;
      const porFactura: Record<string, number> = {};
      if (d?.porFactura && typeof d.porFactura === "object") {
        for (const [id, monto] of Object.entries(d.porFactura as Record<string, unknown>)) if (pesos(monto) > 0) porFactura[id] = pesos(monto);
      }
      const total = pesos(d?.total);
      setLeido({ valor: { total, adelanto: pesos(d?.adelanto), cuotas: Math.min(total, pesos(d?.porVencerCuotas)), adelantoCuotas: pesos(d?.adelantoCuotas), porFactura }, de: deAhora });
    });
    return () => ctrl.abort();
  }, [patientId, necesario, deAhora, vuelta]);
  const reintentar = useCallback(() => setVuelta((n) => n + 1), []);
  if (!necesario) return { ...CERO, listo: true, fallo: false, intentoFallido: false, reintentar };
  // Mientras se relee tras un cambio, las cifras viejas no se usan: serían de otras facturas.
  if (leido.de === deAhora) return { ...leido.valor, listo: true, fallo: false, intentoFallido: false, reintentar };
  return { ...CERO, listo: false, fallo: falloDe === deAhora, intentoFallido: intentoFallidoDe === deAhora || falloDe === deAhora, reintentar };
}
