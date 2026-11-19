"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { mensajeDeError } from "@/lib/errores/mensaje-de-error";
import { useT } from "@/i18n/i18n-provider";
import s from "./bot-aprende.module.css";

export type ValorBot = "bien" | "mal";

/**
 * 👍 / 👎 sobre UNA respuesta del bot (ws1-t11). Con 👎 se abre «¿cómo debió
 * contestar?»: lo que se escriba queda como sugerencia para el bot (la clínica
 * la aprueba después en Bot → Aprende de tu equipo).
 *
 * Autónomo a propósito: hace su propia llamada a
 * POST /api/whatsapp/bot/aprende/valoraciones, así que puede montarse en el
 * Inbox junto a cada respuesta del bot sin tocar el estado del Inbox. Si el
 * SQL de ws1-t11 no está pegado la API responde 503 y aquí se dice tal cual.
 *
 * Dos aspectos, misma función (ws1-t9, decisión de Rafael del 17-nov-2026):
 *   · "tarjeta" (por defecto): los dos cuadritos de siempre. Es lo que usa
 *     Bot → Aprende de tu equipo, y ahí no cambia nada.
 *   · "burbuja": para Mensajes. Una pastilla chica PEGADA a la burbuja del
 *     bot (a su izquierda, abajo), que no ocupa renglón y por eso no rompe ni
 *     la colita ni la agrupación de burbujas seguidas. Discreta hasta pasar el
 *     ratón (o enfocar con el teclado); en pantallas táctiles siempre a la
 *     vista. Si ya se votó se queda visible, con el pulgar relleno.
 *   En "burbuja" el componente ABRAZA la burbuja: se le pasa como `children`
 *   y la pastilla se ancla a ella (no al recuadro de corrección, que se abre
 *   debajo). `className` es para el tope de ancho que le pone quien la monta
 *   (.bubbleRate en inbox.module.css). En "tarjeta" ninguno de los dos se usa.
 */
export function ValorarRespuesta({
  messageId,
  valorInicial = null,
  correccionInicial = null,
  puedeEditar,
  onGuardado,
  variante = "tarjeta",
  className,
  children,
}: {
  messageId: string;
  valorInicial?: ValorBot | null;
  correccionInicial?: string | null;
  puedeEditar: boolean;
  onGuardado?: (r: { valor: ValorBot; correccion: string | null }) => void;
  variante?: "tarjeta" | "burbuja";
  /** Solo "burbuja": clase del contenedor (el tope de ancho de la burbuja). */
  className?: string;
  /** Solo "burbuja": la burbuja del mensaje que se califica. */
  children?: ReactNode;
}) {
  const t = useT();
  const [valor, setValor] = useState<ValorBot | null>(valorInicial);
  const [abierto, setAbierto] = useState(false);
  const [texto, setTexto] = useState(correccionInicial ?? "");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const enBurbuja = variante === "burbuja";
  // En Mensajes el recuadro se abre dentro de un hilo que se desplaza: que no
  // quede a medias debajo de la caja de escribir.
  const correccionRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (enBurbuja && abierto) correccionRef.current?.scrollIntoView({ block: "nearest" });
  }, [enBurbuja, abierto]);

  async function guardar(nuevo: ValorBot, correccion: string | null) {
    setGuardando(true);
    setError(null);
    setAviso(null);
    try {
      const res = await fetch("/api/whatsapp/bot/aprende/valoraciones", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId, valor: nuevo, correccion }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; aviso?: string | null; sugerencia?: string | null };
      if (!res.ok) {
        setError(mensajeDeError(data, t, { estado: res.status, porDefecto: "No se pudo guardar." }));
        return;
      }
      setValor(nuevo);
      setAbierto(false);
      if (data.aviso) setAviso(data.aviso);
      else if (data.sugerencia === "creada" || data.sugerencia === "actualizada") {
        setAviso("Gracias. Tu corrección quedó como sugerencia en Bot → Aprende de tu equipo.");
      }
      onGuardado?.({ valor: nuevo, correccion });
    } catch {
      setError("Sin conexión. Intenta de nuevo.");
    } finally {
      setGuardando(false);
    }
  }

  const pulgares = (
    <div
      className={enBurbuja ? s.pulgaresBurbuja : s.pulgares}
      // Gancho para quien la monta: Mensajes la enseña al pasar el ratón por
      // el mensaje. "activo" = ya votado, abierto o guardando: no se esconde.
      data-valorar={enBurbuja ? "pulgares" : undefined}
      data-activo={enBurbuja && (valor !== null || abierto || guardando) ? "true" : undefined}
    >
      <button
        type="button"
        className={[enBurbuja ? s.pulgarChico : s.pulgar, valor === "bien" ? (enBurbuja ? s.pulgarChicoBien : s.pulgarBien) : ""].filter(Boolean).join(" ")}
        aria-pressed={valor === "bien"}
        aria-label="Buena respuesta"
        title="Buena respuesta"
        disabled={!puedeEditar || guardando}
        onClick={() => guardar("bien", null)}
      >
        {enBurbuja ? <ThumbsUp size={13} fill={valor === "bien" ? "currentColor" : "none"} /> : <ThumbsUp size={14} />}
      </button>
      <button
        type="button"
        className={[enBurbuja ? s.pulgarChico : s.pulgar, valor === "mal" ? (enBurbuja ? s.pulgarChicoMal : s.pulgarMal) : ""].filter(Boolean).join(" ")}
        aria-pressed={valor === "mal"}
        aria-expanded={abierto}
        aria-label="Mala respuesta: escribir cómo debió ser"
        title="Mala respuesta"
        disabled={!puedeEditar || guardando}
        onClick={() => setAbierto((a) => !a)}
      >
        {enBurbuja ? <ThumbsDown size={13} fill={valor === "mal" ? "currentColor" : "none"} /> : <ThumbsDown size={14} />}
      </button>
    </div>
  );

  return (
    <div className={enBurbuja ? [s.valorarBurbuja, className].filter(Boolean).join(" ") : s.valorar}>
      {enBurbuja ? (
        <div className={s.anclaBurbuja}>
          {children}
          {pulgares}
        </div>
      ) : (
        pulgares
      )}

      {abierto && (
        <div ref={correccionRef} className={enBurbuja ? `${s.correccion} ${s.correccionBurbuja}` : s.correccion}>
          <label className={s.rotulo} htmlFor={`correccion-${messageId}`}>
            ¿Cómo debió contestar?
          </label>
          <textarea
            id={`correccion-${messageId}`}
            className={s.area}
            maxLength={1000}
            placeholder="Escribe la respuesta correcta. Sin datos del paciente: sirve para todos."
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
          />
          <div className={s.correccionAcciones}>
            <button
              type="button"
              className={[s.pulgar, s.pulgarTexto, s.pulgarMal].join(" ")}
              disabled={guardando}
              onClick={() => guardar("mal", texto.trim() || null)}
            >
              {guardando ? "Guardando…" : texto.trim() ? "Guardar corrección" : "Marcar 👎 sin corrección"}
            </button>
            <button
              type="button"
              className={[s.pulgar, s.pulgarTexto].join(" ")}
              disabled={guardando}
              onClick={() => setAbierto(false)}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {error && <p className={enBurbuja ? `${s.error} ${s.notaBurbuja}` : s.error} role="alert">{error}</p>}
      {aviso && <p className={enBurbuja ? `${s.aviso} ${s.notaBurbuja}` : s.aviso}>{aviso}</p>}
    </div>
  );
}
