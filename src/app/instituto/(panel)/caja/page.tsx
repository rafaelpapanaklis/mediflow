export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getEduContext } from "@/lib/edu-auth";
import { hasEduPermission } from "@/lib/edu/permissions";
import { EDU_CAJA_MAX_ROWS, parseEduChargeFilters } from "@/lib/edu/dinero-core";
import { getEduOpenCashSession, listEduCharges } from "@/lib/edu/caja";
import { getEduPatient } from "@/lib/edu/pacientes";
import { eduVisibility, EDU_VISIBILITY_NONE_DETAIL } from "@/lib/edu/visibility";
import { eduSafeTimeZone, eduTodayISO } from "@/lib/edu/agenda-core";
import { getEduCampusScope } from "@/lib/edu/campus";
import { eduCampusForCharge, eduWithCampus } from "@/lib/edu/campus-core";
import { EduDenied } from "@/components/edu/edu-denied";
import { EduCajaScreen } from "@/components/edu/dinero/caja-screen";

export const metadata: Metadata = {
  title: "Caja · DaleControl Institucional",
  robots: { index: false, follow: false },
};

/**
 * /instituto/caja — cobrar.
 *
 * DOS CERRADURAS, no una:
 *  1. el PERMISO "caja.view" abre la pantalla;
 *  2. el ALCANCE del dinero (visibility.ts, recurso "charges") decide si
 *     hay filas. Para DOCENTE y ALUMNO no las hay pase lo que pase — ni
 *     con el permiso encendido a mano desde la pantalla de permisos.
 *
 * Esa segunda cerradura es la que pediste explícitamente: un alumno no ve
 * ni el precio, ni el cobro, ni el saldo.
 */
