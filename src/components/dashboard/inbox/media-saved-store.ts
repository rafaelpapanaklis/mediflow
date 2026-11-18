// Lo que comparten la burbuja y el visor sobre «Guardar en el expediente»:
//   · la marca de «ya guardado» de esta sesión (la definitiva viene del
//     servidor en `attachments[i].savedTo` la próxima vez que se cargue el hilo);
//   · quién abre el diálogo de guardar de cada adjunto, para que el botón del
//     visor pueda pedirlo sin conocer a la burbuja.
// Clave de un adjunto: `${messageId}:${index}`.

import { useSyncExternalStore } from "react";
import type { MarcaGuardado } from "@/lib/inbox/guardar-en-expediente";

const marks = new Map<string, MarcaGuardado>();
const listeners = new Set<() => void>();
const openers = new Map<string, () => void>();
/** Adjuntos cuyo archivo ya no se puede traer (caducó en Meta, WhatsApp desconectado…). */
const gone = new Set<string>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function markSaved(key: string, marca: MarcaGuardado): void {
  marks.set(key, marca);
  listeners.forEach((l) => l());
}

/** La marca más reciente: la de esta sesión si la hay; si no, la que trajo el hilo. */
export function useSavedMark(key: string, fromServer: MarcaGuardado | null): MarcaGuardado | null {
  const local = useSyncExternalStore(
    subscribe,
    () => marks.get(key) ?? null,
    () => null,
  );
  return local ?? fromServer;
}

/** La pieza avisa de que su archivo ya no existe: no tiene sentido ofrecer guardarlo. */
export function markGone(key: string): void {
  if (gone.has(key)) return;
  gone.add(key);
  listeners.forEach((l) => l());
}

export function useIsGone(key: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => gone.has(key),
    () => false,
  );
}

export function registerSaveOpener(key: string, open: () => void): () => void {
  openers.set(key, open);
  return () => {
    if (openers.get(key) === open) openers.delete(key);
  };
}

/** true si había alguien que lo abriera. */
export function openSaveDialog(key: string): boolean {
  const open = openers.get(key);
  if (!open) return false;
  open();
  return true;
}
