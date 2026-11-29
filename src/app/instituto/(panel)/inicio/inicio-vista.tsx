import type { ReactNode } from "react";
import Link from "next/link";
import type { EduDirInicio } from "@/lib/edu/direccion-core";
import type { EduAlmMedidor } from "@/lib/edu/almacenamiento-core";
import type { EduCampusTodayRow } from "@/lib/edu/campus";
import { EduInicioTablero } from "@/components/edu/direccion/inicio-tablero";
import { EduAlmacenamientoCard } from "@/components/edu/direccion/almacenamiento-card";

/**
 * LO QUE SE VE del Inicio. Sin una sola consulta: todo le llega ya
 * resuelto desde `page.tsx`, que es quien comprueba la sesión y los
 * permisos y quien pide los datos.
 *
 * Está aparte por una razón práctica: así la pantalla de referencia del
 * diseño A se puede pintar con datos fijos (la página de muestra con la que
 * se revisa el diseño sin tocar la base) usando ESTE mismo componente, no
 * una copia que se desvíe.
 *
 * ═══════════════════════════════════════════════════════════════════════
 * ESTA PANTALLA ES DOS PANTALLAS (lo decide `page.tsx`, no este archivo):
 *
 * · con `tablero` (DIRECCIÓN): «Lo que está esperando» arriba, «Cómo va la
 *   clínica» abajo y el medidor de almacenamiento.
 * · con `porRol` (DOCENTE, ESTUDIANTE y CAJA): lo que a cada quien le toca
 *   hacer hoy. La cabecera trae sus propias acciones.
 * · sin ninguno de los dos (la dirección si el tablero no se pudo pintar):
 *   el saludo, con las tarjetas de la cuenta.
 *
 * En las dos, debajo: «Tus sedes hoy» si hay más de una (dirección y caja;
 * page.tsx no se lo manda a docente ni a estudiante) y el pie con la zona
 * horaria y la vigencia del contrato.
 * ═══════════════════════════════════════════════════════════════════════
 */
export interface EduInicioVistaProps {
  /** El nombre de pila, o el nombre completo si no hay. */
  saludo: string;
  institucion: string;
  /** La etiqueta del rol: «Dirección», «Docente»… */
  rol: string;
  rolDescripcion: string;
  nombreCompleto: string;
  correo: string;
  /** «León, Guanajuato», o cadena vacía si no hay ciudad registrada. */
  ciudad: string;
  aviso: { title: string; detail: string; warn: boolean } | null;
  tablero: EduDirInicio | null;
  almacenamiento: EduAlmMedidor | null;
  /** Solo para quien tiene «Mi agenda» en el menú (alcance recortado). */
  miAgenda: boolean;
  /**
   * El Inicio del docente, del estudiante o de caja, ya armado. `entrada` es
   * la segunda frase de la cabecera; `acciones`, sus botones (uno lleno como
   * mucho). Sin esto, el saludo de siempre.
   */
  porRol?: { entrada: string; acciones: ReactNode; cuerpo: ReactNode } | null;
  sedeActiva: { id: string; name: string; timezone: string } | null;
  sedeTodasLabel: string;
  porSede: EduCampusTodayRow[];
  proximamente: { key: string; title: string; detail: string }[];
  pie: string;
}

