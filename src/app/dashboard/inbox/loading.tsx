import { EsqueletoSegunBandera } from "@/components/dashboard/esqueletos-rediseno/segun-bandera";
import { EsqueletoInbox } from "@/components/dashboard/esqueletos-rediseno/esqueleto-inbox";

import styles from "./inbox.module.css";

/**
 * Skeleton de la bandeja unificada. Reutiliza la grilla responsive de
 * inbox.module.css (3 columnas en desktop; en mobile las columnas laterales
 * quedan off-canvas y sólo se ve la lista) para que el esqueleto calce con la
 * bandeja real mientras el server component resuelve su query inicial.
 * ws1-t9: los huesos siguen el estilo WhatsApp (avatar redondo de 46, buscador
 * y filtros en píldora) y usan las clases vigentes del módulo.
 * Shimmer: clase global .skel-new (light + dark ya resueltos en globals.css).
 */
function EsqueletoViejo() {
  return (
    <div className={styles.page} aria-busy="true">
      {/* ─── Col 1: Menú de Mensajes ─── */}
      <aside className={styles.sidebar}>
        <div className={styles.sidebarTop}>
          <span className="skel-new" style={{ height: 20, width: 96, borderRadius: 6, marginLeft: 10 }} />
          <span className="skel-new" style={{ height: 38, borderRadius: 10 }} />
        </div>
        <div className={styles.sidebarScroll}>
          {[4, 4, 2].map((filas, g) => (
            <div key={g}>
              <span className="skel-new" style={{ display: "block", height: 10, width: 64, margin: "20px 10px 10px", borderRadius: 5 }} />
              <div className={styles.navGroup}>
                {[62, 48, 54, 44].slice(0, filas).map((w, i) => (
                  <div key={i} className={styles.navItem}>
                    <span className="skel-new" style={{ width: 16, height: 16, borderRadius: 5, flexShrink: 0 }} />
                    <span className="skel-new" style={{ height: 11, width: `${w}%`, borderRadius: 5 }} />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className={styles.userBlock}>
          <span className="skel-new" style={{ width: 34, height: 34, borderRadius: "50%", flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
            <span className="skel-new" style={{ height: 10, width: "55%", borderRadius: 5 }} />
            <span className="skel-new" style={{ height: 9, width: "38%", borderRadius: 5 }} />
          </div>
        </div>
      </aside>

      {/* ─── Col 2: Lista de conversaciones (como lista de chats) ─── */}
      <section className={styles.listCol}>
        <div className={styles.listHeader}>
          <div style={{ display: "flex", flexDirection: "column", gap: 7, padding: "2px 4px" }}>
            <span className="skel-new" style={{ height: 18, width: 120, borderRadius: 6 }} />
            <span className="skel-new" style={{ height: 10, width: 150, borderRadius: 5 }} />
          </div>
          <span className="skel-new" style={{ height: 38, borderRadius: 999 }} />
          <div style={{ display: "flex", gap: 6 }}>
            {[78, 70, 104].map((w, i) => (
              <span key={i} className="skel-new" style={{ height: 30, width: w, borderRadius: 999, flexShrink: 0 }} />
            ))}
          </div>
          <div style={{ display: "flex", gap: 6, paddingBottom: 10 }}>
            {[92, 68, 98, 72].map((w, i) => (
              <span key={i} className="skel-new" style={{ height: 26, width: w, borderRadius: 999, flexShrink: 0 }} />
            ))}
          </div>
        </div>
        <div className={styles.threadList}>
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className={styles.row} style={{ cursor: "default" }}>
              <span className="skel-new" style={{ width: 46, height: 46, borderRadius: "50%", flexShrink: 0 }} />
              <span className={styles.rowBody}>
                <span className={styles.rowTop}>
                  <span className="skel-new" style={{ height: 12, width: "48%", borderRadius: 6 }} />
                  <span className="skel-new" style={{ height: 10, width: 44, borderRadius: 5, marginLeft: "auto" }} />
                </span>
                <span className="skel-new" style={{ height: 10, width: "78%", borderRadius: 5, marginTop: 5 }} />
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* ─── Col 3: Panel de conversación (estado vacío) ─── */}
      <section className={styles.detailCol}>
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
          <span className="skel-new" style={{ width: 48, height: 48, borderRadius: "50%" }} />
          <span className="skel-new" style={{ height: 14, width: 180, maxWidth: "70%", borderRadius: 6 }} />
          <span className="skel-new" style={{ height: 11, width: 240, maxWidth: "80%", borderRadius: 5 }} />
        </div>
      </section>
    </div>
  );
}

export default function Loading() {
  return <EsqueletoSegunBandera viejo={<EsqueletoViejo />} nuevo={<EsqueletoInbox />} />;
}