export default async function InstitutoCajaPage(
  props: {
    searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
  }
) {
  const searchParams = await props.searchParams;
  const ctx = await getEduContext();
  if (!ctx) redirect("/instituto/login");

  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
  if (!hasEduPermission(permUser, "caja.view")) {
    return (
      <EduDenied
        permission="caja.view"
        what="La caja de la clínica: los cobros del turno, sus pagos y su saldo."
      />
    );
  }

  // 🔴 La segunda cerradura. El permiso puede estar encendido y el alcance
  // seguir siendo "ninguna fila": el dinero no es de docentes ni de alumnos.
  if (eduVisibility(ctx, "charges").kind === "none") {
    return (
      <div className="edu-page">
        <header>
          <h1 className="edu-page__title">Caja</h1>
        </header>
        <div className="edu-empty">
          <p className="edu-empty__title">Aquí no hay nada que mostrarte</p>
          <p className="edu-empty__detail">{EDU_VISIBILITY_NONE_DETAIL.charges}</p>
        </div>
      </div>
    );
  }

  const canCharge = hasEduPermission(permUser, "caja.charge");
  const canRefund = hasEduPermission(permUser, "caja.refund");
  const canCorte = hasEduPermission(permUser, "caja.corte");
  // Ola 10: quien puede facturar ve el botón "Facturar" en cada cobro.
  // La pantalla de Facturación vuelve a exigir la key en su propio
  // guard — esto solo decide si se PINTA el atajo.
  const canInvoice = hasEduPermission(permUser, "facturacion.emit");

  // 🔴 Ola 11 · LA SEDE. Un cobro guarda EN QUÉ SEDE se cobró —sellado al
  // emitir, no deducido de nada— así que filtrar por sede aquí contesta la
  // pregunta que se hace el mostrador: "¿cuánto entró HOY EN MI SEDE?".
  //
  // ⚠️ El TURNO de caja sigue siendo del INSTITUTO y no de la sede: partirlo
  // por sede sería reescribir el corte de la Ola 5, y no se hace en esta
  // ola. Está anotado en el reporte.
  const sede = await getEduCampusScope(ctx);
  const cctx = eduWithCampus(ctx, sede);
  const filters = parseEduChargeFilters(searchParams);

  // ── Ola 12 · ?cobrar=<pacienteId> — el botón "Cobrar" de la ficha ─────
  // Llega con el paciente YA decidido: el modal de cobro se abre con él
  // puesto, sin volver a buscarlo. Se resuelve AQUÍ (getEduPatient, con el
  // alcance de "patients" — que para caja es todo) para que a la pantalla
  // viaje solo {id, folio, nombre}: un id inventado en la URL simplemente
  // no encuentra paciente y la caja abre normal.
  const cobrarParam = searchParams?.cobrar;
  const cobrarId = Array.isArray(cobrarParam) ? cobrarParam[0] : cobrarParam;
  const pacienteACobrar =
    canCharge && cobrarId ? await getEduPatient(ctx, cobrarId) : null;

  // 🔴 Ola C · H-09 · EL TURNO ES EL DE ESTA SEDE. Con Norte y Sur
  // abiertos a la vez, el banner y el filtro «solo el turno abierto»
  // tienen que hablar del turno del mostrador en el que estás; leer «el
  // turno del instituto» enseñaría el de la otra sede.
  const donde = eduCampusForCharge(sede).campusId;
  const [page, turno] = await Promise.all([
    listEduCharges(cctx, filters, { timeZone: ctx.institution.timezone, campusId: donde }),
    getEduOpenCashSession(ctx, donde),
  ]);

  // La hora se formatea EN EL SERVIDOR y en la zona del INSTITUTO. Hacerlo
  // en el cliente pintaría la del navegador y rompería la hidratación.
  const zona = eduSafeTimeZone(ctx.institution.timezone);
  const turnoAbierto = turno
    ? {
        id: turno.id,
        openedAtLabel: new Intl.DateTimeFormat("es-MX", {
          timeZone: zona,
          day: "numeric",
          month: "long",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format(turno.openedAt),
      }
    : null;

  return (
    <div className="edu-page">
      {/* Diseño A · la cabecera («Caja», su frase y las acciones de la
          pantalla) la pinta EduCajaScreen: el botón lleno «Cobrar» abre un
          diálogo que vive allá, y va en la cabecera, no debajo de los
          filtros. Aquí se arma la frase, que depende de la sede. */}
      <EduCajaScreen
        lead={
          <>
            Eliges al paciente y el sistema pone su tarifa: si lo trajo un estudiante, paga la lista de
            estudiante, y lo dice con el nombre de quien lo trajo. Aquí no se teclean precios.
            {sede.active
              ? ` Estás viendo los cobros de ${sede.active.name}.`
              : sede.showPicker
                ? " Estás viendo los cobros de todas tus sedes; elige una arriba para cobrar."
                : ""}
          </>
        }
        page={page}
        filters={filters}
        maxRows={EDU_CAJA_MAX_ROWS}
        turnoAbierto={turnoAbierto}
        canCharge={canCharge}
        canRefund={canRefund}
        canCorte={canCorte}
        canInvoice={canInvoice}
        // 🔴 H-59 · POR QUÉ NO SE PUEDE COBRAR TODAVÍA, si es el caso. La
        // misma función que usa el endpoint al emitir: con la vista
        // consolidada puesta y varias sedes, "todas" no es un lugar. El
        // modal lo dice ANTES de dejar armar el ticket entero, en vez de
        // fallar al pulsar "Cobrar" con un aviso que vive fuera del
        // diálogo y tapado por él.
        sedeAviso={eduCampusForCharge(sede).reason}
        // 🔴 El hoy del INSTITUTO, calculado aquí. La vista previa del plan
        // a meses arma sus fechas con ESTE día y no con el del navegador:
        // si no, el calendario que ve el mostrador podría no ser el que
        // guarda el servidor.
        todayISO={eduTodayISO(zona)}
        cobrarPreseleccion={
          pacienteACobrar
            ? { id: pacienteACobrar.id, folio: pacienteACobrar.folio, name: pacienteACobrar.name }
            : null
        }
      />
    </div>
  );
}
