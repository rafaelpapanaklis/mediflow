import { CLASES_MENU } from "@/components/dashboard/menu-dos-niveles/clases";
import inbox from "@/app/dashboard/inbox/inbox.module.css";
import s from "./esqueletos.module.css";

/**
 * La bandeja unificada con el pulido del rediseño. Reutiliza la MISMA rejilla
 * de `inbox.module.css` que la pantalla real (tres columnas; las laterales
 * quedan fuera de la vista en anchos chicos) con `data-pulido`, igual que
 * `InboxClient` cuando la clínica tiene la bandera: así el esqueleto calza
 * con lo que llega. Los huesos son los de `esqueletos.module.css`.
 * ws1-t9: mismas piezas que la pantalla con estilo WhatsApp (avatar redondo de
 * 46, buscador y filtros en píldora) y las clases vigentes de `inbox.module.css`.
 */
function Hueso({ style }: { style: React.CSSProperties }) {
  return <span className={s.hueso} style={style} aria-hidden />;
}

export function EsqueletoInbox() {
  return (
    <div className={`${CLASES_MENU} ${s.raiz} ${inbox.page}`} data-pulido="true" aria-busy="true" aria-label="Cargando la bandeja">
      {/* ─── Col 1: Menú de Mensajes ─── */}
      <aside className={inbox.sidebar}>
        <div className={inbox.sidebarTop}>
          <Hueso style={{ height: 20, width: 96, borderRadius: 6, marginLeft: 10 }} />
          <Hueso style={{ height: 38, borderRadius: 10 }} />
        </div>
        <div className={inbox.sidebarScroll}>
          {[4, 4, 2].map((filas, g) => (
            <div key={g}>
              <Hueso style={{ display: "block", height: 10, width: 64, margin: "20px 10px 10px", borderRadius: 5 }} />
              <div className={inbox.navGroup}>
                {[62, 48, 54, 44].slice(0, filas).map((w, i) => (
                  <div key={i} className={inbox.navItem}>
                    <Hueso style={{ width: 16, height: 16, borderRadius: 5, flexShrink: 0 }} />
                    <Hueso style={{ height: 11, width: `${w}%`, borderRadius: 5 }} />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className={inbox.userBlock}>
          <Hueso style={{ width: 34, height: 34, borderRadius: "50%", flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
            <Hueso style={{ height: 10, width: "55%", borderRadius: 5 }} />
            <Hueso style={{ height: 9, width: "38%", borderRadius: 5 }} />
          </div>
        </div>
      </aside>

      {/* ─── Col 2: Lista de conversaciones (como lista de chats) ─── */}
      <section className={inbox.listCol}>
        <div className={inbox.listHeader}>
          <div style={{ display: "flex", flexDirection: "column", gap: 7, padding: "2px 4px" }}>
            <Hueso style={{ height: 18, width: 120, borderRadius: 6 }} />
            <Hueso style={{ height: 10, width: 150, borderRadius: 5 }} />
          </div>
          <Hueso style={{ height: 38, borderRadius: 999 }} />
          <div style={{ display: "flex", gap: 6 }}>
            {[78, 70, 104].map((w, i) => (
              <Hueso key={i} style={{ height: 30, width: w, borderRadius: 999, flexShrink: 0 }} />
            ))}
          </div>
          <div style={{ display: "flex", gap: 6, paddingBottom: 10 }}>
            {[92, 68, 98, 72].map((w, i) => (
              <Hueso key={i} style={{ height: 26, width: w, borderRadius: 999, flexShrink: 0 }} />
            ))}
          </div>
        </div>
        <div className={inbox.threadList}>
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className={inbox.row} style={{ cursor: "default" }}>
              <Hueso style={{ width: 46, height: 46, borderRadius: "50%", flexShrink: 0 }} />
              <span className={inbox.rowBody}>
                <span className={inbox.rowTop}>
                  <Hueso style={{ height: 12, width: "48%", borderRadius: 6 }} />
                  <Hueso style={{ height: 10, width: 44, borderRadius: 5, marginLeft: "auto" }} />
                </span>
                <Hueso style={{ height: 10, width: "78%", borderRadius: 5, marginTop: 5 }} />
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* ─── Col 3: Panel de conversación (estado vacío) ─── */}
      <section className={inbox.detailCol}>
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
            padding: 24,
          }}
        >
          <Hueso style={{ width: 48, height: 48, borderRadius: "50%" }} />
          <Hueso style={{ height: 14, width: 180, maxWidth: "70%", borderRadius: 6 }} />
          <Hueso style={{ height: 11, width: 240, maxWidth: "80%", borderRadius: 5 }} />
        </div>
      </section>
    </div>
  );
}
