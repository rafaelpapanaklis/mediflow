export const dynamic = "force-dynamic";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canSeePatient, patientVisibilityAnd } from "@/lib/patient-visibility";
import { getClinicCreditTotal } from "@/lib/patient-credit";
import { requirePermissionOrRedirect } from "@/lib/auth/require-permission";
import { getCajaState, getCajaHistory, money } from "@/lib/caja";
import { historiaMigradaDeFacturas } from "@/lib/dinero/ingresos.server";
import { periodRangeUtc } from "@/lib/agenda/time-utils";
import { DEFAULT_INVOICE_TZ } from "@/lib/invoices/due-date";
import type { Prisma } from "@prisma/client";
import { canUseCaja } from "@/lib/caja-pin";
import { ModuleLocked } from "@/components/dashboard/module-locked";
import { CajaSinPermiso } from "@/components/dashboard/sin-permiso-rediseno/caja-sin-permiso";
import { hasPermission } from "@/lib/auth/permissions";
import { localeFromClinic, serverTForLocale } from "@/i18n/server";
import { isFacturapiLive } from "@/lib/facturapi-env";
import { menuDosNivelesEncendido } from "@/lib/menu-dos-niveles/interruptor";
import { anticiposPorRevisar } from "@/lib/anticipos/avisos-recepcion.server";
import { porRevisar as cobrosAutomaticosPorRevisar } from "@/lib/cobro-automatico/servicio.server";
import { CajaClient } from "./caja-client";
import { pagadoresDePagosObjeto } from "@/lib/invoices/pagadores-db";

