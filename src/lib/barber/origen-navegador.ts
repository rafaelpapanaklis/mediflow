// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — la primera visita con anuncio, del lado del navegador
// (ws6-t5). Ver origen-core.ts.
//
// Solo localStorage: no escribe cookies (eso ya lo hace el dental, del lado
// del servidor, en todas las páginas públicas). Sin storage (modo privado,
// bloqueado) no pasa nada: el alta cae a las cookies.
// ═══════════════════════════════════════════════════════════════════════
import {
  BARBER_ORIGEN_STORAGE_KEY,
  esRutaDeOrigenBarber,
  parsearPrimeraVisita,
  primeraVisitaParaGuardar,
  type PrimeraVisitaBarber,
} from "./origen-core";

/** Lo mínimo de Storage que se usa (la prueba pone uno en memoria). */
export interface AlmacenOrigen {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

function almacen(): AlmacenOrigen | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Apunta la visita actual si trae UTM / fbclid / gclid, está en una ruta de
 * barber y no había ya una primera visita. Devuelve true si escribió. Nunca lanza.
 */
export function apuntarPrimeraVisitaBarber(
  pathname: string,
  search: string,
  store: AlmacenOrigen | null = almacen(),
  ahora: number = Date.now(),
): boolean {
  try {
    if (!store || !esRutaDeOrigenBarber(pathname)) return false;
    const valor = primeraVisitaParaGuardar(
      store.getItem(BARBER_ORIGEN_STORAGE_KEY),
      pathname,
      new URLSearchParams(search),
      ahora,
    );
    if (!valor) return false;
    store.setItem(BARBER_ORIGEN_STORAGE_KEY, valor);
    return true;
  } catch {
    return false;
  }
}

/** La primera visita guardada, para mandarla en el alta. null si no hay. Nunca lanza. */
export function leerPrimeraVisitaBarber(
  store: AlmacenOrigen | null = almacen(),
  ahora: number = Date.now(),
): PrimeraVisitaBarber | null {
  try {
    return store ? parsearPrimeraVisita(store.getItem(BARBER_ORIGEN_STORAGE_KEY), ahora) : null;
  } catch {
    return null;
  }
}
