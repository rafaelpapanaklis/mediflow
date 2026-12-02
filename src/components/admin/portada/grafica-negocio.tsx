"use client";

/**
 * La gráfica grande del Dashboard: TODO lo que le pagan a DaleControl, en
 * barras apiladas por línea (Dental · Barber · Saldo IA), y las ALTAS (clínicas
 * y barberías nuevas), con conmutador Semana / Mes / Año.
 *
 * Barras y no áreas: cada tramo es una suma de pagos sueltos. En un área apilada
 * el borde de arriba es siempre el de la última línea (un pico dental se veía
 * del color del Saldo IA) y la recta entre dos días inventaba dinero.
 *
 * Recibe las tres series YA calculadas por el servidor
 * (`@/lib/admin/ingresos-todas-lineas`: semana / mes / año EN CURSO del
 * calendario de Mérida, lo cobrado con su IVA): aquí sólo se elige cuál pintar.
 *
 * Dos gráficas con el MISMO eje X en vez de una con dos ejes Y: dinero y número
 * de altas no comparten escala, y con dos ejes la vista inventaba relaciones
 * (ws6-t2). Una línea que no se pudo leer se pinta «—» (nunca $0) y el total
 * general avisa de que está incompleto.
 * recharts ya estaba en el repo; no se añade ninguna dependencia.
 */
import { useState } from "react";
import {
  Bar, CartesianGrid, ComposedChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { ETIQUETA_RANGO, TRAMO_RANGO, type Rango } from "@/lib/admin/serie-negocio";
import {
  COLOR_ALTA, COLOR_LINEA, ETIQUETA_ALTA, ETIQUETA_LINEA, LINEAS_ALTA, LINEAS_INGRESO,
  type LineaIngreso, type PuntoLineas, type SerieLineas,
} from "@/lib/admin/ingresos-todas-lineas";
import { formatCurrency } from "@/lib/utils";

const RANGOS: Rango[] = ["semana", "mes", "anio"];

const TOOLTIP_STYLE = {
  background: "var(--bg-elev)",
  border: "1px solid var(--border-strong)",
  borderRadius: 10,
  fontSize: 12,
  color: "var(--text-1)",
  fontVariantNumeric: "tabular-nums",
  boxShadow: "var(--shadow-2)",
  padding: "8px 10px",
  minWidth: 190,
} as const;

const EJE = { fontSize: 11, fill: "var(--text-3)" } as const;
const ANCHO_EJE = 52;

/** Con centavos: en el tooltip se lee el importe exacto ($868.84, no $869). */
const fmtExacto = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pesosExactos = (v: number | null) => (v === null ? "—" : fmtExacto.format(v));
const pesosRedondos = (v: number | null) => (v === null ? "—" : formatCurrency(v));

const fmtDia = new Intl.DateTimeFormat("es-MX", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const fmtMes = new Intl.DateTimeFormat("es-MX", { timeZone: "UTC", month: "long", year: "numeric" });

/** «dom, 30 nov» o «noviembre de 2026», desde la clave del tramo (ya en día de Mérida). */
export function etiquetaTramo(clave: string): string {
  const [a, m, d] = clave.split("-").map(Number);
  if (!a || !m) return clave;
  return d ? fmtDia.format(new Date(Date.UTC(a, m - 1, d, 12))) : fmtMes.format(new Date(Date.UTC(a, m - 1, 15, 12)));
}

function Muestra({ color }: { color: string }) {
  return <i aria-hidden style={{ background: color, width: 10, height: 10, borderRadius: 3, display: "inline-block", flexShrink: 0 }} />;
}

const fila = { display: "flex", alignItems: "center", gap: 6, justifyContent: "space-between" } as const;

function TooltipIngresos({ active, payload }: { active?: boolean; payload?: Array<{ payload?: PuntoLineas }> }) {
  const p = payload?.[0]?.payload;
  if (!active || !p || p.futuro) return null;
  const altas = (p.altasDental ?? 0) + (p.altasBarber ?? 0);
  const medidas = LINEAS_INGRESO.filter((l) => p[l] !== null).length;
  return (
    <div style={TOOLTIP_STYLE} data-tooltip-ingresos>
      <div style={{ fontWeight: 600, marginBottom: 6 }}>{etiquetaTramo(p.clave)}</div>
      {LINEAS_INGRESO.map((l) => (
        <div key={l}>
          <div style={fila}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--text-2)" }}>
              <Muestra color={COLOR_LINEA[l]} /> {ETIQUETA_LINEA[l]}
            </span>
            <span>{pesosExactos(p[l])}</span>
          </div>
          {l === "saldoIa" && p.saldoIa !== null && p.saldoIa > 0 && (
            <div style={{ color: "var(--text-3)", fontSize: 11, paddingLeft: 16 }}>
              dental {pesosExactos(p.iaDental)} · barber {pesosExactos(p.iaBarber)}
            </div>
          )}
        </div>
      ))}
      <div style={{ ...fila, borderTop: "1px solid var(--border-soft)", marginTop: 6, paddingTop: 6, fontWeight: 600 }}>
        <span>{medidas < LINEAS_INGRESO.length ? "Total (incompleto)" : "Total"}</span>
        <span>{medidas === 0 ? "—" : fmtExacto.format(p.total)}</span>
      </div>
      {altas > 0 && (
        <div style={{ color: "var(--text-3)", fontSize: 11, marginTop: 4 }}>
          Altas: {p.altasDental ?? "—"} {p.altasDental === 1 ? "clínica" : "clínicas"} · {p.altasBarber ?? "—"} {p.altasBarber === 1 ? "barbería" : "barberías"}
        </div>
      )}
    </div>
  );
}

function TooltipAltas({ active, payload }: { active?: boolean; payload?: Array<{ payload?: PuntoLineas }> }) {
  const p = payload?.[0]?.payload;
  if (!active || !p || p.futuro) return null;
  return (
    <div style={TOOLTIP_STYLE}>
      <div style={{ fontWeight: 600, marginBottom: 6 }}>{etiquetaTramo(p.clave)}</div>
      {LINEAS_ALTA.map((l) => (
        <div key={l} style={fila}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--text-2)" }}>
            <Muestra color={COLOR_ALTA[l]} /> {ETIQUETA_ALTA[l]}
          </span>
          <span>{(l === "dental" ? p.altasDental : p.altasBarber) ?? "—"}</span>
        </div>
      ))}
    </div>
  );
}

