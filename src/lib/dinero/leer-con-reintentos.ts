// Leer una cifra del servidor con tope de tiempo y reintentos (ws1-t11, arreglos1 de «los montos no cambian
// según la pantalla», M1 de la revisión t12). PURO y sin React: lo usa `useLoQueAunNoSeDebe` y lo prueba
// `__tests__/leer-con-reintentos.test.ts`.
//
// Por qué: la ficha no pinta lo que se debe hasta tener «lo que aún no se debe». Si esa lectura fallaba 3
// veces o se COLGABA (sin respuesta ni error), la ficha se quedaba en «Cobrar …» gris para siempre. Ahora
// cada intento tiene tope (un cuelgue cuenta como fallo y se reintenta) y, tras el último, se dice «falló»
// para que la ficha ofrezca cobrar sin cifra y «Reintentar».

export type ResultadoDeLectura<T> =
  | { ok: true; valor: T }
  | { ok: false; cancelado: boolean };

export interface OpcionesDeLectura {
  /** Tope de cada intento, en ms: pasado, el intento cuenta como fallo (y se aborta su `signal`). */
  topeMs: number;
  /** Esperas ANTES de cada reintento, en ms. `[1000, 3000]` = 3 intentos en total. */
  esperasMs: number[];
  /** Si se aborta (la ficha cambió de facturas o se cerró), se deja de leer y no se avisa de nada. */
  cancelado?: AbortSignal;
  /**
   * rev2 m2 (t12): se llama al fallar CADA intento (no al cancelar), antes de esperar al siguiente. La ficha
   * suelta «Cobrar» sin cifra desde el primero y sigue reintentando por detrás.
   */
  alFallarIntento?: (intento: number) => void;
  /** Para las pruebas: cómo se espera entre intentos. */
  dormir?: (ms: number) => Promise<void>;
}

const dormirDeVerdad = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

/** Un intento: `leer(signal)` o, si tarda más que `topeMs`, un fallo (aunque `leer` ignore el `signal`). */
function unIntento<T>(leer: (signal: AbortSignal) => Promise<T>, topeMs: number, cancelado?: AbortSignal): Promise<T> {
  const ctrl = new AbortController();
  const alCancelar = () => ctrl.abort();
  cancelado?.addEventListener("abort", alCancelar, { once: true });
  let reloj: ReturnType<typeof setTimeout> | undefined;
  const tope = new Promise<never>((_, mal) => {
    reloj = setTimeout(() => { ctrl.abort(); mal(new Error(`sin respuesta en ${topeMs} ms`)); }, topeMs);
  });
  return Promise.race([leer(ctrl.signal), tope]).finally(() => {
    if (reloj) clearTimeout(reloj);
    cancelado?.removeEventListener("abort", alCancelar);
  });
}

export async function leerConReintentos<T>(
  leer: (signal: AbortSignal) => Promise<T>,
  opciones: OpcionesDeLectura,
): Promise<ResultadoDeLectura<T>> {
  const dormir = opciones.dormir ?? dormirDeVerdad;
  const intentos = opciones.esperasMs.length + 1;
  for (let i = 0; i < intentos; i++) {
    if (opciones.cancelado?.aborted) return { ok: false, cancelado: true };
    try {
      const valor = await unIntento(leer, opciones.topeMs, opciones.cancelado);
      if (opciones.cancelado?.aborted) return { ok: false, cancelado: true };
      return { ok: true, valor };
    } catch {
      if (opciones.cancelado?.aborted) return { ok: false, cancelado: true };
      opciones.alFallarIntento?.(i + 1);
      if (i < intentos - 1) await dormir(opciones.esperasMs[i]);
    }
  }
  return { ok: false, cancelado: false };
}
