"use client";

import {
  Bar,
  BarChart,
  Cell,
  LabelList,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
} from "recharts";
import { eduMoney } from "@/lib/edu/dinero-core";
import type { EduDirSerie } from "@/lib/edu/direccion-core";

/**
 * UNA de las tres gráficas del Inicio de dirección.
 *
 * ═══════════════════════════════════════════════════════════════════════
 * 🔴 LA LIBRERÍA ES recharts, LA MISMA QUE YA USA EL REPO. No entra una
 * dependencia nueva por esta pantalla: recharts ya está en package.json y
 * lo usan /admin/analytics, /dashboard/finanzas y media docena de sitios
 * más del dental. La forma de cargarlo también está copiada de allí
 * (src/components/dashboard/home/parts/revenue-trend-card.tsx): quien la
 * pinta la trae con `next/dynamic` y `ssr: false`, porque recharts pesa
 * ~95 kB y el Inicio lo abren también un alumno y un docente, que no ven
 * ninguna gráfica.
 *
 * 🔴 BARRAS Y NO UNA LÍNEA. Cada punto es UN DÍA, y una línea entre dos
 * días insinúa que hubo algo entre medias: media tarde del martes con
 * "1.4 pacientes". Las barras dicen lo que son, cuentas de días sueltos.
 *
 * 🔴 UN SOLO COLOR, EL DE LA MARCA, EN LAS TRES. En este vertical el color
 * NUNCA adorna: está reservado para el semáforo (rojo = alguien tiene que
 * actuar, ámbar = vigilar). Tres gráficas de tres colores enseñarían a
 * leer el color como decoración justo en la pantalla donde luego hay que
 * creerle a un rojo. El único matiz es el DÍA DE HOY, un tono más oscuro
 * del mismo acento: es el día que todavía no termina.
 *
 * 🔴 TODOS LOS DÍAS, TAMBIÉN LOS DE CERO — los pone direccion-core.ts. El
 * eje X en cambio no los ETIQUETA todos: a 30 días las fechas se pisan, y
 * una etiqueta ilegible es peor que ninguna. Se rotula una de cada N y el
 * globo del ratón siempre dice la fecha completa.
 *
 * ── DISEÑO A «ORDENADO» ─────────────────────────────────────────────────
 * Sin rejilla y sin eje vertical: una línea base, las barras y UN número,
 * el del día más alto, escrito sobre su barra. Los demás valores se leen al
 * pasar el cursor (o al tocar). Con tres gráficas juntas, tres ejes con sus
 * cifras eran más tinta que dato.
 * ═══════════════════════════════════════════════════════════════════════
 */
export function EduInicioGrafica({ serie, hoyISO }: { serie: EduDirSerie; hoyISO?: string }) {
  const esDinero = serie.unidad === "dinero";
  const hayNegativos = serie.puntos.some((p) => p.value < 0);

  // Una etiqueta cada ~8 columnas como mucho. `interval` de recharts es
  // "cuántas se saltan entre una y otra", así que va menos uno.
  const cada = Math.max(1, Math.ceil(serie.puntos.length / 8));
  const interval = cada - 1;

  // El día más alto: el único que lleva su número escrito. Si hay empate,
  // el primero — dos números iguales encima de dos barras no dicen más.
  let tope = -1;
  serie.puntos.forEach((p, i) => {
    if (p.value > 0 && (tope === -1 || p.value > serie.puntos[tope].value)) tope = i;
  });

  /**
   * El número del tope: corto a propósito. Sin centavos ("$16,900"), que
   * sobre una barra de 24 px no caben y no cambian la lectura; el globo
   * dice la cantidad exacta.
   */
  const corto = (v: number): string =>
    esDinero ? `$${Math.round(v / 100).toLocaleString("es-MX")}` : String(v);

  return (
    <div className="edu-ini-chart">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={serie.puntos} margin={{ top: 22, right: 4, left: 4, bottom: 0 }}>
          <XAxis
            dataKey="label"
            interval={interval}
            axisLine={{ stroke: "var(--edu-line-strong)" }}
            tickLine={false}
            tickMargin={6}
            tick={{ fontSize: 12, fill: "var(--edu-text-3)" }}
            minTickGap={2}
          />
          {/* Solo cuando hace falta: un día puede salir NEGATIVO si se
              devolvió más de lo que entró, y sin la línea del cero no se
              ve de qué lado está cada barra. */}
          {hayNegativos && <ReferenceLine y={0} stroke="var(--edu-line-strong)" />}
          <Tooltip
            cursor={{ fill: "var(--edu-hover)" }}
            contentStyle={{
              background: "var(--edu-surface)",
              border: "1px solid var(--edu-line-strong)",
              borderRadius: 8,
              fontSize: 13,
              color: "var(--edu-text-1)",
              boxShadow: "var(--edu-shadow-2)",
            }}
            labelStyle={{ color: "var(--edu-text-2)", fontWeight: 600, marginBottom: 2 }}
            // La fecha COMPLETA, no la abreviada del eje: es el sitio donde
            // se comprueba de qué día se está hablando.
            labelFormatter={(_label: string, payload) =>
              (payload?.[0]?.payload as { largo?: string } | undefined)?.largo ?? String(_label)
            }
            formatter={(v: number) => [esDinero ? eduMoney(v) : String(v), serie.titulo]}
          />
          <Bar
            dataKey="value"
            fill="var(--edu-500)"
            // Extremos redondeados de 4 px arriba y cuadrados abajo: la
            // barra queda pegada a su línea base, que es lo que se compara.
            radius={[4, 4, 0, 0]}
            maxBarSize={24}
            isAnimationActive={false}
          >
            {serie.puntos.map((p) => (
              <Cell
                key={p.dayISO}
                fill={hoyISO && p.dayISO === hoyISO ? "var(--edu-700)" : "var(--edu-500)"}
              />
            ))}
            <LabelList
              dataKey="value"
              // `content` y no `formatter`: hace falta el ÍNDICE para rotular
              // solo el tope, y recharts no se lo pasa al formatter.
              content={(props) => {
                const { x, y, width, value, index } = props as {
                  x?: number | string;
                  y?: number | string;
                  width?: number | string;
                  value?: number | string;
                  index?: number;
                };
                if (index !== tope) return null;
                return (
                  <text
                    x={Number(x) + Number(width) / 2}
                    y={Number(y) - 6}
                    textAnchor="middle"
                    fontSize={12}
                    fontWeight={600}
                    fill="var(--edu-text-1)"
                  >
                    {corto(Number(value))}
                  </text>
                );
              }}
            />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