/** Lo de arriba de la gráfica: el total general y el de cada línea. Aparte para probarlo sin recharts. */
export function LeyendaIngresos({ serie, rango }: { serie: SerieLineas; rango: Rango }) {
  const ia = serie.saldoIaDesglose;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
      <div>
        <div className="dcp-cifra__label">Total cobrado</div>
        <div className="dcp-cifra__n dcp-num" style={{ fontSize: 28, color: "var(--text-1)" }} data-total-general>
          {/* Sin ninguna línea leída no hay total: «—», nunca un $0 que nadie midió. */}
          {serie.faltan.length === LINEAS_INGRESO.length ? "—" : formatCurrency(serie.total)}
        </div>
        <div className="dcp-cifra__pie">
          {TRAMO_RANGO[rango]} · todas las líneas
          {serie.faltan.length > 0 && (
            <strong style={{ color: "var(--warning)" }} data-total-incompleto>
              {" · incompleto: falta "}{serie.faltan.map((l) => ETIQUETA_LINEA[l]).join(", ")} (no se pudo leer)
            </strong>
          )}
        </div>
      </div>
      <div className="dcp-leyenda">
        {LINEAS_INGRESO.map((l: LineaIngreso) => (
          <span
            key={l}
            data-linea={l}
            title={l === "saldoIa" && serie.totales.saldoIa !== null
              ? `Saldo IA: dental ${pesosExactos(ia.dental)} · barber ${pesosExactos(ia.barber)}`
              : serie.totales[l] === null ? "No se pudo leer" : undefined}
          >
            <Muestra color={COLOR_LINEA[l]} /> {ETIQUETA_LINEA[l]} ·{" "}
            <strong className="dcp-num" style={{ color: "var(--text-1)" }}>{pesosRedondos(serie.totales[l])}</strong>
          </span>
        ))}
      </div>
    </div>
  );
}