// Caja = corte de caja diario. Reemplaza la página general /dashboard/billing.
// La facturación por-paciente NO cambia; aquí solo LEEMOS invoices/payments.
export default async function CajaPage() {
  const user = await getCurrentUser();
  const viewer = { userId: user.id, role: user.role, clinicId: user.clinicId };
  requirePermissionOrRedirect(user, "billing.view");
  // Gate de Caja por usuario (CONTRATO CAJA v2): sin permiso → módulo bloqueado.
  if (!canUseCaja(user)) {
    // Hallazgo 16 del rediseño (ws1-t8): «Caja no está en tu plan → Ver planes»
    // es falso aquí. La clínica SÍ tiene Caja (billing.view ya pasó arriba); lo
    // que le falta a ESTE usuario es el interruptor `canAccessCaja` de Equipo.
    // Con la bandera `menu-dos-niveles` encendida la pantalla dice eso y ofrece
    // volver a Hoy (o abrir Equipo, si puede editarlo). Con la bandera apagada
    // se queda el ModuleLocked de siempre, tal cual. La regla de quién entra
    // (canUseCaja) no cambia.
    const rediseno = await menuDosNivelesEncendido(user.clinicId);
    if (!rediseno) return <ModuleLocked name="Caja" />;
    const { t } = serverTForLocale(localeFromClinic(user.clinic));
    const puedeEditarEquipo = hasPermission(
      { role: user.role, permissionsOverride: user.permissionsOverride ?? [] },
      "team.edit",
    );
    return <CajaSinPermiso t={t} equipoHref={puedeEditarEquipo ? "/dashboard/team" : undefined} />;
  }

  // ws1-t2 — las dos ALERTAS DE DINERO de Caja (anticipos por revisar y cobros
  // automáticos rechazados) vienen con la página y salen arriba en el primer
  // pintado: ya no se piden a la red después ni empujan «Abrir caja». Son las
  // MISMAS funciones que usan GET /api/anticipos/por-revisar y
  // GET /api/cobro-automatico/por-revisar (mismo número que antes), con el
  // clinicId de la sesión (las dos cortan con [] si falta). Su propia tanda (2),
  // lanzada YA y esperada al final: corre junto a las dos de abajo, no después
  // (getCajaState hace varias vueltas seguidas; éstas caben en ese tiempo).
  // Si una falla se calla, como hacía el aviso cuando su ruta no respondía.
  const avisosDeDinero = Promise.all([
    anticiposPorRevisar(user.clinicId).catch((e) => { console.error("[caja] anticipos por revisar", e); return []; }),
    cobrosAutomaticosPorRevisar(user.clinicId).catch((e) => { console.error("[caja] cobros automáticos por revisar", e); return []; }),
  ]);

  const [caja, history, invoices, patients, clinic, creditTotal] = await Promise.all([
    // ws1-t5 (F16): «hoy» en la zona de la clínica.
    getCajaState(user.clinicId, { timezone: user.clinic?.timezone }),
    getCajaHistory(user.clinicId, 30),
    prisma.invoice.findMany({
      where:   { clinicId: user.clinicId },
      include: { patient: { select: { id: true, firstName: true, lastName: true, rfcPaciente: true, razonSocialPac: true, regimenFiscalPac: true, cpPaciente: true, visibleUserIds: true } }, payments: true },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    prisma.patient.findMany({
      // Visibilidad: el picker de facturación no lista pacientes restringidos.
      where:   { clinicId: user.clinicId, status: "ACTIVE", AND: [...patientVisibilityAnd(viewer)] },
      select:  { id: true, firstName: true, lastName: true, patientNumber: true },
      orderBy: { firstName: "asc" },
    }),
    prisma.clinic.findUnique({
      where:  { id: user.clinicId },
      select: { facturApiEnabled: true, rfcEmisor: true, timezone: true, cfdiTaxMode: true },
    }),
    getClinicCreditTotal(user.clinicId),
  ]);

  // Visibilidad: enmascara al paciente (nombre + identidad fiscal RFC/razón social)
  // en las facturas de restringidos SIN sacarlas del corte — los totales de caja
  // deben cuadrar. El detalle (/api/invoices/[id]) ya da 404 al excluido. Se
  // strippea visibleUserIds para no exponer la lista al cliente.
  const visibleInvoices = invoices.map((inv: any) => {
    const p = inv.patient;
    if (!p) return inv;
    return {
      ...inv,
      patient: canSeePatient(viewer, p.visibleUserIds)
        ? { id: p.id, firstName: p.firstName, lastName: p.lastName, rfcPaciente: p.rfcPaciente, razonSocialPac: p.razonSocialPac, regimenFiscalPac: p.regimenFiscalPac, cpPaciente: p.cpPaciente }
        : { id: null, firstName: "Paciente privado", lastName: "", rfcPaciente: null, razonSocialPac: null, regimenFiscalPac: null, cpPaciente: null },
    };
  });

  // KPIs sobre TODA la clínica con aggregate (FIN-04). Antes salían del arreglo
  // de arriba, que trae solo las 100 facturas más recientes: pasadas 100, los
  // números se congelaban sobre esas 100; y "Total cobrado" filtraba PAID, así
  // que los abonos de una PARTIAL no contaban. "Hoy" y "este mes" van en la
  // zona de la clínica: Vercel corre en UTC.
  const tz = user.clinic?.timezone || DEFAULT_INVOICE_TZ;
  const monthStart = periodRangeUtc("month", tz).from;
  const issued: Prisma.InvoiceWhereInput = { clinicId: user.clinicId, status: { notIn: ["DRAFT", "CANCELLED"] } };
  // REDISEÑO DE CAJA — el MISMO interruptor por clínica que enciende el menú
  // de dos niveles (`clinic_feature_flags`, bandera `menu-dos-niveles`), no
  // uno propio. Falla cerrado (sin tabla, sin fila o con error → false = la
  // Caja de hoy, tal cual). No añade un viaje a la base: el layout ya la
  // preguntó en esta misma carga y la respuesta vive 60 s en memoria por
  // clínica. Va en este Promise.all (5) y no en el de arriba (ya con 6): menos
  // de 7 consultas por tanda.
  const [paidAgg, totalInvoices, monthInvoices, rediseno, historiaMigrada] = await Promise.all([
    prisma.invoice.aggregate({ _sum: { paid: true },    where: issued }),
    prisma.invoice.count({ where: { clinicId: user.clinicId } }),
    // ws1-t2 (auditoría de uso C-21): las facturas EMITIDAS del mes (sin
    // borradores ni canceladas), la misma cifra que «Ventas» de Finanzas.
    // Contaba todas y salía «Este mes 37» contra «Ventas 34».
    prisma.invoice.count({ where: { ...issued, createdAt: { gte: monthStart } } }),
    menuDosNivelesEncendido(user.clinicId),
    // ws1-t2 (auditoría de dinero F8): de lo `paid`, lo que se pagó ANTES de
    // DaleControl (facturas migradas con `paid` y sin cobros aquí). Se enseña
    // aparte y se resta de «Total cobrado»: la historia no es dinero cobrado
    // con este sistema (en una clínica fueron $592,798 sumados de más).
    historiaMigradaDeFacturas(user.clinicId),
  ]);
  const [anticiposAlerta, cobrosAutomaticosAlerta] = await avisosDeDinero;
  // ws1-t10 «Paga otra persona»: quién pagó cada cobro de la lista (solo los que no pagó
  // el paciente). Solo se enseña; los totales no cambian. Sin el SQL: vacío.
  const pagadoresPorPago = await pagadoresDePagosObjeto(user.clinicId, [
    ...(caja.list ?? []).map((r: { paymentId: string }) => r.paymentId).filter((id: string) => !id.startsWith("credito:")),
    ...invoices.flatMap((inv) => (inv.payments ?? []).map((p) => p.id)),
  ]);
  const totalPaid    = money(Math.max(0, (paidAgg._sum.paid ?? 0) - historiaMigrada));
  // «Por cobrar» y «Vencido» NO se vuelven a calcular aquí (fila 87 de la
  // revisión de lógica de uso): son los de `computeReceivables`, que ya vienen
  // en `caja`. Antes esta pestaña contaba vencido por `dueDate` y la de al
  // lado por cuota, y las dos decían «Vencido» con cifras distintas.
  const totalPending = money(caja.receivableTotal ?? 0);
  const totalOverdue = money(caja.overdueToday);

  return (
    <CajaClient
      caja={caja}
      history={history}
      timezone={clinic?.timezone ?? "America/Mexico_City"}
      hasPin={!!user.cajaPinHash}
      // «¿Olvidaste tu PIN?»: al dueño le dice que lo restablezca él mismo en Equipo.
      // Sale de la sesión del servidor, no del cliente.
      esSuperAdmin={user.role === "SUPER_ADMIN"}
      rediseno={rediseno}
      avisosDeDinero={{ anticipos: anticiposAlerta, cobrosAutomaticos: cobrosAutomaticosAlerta }}
      pagadoresPorPago={pagadoresPorPago}
      puedeAjustarCierre={hasPermission({ role: user.role, permissionsOverride: user.permissionsOverride ?? [] }, "settings.edit")}
      billing={{
        invoices: visibleInvoices as any,
        patients,
        totalPaid,
        historiaMigrada,
        totalPending,
        totalOverdue,
        monthInvoices,
        totalInvoices,
        // La píldora «Vencida» y el filtro «Vencidas» leen ESTE mapa, el mismo
        // cálculo (`computeReceivables`) del KPI «Vencido»: por cuota en las
        // facturas a plazos y por su vencimiento en los cargos de control.
        overdueByInvoice: caja.overdueByInvoice ?? {},
        receivablesIncompleto: caja.receivablesIncompleto ?? false,
        creditTotal,
        clinic: {
          facturApiEnabled: clinic?.facturApiEnabled ?? false,
          rfcEmisor:        clinic?.rfcEmisor ?? null,
          // Impuestos por default del timbrado de esta clínica ("exempt" | "iva16").
          cfdiTaxMode:      clinic?.cfdiTaxMode ?? "exempt",
        },
        // Solo el boolean del ambiente CFDI (jamás la env) para que el modal de
        // timbrado no prometa validez fiscal en pruebas.
        cfdiLive: isFacturapiLive(),
        // ws1-t4: «Editar» abre el editor solo con billing.edit (el que exige el PATCH).
        puedeEditarFacturas: hasPermission({ role: user.role, permissionsOverride: user.permissionsOverride ?? [] }, "billing.edit"),
      }}
    />
  );
}