export function EduInicioVista({
  saludo,
  institucion,
  rol,
  rolDescripcion,
  nombreCompleto,
  correo,
  ciudad,
  aviso,
  tablero,
  almacenamiento,
  miAgenda,
  porRol = null,
  sedeActiva,
  sedeTodasLabel,
  porSede,
  proximamente,
  pie,
}: EduInicioVistaProps) {
  return (
    <div className={`edu-page ${tablero || porRol ? "edu-page--ancha" : ""}`}>
      <header className="edu-pagehead">
        <div>
          <h1 className="edu-page__title">Hola, {saludo}</h1>
          <p className="edu-page__lead">
            Estás en {institucion} como <strong>{rol}</strong>.
            {tablero
              ? " Primero lo que espera una decisión tuya; abajo, cómo va la clínica."
              : porRol
                ? ` ${porRol.entrada}`
                : ""}
          </p>
        </div>
        {/* El trabajo de un docente y de un estudiante empieza en su agenda:
            el Inicio se lo pone a un toque. Es la misma pantalla y el mismo
            permiso que el ítem «Mi agenda» del menú; quien ve el día entero
            (caja, dirección) no lo tiene y aquí tampoco le sale. */}
        {!tablero && porRol && porRol.acciones && (
          <div className="edu-pagehead__actions">{porRol.acciones}</div>
        )}
        {!tablero && !porRol && miAgenda && (
          <div className="edu-pagehead__actions">
            <Link href="/instituto/mi-dia" className="edu-btn edu-btn--primary">
              Abrir mi agenda
            </Link>
          </div>
        )}
      </header>

      {aviso && (
        <div className={`edu-banner ${aviso.warn ? "edu-banner--warn" : ""}`} role="status">
          <div>
            <p className="edu-banner__title">{aviso.title}</p>
            <p className="edu-banner__detail">{aviso.detail}</p>
          </div>
        </div>
      )}

      {tablero ? (
        <>
          <EduInicioTablero inicio={tablero} />
          {almacenamiento && <EduAlmacenamientoCard medidor={almacenamiento} />}
        </>
      ) : porRol ? (
        porRol.cuerpo
      ) : (
        /* El saludo: las tarjetas de la cuenta y la sede que se está
           mirando. Es lo que ve la dirección si el tablero no se pudo
           pintar, y cualquier rol que no tenga portada propia. */
        <div className="edu-grid edu-grid--auto">
          <section className="edu-card">
            <p className="edu-card__label">Instituto</p>
            <p className="edu-card__value">{institucion}</p>
            <p className="edu-card__note">{ciudad || "Sin ciudad registrada"}</p>
          </section>

          <section className="edu-card">
            <p className="edu-card__label">Tu cuenta</p>
            <p className="edu-card__value">{nombreCompleto}</p>
            <p className="edu-card__note">{correo}</p>
          </section>

          <section className="edu-card">
            <p className="edu-card__label">Tu rol</p>
            <p className="edu-card__value">{rol}</p>
            <p className="edu-card__note">{rolDescripcion}</p>
          </section>

          {sedeActiva && (
            <section className="edu-card">
              <p className="edu-card__label">Sede que estás viendo</p>
              <p className="edu-card__value">{sedeActiva.name}</p>
              <p className="edu-card__note">
                Hora local: {sedeActiva.timezone}. La agenda, los sillones y la caja de abajo
                están recortados a esta sede.
              </p>
            </section>
          )}
        </div>
      )}

      {/* ── Cómo va hoy cada sede ───────────────────────────────────────
          🔴 "HOY" ES DISTINTO EN CADA SEDE cuando están en husos distintos,
          y por eso cada renglón trae su propia fecha: contar las dos con la
          misma ventana le pondría a una las citas de la madrugada de la
          otra. Solo se pinta con más de una sede. */}
      {porSede.length > 0 && (
        <section className="edu-section" aria-labelledby="edu-ini-sedes">
          <div>
            <h2 className="edu-section__title" id="edu-ini-sedes">
              Tus sedes hoy
              <span className="edu-section__n">{porSede.length}</span>
            </h2>
            <p className="edu-section__lead">
              {sedeActiva
                ? `Estás filtrando por ${sedeActiva.name}. Cambia arriba para ver otra, o vuelve a "${sedeTodasLabel}".`
                : `Estás viendo ${sedeTodasLabel.toLowerCase()}. Elige una arriba para recortar la agenda, los sillones y la caja.`}
            </p>
          </div>
          <div className="edu-grid edu-grid--auto">
            {porSede.map((s) => (
              <article
                key={s.id}
                className="edu-card"
                aria-current={s.id === sedeActiva?.id ? "true" : undefined}
              >
                <p className="edu-card__label">
                  {s.code}
                  {s.isActive ? "" : " · cerrada"}
                </p>
                <p className="edu-card__value">{s.name}</p>
                <p className="edu-card__note">
                  {s.appointments} {s.appointments === 1 ? "cita hoy" : "citas hoy"} · {s.chairs}{" "}
                  {s.chairs === 1 ? "sillón activo" : "sillones activos"}
                </p>
                <p className="edu-card__note">
                  Su hoy: {s.dayISO} ({s.timezone})
                </p>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* El bloque entero desaparece cuando no queda ningún área anunciada
          —y desde la Ola 6 no queda ninguna—. Un encabezado
          "Próximamente" con nada debajo se lee como una app rota, que es
          justo lo contrario de para lo que existía esta lista. Si una ola
          futura anuncia algo, vuelve solo. */}
      {proximamente.length > 0 && (
        <section className="edu-section" aria-labelledby="edu-ini-pronto">
          <div>
            <h2 className="edu-section__title" id="edu-ini-pronto">
              Próximamente <span className="edu-chip">En construcción</span>
            </h2>
            <p className="edu-section__lead">
              Estas áreas todavía no existen. Aparecerán en el menú de la izquierda cuando se
              entreguen — no antes, para que nadie las busque y no las encuentre.
            </p>
          </div>
          <div className="edu-grid edu-grid--auto">
            {proximamente.map((area) => (
              <article key={area.key} className="edu-soon">
                <span className="edu-chip">Pronto</span>
                <h3 className="edu-soon__title">{area.title}</h3>
                <p className="edu-soon__detail">{area.detail}</p>
              </article>
            ))}
          </div>
        </section>
      )}

      <p className="edu-note">{pie}</p>
    </div>
  );
}