export function GraficaNegocio({ lineas, inicial = "mes" }: {
  lineas: Record<Rango, SerieLineas>;
  inicial?: Rango;
}) {
  const [rango, setRango] = useState<Rango>(inicial);
  const serie = lineas[rango];
  // Los tramos que aún no llegan van a null: recharts no pinta la barra y el
  // tooltip no ofrece un $0 que todavía no ha pasado.
  const datos = serie.puntos.map((p) => (p.futuro
    ? { ...p, dental: null, barber: null, saldoIa: null, altasDental: null, altasBarber: null }
    : p));
  // Una línea que no se pudo leer no se dibuja (sería un $0 falso); la leyenda la pinta «—».
  const dibujables = LINEAS_INGRESO.filter((l) => serie.totales[l] !== null);
  const altasDibujables = LINEAS_ALTA.filter((l) => serie.altas[l] !== null);
  // En el mes (28–31 tramos) el eje muestra un día de cada cuatro para que no se pise.
  const intervalo = rango === "mes" ? 3 : 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
        <LeyendaIngresos serie={serie} rango={rango} />
        <div className="dcp-conmutador" role="group" aria-label="Rango de la gráfica">
          {RANGOS.map((r) => (
            <button key={r} type="button" aria-pressed={rango === r} onClick={() => setRango(r)}>
              {ETIQUETA_RANGO[r]}
            </button>
          ))}
        </div>
      </div>

      <div style={{ width: "100%", height: 220 }} role="img" aria-label={`Ingresos por línea, ${TRAMO_RANGO[rango]}`}>
        <ResponsiveContainer>
          <ComposedChart data={datos} margin={{ top: 8, right: 4, left: 4, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border-soft)" vertical={false} />
            <XAxis dataKey="label" tick={EJE} axisLine={false} tickLine={false} interval={intervalo} />
            <YAxis
              tick={EJE} axisLine={false} tickLine={false} width={ANCHO_EJE}
              tickFormatter={(v: number) => (v >= 1000 ? `$${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k` : `$${v}`)}
            />
            <Tooltip content={<TooltipIngresos />} cursor={{ fill: "var(--brand-softer, transparent)" }} />
            {/* Apiladas de abajo arriba en el orden fijo de LINEAS_INGRESO: lo alto
                de la barra es el total del tramo. */}
            {dibujables.map((l, i) => (
              <Bar
                key={l} dataKey={l} name={ETIQUETA_LINEA[l]} stackId="ingresos" fill={COLOR_LINEA[l]}
                maxBarSize={rango === "mes" ? 18 : 36} isAnimationActive={false}
                radius={i === dibujables.length - 1 ? [4, 4, 0, 0] : 0}
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <div className="dcp-leyenda">
          <span>Altas</span>
          {LINEAS_ALTA.map((l) => (
            <span key={l} data-altas={l}>
              <Muestra color={COLOR_ALTA[l]} /> {ETIQUETA_ALTA[l]} ·{" "}
              <strong className="dcp-num" style={{ color: "var(--text-1)" }}>{serie.altas[l] ?? "—"}</strong>
            </span>
          ))}
        </div>
        <div style={{ width: "100%", height: 90 }} role="img" aria-label={`Clínicas y barberías nuevas, ${TRAMO_RANGO[rango]}`}>
          <ResponsiveContainer>
            <ComposedChart data={datos} margin={{ top: 4, right: 4, left: 4, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-soft)" vertical={false} />
              <XAxis dataKey="label" hide />
              <YAxis allowDecimals={false} tick={EJE} axisLine={false} tickLine={false} width={ANCHO_EJE} />
              <Tooltip content={<TooltipAltas />} cursor={{ fill: "var(--brand-softer, transparent)" }} />
              {altasDibujables.map((l, i) => (
                <Bar
                  key={l} dataKey={l === "dental" ? "altasDental" : "altasBarber"} name={ETIQUETA_ALTA[l]} stackId="altas"
                  fill={COLOR_ALTA[l]} maxBarSize={rango === "mes" ? 18 : 36} isAnimationActive={false}
                  radius={i === altasDibujables.length - 1 ? [4, 4, 0, 0] : 0}
                />
              ))}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
