"use client";

import { fechaPanel } from "@/lib/formato-fecha-panel";
import { fusionarFacturas } from "@/lib/invoices/orden-facturas";
import { citasQueCuentan } from "@/lib/home/citas-que-cuentan";
import { useCallback, useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useLocale, useT } from "@/i18n/i18n-provider";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Phone, Mail, Calendar, AlertTriangle, Check, Plus, Printer, Edit, Pill, Play, Trash2, X as XIcon, XCircle, ClipboardList, Stethoscope, Lock, CreditCard, FileImage } from "lucide-react";
import { formatDate, getInitials, avatarColor } from "@/lib/utils";
import { dineroExacto } from "@/lib/treatments/dinero-exacto";
import { ageFromDob, fmtMXN } from "@/lib/format";
import { OdontogramV2 } from "@/components/dashboard/odontogram-v2/App";
import { HeroCard } from "@/components/dashboard/patient-detail/hero-card";
import { DeletePatientModal } from "@/components/dashboard/patient-detail/delete-patient-modal";
import { ExpedientePdfDialog } from "@/components/dashboard/patient-detail/expediente-pdf-dialog";
import { TreatmentsModal, type SuggestedTreatment } from "@/components/dashboard/patient-detail/treatments-modal";
import { PatientNavBar } from "@/components/dashboard/patient-detail/patient-nav-bar";
import { buildPatientNavItems, PESTANAS_DEL_EXPEDIENTE, TAB_SIN_PERMISO_CLINICO } from "@/components/dashboard/patient-detail/patient-nav-items";
import { SideCards } from "@/components/dashboard/patient-detail/side-cards";
import type { ReminderOutcome } from "@/lib/reminders/promise";
import { TIPO_CITA_CONTROL_ORTO } from "@/lib/orthodontics/agenda-constants";
import { useNewAppointmentDialog } from "@/components/dashboard/new-appointment/new-appointment-provider";
import { ConsultBar } from "@/components/dashboard/patient-detail/consult-bar";
import {
  CONSULT_FORM_TAB,
  consultLandingTab,
} from "@/components/dashboard/patient-detail/consult-landing";
import { SoapEditorInline, type SoapDraft } from "@/components/dashboard/patient-detail/soap-editor-inline";
import { useTextosConsultaFirmada } from "@/components/dashboard/patient-detail/textos-consulta-firmada";
import { NoteDetailModal, type ClinicalNote } from "@/components/dashboard/patient-detail/note-detail-modal";
import { InvoiceDetailModal } from "@/components/dashboard/billing/invoice-detail-modal";
import { isVoidedInvoice } from "@/components/dashboard/billing/invoice-status";
import { montoSugeridoDeCobro } from "@/lib/invoices/plan-de-pagos";
import { todayLocalISO } from "@/lib/billing/paid-at";
import type { CondicionesPago } from "@/lib/quotes/condiciones-pago";
import { BillingTab } from "@/components/dashboard/patient-detail/billing-tab";
import { ConsentsTab } from "@/components/dashboard/patient-detail/consents-tab";
import { NotaEvolucionPanel } from "@/components/dashboard/nota-evolucion/nota-evolucion-panel";
import type { ConsentDTO } from "@/lib/consent/types";
import { HistoriaTimeline } from "@/components/dashboard/patient-detail/historia-timeline";
import { PatientAuditHistory } from "@/components/dashboard/patient-detail/patient-audit-history";
import patientDetailStyles from "@/components/dashboard/patient-detail/patient-detail.module.css";
import redisenoStyles from "@/components/dashboard/pacientes-rediseno/rediseno.module.css";
// REDISEÑO DE PACIENTES (WS1-T4) — se monta SOLO con el interruptor
// `menu-dos-niveles` encendido para la clínica. Con la bandera apagada no se
// evalúa ninguna de estas ramas y la ficha se pinta exactamente como hoy.
import { CLASES_REDISENO } from "@/components/dashboard/pacientes-rediseno/raiz";
import { FichaMenu } from "@/components/dashboard/pacientes-rediseno/ficha-menu";
import { Resumen as ResumenRediseno } from "@/components/dashboard/pacientes-rediseno/resumen";
import { Historia as HistoriaRediseno } from "@/components/dashboard/pacientes-rediseno/historia";
import { MovimientosCompleto, MovimientosRecientes } from "@/components/dashboard/pacientes-rediseno/movimientos";
import { Cuestionario as CuestionarioRediseno } from "@/components/dashboard/pacientes-rediseno/cuestionario";
import { NuevaConsulta as NuevaConsultaRediseno } from "@/components/dashboard/pacientes-rediseno/nueva-consulta";
import {
  TIPO_ORTODONCIA,
  formularioDeConsulta,
  permiteRestablecerTipo,
  tiposDeConsulta,
} from "@/components/dashboard/pacientes-rediseno/tipos-de-consulta";
// Segunda ola del rediseño (ws1-t4): los cuatro apartados que faltaban.
import { OdontogramaExpediente as OdontogramaRediseno } from "@/components/dashboard/expediente-rediseno/odontograma";
import { PlanTratamiento as PlanTratamientoRediseno } from "@/components/dashboard/expediente-rediseno/plan-tratamiento";
import { VentanaNuevoPlan } from "@/components/dashboard/plan-tratamiento-rediseno/ventana-nuevo-plan";
import { sesionesHechas } from "@/components/dashboard/plan-tratamiento-rediseno/plan-clinico";
import { VentanaVerPlan, VentanaEditarPlan } from "@/components/dashboard/plan-tratamiento-rediseno/ventanas-plan";
import { DescargarPlanPdf } from "@/components/dashboard/plan-a-pdf/descargar-pdf";
import { ConvertirEnPresupuesto } from "@/components/dashboard/plan-a-presupuesto/convertir-en-presupuesto";
import { Citas as CitasRediseno } from "@/components/dashboard/expediente-rediseno/citas";
import { VentanaCita, citaAbrible, type AgendaDelExpediente } from "@/components/dashboard/citas-expediente/ventana-cita";
import { AgendaEditAppointmentModal } from "@/components/dashboard/agenda/agenda-edit-appointment-modal";
import { citaParaReagendar, doctorParaNuevoPlan, dtoParaMoverCita, prellenadoDeNuevaCita } from "@/lib/patients/reagendar-proxima";
import { Facturacion as FacturacionRediseno } from "@/components/dashboard/expediente-rediseno/facturacion";
import { AvisoPresupuestosMovidos, EnlaceAPresupuestos } from "@/components/dashboard/presupuestos-en-facturacion/aviso";
// ws1-t10 «Paga otra persona»: quién paga por el paciente, arriba del estado de cuenta (solo en Facturación).
import { SeccionPagaOtraPersona } from "@/components/dashboard/billing/paga-otra-persona";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { CODIGO_PLAN_CON_NOTA } from "@/lib/treatments/borrar-plan";
import { useCuentasDelPaciente } from "@/components/dashboard/expediente-rediseno/cuenta-del-plan";
import { useLoQueAunNoSeDebe } from "@/components/dashboard/patient-detail/use-lo-que-aun-no-se-debe";
import { cuentaEnElDebeDeLaFicha, debeDeLaFicha } from "@/lib/dinero/debe-de-la-ficha";
import type { CitaElegidaParaLaNota } from "@/lib/treatments/cita-del-hecho";
import { cancelarCitaEnServidor, useCancelarCita } from "@/components/dashboard/agenda/cancelar-cita";
import { planSinCosto } from "@/lib/treatments/plan-sin-costo";
import { DentalForm, type MotivoEnLaBarra } from "@/components/clinical/dental-form";
import { HealthQuestionnaireTab } from "@/components/dashboard/patient-detail/health-questionnaire-tab";
import { NutritionForm }       from "@/components/clinical/nutrition-form";
import { PsychologyForm }      from "@/components/clinical/psychology-form";
import { GeneralMedicineForm } from "@/components/clinical/medicine-form";
import { ReferralsTab } from "@/components/dashboard/patients/referrals-tab";
import { Models3DTab } from "@/components/patient-3d/Models3DTab";
import { QuotesTab } from "@/components/quotes/quotes-tab";
import { PrescriptionsTab } from "@/components/dashboard/patient-detail/prescriptions-tab";
import { PatientUploadsSection } from "@/components/patients/patient-uploads-section";
import { PatientPhotosTab, RecentPhotosStrip } from "@/components/dashboard/patient-detail/patient-photos-tab";
import { InvoiceEditorModal } from "@/components/billing/invoice-editor-modal";
// ws1-t4 (8d): concepto, pago recibido, saldo y comprobante en un paso.
import { CobrarHoy } from "@/components/dashboard/cobrar-hoy/cobrar-hoy";
import { pendientesPrevios } from "@/lib/invoices/cobrar-hoy";
import { borradorDesdeFactura, type BorradorDeFactura } from "@/components/dashboard/factura-ficha-rediseno/datos";
import toast from "react-hot-toast";
import { CLAVE_ETIQUETA_CATEGORIA, CATEGORIAS_SUBIDA_FICHA, categoriaSugeridaParaSubida, filtrarArchivosPorGrupo, puedeCambiarTipo, SIN_FILTRO, type FiltroArchivos } from "@/lib/uploads/categorias-archivo";
import { ChipsFiltroArchivos } from "@/components/xrays/chips-filtro-archivos";
import { CambiarTipoDialog, type ArchivoCambiable } from "@/components/xrays/cambiar-tipo-dialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DateField } from "@/components/ui/date-field";
import { AvatarNew } from "@/components/ui/design-system/avatar-new";
import { BadgeNew }  from "@/components/ui/design-system/badge-new";
import { PatientVisibilityPicker } from "@/components/dashboard/patient-visibility-picker";
import { ButtonNew } from "@/components/ui/design-system/button-new";
import dynamicImport from "next/dynamic";
import type { PediatricsTabData } from "@/components/patient-detail/pediatrics/PediatricsTab";
import { buildPediatricSoapPrefill } from "@/lib/pediatrics/soap-prefill";
import { edadLegible } from "@/lib/pediatrics/age";
import {
  derivePediatricsTabState,
  PEDIATRICS_DISABLED_REASON,
} from "@/lib/pediatrics/tab-state";
import type { PerioTabData } from "@/lib/periodontics/load-data";
import type { SoapPrefill, EndoToothSummary } from "@/lib/types/endodontics";
import type { ImplantFull } from "@/lib/types/implants";
import type { OrthoTabData } from "@/lib/orthodontics/load-data";
import { resumenOrtoParaFicha } from "@/lib/orthodontics/resumen-para-ficha";
import {
  aplicarCorrecciones,
  purgarCorrecciones,
  registrarCorreccion,
  type CorreccionesDeEstado,
} from "@/lib/patients/correcciones-estado-cita";
import {
  agregarRecienCreado,
  planesConRecienCreados,
  purgarRecienCreados,
  quitarRecienCreado,
} from "@/lib/patients/planes-recien-creados";
import type { OrthoRedesignViewModel } from "@/components/specialties/orthodontics/redesign/types";
import type { OrthoRedesignBundle } from "@/lib/orthodontics/redesign/loader";
import type { PatientActivityCounts } from "@/lib/clinical-shared/get-patient-activity-counts";
import { buildEmptySuggestion } from "@/lib/patient-detail/empty-suggestion";
import { OrthodonticsPatientTab } from "@/components/specialties/orthodontics/redesign/OrthodonticsPatientTab";
import { SelectorDeCasos } from "@/components/specialties/orthodontics/modulo/selector-de-casos";
import type { CasoDelPaciente } from "@/lib/orthodontics/casos-del-paciente";
import { SoloLectura } from "@/components/specialties/orthodontics/redesign/SoloLectura";
import { OrtodonciaAdministrativa } from "@/components/specialties/orthodontics/redesign/OrtodonciaAdministrativa";
import { mensajeDeError } from "@/lib/errores/mensaje-de-error";
import { citaParaIniciarDesdeLaFicha, iniciarConsultaArrancaLaCita, proximaCitaDeLaFicha } from "@/lib/patients/proxima-cita";
import { preguntaAntesDelEstado, usePedirDoctor } from "@/components/dashboard/agenda/elegir-doctor-cita";
import { adelantoDeLaRespuesta, textoDelAdelanto } from "@/lib/agenda/adelanto-texto";
import { useTextosConsultaFicha } from "@/lib/patients/textos-consulta-ficha";
import { hojaFirmadaDeHoy } from "@/lib/orthodontics/hoja-de-control-reglas";
import { abrirHojaAlLlegar, PARAM_ABRIR_HOJA, seAtiendeConLaHoja, TAB_ORTODONCIA } from "@/lib/orthodontics/consulta-de-cita-orto";
import { ligarControlFirmadoDeHoy } from "@/app/actions/orthodontics/ligarControlFirmadoDeHoy";
import { isFailure } from "@/app/actions/orthodontics/result";
import { useTextosFirmaControl } from "@/components/specialties/orthodontics/redesign/textos-firma-control";
import { nombreDeProfesional } from "@/lib/nombre-profesional";
// ws1-t10: al terminar la consulta, ofrecer las indicaciones de cuidado.
import { OfertaIndicacionesFicha } from "@/components/indicaciones/oferta-indicaciones-ficha";
import { etiquetasDeProfesionales } from "@/lib/agenda/etiqueta-profesional";
import { nombreDoctorDeCita } from "@/lib/agenda/sin-doctor";
// ws1-t4 ronda 2: radiografías >4 MB por subida directa, tipo por nombre si falta el MIME,
// copia de vista de los TIFF y URLs firmadas que se renuevan.
import { fetchSubidaRadiografia } from "@/lib/uploads/xray-upload-client";
import { necesitaVistaPrevia, tipoVisual } from "@/lib/uploads/tipo-archivo-visual";
import { puedeRefrescarPorError, urlsPorCaducar, URL_REFRESCO_MS } from "@/app/dashboard/xrays/urls-firmadas";

// Fallback de carga de los módulos lazy (pestañas de especialidad). Componente
// cliente para poder traducir el texto con useT — el `loading` de dynamicImport
// se renderiza dentro del árbol que ya tiene el I18nProvider.
function ModuleLoading({ labelKey }: { labelKey: string }) {
  const t = useT();
  return <div className="text-xs text-muted-foreground p-4">{t(labelKey)}</div>;
}

// Pediatrics — lazy load del módulo. Solo carga el bundle cuando el doctor
// abre la pestaña, evitando inflar el bundle del paciente cuando no aplica.
const PediatricsTab = dynamicImport(
  () => import("@/components/patient-detail/pediatrics/PediatricsTab").then((m) => ({ default: m.PediatricsTab })),
  { ssr: false, loading: () => <ModuleLoading labelKey="moduleLoading.pediatrics" /> },
);

// Periodontics — lazy load del módulo. El bundle del periodontograma 6×32
// solo carga cuando el doctor abre la pestaña.
const PeriodonticsPatientTab = dynamicImport(
  () =>
    import("@/components/specialties/periodontics/PeriodonticsPatientTab").then((m) => ({
      default: m.PeriodonticsPatientTab,
    })),
  {
    ssr: false,
    loading: () => (
      <ModuleLoading labelKey="moduleLoading.periodontics" />
    ),
  },
);

// Endodontics — lazy load. El bundle del odontograma de 32 dientes + drawers
// solo carga cuando el doctor abre la pestaña.
const EndodonticsTab = dynamicImport(
  () =>
    import("@/components/specialties/endodontics/EndodonticsTab").then((m) => ({
      default: m.EndodonticsTab,
    })),
  {
    ssr: false,
    loading: () => (
      <ModuleLoading labelKey="moduleLoading.endodontics" />
    ),
  },
);

// Implants — lazy load. El bundle de los wizards de cirugía/prótesis +
// drawers solo carga cuando el doctor abre la pestaña.
const ImplantsTab = dynamicImport(
  () =>
    import("@/components/specialties/implants/ImplantsTab").then((m) => ({
      default: m.ImplantsTab,
    })),
  {
    ssr: false,
    loading: () => (
      <ModuleLoading labelKey="moduleLoading.implants" />
    ),
  },
);

// DaleControl es DENTAL — el form de "Nueva consulta" siempre usa DentalForm.
// El parámetro `specialty` viene del Clinic.specialty (legacy) y se ignora.
// Si en el futuro DaleControl expande a otras specialties, restaurar la
// lógica de detección y los renders condicionales abajo.
/** Un solo aviso «Iniciando consulta…» aunque se pulse desde la cabecera y desde Ortodoncia. */
const TOAST_INICIANDO_CONSULTA = "iniciando-consulta";
/** v9: tope de «Completar consulta» (guardado + cierre) antes de soltar los botones y avisar. */
const TOPE_COMPLETAR_CONSULTA_MS = 90_000;

function detectSpecialty(_raw: string) {
  return "dental";
}

/* Chips de estado — patrón Variante A: fondo *-soft + texto *-strong (tokens
   semánticos de globals.css, flippean solos en dark). Sin borde: pill limpio
   como el prototipo. Neutros (COMPLETED/NO_SHOW) usan bg-elev-2 + text-2 (AA). */
const APPT_STATUS: Record<string, { labelKey: string; cls: string }> = {
  PENDING:   { labelKey: "patients.apptStatus.pending",   cls: "bg-[var(--warning-soft)] text-[var(--warning-strong)]" },
  CONFIRMED: { labelKey: "patients.apptStatus.confirmed", cls: "bg-[var(--success-soft)] text-[var(--success-strong)]" },
  COMPLETED: { labelKey: "patients.apptStatus.completed", cls: "bg-[var(--bg-elev-2)] text-[var(--text-2)]" },
  CANCELLED: { labelKey: "patients.apptStatus.cancelled", cls: "bg-[var(--danger-soft)] text-[var(--danger-strong)]" },
  NO_SHOW:   { labelKey: "patients.apptStatus.noShow",    cls: "bg-[var(--bg-elev-2)] text-[var(--text-2)]" },
};

/* N9 (MAPA-pacientes §9): AppointmentStatus tiene 9 valores vivos (PENDING es
   legacy, ver schema.prisma); esta tabla solo conocía 5, así que SCHEDULED,
   CHECKED_IN, IN_CHAIR, IN_PROGRESS y CHECKED_OUT caían en el `?? PENDING` de
   abajo y se pintaban "Pendiente" en ámbar — una cita Agendada no es lo mismo
   que una sin confirmar. Mismas claves de i18n y mismos tonos que
   `pacientesRediseno.cita.*` en resumen.tsx (WS1-T4): Resumen y Citas tienen
   que decir lo mismo con el mismo color. Solo se usa con la bandera
   encendida: apagada, la tabla de siempre (APPT_STATUS, con Tailwind).
   Y la agenda nueva también: mismo nombre por estado y mismo color donde la
   agenda lo tiene (ámbar = en la sala, rojo = no vino). PENDING se llama
   «Agendada» porque el servidor lo trata como SCHEDULED. Lo vigila un candado
   en src/lib/agenda-nueva/__tests__/estados.test.ts. */
const APPT_STATUS_FULL: Record<string, { labelKey: string; tono: string }> = {
  PENDING:     { labelKey: "pacientesRediseno.cita.agendada",   tono: "etiquetaVioleta" },
  SCHEDULED:   { labelKey: "pacientesRediseno.cita.agendada",   tono: "etiquetaVioleta" },
  CONFIRMED:   { labelKey: "pacientesRediseno.cita.confirmada", tono: "etiquetaExito" },
  CHECKED_IN:  { labelKey: "pacientesRediseno.cita.registrado", tono: "etiquetaAlerta" },
  IN_CHAIR:    { labelKey: "pacientesRediseno.cita.enSillon",   tono: "etiquetaVioleta" },
  IN_PROGRESS: { labelKey: "pacientesRediseno.cita.enConsulta", tono: "etiquetaVioleta" },
  COMPLETED:   { labelKey: "pacientesRediseno.cita.completada", tono: "etiquetaNeutra" },
  CHECKED_OUT: { labelKey: "pacientesRediseno.cita.salio",      tono: "etiquetaNeutra" },
  CANCELLED:   { labelKey: "pacientesRediseno.cita.cancelada",  tono: "etiquetaNeutra" },
  NO_SHOW:     { labelKey: "pacientesRediseno.cita.noAsistio",  tono: "etiquetaPeligro" },
};

/* El mapa de estados de factura (badge + label) y el helper isVoidedInvoice
   viven en la fuente única src/components/dashboard/billing/invoice-status.ts,
   compartida con Caja y el modal de detalle: la divergencia entre las copias
   locales fue el origen del bug MF-0151 (CANCELLED pintada "Pendiente"). */

/* `bg` incluye border-color porque los consumidores aplican la clase `border`.
   alta/media llevan borde semántico (tokens *-border-strong existentes);
   baja/informativo usan borde neutro suave. */
const SEV_STYLES: Record<string, { bg: string; text: string; labelKey: string }> = {
  alta:        { bg: "bg-[var(--danger-soft)] border-[var(--danger-border-strong)]",   text: "text-[var(--danger-strong)]",  labelKey: "patients.severity.alta"        },
  media:       { bg: "bg-[var(--warning-soft)] border-[var(--warning-border-strong)]", text: "text-[var(--warning-strong)]", labelKey: "patients.severity.media"       },
  baja:        { bg: "bg-[var(--info-soft)] border-[var(--border-soft)]",              text: "text-[var(--info-strong)]",    labelKey: "patients.severity.baja"        },
  informativo: { bg: "bg-[var(--success-soft)] border-[var(--border-soft)]",           text: "text-[var(--success-strong)]", labelKey: "patients.severity.informativo" },
};

const FILE_CAT_LABELS = CLAVE_ETIQUETA_CATEGORIA;

interface Props {
  patient:      any;
  records:      any[];
  appointments: any[];
  invoices:     any[];
  doctors:      { id: string; firstName: string; lastName: string }[];
  /** El doctor logueado. cedulaProfesional es necesaria para el carnet
   *  de implantes (NOM-024 — firma legal del responsable de la cirugía). */
  currentUser:  { id: string; firstName: string; lastName: string; cedulaProfesional?: string | null; role?: string; clinicId?: string };
  specialty:    string;
  /**
   * `Clinic.category`. Solo decide DÓNDE cae una consulta recién iniciada
   * (ver consult-landing.ts): en las categorías no clínicas la sesión sigue
   * abriéndose sobre el editor SOAP. No gatea ninguna pestaña.
   */
  clinicCategory?: string | null;
  treatments:   any[];
  portalUrl?:   string | null;
  /** Estado del portal con CUENTA REAL del paciente (independiente del link
   *  legacy de solo lectura `portalUrl`): "none" sin cuenta, "invited"
   *  invitación pendiente (sin contraseña), "active" ya con acceso. */
  portalAccountStatus?: "none" | "invited" | "active";
  pediatricsData?: PediatricsTabData | null;
  /**
   * True si la clínica tiene el módulo Odontopediatría activo (o trial
   * vigente). Se usa para mostrar el tab en estado disabled cuando
   * `pediatricsData` viene null porque el paciente actual no califica
   * (adulto / sin DOB) en lugar de ocultar el tab por completo.
   */
  pediatricsModuleActive?: boolean;
  perioData?: PerioTabData | null;
  /**
   * Resúmenes de los 32 dientes para el tab de Endodoncia. `null` cuando
   * la clínica no tiene el módulo activo o no es DENTAL — el tab no se
   * renderiza. Array vacío cuando el módulo está activo pero el paciente
   * no tiene tratamientos: el tab se muestra con su propio empty state.
   */
  endoSummaries?: EndoToothSummary[] | null;
  endoSoapPrefill?: SoapPrefill | null;
  /**
   * Lista de implantes del paciente con todas sus relaciones para el tab
   * Implantes. `null` cuando la clínica no tiene el módulo activo o no
   * es DENTAL — el tab no se renderiza. Array vacío cuando módulo activo
   * pero el paciente aún no tiene implantes colocados.
   */
  implants?: ImplantFull[] | null;
  /**
   * Datos del paciente para el tab Ortodoncia. `null` cuando la clínica
   * no tiene el módulo activo o no es DENTAL — el tab no se renderiza.
   * Cuando el paciente no tiene diagnóstico/plan, el componente muestra
   * el wizard de inicio.
   */
  orthoData?: OrthoTabData | null;
  /**
   * El módulo de Ortodoncia no está activo pero el paciente tiene o tuvo un
   * caso: la pestaña se LEE (NOM-004) y no ofrece crear ni cobrar. `orthoData`
   * llega igual. Sin esto, la sede sin módulo no vería su expediente.
   */
  orthoSoloLectura?: boolean;
  /**
   * X2 / MAPA 19: la persona tiene la llave del módulo pero no el expediente
   * (recepción, solo lectura). La pestaña sale, sin lo clínico —que ni se
   * cargó—: aviso «Lo clínico del caso lo ven doctores» y accesos a citas y
   * cobro. `orthoData` llega `null` en este caso.
   */
  orthoSoloAdministrativo?: boolean;
  /** El caso más reciente, para las «Notas internas» que recepción también ve (ws1-t6). */
  orthoCasoAdministrativoId?: string | null;
  /** Todos los casos vivos, para las notas internas de recepción (ws1-t8 · N-P5). */
  orthoCasosAdministrativos?: Array<{ id: string; abierto: string }>;
  /** Zona horaria de la clínica, para la fecha de cada caso en las notas internas de recepción. */
  orthoZonaHoraria?: string | null;
  /**
   * ViewModel del rediseño Fase 1 ortodoncia patient-detail. Cuando viene
   * presente, se renderiza el shell nuevo (Hero+Diagnóstico+Plan+G1) en el
   * tab "ortodoncia". Si es null, fallback al cliente legacy.
   */
  orthoRedesignVM?: OrthoRedesignViewModel | null;
  /**
   * Datos extra del rediseño Fase 1.5 (secciones E-I) — installments,
   * quoteScenarios, retentionRegimen, retainerCheckups, npsSchedules,
   * referralCode, consents, labOrders, referralLetters, whatsappLog +
   * treatmentStatus derivado. Cuando viene null se usa todo en empty state.
   */
  orthoRedesignBundle?: OrthoRedesignBundle | null;
  /** ws1-t8: los casos vivos del paciente; con más de uno se enseña «Casos de este paciente». */
  orthoCasos?: CasoDelPaciente[];
  /**
   * H24 (QA ws1-t9): doctor tratante y representante legal del caso de
   * ortodoncia (si hay uno abierto) — precargan «Nuevo consentimiento» en
   * vez del usuario conectado y un representante en blanco.
   */
  orthoTreatingDoctorId?: string | null;
  orthoResponsibleGuardian?: { nombre: string; relacion: string } | null;
  /**
   * Conteos por módulo del paciente actual. Se usan en el quick-nav para
   * atenuar ítems de especialidades sin actividad. El módulo permanece
   * visible (el clinic lo tiene activo) y clickable; la atenuación
   * comunica "todavía sin registros".
   */
  activityCounts?: PatientActivityCounts;
  /** Estado del cuestionario de salud para el aviso (anamnesis WS1-T2). */
  questionnaireStatus?: "none" | "stale" | "ok";
  questionnaireFilledAt?: string | null;
  /** Banderas de riesgo del cuestionario vigente — chips rojos de la
   *  cabecera única (ficha v3, ex-PatientContextPanel). */
  questionnaireRiskFlags?: string[];
  /** Saldo a favor (crédito) del paciente = SUM(patient_credits.amount). 0 si no tiene. */
  creditBalance?: number;
  /** Count server-side de fotos clínicas (módulo `general`) para el badge
   *  del menú; el tab lo mantiene vivo vía onCountChange. */
  fotosCount?: number;
  /** Sede de origen si el paciente viene prestado de otra sede vinculada (Fase 2); null = propio. Se pasa a HeroCard. */
  originClinicName?: string | null;
  /**
   * ¿La sesión tiene el permiso "patients.delete"? Lo resuelve page.tsx en el
   * server con hasPermission(user, ...) — el cliente NO lo deduce del rol,
   * porque el permiso es configurable por persona desde el modal de equipo.
   * Controla que aparezca "Eliminar paciente" en el menú del hero card.
   */
  canDeletePatient?: boolean;
  /**
   * ¿La sesión tiene "medicalRecord.export"? Mismo mecanismo que
   * canDeletePatient: lo resuelve page.tsx en el server con hasPermission — el
   * cliente NO lo deduce del rol. Sin él no se renderiza ni el ítem del menú ni
   * el diálogo; la ruta vuelve a validarlo con 403.
   */
  canExportRecord?: boolean;
  /**
   * ¿La sesión tiene "patients.edit"? Mismo mecanismo que canDeletePatient:
   * lo resuelve page.tsx en el server. Controla "Editar paciente" del hero;
   * PUT/PATCH de la API lo revalidan con 403.
   */
  canEditPatient?: boolean;
  /**
   * ¿La sesión tiene el permiso "billing.view" (el mismo que gatea Caja)? Lo
   * resuelve page.tsx en el server con hasPermission — el cliente NO lo deduce
   * del rol, porque el permiso se enciende/apaga por persona desde el modal de
   * equipo. En false: sin pestaña Facturación (ni en QuickNav ni en la tab bar
   * móvil), sin card "Estado de cuenta" y sin datos de facturas — el server ni
   * siquiera manda `invoices`, y los endpoints revalidan con 403.
   */
  canViewBilling?: boolean;
  /**
   * H14: qué acciones de COBRO puede ver la sesión (page.tsx las resuelve con
   * hasPermission). Sin la prop se ofrecen todas (otros montajes de la ficha).
   * Las rutas las revalidan con 403.
   */
  permisosCobro?: { cobrar: boolean; timbrar: boolean; enviar: boolean; editar?: boolean };
  /**
   * Consentimientos informados del paciente (snapshot del server). El tab los
   * pinta al instante y luego se refresca solo contra GET /api/consent.
   * Vacío sin el permiso "consents.view": las cartas ni salen del server.
   */
  consents?: ConsentDTO[];
  canViewConsents?: boolean;
  canCreateConsents?: boolean;
  canRevokeConsents?: boolean;
  /** "whatsapp.send" — decide si el tab ofrece el envío por WhatsApp. */
  canSendWhatsApp?: boolean;
  /**
   * Radiografías y archivos (EQ-07) — resueltos en el server, del modal:
   *   canViewXrays    "xrays.view"        → la pestaña Radiografías existe
   *   canUploadXrays  "xrays.upload"      → botón "Subir archivo"
   *   canAnalyzeXrays "xrays.analyze"     → botón "Analizar con IA"
   *   canEditRecords  "medicalRecord.edit"→ borrar un archivo
   * Cada endpoint los revalida con 403.
   */
  canViewXrays?: boolean;
  canUploadXrays?: boolean;
  canAnalyzeXrays?: boolean;
  canEditRecords?: boolean;
  /** "prescription.view" (ISO-03) — la pestaña Recetas existe. */
  canViewPrescriptions?: boolean;
  /**
   * "medicalRecord.view" — el mismo permiso que exige el servidor para el
   * odontograma, la historia, las notas y las consultas. Sin él esas pestañas
   * ni salen del menú y, si se llega a una por enlace o por un botón, la
   * pantalla dice que falta el permiso en vez de pintar una vista vacía y con
   * herramientas activas contra un 403.
   */
  canViewRecords?: boolean;
  /** "treatments.edit" (EQ-07) — crear, editar y borrar planes de tratamiento. */
  canEditTreatments?: boolean;
  /** "billing.create" — «Convertir en presupuesto» desde el plan (ws1-t3): crea un presupuesto borrador. */
  canCreateQuotes?: boolean;
  /** "treatments.view" — «Descargar PDF» del plan de tratamiento (ws1-t12). Lo resuelve page.tsx con hasPermission. */
  canViewTreatments?: boolean;
  /**
   * "inbox.send" — el MISMO permiso con el que el Inbox deja responder. Decide
   * si la tarjeta de WhatsApp ofrece INICIAR la conversación cuando todavía no
   * hay ninguna. Se resuelve en el server; el POST lo revalida con 403.
   */
  canStartConversation?: boolean;
  /** ¿La clínica tiene el SAT (Facturapi) configurado? Decide si la columna
   *  CFDI ofrece "Timbrar" o el estado neutro "SAT no configurado". */
  facturApiEnabled?: boolean;
  /** Clinic.cfdiTaxMode ("exempt" | "iva16"): impuestos con los que nace una
   *  factura nueva, para que el desglose interno y el CFDI no se contradigan. */
  clinicTaxMode?: string | null;
  /** Veredicto de recordatorios de ESTE paciente (ver SideCards). Solo el
   *  resultado derivado —nunca la fila Clinic ni la plantilla del mensaje. */
  reminderOutcome?: ReminderOutcome | null;
  /**
   * ¿La clínica tiene encendido el diseño nuevo? Es el MISMO interruptor del
   * menú de dos niveles (`clinic_feature_flags` → `menu-dos-niveles`), resuelto
   * en el server. En false, TODO lo de abajo se queda como está: la barra que
   * mide el ancho, el Resumen de dos columnas, el cuestionario de hoy y el
   * formulario de consulta que vuelve a pedir los antecedentes.
   *
   * Y también, desde la integración, los apartados clínicos y de documentos
   * (Historial de consultas, Recetas, Consentimientos, Referencias, Modelos 3D)
   * y el encaje del odontograma: llegaron en otra rama con un segundo prop
   * (`pacientesRediseno`) que salía de este mismo interruptor. Dos nombres para
   * una sola cosa es la manera de que un día se enciendan a medias, así que se
   * unificaron en este. Los componentes de esos apartados conservan el suyo:
   * este valor es el que les llega.
   */
  rediseno?: boolean;
  /**
   * Solo llega con la bandera encendida: lo que «Editar cita» (la ventana de la
   * agenda) necesita para abrirse desde la pestaña Citas. Sin ella, la tabla
   * de Citas solo lista, como siempre.
   */
  agendaCitas?: AgendaDelExpediente;
  /** Zona de la clínica: «hoy» para elegir la próxima cita es el día de la clínica, no el del navegador. */
  zonaClinica?: string;
  /** «agenda.edit» de la sesión: sin él «Iniciar consulta» no se ofrece (PATCH /status lo exige). */
  puedeEditarAgenda?: boolean;
}

export function PatientDetailClient({
  patient, records: initialRecords, appointments: citasDelServidor, invoices: initialInvoices,
  doctors, currentUser, specialty, clinicCategory, treatments: planesDelServidor, portalUrl, clinicTaxMode,
  portalAccountStatus = "none",
  pediatricsData,
  pediatricsModuleActive = false,
  perioData,
  endoSummaries,
  endoSoapPrefill,
  implants,
  orthoData,
  orthoSoloLectura = false,
  orthoSoloAdministrativo = false,
  orthoCasoAdministrativoId = null,
  orthoCasosAdministrativos = [],
  orthoZonaHoraria = null,
  orthoRedesignVM,
  orthoRedesignBundle,
  orthoCasos = [],
  orthoTreatingDoctorId = null,
  orthoResponsibleGuardian = null,
  activityCounts,
  questionnaireStatus,
  questionnaireRiskFlags = [],
  creditBalance = 0,
  fotosCount: initialFotosCount = 0,
  originClinicName = null,
  canDeletePatient = false,
  canExportRecord = false,
  canEditPatient = false,
  canViewBilling = false,
  permisosCobro,
  consents = [],
  canViewConsents = false,
  canCreateConsents = false,
  canRevokeConsents = false,
  canSendWhatsApp = false,
  canStartConversation = false,
  canViewXrays = false,
  canUploadXrays = false,
  canAnalyzeXrays = false,
  canEditRecords = false,
  canViewPrescriptions = false,
  canViewRecords = false,
  canEditTreatments = false,
  canCreateQuotes = false,
  canViewTreatments = false,
  facturApiEnabled = false,
  reminderOutcome = null,
  rediseno = false,
  agendaCitas,
  zonaClinica = "America/Mexico_City",
  puedeEditarAgenda = false,
}: Props) {
  const t = useT();
  const locale = useLocale();
  const textosConsulta = useTextosConsultaFicha();
  const textosFirma = useTextosFirmaControl();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { open: openNewAppointment } = useNewAppointmentDialog();
  // La cita abierta en «Editar cita» desde la pestaña Citas (solo rediseño).
  const [citaAbiertaId, setCitaAbiertaId] = useState<string | null>(null);
  // ws1-t1 (F7): la cita que «Reagendar próxima» abre para mover en la ficha de siempre (sin rediseño).
  const [citaMoverId, setCitaMoverId] = useState<string | null>(null);
  // Citas: lo que el servidor ya confirmó (cancelar, cambiar de estado) se pinta
  // AL MOMENTO encima de las filas del servidor; `router.refresh()` re-arma la
  // ficha entera y tarda segundos. Todo lo que se deriva de `appointments`
  // (etiqueta de la fila, botón «Cancelar», contadores, próxima cita, consulta
  // activa) lee la lista ya corregida. Ver lib/patients/correcciones-estado-cita.
  const [correccionesCita, setCorreccionesCita] = useState<CorreccionesDeEstado>({});
  const appointments = useMemo(
    () => aplicarCorrecciones(citasDelServidor, correccionesCita),
    [citasDelServidor, correccionesCita],
  );
  // Cuando el servidor ya trae el estado nuevo (o cambió otra vez), la corrección sobra.
  useEffect(() => {
    setCorreccionesCita((prev) => purgarCorrecciones(citasDelServidor, prev));
  }, [citasDelServidor]);
  const marcarEstadoDeCita = useCallback(
    (id: string, estado: string) => {
      setCorreccionesCita((prev) => registrarCorreccion(citasDelServidor, prev, id, estado));
    },
    [citasDelServidor],
  );
  // Planes de tratamiento: el que se acaba de crear se pinta AL MOMENTO (revisión ws1-t1,
  // fallo 4: la pestaña seguía en «Sin planes» hasta recargar). Cuando el servidor ya lo
  // trae, la copia local sobra. Ver lib/patients/planes-recien-creados.
  const [planesRecienCreados, setPlanesRecienCreados] = useState<any[]>([]);
  const confirmar = useConfirm();
  // C-86 (ws1-t1): «Cancelar cita» con el MISMO diálogo que la Agenda (dinero pagado, aviso al paciente y motivo).
  const cancelarCita = useCancelarCita();
  const treatments = useMemo(
    () => planesConRecienCreados(planesDelServidor, planesRecienCreados),
    [planesDelServidor, planesRecienCreados],
  );
  useEffect(() => {
    setPlanesRecienCreados((prev) => purgarRecienCreados(planesDelServidor, prev));
  }, [planesDelServidor]);
  // ws1-t12 · fase 2: la cuenta de cada plan (total, abonado, saldo), solo para quien ve dinero. Se
  // relee al cambiar los planes, al cobrar y al marcar hechos (`refrescoCuentas`); la llamada va debajo
  // de `invoices` (v7: también se relee cuando cambia cualquier nota del paciente).
  const [refrescoCuentas, setRefrescoCuentas] = useState(0);
  const pediatricsState = derivePediatricsTabState({
    hasData:      Boolean(pediatricsData),
    moduleActive: pediatricsModuleActive,
  });
  const showPediatrics = pediatricsState === "enabled";
  const showPeriodontics = Boolean(perioData);
  const showEndodontics  = endoSummaries !== null && endoSummaries !== undefined;
  const showImplants     = implants !== null && implants !== undefined;
  const hayDatosOrto = orthoData !== null && orthoData !== undefined;
  const showOrthodontics = hayDatosOrto || orthoSoloAdministrativo;
  // El caso de ortodoncia, resumido para la portada y la pestaña Plan
  // (ws1-t4 ronda 6). Sale de `orthoData`, que ya está cargado: ni una
  // consulta más. Sin módulo o sin permiso, `null` y no se pinta nada.
  const casoOrtodoncia = useMemo(
    () => (hayDatosOrto ? resumenOrtoParaFicha(orthoData) : null),
    [hayDatosOrto, orthoData],
  );
  // Items de la tab bar móvil — MISMA fuente de verdad que el QuickNav de
  // escritorio (patient-nav-items.ts): mismos items, orden, labels y gating.
  // Solo en móvil los chips disabled (especialidades "Próximamente", Pediatría
  // bloqueada) van AL FINAL: la barra esconde su scrollbar y caben ~4 chips
  // por pantalla, así que un bloque de chips muertos a media barra empujaba
  // "Nueva consulta" e "Historial de consultas" fuera de la vista.
  const tabs = useMemo(() => {
    const items = buildPatientNavItems({
      pediatrics:      { state: pediatricsState, reason: PEDIATRICS_DISABLED_REASON },
      showPeriodontics,
      showEndodontics,
      showImplants,
      showOrthodontics,
      showBilling: canViewBilling,
      showConsents: canViewConsents,
      showXrays: canViewXrays,
      showPrescriptions: canViewPrescriptions,
      showClinical: canViewRecords,
    });
    return [...items.filter((i) => !i.disabled), ...items.filter((i) => i.disabled)];
  }, [pediatricsState, showPeriodontics, showEndodontics, showImplants, showOrthodontics, canViewBilling, canViewConsents, canViewXrays, canViewPrescriptions, canViewRecords]);
  const tabFromUrl = searchParams.get("tab");
  // Especialidades OCULTAS del menú (HIDDEN_SPECIALTY_IDS) pero alcanzables
  // por enlace profundo desde /dashboard/specialties/*: no están en `tabs`,
  // así que se resuelven contra su propio gate.
  const deepLinkTab =
    tabFromUrl === "pediatria" && showPediatrics
      ? "pediatria"
      : tabFromUrl === "periodoncia" && showPeriodontics
        ? "periodoncia"
        : tabFromUrl === "endodoncia" && showEndodontics
          ? "endodoncia"
          : tabFromUrl === "implantes" && showImplants
            ? "implantes"
            : tabFromUrl === "ortodoncia" && showOrthodontics
              ? "ortodoncia"
              : null;
  // Cualquier pestaña que el menú de ESTE usuario muestre y no esté
  // deshabilitada. Antes la lista estaba escrita a mano con siete ids, así
  // que `?tab=expediente` (y `?tab=odontograma`, `?tab=fotos`…) caían
  // silenciosamente en Resumen.
  const menuTab =
    tabFromUrl && tabs.some((i) => i.id === tabFromUrl && !i.disabled)
      ? tabFromUrl
      : null;
  // Sin `?tab=` que mande: una consulta recién iniciada (`?appointment=`)
  // abre la pantalla con la que la clínica ATIENDE — "Nueva consulta" donde
  // hay formulario clínico, el editor SOAP de siempre donde no lo hay.
  // El porqué (y por qué era SOAP hasta ahora) está en consult-landing.ts.
  const consultLandingPermitido = (id: string | null) =>
    id !== null && (canViewRecords || !PESTANAS_DEL_EXPEDIENTE.includes(id)) ? id : null;
  // ws1-t8 (ticket 3, mejora 3b): una cita de ortodoncia («Control de ortodoncia» y las demás con hoja) se atiende
  // con la hoja de control, no con «Nueva consulta → Dental general»: la decide la CITA, no la clínica. Reglas y
  // pruebas en consulta-de-cita-orto.ts.
  const casoOrtoActivo =
    Boolean(orthoRedesignVM?.treatment.treatmentPlanId) && orthoRedesignVM?.treatment.status !== "no-iniciado";
  const moduloOrtoParaAtender = hayDatosOrto && !orthoSoloLectura && Boolean(orthoRedesignVM);
  const atiendeConLaHoja = (cita: { type?: string | null; status?: string | null; startsAt: string | Date } | null | undefined) =>
    seAtiendeConLaHoja({ cita, moduloOrtodoncia: moduloOrtoParaAtender, casoActivo: casoOrtoActivo, ahora: new Date(), zona: zonaClinica });
  const citaDeLaDireccion = searchParams.get("appointment")
    ? (appointments as any[]).find((a) => a.id === searchParams.get("appointment")) ?? null
    : null;
  const citaDeLaDireccionConHoja = atiendeConLaHoja(citaDeLaDireccion);
  const consultTab = searchParams.get("appointment")
    ? (citaDeLaDireccionConHoja ? consultLandingPermitido(TAB_ORTODONCIA) : null) ??
      consultLandingPermitido(consultLandingTab(clinicCategory))
    : null;
  const initialTab = deepLinkTab ?? menuTab ?? consultTab ?? "resumen";
  const [tabPedida, setTab] = useState(initialTab);
  // Sin "medicalRecord.view" una pestaña clínica NO se monta aunque se llegue a
  // ella (botón interno, `?tab=`): la pestaña efectiva pasa a ser el aviso, y
  // ningún `tab === "odontograma"` & co. se cumple. El servidor ya la niega con
  // 403; esto evita pintar la vista vacía, con «forbidden» y herramientas vivas.
  const sinPermisoClinico = !canViewRecords && PESTANAS_DEL_EXPEDIENTE.includes(tabPedida);
  const tab = sinPermisoClinico ? TAB_SIN_PERMISO_CLINICO : tabPedida;
  const [consultPaused, setConsultPaused] = useState(false);
  const [consultClosed, setConsultClosed] = useState(false);
  /** La cita que «Iniciar consulta» está arrancando (ws1-t8, fallo 3): botón ocupado hasta que la ficha la abre. */
  const [iniciandoCitaId, setIniciandoCitaId] = useState<string | null>(null);
  // ws1-t11 (D9) — el doctor obligatorio al iniciar la consulta de una cita «Sin doctor».
  const pedirDoctor = usePedirDoctor();
  const [noteDetailOpen, setNoteDetailOpen] = useState<ClinicalNote | null>(null);
  const [expandedConsultas, setExpandedConsultas] = useState<Set<string>>(new Set());

  // Aviso de cuestionario de salud faltante/vencido (anamnesis WS1-T2).
  const showQuestionnaireWarning = questionnaireStatus === "none" || questionnaireStatus === "stale";
  const questionnaireBanner = (
    <div className="flex items-center justify-between gap-3 flex-wrap rounded-[var(--radius-lg)] border border-[var(--warning-border-strong)] bg-[var(--warning-soft)] px-4 py-3">
      <div className="flex items-center gap-2 text-sm text-[var(--warning-strong)]">
        <AlertTriangle className="w-4 h-4 flex-shrink-0" strokeWidth={1.75} aria-hidden />
        <span>
          {questionnaireStatus === "stale"
            ? "El cuestionario de salud tiene más de 12 meses. Conviene actualizarlo."
            : "Este paciente aún no tiene cuestionario de salud."}
        </span>
      </div>
      <button
        type="button"
        onClick={() => setTab("cuestionario")}
        className="text-xs font-bold px-3.5 py-2.5 rounded-lg bg-[var(--brand)] text-white hover:bg-[var(--violet-700)] focus-visible:outline-none focus-visible:[box-shadow:var(--ring)] active:scale-[.98] transition duration-150 flex-shrink-0"
      >
        Llenar cuestionario
      </button>
    </div>
  );

  function toggleConsulta(id: string) {
    setExpandedConsultas(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const [invoiceDetailOpen, setInvoiceDetailOpen] = useState<any | null>(null);
  // Acción con la que se abre el detalle: "cfdi" cuando el usuario viene del
  // botón "Timbrar" de la lista (el modal despliega directo el formulario SAT).
  const [invoiceDetailAction, setInvoiceDetailAction] = useState<"cfdi" | null>(null);
  const [invoices, setInvoices] = useState(initialInvoices);
  const [showNewInvoice, setShowNewInvoice] = useState(false);
  // «Duplicar» de la ficha de factura (solo diseño nuevo). Apagado, siempre null.
  const [duplicarFactura, setDuplicarFactura] = useState<BorradorDeFactura | null>(null);
  // ws1-t4: «Cobrar» (fila de Facturación) y «Cobrar ahora» (HeroCard /
  // SideCards) abren la ventana COMPLETA de la factura (el detalle de abajo)
  // con el pago ya abierto — antes, la ventana de cobro suelta. `null` = el
  // detalle se abrió sin cobro (clic en la fila, «Timbrar»…); un número = se
  // abrió para cobrar, con ese monto sugerido. ws1-t10 (H68): la mensualidad o
  // lo vencido si es a plazos — 0 (saldo completo) si no; `openDirectPayment`
  // lo calcula ANTES de abrir para que el campo nunca nazca en el saldo íntegro.
  const [cobroMontoSugerido, setCobroMontoSugerido] = useState<number | null>(null);
  // ws1-t4: «Editar» (tarjeta o detalle) de un borrador sin pagos → el EDITOR.
  const [editandoFactura, setEditandoFactura] = useState<any | null>(null);
  const puedeEditarFacturas = permisosCobro?.editar === true;
  // QA de Rafael #1: lo que llega al refrescar se MEZCLA con lo local (gana la copia más
  // nueva por `updatedAt`): un refresco viejo ya no pisa la factura recién cobrada.
  useEffect(() => {
    setInvoices((prev: any[]) => fusionarFacturas(initialInvoices as any[], prev ?? []));
  }, [initialInvoices]);
  // v7 (QA de t12): «Aceptar todo» de un presupuesto crea la nota del plan SIN tocar el plan (ni su
  // `updatedAt`): la cuenta seguía en «Plan aceptado $0». Ahora también se relee al cambiar las notas.
  const cuentasDePlanes = useCuentasDelPaciente(
    patient.id,
    canViewBilling && treatments.length > 0,
    `${treatments.length}:${refrescoCuentas}:${planesDelServidor.map((p: any) => p.id + p.updatedAt).join(",")}|` +
      (invoices as any[]).map((inv: any) => `${inv.id}:${inv.total}:${inv.paid}:${inv.status}`).join(","),
  );
  // v14 (QA de Claude): «Movimientos» se relee cuando la ficha cambia algo del paciente (cita completada,
  // cobro, «Hecho», plan cerrado). Antes solo al montarse: con el Resumen abierto no salía «Completó la consulta».
  const claveMovimientos = useMemo(
    () =>
      `${refrescoCuentas}|${appointments.map((a: any) => `${a.id}:${a.status}`).join(",")}|` +
      `${planesDelServidor.map((p: any) => p.id + p.updatedAt).join(",")}|` +
      (invoices as any[]).map((inv: any) => `${inv.id}:${inv.status}:${inv.paid}`).join(","),
    [refrescoCuentas, appointments, planesDelServidor, invoices],
  );
  // v7: algo cambió el dinero de los planes fuera de la ficha (presupuesto aceptado, plan cerrado): la
  // cuenta se relee YA y las notas tocadas se traen frescas, sin esperar al refresco de la página.
  const alCambiarDineroDePlanes = useCallback((invoiceIds: string[] = []) => {
    setRefrescoCuentas((n) => n + 1);
    for (const id of invoiceIds) {
      fetch(`/api/invoices/${encodeURIComponent(id)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((f) => { if (f?.id) setInvoices((prev: any[]) => (prev.some((i: any) => i.id === f.id) ? prev.map((i: any) => (i.id === f.id ? { ...i, ...f } : i)) : [f, ...prev])); })
        .catch(() => {});
    }
    setTimeout(() => router.refresh(), 0);
  }, [router]);
  // Fotos clínicas (ficha v3): count vivo para el badge del menú/tab bar.
  // Nace del count server-side y el tab lo actualiza al subir/borrar.
  const [fotosCount, setFotosCount] = useState(initialFotosCount);
  useEffect(() => {
    setFotosCount(initialFotosCount);
  }, [initialFotosCount]);
  // Sincroniza el snapshot del modal con la versión fresca de invoices tras
  // router.refresh(). Sin esto, el InvoiceDetailModal queda con un invoice
  // stale (ej. status=DRAFT cuando el server ya pasó a PENDING/PAID),
  // rompiendo el PaymentModal interno y el cálculo de balance.
  useEffect(() => {
    if (!invoiceDetailOpen) return;
    const fresh = (invoices as any[]).find((i: any) => i.id === invoiceDetailOpen.id);
    if (fresh && (fresh.status !== invoiceDetailOpen.status || fresh.paid !== invoiceDetailOpen.paid || fresh.balance !== invoiceDetailOpen.balance)) {
      setInvoiceDetailOpen(fresh);
    }
  }, [invoices]);
  // Abre la pestaña Facturación. No-op sin permiso "billing.view": la pestaña
  // no existe en el menú y su contenido tampoco se renderiza, así que los
  // atajos (SideCards, presupuestos, hero de ortodoncia) no deben dejar al
  // usuario en una vista vacía.
  const openBillingTab = () => {
    if (!canViewBilling) return;
    setTab("facturacion");
  };
  // Cobro en 2 clicks: "Cobrar" (fila del tab Facturación) y "Cobrar ahora"
  // (HeroCard/SideCards) abren la ventana completa de la factura con el pago
  // ya abierto (ws1-t4). Un BORRADOR ya no se confirma aquí al pulsar: con el
  // diseño nuevo lo confirma «Registrar pago» justo antes de cobrar (useCobro,
  // confirmarAntes), y sin él lo hace «Cobrar ahora» del pie del detalle —
  // así cerrar sin cobrar no deja el borrador confirmado.
  //
  // `condiciones`, si quien llama ya las tiene (la fila de Facturación, que
  // las carga para `BloquePlan`) — ws1-t10 (H68): sin esto el campo nacía en
  // el saldo COMPLETO del tratamiento. Sin el parámetro (el atajo "Cobrar
  // ahora" de HeroCard/SideCards, que no tiene ninguna fila cargada) se leen
  // aquí con la misma ruta de solo lectura que usa la ficha de factura.
  const openDirectPayment = async (inv: any, condiciones?: CondicionesPago | null) => {
    if (!canViewBilling || !inv) return;
    let condicionesFinal = condiciones;
    // ws1-t10: `null` de la fila = todavía no cargaban (o no llegaron): también se leen aquí. Sin
    // esto, la factura del caso recién abierto nacía cobrando el total en vez del enganche.
    if (!condicionesFinal) {
      condicionesFinal = await fetch(`/api/invoices/condiciones?ids=${encodeURIComponent(inv.id)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => d?.condiciones?.[inv.id] ?? null)
        .catch(() => null);
    }
    setCobroMontoSugerido(montoSugeridoDeCobro(condicionesFinal ?? null, inv.total, inv.paid, todayLocalISO()));
    setInvoiceDetailAction(null);
    setInvoiceDetailOpen(inv);
  };
  // Shortcut de HeroCard / SideCards: cobrar la factura más relevante
  // (DRAFT > PENDING/PARTIAL/OVERDUE). Si no hay ninguna procesable,
  // fallback al tab Facturación para que pueda crear una.
  // ws1-t4 (8d): la hoja «Cobrar hoy» (nota nueva + pago, sin ventanas encadenadas).
  const [cobrarHoyAbierto, setCobrarHoyAbierto] = useState(false);
  const openChargeShortcut = () => {
    if (!canViewBilling) return;
    const draft = invoices.find((inv: any) => inv.status === "DRAFT");
    const pendingLike = invoices.find((inv: any) =>
      inv.status === "PENDING" || inv.status === "PARTIAL" || inv.status === "OVERDUE",
    );
    const target = draft ?? pendingLike;
    if (target) void openDirectPayment(target);
    else openBillingTab();
  };

  // ws1-t4 (revisión panel.108): la barra del paciente («Cobrar»), el «Cobrar
  // ahora» al terminar la consulta y la paleta de comandos llegan aquí con
  // `?charge=1`, y NADIE lo leía: se caía en la ficha sin cobrar. Ahora hace
  // lo mismo que «Cobrar ahora» de la cabecera: la ventana completa de la
  // factura por cobrar con el pago abierto (o Facturación si no hay ninguna).
  // Sin permiso de cobro, solo Facturación. Una vez por carga, y el parámetro
  // se quita sin navegar para que un refresh no vuelva a abrirlo.
  const cobroPedidoPorUrl = searchParams.get("charge") === "1";
  const cobroDeUrlAtendidoRef = useRef(false);
  useEffect(() => {
    if (!cobroPedidoPorUrl || cobroDeUrlAtendidoRef.current) return;
    cobroDeUrlAtendidoRef.current = true;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("charge");
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    } catch {
      // Sin URL editable: el ref ya evita repetirlo en esta carga.
    }
    if (permisosCobro?.cobrar === false) { openBillingTab(); return; }
    // ws1-t4 (8d): «Cobrar» de la barra, de «Terminar consulta» y de la paleta quiere cobrar
    // lo de HOY. El borrador que dejó la consulta, si lo hay; si no, «Cobrar hoy», que
    // enlaza las notas anteriores por cobrar en vez de abrir la más vieja.
    const borradorDeHoy = invoices.find((inv: any) => inv.status === "DRAFT");
    if (borradorDeHoy) { void openDirectPayment(borradorDeHoy); return; }
    if (canViewBilling) { setCobrarHoyAbierto(true); return; }
    openChargeShortcut();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cobroPedidoPorUrl]);

  async function handleDeleteRecord(record: { id: string; specialtyData?: any }) {
    const status = record.specialtyData?.status ?? "DRAFT";
    if (status === "SIGNED") {
      toast.error(t("patients.deleteRecord.signedError"));
      return;
    }
    if (!window.confirm(t("patients.deleteRecord.confirm"))) return;
    try {
      const res = await fetch(`/api/clinical-notes/${record.id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? t("patients.deleteRecord.failed"));
      }
      toast.success(t("patients.deleteRecord.success"));
      setRecords((prev) => prev.filter((r) => r.id !== record.id));
    } catch (err: any) {
      toast.error(mensajeDeError(err, t, { porDefecto: t("patients.toast.deleteError") }));
    }
  }

  async function handleCancelAppointment(appt: { id: string; date: any; startTime?: string; doctor?: { firstName?: string; lastName?: string } | null }) {
    // Antes: `window.confirm` («Quedara en estado CANCELLED…») y DELETE, sin preguntar por el dinero ni por
    // el aviso, y un «Cita cancelada» aunque al paciente no le llegara nada.
    const doctor = [appt.doctor?.firstName, appt.doctor?.lastName].filter(Boolean).join(" ");
    const r = await cancelarCita.preguntar(
      appt.id,
      <>
        La cita del <b>{formatDate(appt.date)}</b>
        {appt.startTime ? <> a las <b>{appt.startTime}</b></> : null}
        {doctor ? <> con <b>{doctor}</b></> : null}.
      </>,
    );
    if (!r.confirmed) return;
    try {
      await cancelarCitaEnServidor(appt.id, r);
      // La fila (y todo lo que cuenta citas) cambia ya; el refresh trae el resto.
      marcarEstadoDeCita(appt.id, "CANCELLED");
      router.refresh();
    } catch (err: any) {
      const detalle = err?.reason ?? err?.error;
      toast.error(detalle ? String(detalle) : t("patients.cancelAppt.failed"));
    }
  }

  async function handleDeleteFile(file: { id: string; name: string }) {
    if (!window.confirm(t("patients.deleteFile.confirm", { name: file.name }))) return;
    try {
      const res = await fetch(`/api/xrays/${file.id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? t("patients.deleteFile.failed"));
      }
      toast.success(t("patients.deleteFile.success"));
      setFiles((prev) => prev.filter((f) => f.id !== file.id));
    } catch (err: any) {
      toast.error(mensajeDeError(err, t, { porDefecto: t("patients.toast.deleteError") }));
    }
  }

  async function handleDeleteTreatment(plan: { id: string; name: string }) {
    if (!window.confirm(t("patients.deleteTreatment.confirm", { name: plan.name }))) return;
    try {
      const res = await fetch(`/api/treatments/${plan.id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        // ws1-t12 · fase 2: un plan con nota de cobro no se borra (la nota y sus pagos se quedarían
        // sin plan); se ofrece cancelarlo, que lo saca de los activos y deja la nota como está.
        if (res.status === 409 && data.code === CODIGO_PLAN_CON_NOTA) {
          await ofrecerCancelarPlan(plan, Array.isArray(data.notas) ? data.notas : []);
          return;
        }
        throw new Error(data.error ?? t("patients.deleteTreatment.failed"));
      }
      toast.success(t("patients.deleteTreatment.success"));
      setPlanesRecienCreados((prev) => quitarRecienCreado(prev, plan.id));
      router.refresh();
    } catch (err: any) {
      toast.error(mensajeDeError(err, t, { porDefecto: t("patients.toast.deleteError") }));
    }
  }

  async function ofrecerCancelarPlan(plan: { id: string; name: string }, notas: string[]) {
    const cancelar = await confirmar({
      title: t("planTratamiento.cobro.noBorrarTitulo"),
      description: t("planTratamiento.cobro.noBorrarTexto", { name: plan.name, folios: notas.join(", ") || "—" }),
      confirmText: t("planTratamiento.cobro.noBorrarCancelar"),
      cancelText: t("planTratamiento.cobro.noBorrarVolver"),
      variant: "warning",
    });
    if (!cancelar) return;
    try {
      const res = await fetch(`/api/treatments/${plan.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "ABANDONED" }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? t("patients.treatment.updateFailed"));
      }
      toast.success(t("planTratamiento.cobro.planCancelado", { name: plan.name }));
      router.refresh();
    } catch (err: any) {
      toast.error(mensajeDeError(err, t, { porDefecto: t("patients.treatment.updateFailed") }));
    }
  }

  const [showNewTreatment, setShowNewTreatment] = useState(false);
  // Presupuesto que la pestaña «Presupuestos» abre al llegar desde el plan (ws1-t3).
  const [presupuestoAbrir, setPresupuestoAbrir] = useState<string | null>(null);
  const [savingTreatment, setSavingTreatment] = useState(false);
  const [treatmentForm, setTreatmentForm] = useState({
    doctorId: "",
    name: "",
    description: "",
    totalSessions: "6",
    sessionIntervalDays: "30",
    totalCost: "",
  });
  useEffect(() => {
    if (showNewTreatment) {
      setTreatmentForm({
        // ws1-t1 (F7): el doctor de su última cita, o quien está en sesión si atiende; antes, doctors[0].
        doctorId: doctorParaNuevoPlan(appointments, {
          ahora: new Date(),
          usuarioId: currentUser.id,
          doctorIds: (doctors ?? []).map((d) => d.id),
        }),
        name: "",
        description: "",
        totalSessions: "6",
        sessionIntervalDays: "30",
        totalCost: "",
      });
    }
    // Solo al abrir: las citas que llegan después no le cambian el doctor a un formulario a medias.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showNewTreatment, doctors]);
  const etiquetasDoctoresPlan = useMemo(() => etiquetasDeProfesionales(doctors ?? []), [doctors]);

  // P9 (ws1-t5): «Armar el plan» desde la Nueva consulta del rediseño, solo con permiso de crear
  // planes. El plan guardado sale ya en su pestaña, sin refrescar: la consulta sigue abierta.
  const armarPlanConsulta = useMemo(() => (canEditTreatments ? {
    paciente: { id: patient.id, nombre: `${patient.firstName} ${patient.lastName}`, esNino: !!patient.isChild },
    doctores: doctors ?? [],
    doctorId: doctorParaNuevoPlan(appointments, {
      ahora: new Date(),
      usuarioId: currentUser.id,
      doctorIds: (doctors ?? []).map((d) => d.id),
    }),
    onGuardado: (plan: Record<string, unknown>) => setPlanesRecienCreados((prev) => agregarRecienCreado(prev, { sessions: [], ...plan })),
  } : undefined), [canEditTreatments, patient.id, patient.firstName, patient.lastName, patient.isChild, doctors, appointments, currentUser.id]);

  const [viewPlan, setViewPlan] = useState<any | null>(null);
  const [editPlan, setEditPlan] = useState<any | null>(null);
  const [editPlanForm, setEditPlanForm] = useState({ name:"", description:"", totalSessions:"6", sessionIntervalDays:"30", totalCost:"", status:"ACTIVE" });
  const [savingEditPlan, setSavingEditPlan] = useState(false);
  useEffect(() => {
    if (editPlan) setEditPlanForm({
      name: editPlan.name ?? "",
      description: editPlan.description ?? "",
      totalSessions: String(editPlan.totalSessions ?? 6),
      sessionIntervalDays: String(editPlan.sessionIntervalDays ?? 30),
      totalCost: String(editPlan.totalCost ?? 0),
      status: editPlan.status ?? "ACTIVE",
    });
  }, [editPlan]);

  async function handleCreateTreatment() {
    if (!treatmentForm.name.trim()) {
      toast.error(t("patients.createTreatment.nameRequired"));
      return;
    }
    if (!treatmentForm.doctorId) {
      toast.error(t("patients.createTreatment.doctorRequired"));
      return;
    }
    // ws1-t2 (F15): un plan en $0 se confirma antes de crearlo (POST /api/treatments también lo pide).
    const sinCosto = planSinCosto(treatmentForm.totalCost);
    if (sinCosto && !(await confirmar({
      title: t("planTratamiento.nuevo.sinCostoTitulo"),
      description: t("planTratamiento.nuevo.sinCostoTexto"),
      confirmText: t("planTratamiento.nuevo.sinCostoCrear"),
      cancelText: t("planTratamiento.nuevo.sinCostoVolver"),
      variant: "warning",
    }))) return;
    setSavingTreatment(true);
    try {
      const res = await fetch("/api/treatments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patientId: patient.id,
          doctorId: treatmentForm.doctorId,
          name: treatmentForm.name.trim(),
          description: treatmentForm.description.trim() || null,
          totalSessions: Math.max(1, Number(treatmentForm.totalSessions) || 1),
          sessionIntervalDays: Math.max(1, Number(treatmentForm.sessionIntervalDays) || 30),
          totalCost: Math.max(0, Number(treatmentForm.totalCost) || 0),
          ...(sinCosto ? { confirmarSinCosto: true } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t("patients.createTreatment.failed"));
      toast.success(t("patients.createTreatment.success"));
      setShowNewTreatment(false);
      // El POST devuelve el plan con su doctor y sus sesiones: se ve ya, sin esperar al refresco.
      setPlanesRecienCreados((prev) => agregarRecienCreado(prev, { sessions: [], ...data }));
      router.refresh();
    } catch (err: any) {
      toast.error(mensajeDeError(err, t, { porDefecto: t("patients.createTreatment.error") }));
    } finally {
      setSavingTreatment(false);
    }
  }

  async function handleUpdatePlan() {
    if (!editPlan) return;
    if (!editPlanForm.name.trim()) { toast.error(t("patients.createTreatment.nameRequired")); return; }
    setSavingEditPlan(true);
    try {
      if (editPlanForm.status !== editPlan.status) {
        const r1 = await fetch(`/api/treatments/${editPlan.id}`, { method:"PATCH", headers:{ "Content-Type":"application/json" }, body: JSON.stringify({ status: editPlanForm.status }) });
        if (!r1.ok) { const e = await r1.json().catch(()=>({})); throw new Error(e.error ?? t("patients.treatment.updateFailed")); }
      }
      const res = await fetch(`/api/treatments/${editPlan.id}`, { method:"PATCH", headers:{ "Content-Type":"application/json" }, body: JSON.stringify({
        name: editPlanForm.name.trim(),
        description: editPlanForm.description.trim() || null,
        totalCost: Math.max(0, Number(editPlanForm.totalCost) || 0),
        totalSessions: Math.max(1, Number(editPlanForm.totalSessions) || 1),
        sessionIntervalDays: Math.max(1, Number(editPlanForm.sessionIntervalDays) || 30),
      }) });
      const data = await res.json().catch(()=>({}));
      if (!res.ok) throw new Error(data.error ?? t("patients.treatment.updateFailed"));
      toast.success(t("patients.treatment.updateSuccess"));
      setEditPlan(null);
      router.refresh();
    } catch (err: any) {
      toast.error(mensajeDeError(err, t, { porDefecto: t("patients.treatment.updateFailed") }));
    } finally {
      setSavingEditPlan(false);
    }
  }

  const [treatmentsModal, setTreatmentsModal] = useState<{
    open: boolean;
    appointmentId: string;
    treatments: SuggestedTreatment[];
    /** ws1-t11 (arreglo 7): desde cuándo es «esta consulta» (lo contesta /complete). */
    consultaDesde?: string | null;
  }>({ open: false, appointmentId: "", treatments: [] });
  // ws1-t10: la cita que se acaba de terminar aquí (para ofrecer sus indicaciones de cuidado).
  const [citaTerminada, setCitaTerminada] = useState<string | null>(null);
  const [records, setRecords] = useState(initialRecords);
  // «Abrir» desde «Pendientes de mi firma» (28-nov-2026): ?tab=historial-consultas&nota=<id> abre esa consulta.
  const notaDeLaDireccion = searchParams.get("tab") === "historial-consultas" ? searchParams.get("nota") : null;
  const notaAbiertaPorDireccion = useRef<string | null>(null);
  useEffect(() => {
    if (!notaDeLaDireccion || notaAbiertaPorDireccion.current === notaDeLaDireccion) return;
    notaAbiertaPorDireccion.current = notaDeLaDireccion;
    const record = (records as any[]).find((r) => r.id === notaDeLaDireccion);
    if (record) {
      setNoteDetailOpen(record as ClinicalNote);
      return;
    }
    // rev1 (m3): la ficha trae solo las 20 últimas; una pendiente más vieja se pide por su id. Si no aparece
    // (borrada, de otro paciente o sin permiso), se dice en vez de no hacer nada.
    let vivo = true;
    fetch(`/api/clinical?patientId=${encodeURIComponent(patient.id)}&id=${encodeURIComponent(notaDeLaDireccion)}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((filas: ClinicalNote[]) => {
        if (!vivo) return;
        if (Array.isArray(filas) && filas[0]) setNoteDetailOpen(filas[0]);
        else toast.error(t("patients.consultHistory.noteNotFound"));
      })
      .catch(() => vivo && toast.error(t("patients.consultHistory.noteNotFound")));
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notaDeLaDireccion, records, patient.id]);
  // Sincroniza con props frescas tras router.refresh()/navegación (mismo patrón
  // que `invoices` arriba). Sin esto el historial de Consultas queda en un
  // "snapshot" del primer render. Las escrituras optimistas (add/update/delete
  // vía setRecords) se conservan porque ocurren ANTES del siguiente refresh.
  useEffect(() => {
    setRecords(initialRecords);
  }, [initialRecords]);
  const [showEdit, setShowEdit] = useState(false);
  // ws1-t5: foto de perfil (URL firmada que trae la página). Cambiarla o quitarla la actualiza aquí
  // sin recargar la ficha.
  const [fotoUrl, setFotoUrl] = useState<string | null>(patient.fotoUrl ?? null);
  // Modal de "Eliminar paciente" (archivar vs. borrado definitivo). Solo se
  // puede abrir desde el menú del hero card, que ya exige "patients.delete".
  const [showDelete, setShowDelete] = useState(false);
  const [showExpediente, setShowExpediente] = useState(false);
  const [editForm, setEditForm] = useState({
    firstName: patient.firstName, lastName: patient.lastName,
    email: patient.email ?? "", phone: patient.phone ?? "",
    gender: patient.gender ?? "OTHER", dob: patient.dob ? new Date(patient.dob).toISOString().split("T")[0] : "",
    address: patient.address ?? "", allergies: (patient.allergies ?? []).join(", "), notes: patient.notes ?? "",
    // NOM-024
    curp:        patient.curp ?? "",
    curpStatus:  (patient.curpStatus ?? "PENDING") as "COMPLETE" | "PENDING" | "FOREIGN",
    passportNo:  patient.passportNo ?? "",
    // NOM-004 antecedentes
    familyHistory:                   patient.familyHistory ?? "",
    personalNonPathologicalHistory:  patient.personalNonPathologicalHistory ?? "",
    // Contacto de emergencia (anamnesis WS1-T2)
    emergencyContactName:     patient.emergencyContactName ?? "",
    emergencyContactPhone:    patient.emergencyContactPhone ?? "",
    emergencyContactRelation: patient.emergencyContactRelation ?? "",
  });
  const [editSaving, setEditSaving] = useState(false);
  // Visibilidad por paciente — solo admin la ve y la edita (el server la ignora
  // para el resto, ver PUT/PATCH de /api/patients/[id]). [] = todos lo ven.
  const isVisibilityAdmin = currentUser.role === "ADMIN" || currentUser.role === "SUPER_ADMIN";
  // Sesión con que se pintó la página: de quién es lo pendiente del odontograma
  // (ws1-t11, revisión t8). Memo: misma identidad entre renders.
  const sesionOdontograma = useMemo(
    () => (currentUser.clinicId ? { clinicId: currentUser.clinicId, userId: currentUser.id } : undefined),
    [currentUser.clinicId, currentUser.id],
  );
  const [editVisibleUserIds, setEditVisibleUserIds] = useState<string[]>(patient.visibleUserIds ?? []);
  useEffect(() => {
    setEditVisibleUserIds(patient.visibleUserIds ?? []);
  }, [patient.visibleUserIds]);
  const [portalLink, setPortalLink] = useState<string | null>(portalUrl ?? null);
  const [generatingPortal, setGeneratingPortal] = useState(false);
  // Estado del portal con CUENTA REAL (invitación por email). Local para
  // reflejar de inmediato el resultado de invitar/reenviar sin recargar.
  const [portalStatus, setPortalStatus] = useState<"none" | "invited" | "active">(portalAccountStatus);
  const [invitingPortal, setInvitingPortal] = useState(false);
  // Radiografias state
  const [files, setFiles]             = useState<any[]>([]);
  const [filesLoaded, setFilesLoaded] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  // Archivo elegido que espera su tipo: se sube hasta que quien lo sube lo confirma.
  const [archivoPorTipificar, setArchivoPorTipificar] = useState<File | null>(null);
  const [tipoArchivo, setTipoArchivo] = useState<string>("");
  // ws1-t9 (5b/5g): filtro por grupo y «Cambiar tipo» de lo ya subido.
  const [filtroArchivos, setFiltroArchivos] = useState<FiltroArchivos>(SIN_FILTRO);
  const [archivoACambiar, setArchivoACambiar] = useState<ArchivoCambiable | null>(null);
  const [analyzing, setAnalyzing]     = useState<string | null>(null); // fileId being analyzed
  const [analyses, setAnalyses]       = useState<Record<string, any>>({}); // fileId -> analysis result
  const [expandedFile, setExpandedFile] = useState<string | null>(null);

  async function loadFiles() {
    if (filesLoaded) return;
    try {
      const res = await fetch(`/api/xrays?patientId=${patient.id}`);
      if (res.ok) {
        const data = await res.json();
        archivosFirmadosEnRef.current = Date.now();
        setFiles(data);
      }
    } catch { /* ignore */ }
    setFilesLoaded(true);
  }

  // Las URLs firmadas viven 5 min (urls-firmadas.ts): se vuelve a pedir la
  // lista antes de que caduquen, al volver a la pestaña y si un <img> falla.
  const archivosFirmadosEnRef = useRef<number>(0);
  const ultimoRefrescoPorErrorRef = useRef<number>(0);
  const refrescarArchivos = useCallback(async () => {
    try {
      const res = await fetch(`/api/xrays?patientId=${patient.id}`);
      if (!res.ok) return;
      const data = await res.json();
      archivosFirmadosEnRef.current = Date.now();
      setFiles(data);
    } catch { /* silent */ }
  }, [patient.id]);
  useEffect(() => {
    if (!filesLoaded) return;
    const revisar = () => {
      if (document.visibilityState !== "visible") return;
      if (urlsPorCaducar(archivosFirmadosEnRef.current, Date.now())) void refrescarArchivos();
    };
    const id = window.setInterval(revisar, Math.min(30_000, URL_REFRESCO_MS));
    document.addEventListener("visibilitychange", revisar);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", revisar);
    };
  }, [filesLoaded, refrescarArchivos]);
  // TIFF sin copia de vista (importación masiva): se pide una vez por archivo.
  const vistasPedidasRef = useRef<Set<string>>(new Set());
  const alFallarMiniatura = useCallback(async (f: { id: string; name?: string | null; mimeType?: string | null; url?: string | null; previewUrl?: string | null }) => {
    if (!f.previewUrl && necesitaVistaPrevia(f)) {
      if (vistasPedidasRef.current.has(f.id)) return;
      vistasPedidasRef.current.add(f.id);
      try {
        const res = await fetch(`/api/xrays/${f.id}/vista-previa`, { method: "POST" });
        if (!res.ok) return;
        const { previewUrl } = (await res.json()) as { previewUrl?: string };
        if (previewUrl) setFiles((prev) => prev.map((x) => (x.id === f.id ? { ...x, previewUrl } : x)));
      } catch { /* silent */ }
      return;
    }
    const ahora = Date.now();
    if (!puedeRefrescarPorError(ultimoRefrescoPorErrorRef.current, ahora)) return;
    ultimoRefrescoPorErrorRef.current = ahora;
    void refrescarArchivos();
  }, [refrescarArchivos]);

  function elegirArchivo(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setTipoArchivo(categoriaSugeridaParaSubida(file.name) ?? "");
    setArchivoPorTipificar(file);
  }

  async function uploadFile() {
    const file = archivoPorTipificar;
    if (!file || !tipoArchivo) return;
    setUploadingFile(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("patientId", patient.id);
      formData.append("category", tipoArchivo);
      const res = await fetchSubidaRadiografia(formData);
      if (!res.ok) throw new Error((await res.json()).error);
      const newFile = await res.json();
      setFiles(prev => [newFile, ...prev]);
      toast.success(t("patients.uploadFile.success"));
      setArchivoPorTipificar(null);
    } catch (err: any) {
      toast.error(mensajeDeError(err, t, { porDefecto: t("patients.uploadFile.error") }));
    } finally {
      setUploadingFile(false);
    }
  }

  async function analyzeFile(fileId: string) {
    setAnalyzing(fileId);
    try {
      const res = await fetch(`/api/xrays/${fileId}/analyze`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setAnalyses(prev => ({ ...prev, [fileId]: data }));
      setExpandedFile(fileId);
      toast.success(t("patients.analyze.success", { count: data.analysis.findings?.length ?? 0 }));
    } catch (err: any) {
      toast.error(mensajeDeError(err, t, { porDefecto: t("patients.analyze.error") }));
    } finally {
      setAnalyzing(null);
    }
  }

  async function generatePortalLink() {
    setGeneratingPortal(true);
    try {
      const res = await fetch("/api/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patientId: patient.id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setPortalLink(data.portalUrl);
      await navigator.clipboard.writeText(data.portalUrl);
      toast.success(t("patients.portal.copied"));
    } catch (err: any) {
      toast.error(mensajeDeError(err, t, { porDefecto: t("patients.portal.error") }));
    } finally {
      setGeneratingPortal(false);
    }
  }

  // Invita al paciente al portal con CUENTA REAL: crea/liga la PatientAccount y
  // le manda un correo para que fije SU contraseña. La clínica nunca la ve.
  async function invitePortal() {
    if (invitingPortal) return;
    if (!patient.email) {
      toast.error(t("patients.portal.needsEmail"));
      return;
    }
    setInvitingPortal(true);
    try {
      const res = await fetch(`/api/patients/${patient.id}/portal-invite`, { method: "POST" });
      // Nunca `res.json()` a pelo: un 500 con cuerpo vacío reventaba el parse
      // con "Unexpected end of JSON input" y tapaba el error real. Guardamos el
      // parse y caemos al mensaje i18n si el server no mandó `error`.
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        status?: "invited" | "resent" | "already_active";
      };
      if (!res.ok) throw new Error(data.error ?? t("patients.portal.inviteError"));
      if (data.status === "already_active") {
        setPortalStatus("active");
        toast.success(t("patients.portal.alreadyActive"));
      } else if (data.status === "resent") {
        setPortalStatus("invited");
        toast.success(t("patients.portal.inviteResent"));
      } else {
        setPortalStatus("invited");
        toast.success(t("patients.portal.inviteSent"));
      }
    } catch (err: any) {
      toast.error(mensajeDeError(err, t, { porDefecto: t("patients.portal.inviteError") }));
    } finally {
      setInvitingPortal(false);
    }
  }

  const [overrideSpecialty, setOverrideSpecialty] = useState<string | null>(null);
  const detectedSpecialty = detectSpecialty(specialty);
  const currentSpecialty = overrideSpecialty ?? detectedSpecialty;

  // El selector «Tipo» de Nueva consulta (Rafael, 28-sep-2026). En una clínica
  // dental solo ofrece «Dental general» y, con el módulo en la sede,
  // «Ortodoncia»; nada de Nutrición, Psicología, Medicina ni «Reset». Las
  // demás verticales siguen como estaban. Reglas y tests:
  // pacientes-rediseno/tipos-de-consulta.ts.
  const tiposConsulta = tiposDeConsulta({ categoria: clinicCategory, moduloOrtodoncia: showOrthodontics && !orthoSoloLectura });
  const formularioConsulta = formularioDeConsulta(currentSpecialty, clinicCategory);
  const puedeRestablecerTipo =
    permiteRestablecerTipo(clinicCategory) && Boolean(overrideSpecialty) && overrideSpecialty !== detectedSpecialty;
  // «Ortodoncia» no es otro formulario de esta pantalla: la consulta de
  // ortodoncia ES la hoja de control. Elegirla lleva a la pestaña Ortodoncia y
  // abre ahí la hoja, la misma de «Registrar control». Si el paciente nunca
  // tuvo caso, esa pestaña ofrece «Abrir caso de ortodoncia».
  // ws1-t8 (mejora 9b): «Abrir atención completa» del panel de la cita llega con `?tab=ortodoncia&hoja=1` y la
  // hoja de esa cita se abre sola.
  const [abrirControlOrto, setAbrirControlOrto] = useState(() =>
    abrirHojaAlLlegar({ tabDeLaDireccion: tabFromUrl, hoja: searchParams.get(PARAM_ABRIR_HOJA), seAtiendeConLaHoja: citaDeLaDireccionConHoja }),
  );
  const alAbrirControlOrto = () => setAbrirControlOrto(false);
  // Que recargar o volver atrás no abra la hoja otra vez: `hoja=1` se quita de la dirección. Con `null` (no
  // `history.state`), o Next la devuelve. ws1-t8 (revisión de mejoras, ws1-t10 bloqueante 1): se quita AQUÍ, en
  // un efecto de layout al llegar, y no al abrir la hoja. Next 14.2 convierte ese replaceState en una acción
  // RESTORE de su router, y una RESTORE descarta la acción pendiente de la cola (su promesa nunca se resuelve) y
  // tira las que esperaban detrás: el contexto de la hoja (server action) no salía nunca y el botón quedaba en
  // «Abriendo la hoja…». Los efectos de layout corren antes que cualquier efecto normal de los hijos, así que
  // aquí todavía no hay ninguna server action en la cola.
  const hojaEnLaDireccion = searchParams.get(PARAM_ABRIR_HOJA);
  useLayoutEffect(() => {
    if (!hojaEnLaDireccion) return;
    const params = new URLSearchParams(window.location.search);
    params.delete(PARAM_ABRIR_HOJA);
    const qs = params.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  }, [hojaEnLaDireccion]);
  const cambiarTipoDeConsulta = (valor: string) => {
    if (valor === TIPO_ORTODONCIA) {
      setAbrirControlOrto(true);
      setTab("ortodoncia");
      return;
    }
    setOverrideSpecialty(valor);
  };

  const age = patient.dob ? new Date().getFullYear() - new Date(patient.dob).getFullYear() : null;
  const initials = getInitials(patient.firstName, patient.lastName);
  const color    = avatarColor(patient.id);
  // ws1-t8 (revisión de ws1-t9, fallo 1): la lista viene de la más lejana a la más vieja; antes esto tomaba la
  // futura MÁS LEJANA y nunca la de hoy. Ahora: la que se está atendiendo, la de hoy, o la futura más próxima.
  // Fallo nuevo 1 de la revisión final: proponía la cita de OTRO doctor y «Iniciar consulta» daba 403. Se
  // propone la que la sesión puede arrancar; si el paciente solo tiene citas ajenas, la cabecera sigue
  // diciendo cuál es la próxima, pero el botón queda apagado con el motivo (no se ofrece uno que va a fallar).
  const paraIniciar = citaParaIniciarDesdeLaFicha(
    appointments,
    { id: currentUser.id, role: currentUser.role, puedeEditarAgenda },
    new Date(),
    zonaClinica,
  );
  const nextAppt = paraIniciar.cita ?? proximaCitaDeLaFicha(appointments, new Date(), zonaClinica) ?? undefined;
  const motivoSinIniciar =
    paraIniciar.motivo === "deOtroProfesional"
      ? textosConsulta.citaDeOtroProfesional
      : paraIniciar.motivo === "sinPermiso"
        ? textosConsulta.sinPermisoParaIniciar
        : null;
  // «Iniciar consulta» (cabecera y «Iniciar visita» de Ortodoncia). Con la cita de HOY hace lo mismo que
  // «Pasar a consulta» de la Agenda: la pasa a «En consulta» y la ficha abre la consulta, así la hoja que se
  // firme después se liga a esa cita y la cierra. Antes solo empujaba `?appointment=` y la cita seguía
  // «Agendada». ws1-t8 (decisión 6 de Rafael): con una cita de un día FUTURO hace lo mismo — el paciente llegó
  // hoy y el servidor trae la cita a hoy (sin avisarle), y aquí se dice. Una de un día pasado no se arranca.
  // ws1-t8 (revisión de ws1-t9, fallo 3): entre el clic y la consulta abierta pasan varios segundos (la ficha
  // se vuelve a pedir al servidor). Mientras tanto el botón dice «Iniciando consulta…», no se puede volver a
  // pulsar y un aviso lo dice; todo se apaga cuando la dirección ya trae esa cita (o a los 30 s, o si falla).
  const iniciarConsulta = async () => {
    const cita = paraIniciar.cita;
    if (!cita) {
      if (motivoSinIniciar) toast(motivoSinIniciar);
      return;
    }
    if (iniciandoCitaId) return;
    // ws1-t11 (D9) — una cita «Sin doctor» que inicia alguien que no es DOCTOR: primero se elige quién atiende
    // (la nota, el cobro y los reportes van a su nombre). Cancelar = no se inicia nada. A un DOCTOR no se le
    // pregunta: el servidor se la asigna al iniciar.
    let doctorParaIniciar: string | null = null;
    if (
      iniciarConsultaArrancaLaCita(cita, new Date(), zonaClinica) &&
      preguntaAntesDelEstado({ destino: "IN_PROGRESS", citaDoctorId: cita.doctorId ?? null, role: currentUser.role }) === "iniciar"
    ) {
      const r = await pedirDoctor.pedir({
        modo: "iniciar",
        paciente: fullName || null,
        doctores: (doctors ?? []).map((d) => ({ id: d.id, nombre: `${d.firstName} ${d.lastName ?? ""}`.trim() })),
      });
      if (!r?.doctorId) return;
      doctorParaIniciar = r.doctorId;
    }
    setIniciandoCitaId(cita.id);
    toast.loading(textosConsulta.iniciandoConsulta, { id: TOAST_INICIANDO_CONSULTA });
    if (iniciarConsultaArrancaLaCita(cita, new Date(), zonaClinica)) {
      const res = await fetch(`/api/appointments/${cita.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "IN_PROGRESS", ...(doctorParaIniciar ? { doctorId: doctorParaIniciar } : {}) }),
      }).catch(() => null);
      if (res?.ok) {
        const adelanto = adelantoDeLaRespuesta(await res.clone().json().catch(() => null));
        if (adelanto) toast(textoDelAdelanto(adelanto, zonaClinica), { duration: 10000 });
        marcarEstadoDeCita(cita.id, "IN_PROGRESS");
        router.refresh();
      } else {
        const body = res ? await res.json().catch(() => ({})) : {};
        toast.dismiss(TOAST_INICIANDO_CONSULTA);
        toast.error(body.reason ?? textosConsulta.noSeInicioLaConsulta);
      }
    }
    if (searchParams.get("appointment") === cita.id) {
      // Ya estaba en la dirección: no hay navegación que esperar.
      setIniciandoCitaId(null);
      toast.dismiss(TOAST_INICIANDO_CONSULTA);
    }
    router.push(`?appointment=${cita.id}`);
  };
  useEffect(() => {
    if (!iniciandoCitaId) return;
    const listo = () => {
      setIniciandoCitaId(null);
      toast.dismiss(TOAST_INICIANDO_CONSULTA);
    };
    if (searchParams.get("appointment") === iniciandoCitaId) {
      listo();
      return;
    }
    const tope = setTimeout(listo, 30_000);
    return () => clearTimeout(tope);
  }, [iniciandoCitaId, searchParams]);
  const lastAppt = appointments.find(a => new Date(a.date) < new Date() && a.status === "COMPLETED");
  // Derivamos totales del state local `invoices` para que el card "Finanzas"
  // y el sidebar "Estado de cuenta" reflejen mutaciones (cobrar/cancelar/
  // editar/reembolsar) sin esperar al re-fetch del server component.
  // Las CANCELADAS se excluyen ANTES de sumar: una factura anulada no es plan
  // de tratamiento, ni dinero cobrado, ni saldo por cobrar. Sin este filtro el
  // card "Estado de cuenta" y el botón "Cobrar ahora" mostraban la deuda de una
  // factura que ya no se debe. Los DRAFT SÍ suman a propósito: en la ficha son
  // facturas en curso y son justo lo que `openChargeShortcut` prioriza cobrar.
  // v18 (t5 de la v17, m1): la regla vive en `lib/dinero/debe-de-la-ficha.ts` (el porqué, allí) y la usa
  // también «Debe hoy» del detalle de la cita (`debeDelPaciente`): las dos cifras son siempre la misma.
  const { totalPlan, totalPaid, totalBalance } = useMemo(() => {
    return (invoices as any[])
      .filter((inv) => cuentaEnElDebeDeLaFicha(inv))
      .reduce(
        (acc, inv) => ({
          totalPlan:    acc.totalPlan    + (inv.total   ?? 0),
          totalPaid:    acc.totalPaid    + (inv.paid    ?? 0),
          totalBalance: acc.totalBalance + (inv.balance ?? 0),
        }),
        { totalPlan: 0, totalPaid: 0, totalBalance: 0 },
      );
  }, [invoices]);
  const pctPaid  = totalPlan > 0 ? Math.round((totalPaid / totalPlan) * 100) : 0;
  // 26-oct (Rafael): de una nota de plan solo se debe lo hecho menos lo pagado, y de ortodoncia
  // «Precio total a plazos» lo vencido. La cabecera Y «Estado de cuenta» (v7, QA de t12: pintaba en rojo
  // el saldo entero de la nota) dicen lo que se debe de verdad, lo mismo que Pacientes, Caja y la cuenta
  // del plan; lo que aún no se debe va aparte, y lo pagado de más sobre lo hecho es saldo a favor. Se
  // relee cuando cambian las facturas Y cuando cambian las cuentas de los planes («marcar hecho» no
  // cambia ninguna factura, pero sí lo que se debe — t5, N1).
  const { total: aunNoSeDebe, adelanto: adelantoEnPlanes, adelantoCuotas: adelantoEnPlanesConCuotas, cuotas: cuotasPorVencer, porFactura: aunNoSeDebePorFactura, listo: montosListos, fallo: montosFallo, intentoFallido: montosIntentoFallido, reintentar: reintentarMontos } = useLoQueAunNoSeDebe(
    patient.id,
    canViewBilling && (totalBalance > 0 || totalPaid > 0),
    `${refrescoCuentas}|${planesDelServidor.map((p: any) => p.id + p.updatedAt).join(",")}|` +
      (invoices as any[]).map((inv) => `${inv.id}:${inv.balance}:${inv.paid}:${inv.status}`).join(","),
  );
  const saldoQueSeDebe = debeDeLaFicha(totalBalance, aunNoSeDebe);
  // ws1-t11 (28-nov, «los montos no cambian según la pantalla»): hasta que «lo que aún no se debe» es el
  // de las facturas de ahora, NINGÚN lugar de la ficha pinta lo que se debe (cabecera, Estado de cuenta,
  // Resumen, Facturación, el punto rojo del menú, «Cobrar hoy»): sale «…». Antes pintaban el saldo entero
  // y segundos después lo que se debe, y quien miraba antes o después veía otro número.
  const saldoParaPintar: number | null = montosListos ? saldoQueSeDebe : null;
  // arreglos1 (M1 de t12): si la lectura falla tras sus reintentos, no se espera para siempre: la cabecera
  // cobra SIN cifra (la factura con saldo, o «Cobrar hoy») y los «Estado de cuenta» dicen «—» + «Reintentar».
  const montosCargando = !montosListos && !montosFallo;
  // v8 (revisión t5 de la v7, V1): lo pagado por adelantado de un plan NO es saldo a favor (eso es solo el
  // libro `patient_credits`, lo que se descuenta de la siguiente factura): es parte de lo por hacer que ya
  // está pagada. «Además, $X por hacer» = lo por hacer COMPLETO (el «Por hacer» de la Cuenta del plan) y
  // aparte «Pagado por adelantado: $Y» (v14, el mismo rótulo que la Cuenta del plan).
  // v12 (t5, m1): con cuotas acordadas manda la mensualidad (v10): sus cuotas por vencer van aparte
  // («Además, $X de cuotas que aún no vencen») y sin «ya pagados»; el adelanto ya no las cuenta.
  const porHacerCompleto = Math.round((aunNoSeDebe - cuotasPorVencer + adelantoEnPlanes) * 100) / 100;
  // v15 (t5 de la v14, M1, opción b): «Pagado por adelantado» suma también el adelanto de las notas CON
  // cuotas (lo que la tarjeta dice como «Pagado por adelantado»). Solo aquí: lo por hacer de arriba sigue
  // sin él, y las cuotas que aún no vencen son lo que FALTA pagar, así que nada se cuenta dos veces.
  const pagadoPorAdelantado = Math.round((adelantoEnPlanes + adelantoEnPlanesConCuotas) * 100) / 100;
  // ws1-t2 (F3 de la auditoría BEVADENT: «Total tratamiento $700 · 100% cubierto» con un plan de
  // $900): lo de arriba suma FACTURAS. El costo de los planes ACTIVOS va aparte, para que el
  // «Estado de cuenta» enseñe plan y facturado sin mezclarlos.
  const totalPlanesActivos = useMemo(
    () => (treatments as any[])
      .filter((p) => p?.status === "ACTIVE")
      .reduce((suma, p) => suma + (Number(p?.totalCost) || 0), 0),
    [treatments],
  );
  // Cobros ya timbrados ante el SAT — el card "Estado de cuenta" los marca con
  // ✓ "Facturado". Las canceladas quedan fuera (igual que en los totales): su
  // CFDI, si existe, corresponde a una factura anulada.
  const stampedInvoices = useMemo(
    () => (invoices as any[])
      .filter((inv) => inv.cfdiUuid && !isVoidedInvoice(inv))
      .map((inv) => ({ id: inv.id, invoiceNumber: inv.invoiceNumber, total: inv.total ?? 0 })),
    [invoices],
  );

  // v18 (t5 de la v17, m2): la cita elegida en «Hecho» para escribir su nota («Marcar y escribir la nota»).
  // «Nueva consulta» (dental) la liga a esa cita; se olvida al guardar la nota o con «Quitar».
  const [citaParaLaNota, setCitaParaLaNota] = useState<CitaElegidaParaLaNota | null>(null);
  function handleRecordSaved(record: any) {
    setCitaParaLaNota(null);
    // ws1-t8 (revisión de ws1-t9, fallo 1): con la consulta abierta, «Guardar consulta» escribe en el borrador
    // de la cita (mismo id): se reemplaza en la lista en vez de duplicarlo, y si quedó firmado, «Completar
    // consulta» ya no le manda encima el SOAP vacío de la barra.
    setRecords(prev => [record, ...prev.filter((r: any) => r.id !== record?.id)]);
    if (record?.id && record?.specialtyData?.status === "SIGNED") {
      notaFirmadaDeLaConsultaRef.current = record.id;
      setNotaDeLaConsultaFirmada(true);
    }
    if (record?.draftInvoice) {
      setInvoices(prev => [{ ...record.draftInvoice, payments: [] }, ...prev]);
      router.refresh();
    }
    // C-78 (auditoría de uso): el formulario ya avisó («Expediente dental guardado»…); aquí no se repite.
    setTab("resumen");
  }

  const handleRecordUpdated = useCallback((updated: any) => {
    setRecords(prev => prev.map(r => r.id === updated.id ? { ...r, ...updated } : r));
    setExpandedConsultas(prev => {
      const next = new Set(prev);
      next.delete(updated.id);
      return next;
    });
  }, []);

  // Sincroniza SOLO el aiAssist de una consulta en el estado local, SIN colapsar la
  // fila (a diferencia de handleRecordUpdated). Así, al re-expandir la consulta el
  // panel de IA re-deriva de un prop fresco y la cajita morada no se borra/resucita.
  const handleAiAssistChange = useCallback((recordId: string, aiAssist: any) => {
    setRecords(prev => prev.map(r => (r.id === recordId ? { ...r, aiAssist } : r)));
  }, []);

  const openNewAppointmentForPatient = useCallback(() => {
    openNewAppointment({
      initialPatient: { id: patient.id, name: `${patient.firstName} ${patient.lastName}`.trim() },
      openAgendaAfter: false,
      onCreated: () => {
        router.refresh();
      },
    });
  }, [openNewAppointment, patient.id, patient.firstName, patient.lastName, router]);

  // ws1-t1 (F7): «Reagendar próxima» abre la próxima cita para MOVERLA (la misma ventana de la agenda). Antes
  // abría «Nueva cita» en blanco y recepción acababa con dos citas. Sin cita por delante —o sin permiso para
  // moverla— abre «Nueva cita» prellenada con el doctor, el consultorio y el motivo de su última cita.
  const tratanteId: string | null = orthoData?.plan?.treatingDoctorId ?? patient.primaryDoctorId ?? null;
  const reagendarProxima = useCallback(() => {
    const ahora = new Date();
    const cita = citaParaReagendar(appointments, ahora, zonaClinica);
    if (cita && agendaCitas && citaAbrible(cita.status, agendaCitas.permisos)) {
      if (rediseno) setCitaAbiertaId(cita.id);
      else setCitaMoverId(cita.id);
      return;
    }
    openNewAppointment({
      initialPatient: { id: patient.id, name: `${patient.firstName} ${patient.lastName}`.trim() },
      ...prellenadoDeNuevaCita(appointments, { ahora, tratanteId }),
      openAgendaAfter: false,
      onCreated: () => router.refresh(),
    });
  }, [appointments, zonaClinica, agendaCitas, rediseno, openNewAppointment, patient.id, patient.firstName, patient.lastName, tratanteId, router]);
  const prestadoParaMover = useMemo(
    () =>
      agendaCitas
        ? {
            timezone: agendaCitas.timezone,
            doctors: agendaCitas.doctors,
            resources: agendaCitas.resources,
            onGuardada: () => router.refresh(),
            // ws1-t11 (M2): un DOCTOR no pasa su propia cita a «Sin doctor».
            userRole: currentUser.role,
            userId: currentUser.id,
          }
        : null,
    [agendaCitas, router, currentUser.role, currentUser.id],
  );
  const citaParaMover = useMemo(
    () =>
      dtoParaMoverCita(
        citaMoverId ? appointments.find((a: any) => a.id === citaMoverId) ?? null : null,
        { id: patient.id, nombre: `${patient.firstName} ${patient.lastName}`.trim() },
      ),
    [citaMoverId, appointments, patient.id, patient.firstName, patient.lastName],
  );

  const fullName = `${patient.firstName} ${patient.lastName}`;
  const ageNum = ageFromDob(patient.dob);
  const genderLabel = patient.gender === "M" ? "Masculino" : patient.gender === "F" ? "Femenino" : "Otro";
  const completedCount = appointments.filter(a => a.status === "COMPLETED").length;
  // ws1-t1 (N-41): el número de la pestaña Citas no cuenta las canceladas (se siguen listando, con su etiqueta).
  const citasVivas = citasQueCuentan(appointments);

  const tabCounts: Record<string, number | undefined> = {
    historia: records.length,
    agenda: citasVivas, // ws1-t1 (N-41): sin canceladas
    facturacion: invoices.length,
    fotos: fotosCount,
  };

  // ─── Consulta activa (audit Opción C ajustes 2, 5 y 6) ─────────────
  const consultAppointmentId = searchParams.get("appointment");
  const activeAppointment = useMemo(
    () => {
      if (!consultAppointmentId || consultClosed) return null;
      const appt =
        appointments.find((a: any) => a.id === consultAppointmentId) ?? null;
      // Una consulta solo está ACTIVA mientras la cita siga IN_PROGRESS. Si ya
      // se completó/canceló en cualquier superficie (agenda, otra pestaña), el
      // perfil NO debe seguir mostrando el ConsultBar aunque el query param
      // ?appointment= persista en la URL (p. ej. al navegar desde "Cobrar").
      if (!appt || appt.status !== "IN_PROGRESS") return null;
      return appt;
    },
    [consultAppointmentId, consultClosed, appointments],
  );
  const isConsultActive = activeAppointment !== null;

  // Al ACTIVARSE la consulta, la ficha se planta en la pantalla con la que se
  // atiende. Hace falta un efecto además del `initialTab` porque los dos
  // "Iniciar consulta" de la propia ficha (hero y Ortodoncia) solo empujan
  // `?appointment=` sin remontar el componente, así que el estado inicial de
  // `tab` ya pasó. Con `?tab=` explícito en la URL manda la URL.
  const activeApptId = activeAppointment?.id ?? null;
  const consultaConHoja = atiendeConLaHoja(activeAppointment);
  const consultLanding = consultLandingPermitido(consultLandingTab(clinicCategory));
  const landedForApptRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeApptId) {
      landedForApptRef.current = null;
      return;
    }
    if (landedForApptRef.current === activeApptId) return;
    landedForApptRef.current = activeApptId;
    if (tabFromUrl) return;
    // ws1-t8 (mejora 3b): la cita de ortodoncia cae en Ortodoncia con su hoja abierta, ligada a ESTA cita
    // (citaEnCursoId); al firmarla adopta la nota de la consulta y la cierra.
    if (consultaConHoja && consultLandingPermitido(TAB_ORTODONCIA)) {
      setTab(TAB_ORTODONCIA);
      setAbrirControlOrto(true);
      return;
    }
    if (!consultLanding) return;
    setTab(consultLanding);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeApptId, tabFromUrl, consultLanding, consultaConHoja]);

  const [clinicalNoteId, setClinicalNoteId] = useState<string | null>(null);
  const notaFirmadaDeLaConsultaRef = useRef<string | null>(null);
  // v7 (QA de t12): con qué guarda «Nueva consulta» (dental) lo escrito y no guardado; lo registra el
  // formulario mientras está montado. «Completar consulta» lo llama antes de cerrar la cita.
  const guardarConsultaAbiertaRef = useRef<((barra?: MotivoEnLaBarra) => Promise<"guardada" | "vacia" | "fallo">) | null>(null);
  const registrarGuardadoDeConsulta = useCallback((guardar: ((barra?: MotivoEnLaBarra) => Promise<"guardada" | "vacia" | "fallo">) | null) => {
    guardarConsultaAbiertaRef.current = guardar;
  }, []);
  // C-65 (auditoría de uso): con la nota de la consulta ya firmada no se enseña el SOAP vacío para «firmar» otra vez.
  const [notaDeLaConsultaFirmada, setNotaDeLaConsultaFirmada] = useState(false);
  const txConsultaFirmada = useTextosConsultaFirmada();
  const [completandoConsulta, setCompletandoConsulta] = useState(false);
  const [soapDraft, setSoapDraft] = useState<SoapDraft>({
    subjective: "",
    objective: "",
    assessment: "",
    plan: "",
    attachments: [],
  });

  // Al activarse la consulta, crear (o reutilizar) el draft note en server.
  useEffect(() => {
    if (!isConsultActive || !activeAppointment) return;
    if (clinicalNoteId) return;
    let cancelled = false;

    (async () => {
      try {
        const res = await fetch("/api/clinical-notes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            patientId: patient.id,
            appointmentId: activeAppointment.id,
            doctorId: activeAppointment.doctorId ?? undefined,
          }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error ?? "create_failed");
        }
        const data = await res.json();
        if (cancelled) return;
        setClinicalNoteId(data.note.id);
        // Hidrata el draft con cualquier contenido previo (por si recargó la página).
        const note = data.note;
        if (note.subjective || note.objective || note.assessment || note.plan) {
          setSoapDraft((d) => ({
            subjective: note.subjective ?? d.subjective,
            objective: note.objective ?? d.objective,
            assessment: note.assessment ?? d.assessment,
            plan: note.plan ?? d.plan,
            attachments: note.specialtyData?.attachments ?? d.attachments,
          }));
        } else if (pediatricsData) {
          // Pre-fill pediátrico cuando es la primera vez que se abre la nota
          // y aplica el módulo Pediatría (spec §4.B.9). Solo se inserta si
          // el subjective está vacío para no pisar contenido del doctor.
          const latestFrankl = pediatricsData.behaviorHistory.find(
            (b) => b.scale === "frankl" && !b.deletedAt,
          );
          const activeHabits = pediatricsData.oralHabits
            .filter((h) => !h.deletedAt && !h.endedAt)
            .map((h) => h.habitType.replace(/_/g, " "));
          const prefill = buildPediatricSoapPrefill({
            ageFormatted: pediatricsData.ageFormatted,
            latestFranklValue: latestFrankl?.value ?? null,
            activeHabits,
            cambraCategory: (pediatricsData.latestCambra?.category as any) ?? null,
            cambraRecallMonths: pediatricsData.latestCambra?.recommendedRecallMonths ?? null,
          });
          if (prefill) {
            setSoapDraft((d) => d.subjective.trim().length === 0 ? { ...d, subjective: prefill } : d);
          }
        } else if (endoSoapPrefill) {
          // Pre-fill endodóntico cuando hay tratamiento activo o diagnóstico
          // AAE registrado para el paciente. Spec Endo §10.2. Solo aplica si
          // los 4 campos están vacíos para no pisar contenido del doctor.
          setSoapDraft((d) => {
            const allEmpty =
              !d.subjective.trim() &&
              !d.objective.trim() &&
              !d.assessment.trim() &&
              !d.plan.trim();
            if (!allEmpty) return d;
            return {
              ...d,
              subjective: endoSoapPrefill.subjective,
              objective: endoSoapPrefill.objective,
              assessment: endoSoapPrefill.assessment,
              plan: endoSoapPrefill.plan,
            };
          });
        }
      } catch (err) {
        toast.error(           mensajeDeError(err, t, { porDefecto: t("patients.consult.draftCreateFailed") }),
        );
      }
    })();

    return () => { cancelled = true; };
  }, [isConsultActive, activeAppointment, clinicalNoteId, patient.id]);

  const handleSaveDraft = useCallback(async (d: SoapDraft) => {
    setSoapDraft(d);
    if (!clinicalNoteId) return;
    try {
      await fetch(`/api/clinical-notes/${clinicalNoteId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subjective: d.subjective,
          objective: d.objective,
          assessment: d.assessment,
          plan: d.plan,
        }),
      });
    } catch {
      /* el editor maneja su propio toast si fuera crítico; auto-save silencioso */
    }
  }, [clinicalNoteId]);

  const handleAttach = useCallback(
    async (file: File): Promise<{ id: string; name: string; mime: string } | null> => {
      if (!clinicalNoteId) return null;
      try {
        // Subir vía /api/xrays (endpoint existente para uploads de paciente).
        const formData = new FormData();
        formData.append("file", file);
        formData.append("patientId", patient.id);
        formData.append("category", file.type.startsWith("image/") ? "PHOTO_INTRAORAL" : "OTHER");
        const upRes = await fetchSubidaRadiografia(formData);
        if (!upRes.ok) {
          const body = await upRes.json().catch(() => ({}));
          throw new Error(body.error ?? "upload_failed");
        }
        const uploaded = await upRes.json();

        // Vincular a la nota.
        const linkRes = await fetch(`/api/clinical-notes/${clinicalNoteId}/attach`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fileId: uploaded.id }),
        });
        if (!linkRes.ok) {
          const body = await linkRes.json().catch(() => ({}));
          throw new Error(body.error ?? "attach_failed");
        }
        toast.success(t("patients.attach.success"));
        return {
          id: uploaded.id,
          name: uploaded.name ?? file.name,
          mime: uploaded.mimeType ?? file.type,
        };
      } catch (err) {
        toast.error(mensajeDeError(err, t, { porDefecto: t("patients.attach.failed") }));
        return null;
      }
    },
    [clinicalNoteId, patient.id],
  );

  // v8 (revisión t5 de la v7, V2): una sola a la vez. «Completar consulta», la X, el botón de la nota firmada y
  // el SOAP llaman aquí; desde la v7 antes de `/complete` va el guardado entero del formulario (segundos), y un
  // segundo clic en ese rato firmaba el borrador sin lo del formulario o lo guardaba dos veces (otra nota
  // suelta y otro borrador de cobro). La ref corta en seco; el estado desactiva los botones mientras corre.
  // v9 (revisión t5 de la v8, observación 1): `fetch` no tiene tope; una petición que no contesta dejaba
  // «Completar» y la X desactivados hasta recargar. Pasado `TOPE_COMPLETAR_CONSULTA_MS` la guardia se suelta y
  // se avisa (el guardado del formulario en curso se sigue reutilizando: no se duplica la nota).
  const completandoConsultaRef = useRef(false);
  const handleEndConsult = useCallback(async (draft?: SoapDraft) => {
    if (completandoConsultaRef.current) return;
    completandoConsultaRef.current = true;
    setCompletandoConsulta(true);
    let tope: ReturnType<typeof setTimeout> | undefined;
    try {
      const resultado = await Promise.race([
        cerrarConsultaRef.current(draft).then(() => "listo" as const),
        new Promise<"tarda">((resolver) => { tope = setTimeout(() => resolver("tarda"), TOPE_COMPLETAR_CONSULTA_MS); }),
      ]);
      if (resultado === "tarda") toast.error(t("patients.consult.completeSlow"), { duration: 10000 });
    } finally {
      if (tope) clearTimeout(tope);
      completandoConsultaRef.current = false;
      setCompletandoConsulta(false);
    }
  }, [t]);
  const cerrarConsultaRef = useRef<(draft?: SoapDraft) => Promise<void>>(async () => {});

  // C-65 (segunda auditoría): `draft` = lo que el SOAP manda al pulsar «Firmar y completar». Sin él se leía el estado
  // de React aún sin actualizar y, pulsando justo al pegar el texto, se firmaba vacío (422 la primera vez).
  const cerrarConsulta = useCallback(async (draft?: SoapDraft) => {
    if (!activeAppointment) {
      setConsultClosed(true);
      return;
    }
    try {
      // Guarda el draft final si aún no se persistió (debounce pendiente). Si la nota de la consulta ya se
      // guardó firmada desde «Nueva consulta», no se toca (una nota firmada no se edita).
      const borrador = draft ?? soapDraft;
      // v7 (QA de t12): lo escrito en «Nueva consulta» (Motivo, Exploración…) sin pulsar «Guardar consulta» no
      // llegaba a ninguna nota y el servidor contestaba «La nota de la consulta está vacía». Se guarda primero,
      // igual que con el botón (adopta el borrador de esta cita y lo firma). Antes se manda lo de la barra a
      // ese borrador para que el servidor lo junte con lo de la consulta y no se pierda nada.
      const guardarConsulta = guardarConsultaAbiertaRef.current;
      if (guardarConsulta) {
        const conTextoEnLaBarra = !!(borrador.subjective.trim() || borrador.objective.trim() || borrador.assessment.trim() || borrador.plan.trim());
        let barraEnLaNota = false;
        if (clinicalNoteId && conTextoEnLaBarra && notaFirmadaDeLaConsultaRef.current !== clinicalNoteId) {
          const r = await fetch(`/api/clinical-notes/${clinicalNoteId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ subjective: borrador.subjective, objective: borrador.objective, assessment: borrador.assessment, plan: borrador.plan }),
          }).catch(() => null);
          barraEnLaNota = !!r?.ok;
        }
        // v8 (t5, V3): el motivo o el diagnóstico que la barra ya dejó en la nota cuenta para el formulario (en
        // «Nueva consulta» la barra está oculta y el aviso «escribe el motivo» parecía falso).
        const motivoODiagnostico = barraEnLaNota && !!(borrador.subjective.trim() || borrador.assessment.trim());
        // «fallo»: el formulario ya dijo qué falta (p. ej. el motivo); la consulta sigue abierta.
        if ((await guardarConsulta({ motivoODiagnostico })) === "fallo") return;
      }
      // C-65 (segunda auditoría): «Guardar consulta» firma OTRO registro (el expediente de la consulta), no el
      // borrador SOAP de la barra. Con esa nota ya firmada, se cierra la cita con ELLA (el servidor no la vuelve a
      // firmar) y el borrador SOAP vacío se quita; antes se mandaba a firmar el borrador vacío → 422.
      const notaFirmada = notaFirmadaDeLaConsultaRef.current;
      const borradorVacio = !borrador.subjective.trim() && !borrador.objective.trim() && !borrador.assessment.trim() && !borrador.plan.trim();
      if (clinicalNoteId && notaFirmada && notaFirmada !== clinicalNoteId && borradorVacio) {
        await fetch(`/api/clinical-notes/${clinicalNoteId}`, { method: "DELETE" }).catch(() => null);
      } else if (clinicalNoteId && notaFirmada !== clinicalNoteId) {
        await fetch(`/api/clinical-notes/${clinicalNoteId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            subjective: borrador.subjective,
            objective: borrador.objective,
            assessment: borrador.assessment,
            plan: borrador.plan,
          }),
        });
      }
      // ws1-t8 (revisión de ws1-t9, fallo 2): la hoja de control de hoy ya se firmó «sin cita» (antes de abrir
      // esta consulta). Esa hoja ES la nota de la visita: se liga a esta cita y la cierra, sin pedir otra nota.
      // Si en la consulta se escribió una nota propia, la cita no se cierra ahí y sigue el camino de siempre.
      const planOrto = orthoData?.plan?.id ?? null;
      if (planOrto && hojaFirmadaDeHoy(orthoRedesignVM?.treatmentCards ?? [])) {
        const ligada = await ligarControlFirmadoDeHoy(planOrto, activeAppointment.id).catch(() => null);
        if (ligada && !isFailure(ligada) && ligada.data.citaCerrada) {
          toast.success(textosFirma.hojaFirmadaLigadaYCitaCerrada);
          marcarEstadoDeCita(activeAppointment.id, "COMPLETED");
          setConsultClosed(true);
          setClinicalNoteId(null);
          const params = new URLSearchParams(searchParams.toString());
          params.delete("appointment");
          const qs = params.toString();
          router.replace(qs ? `?${qs}` : window.location.pathname);
          router.refresh();
          return;
        }
      }
      // Completa cita + firma nota + crea snapshot odontograma + diff →
      // suggestedTreatments en respuesta (transacción server-side).
      const res = await fetch(`/api/appointments/${activeAppointment.id}/complete`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // C-65: con la nota de la consulta ya firmada, la cita se cierra con esa (no con el borrador vacío).
          clinicalNoteId: (notaFirmada && notaFirmada !== clinicalNoteId ? notaFirmada : clinicalNoteId) ?? undefined,
          signNote: true,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        // F-2 (tercera auditoría): el motivo real («reason»), no el código genérico de estado.
        throw new Error(body.reason ?? body.error ?? "complete_failed");
      }
      const data = await res.json().catch(() => ({}));
      // rev1 (M1): decir lo que de verdad pasó con la nota. Si la cerró otra persona, la nota queda pendiente
      // de la firma de su doctor; sin nota, la cita se cerró sin nota.
      toast.success(
        data.notaPendienteDeFirma
          ? t("patients.consult.completedPending", { doctor: data.notaDoctorNombre || "—" })
          : data.signed || data.clinicalNoteId
            ? t("patients.consult.completedSigned")
            : t("patients.consult.completedNoNote"),
      );
      // ws1-t8 (revisión final de ortodoncia, fallo 5): la cabecera («Próxima cita … · Iniciar consulta») seguía con
      // la cita recién completada hasta recargar. El servidor ya la cerró: se pinta al momento, como al cancelar.
      marcarEstadoDeCita(activeAppointment.id, "COMPLETED");
      setCitaTerminada(activeAppointment.id);
      // Si el server detectó tratamientos, abrir el modal de facturación. ws1-t12 · fase 2 («Hoy en el
      // sillón»): también con un plan activo, para marcar lo que se hizo de él (el modal lee sus filas
      // y se cierra solo si no hay nada que decidir).
      const suggested: SuggestedTreatment[] = data.suggestedTreatments ?? [];
      const conPlanActivo = canViewTreatments && treatments.some((p: any) => p.status === "ACTIVE");
      if (suggested.length > 0 || conPlanActivo) {
        setTreatmentsModal({
          open: true,
          appointmentId: activeAppointment.id,
          treatments: suggested,
          consultaDesde: typeof data.consultaDesde === "string" ? data.consultaDesde : null,
        });
      }
    } catch (err) {
      toast.error(mensajeDeError(err, t, { porDefecto: t("patients.consult.completeFailed") }));
      return;
    }
    setConsultClosed(true);
    setClinicalNoteId(null);
    const params = new URLSearchParams(searchParams.toString());
    params.delete("appointment");
    const qs = params.toString();
    router.replace(qs ? `?${qs}` : window.location.pathname);
    router.refresh();
  }, [activeAppointment, clinicalNoteId, soapDraft, searchParams, router, orthoData?.plan?.id, orthoRedesignVM?.treatmentCards, textosFirma, marcarEstadoDeCita, canViewTreatments, treatments]);
  cerrarConsultaRef.current = cerrarConsulta;

  // ws1-t8 (ticket BEVADENT, punto 3): firmar la hoja de control de la cita en curso YA cerró la cita y su nota
  // (la hoja adoptó el borrador de esta consulta). La consulta se cierra aquí sin volver a pedir nota.
  const cerrarConsultaPorLaHoja = useCallback(
    (appointmentId: string) => {
      if (!activeAppointment || activeAppointment.id !== appointmentId) return;
      marcarEstadoDeCita(appointmentId, "COMPLETED");
      setConsultClosed(true);
      setClinicalNoteId(null);
      const params = new URLSearchParams(searchParams.toString());
      params.delete("appointment");
      const qs = params.toString();
      router.replace(qs ? `?${qs}` : window.location.pathname);
      router.refresh();
    },
    [activeAppointment, searchParams, router, marcarEstadoDeCita],
  );

  const consultDoctorName =
    activeAppointment?.doctor?.firstName
      ? `${t("patients.doctorPrefix")} ${activeAppointment.doctor.firstName} ${activeAppointment.doctor.lastName ?? ""}`.trim()
      : null;

  // El módulo Ortodoncia rediseño usa max-width 1920px (mockup verbatim:
  // viewport 1920+ aprovechado con sub-sidebar + sections + right rail).
  // Otros tabs usan 1760 para aprovechar monitores grandes sin estirar laptops
  // (que no llegan a ese ancho, así que ahí no cambia nada).
  const isOrthoTab = tab === "ortodoncia" && Boolean(orthoRedesignVM);
  // Con el rediseño, la ficha entera (menú pegajoso, migas) mide lo mismo en
  // todas las pestañas: el salto a 1920 al entrar en Ortodoncia movía el menú
  // de sitio. El módulo se acomoda por contenedor, así que nada se esconde.
  const outerMaxWidth = isOrthoTab && !rediseno ? 1920 : 1760;

  // El rail derecho (Estado de cuenta + reglas automáticas + WhatsApp) solo
  // aporta en las vistas administrativas/financieras. En el resto (imagen,
  // documentos, expediente, especialidades) le roba ancho al contenido —Rafael
  // lo quiere fuera para que Fotos clínicas y Radiografías respiren. Fuera de
  // este whitelist NO renderizamos el rail y el grid colapsa a 2 columnas vía
  // `layoutWide`, así el contenido usa el ancho completo sin dejar el hueco de
  // 320px+gap del tercer track.
  const RAIL_TABS = ["resumen", "agenda", "presupuestos", "facturacion"];
  // Con el rediseño, RESUMEN se queda sin rail: «Estado de cuenta» es una de
  // las cinco tarjetas que pidió Rafael, y tenerlo además en la columna de la
  // derecha era la misma cifra dos veces en el mismo alto de pantalla. Los
  // otros tres tabs con rail lo conservan igual.
  const showRail = RAIL_TABS.includes(tab) && !(rediseno && tab === "resumen");

  // El contenedor de abajo fija el margen lateral de la ficha ENTERA (hero,
  // barra de secciones y contenido), así que es el único sitio donde hay que
  // contemplar el recorte de pantalla: en iPhone horizontal el notch/isla se
  // come ~44px de un lado y con 28px pelados el primer chip de la tab bar y el
  // borde del hero quedaban debajo. Sin recorte, env(...) vale 0 y manda el 28.
  return (
    <>
    {/* ws1-t11 — «¿Quién atiende la consulta?» de una cita «Sin doctor» (va en un portal). */}
    {pedirDoctor.dialogo}
    <div
      // Con el rediseño encendido, este contenedor es la RAÍZ: de aquí cuelgan
      // la tipografía (Instrument Sans, la misma instancia que el menú nuevo) y
      // los tokens `--pr-*`, que se heredan hacia las reglas del rediseño que
      // viven en otros módulos CSS. Apagado, `undefined`: ni una clase de más.
      className={rediseno ? CLASES_REDISENO : undefined}
      style={{
        padding: "20px 28px 28px",
        paddingLeft: "max(28px, env(safe-area-inset-left))",
        paddingRight: "max(28px, env(safe-area-inset-right))",
        maxWidth: outerMaxWidth,
        margin: "0 auto",
      }}
    >
      {cancelarCita.elemento}
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--text-3)", marginBottom: 12 }}>
        <Link href="/dashboard/patients" className="inline-flex items-center gap-1 rounded-md text-[var(--text-3)] no-underline transition-colors duration-150 hover:text-[var(--text-1)] focus-visible:outline-none focus-visible:[box-shadow:var(--ring)]">
          <ArrowLeft size={12} strokeWidth={1.75} aria-hidden /> {t("patients.breadcrumb.patients")}
        </Link>
        <span style={{ color: "var(--text-4)" }}>/</span>
        <span style={{ color: "var(--text-1)", fontWeight: 500 }}>{fullName}</span>
        {/* La exportación HL7 CDA R2 (NOM-024) ya no vive aquí: era el botón
            más visible de toda ficha y nadie sabía qué era. Está en «Más
            acciones del paciente» (⋯ de la cabecera, hero-card.tsx) como
            «Exportar expediente (formato HL7)», con la misma acción. */}
      </div>

      {/* Hero card permanente — audit Opción C ajuste 1.
          En tab Ortodoncia se reemplaza por PatientHeaderG16 (rendered
          inside OrthodonticsRedesignClient) — evita doble header. */}
      {tab !== "ortodoncia" && (
        <HeroCard
          patient={{
            id: patient.id,
            firstName: patient.firstName,
            lastName: patient.lastName,
            patientNumber: patient.patientNumber,
            gender: patient.gender ?? "",
            dob: patient.dob ?? null,
            phone: patient.phone ?? null,
            email: patient.email ?? null,
            bloodType: patient.bloodType ?? null,
            status: patient.status ?? "ACTIVE",
            allergies: patient.allergies ?? [],
            chronicConditions: patient.chronicConditions ?? [],
            currentMedications: patient.currentMedications ?? [],
          }}
          riskFlags={questionnaireRiskFlags}
          // ws1-t2 (12h): sin cuestionario la cabecera dice «Salud sin capturar»; con permiso del expediente es un botón.
          questionnaireStatus={questionnaireStatus}
          onAbrirCuestionario={canViewRecords ? () => setTab("cuestionario") : undefined}
          originClinicName={originClinicName}
          emergencyContact={{
            name: patient.emergencyContactName ?? null,
            phone: patient.emergencyContactPhone ?? null,
            relation: patient.emergencyContactRelation ?? null,
          }}
          nextAppointment={nextAppt ? {
            id: nextAppt.id,
            date: nextAppt.date,
            startTime: nextAppt.startTime ?? "",
            type: nextAppt.type,
            doctorName: nextAppt.doctor ? `${t("patients.doctorPrefix")} ${nextAppt.doctor.firstName} ${nextAppt.doctor.lastName}` : undefined,
          } : null}
          lastVisitDate={lastAppt?.date ?? null}
          // H19: en ortodoncia, los controles firmados (aunque no tengan cita atendida) también son visitas.
          visitCount={Math.max(completedCount, orthoRedesignVM?.visitas?.total ?? 0)}
          pendingBalance={saldoParaPintar}
          // rev2 m2 (t12): desde el PRIMER intento fallido, «Cobrar» sin cifra (se sigue reintentando por detrás).
          saldoNoCalculado={montosFallo || montosIntentoFallido}
          haySaldoDeFacturas={totalBalance > 0}
          portalUrl={portalLink}
          portalAccountStatus={portalStatus}
          invitingPortal={invitingPortal}
          onInvitePortal={invitePortal}
          onGeneratePortal={generatePortalLink}
          onEdit={() => setShowEdit(true)}
          onStartConsult={() => void iniciarConsulta()}
          motivoSinIniciar={motivoSinIniciar}
          consultaEnCurso={isConsultActive && !!activeAppointment}
          iniciandoConsulta={iniciandoCitaId !== null}
          onReschedule={reagendarProxima}
          onCharge={openChargeShortcut}
          // C-29 (auditoría de uso): sin saldo, «Cobrar» de la cabecera abre «Cobrar hoy».
          onCobrarHoy={canViewBilling ? () => setCobrarHoyAbierto(true) : undefined}
          puedeCobrar={permisosCobro?.cobrar !== false}
          canEdit={canEditPatient}
          // ws1-t5: foto de perfil. La cambia quien puede editar al paciente, y solo si es de esta
          // sede (un prestado de otra sede se ve pero no se edita, igual que el PATCH).
          fotoUrl={fotoUrl}
          puedeCambiarFoto={canEditPatient && !originClinicName}
          onFotoCambiada={setFotoUrl}
          canDelete={canDeletePatient}
          onDelete={() => setShowDelete(true)}
          canExportRecord={canExportRecord}
          onExportRecord={() => setShowExpediente(true)}
          rediseno={rediseno}
          pediatria={pediatricsData ? {
            edadMeses: pediatricsData.ageMonths,
            denticion: pediatricsData.dentition,
            cambra: pediatricsData.latestCambra?.category ?? null,
          } : null}
        />
      )}

      {/* Visibilidad restringida — señal discreta SOLO para admin (el resto del
          equipo no debería ni enterarse de que la lista existe; quien no está
          en ella nunca llega a esta página). El conteo excluye a los admins,
          que ven todo sin estar en la lista. Sin -mt-2: la subía bajo el
          borde de la tarjeta de arriba (el mismo fallo que los chips de
          pediatría). */}
      {isVisibilityAdmin && editVisibleUserIds.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-1 mb-2">
          <BadgeNew tone="warning" dot>
            <Lock size={11} style={{ marginRight: 4 }} />
            {t("shell.patientVisibility.restrictedBadge", { count: editVisibleUserIds.length })}
          </BadgeNew>
        </div>
      )}

      {/* Pediatrics — chips informativos cuando aplica el módulo (spec §1.3).
          Van dentro de la HeroCard, en la fila de alertas. Solo en Ortodoncia,
          donde la HeroCard no se pinta, quedan aquí: en su propia fila y sin
          el -mt-2 que los metía bajo el borde de la tarjeta. */}
      {pediatricsData && tab === "ortodoncia" && (
        <div className="flex flex-wrap items-center gap-2 px-1 mb-2">
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--violet-200)] bg-[var(--violet-100)] px-3 py-1 text-xs font-semibold text-[var(--violet-700)]">
            <span>{edadLegible(pediatricsData.ageMonths, t)}</span>
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-3 py-1 text-xs font-semibold capitalize">
            {t("patients.pediatrics.dentition")} {pediatricsData.dentition}
          </span>
          {pediatricsData.latestCambra ? (
            <span className={`cambra-chip cambra-chip--${pediatricsData.latestCambra.category}`}>
              <span className="cambra-chip__dot" aria-hidden />
              CAMBRA {pediatricsData.latestCambra.category}
            </span>
          ) : null}
        </div>
      )}

      {/* Barra HORIZONTAL de secciones — sustituye al quick-nav vertical.
          Va FUERA del grid a propósito: como hermano del contenedor de la
          ficha su sticky vive hasta el final del scroll (dentro del grid,
          Chrome lo clampea al contenedor y se despegaba). Se oculta ≤1024px,
          donde manda la tab bar móvil de más abajo. */}
      {rediseno ? (
        <FichaMenu
          activeTab={tab}
          onSelect={setTab}
          counts={{
            historia: records.length,
            historialConsultas: records.length,
            radiografias: filesLoaded ? files.length : undefined,
            fotos: fotosCount,
            tratamiento: treatments.length,
            agenda: citasVivas, // ws1-t1 (N-41): sin canceladas
            facturacion: invoices.length,
            implantes: implants?.length ?? 0,
          }}
          hasBalance={(saldoParaPintar ?? 0) > 0}
          pediatrics={{ state: pediatricsState, reason: PEDIATRICS_DISABLED_REASON }}
          showPeriodontics={showPeriodontics}
          showEndodontics={showEndodontics}
          showImplants={showImplants}
          showOrthodontics={showOrthodontics}
          showBilling={canViewBilling}
          showConsents={canViewConsents}
          showXrays={canViewXrays}
          showPrescriptions={canViewPrescriptions}
          showClinical={canViewRecords}
        />
      ) : (
      <PatientNavBar
        activeTab={tab}
        onSelect={setTab}
        counts={{
          historia: records.length,
          historialConsultas: records.length,
          evolucion: records.length,
          radiografias: filesLoaded ? files.length : undefined,
          fotos: fotosCount,
          tratamiento: treatments.length,
          agenda: citasVivas, // ws1-t1 (N-41): sin canceladas
          facturacion: invoices.length,
          pediatria: pediatricsData?.pendingConsents.length ?? 0,
          periodoncia: perioData?.recordsCount ?? 0,
          endodoncia: endoSummaries?.filter((s) => s.hasActiveTreatment).length ?? 0,
          implantes: implants?.length ?? 0,
          ortodoncia: orthoData?.controls.filter((c) => c.performedAt === null).length ?? 0,
        }}
        hasBalance={(saldoParaPintar ?? 0) > 0}
        pediatrics={{ state: pediatricsState, reason: PEDIATRICS_DISABLED_REASON }}
        showPeriodontics={showPeriodontics}
        showEndodontics={showEndodontics}
        showImplants={showImplants}
        showOrthodontics={showOrthodontics}
        showBilling={canViewBilling}
        showConsents={canViewConsents}
        showXrays={canViewXrays}
        showPrescriptions={canViewPrescriptions}
        showClinical={canViewRecords}
        activityCounts={activityCounts}
      />
      )}

      {/* Layout 2 columnas — contenido + rail derecho.
          El grid colapsa a 1 columna (layoutWide) en todo tab SIN rail
          (ver showRail): así el contenido ocupa el ancho completo y no queda
          el hueco del segundo track. Incluye ortodoncia (su orchestrator ya
          trae su propia RightRail) y odontograma (32 dientes a lo ancho). */}
      <div
        className={`${patientDetailStyles.layout} ${
          showRail ? "" : patientDetailStyles.layoutWide
        }`}
      >
        <div className={patientDetailStyles.mainColumn}>
          {/* Sticky context bar + SOAP editor (audit Opción C ajustes 2 y 5) */}
          {isConsultActive && activeAppointment && (
            <>
              <ConsultBar
                patientName={fullName}
                resourceName={activeAppointment.room ?? null}
                doctorName={consultDoctorName}
                startedAt={activeAppointment.startedAt ?? activeAppointment.startsAt}
                paused={consultPaused}
                onPause={() => setConsultPaused((v) => !v)}
                onComplete={() => handleEndConsult()}
                onClose={() => handleEndConsult()}
                ocupado={completandoConsulta}
              />
              {/* En "Nueva consulta" el editor de la consulta ES el
                  formulario de especialidad de abajo (odontograma, HEA,
                  antecedentes, signos, IA): apilarle el SOAP encima era lo
                  que ponía la pantalla equivocada delante. Se OCULTA, no se
                  desmonta: su autoguardado tiene 1.5s de debounce y
                  desmontarlo a media frase perdería lo tecleado. En
                  cualquier otra pestaña sigue siendo la superficie de la
                  sesión, tal cual. */}
              {/* ws1-t8 (3b): lo mismo en Ortodoncia cuando la cita se atiende con la hoja de control: la hoja ES
                  la nota de la visita (al firmarla adopta este borrador y cierra la consulta). */}
              <div style={{ display: tab === CONSULT_FORM_TAB || (tab === TAB_ORTODONCIA && consultaConHoja) ? "none" : undefined }}>
                {notaDeLaConsultaFirmada ? (
                  <div className={patientDetailStyles.notaConsultaFirmada} role="status" data-nota-consulta-firmada>
                    <span>
                      <strong>{txConsultaFirmada.titulo}</strong> {txConsultaFirmada.texto}
                    </span>
                    <button
                      type="button"
                      className={patientDetailStyles.notaConsultaFirmadaBoton}
                      disabled={completandoConsulta}
                      onClick={() => { void handleEndConsult(); }}
                    >
                      {completandoConsulta ? txConsultaFirmada.completando : txConsultaFirmada.completar}
                    </button>
                  </div>
                ) : (
                <SoapEditorInline
                  appointment={{
                    id: activeAppointment.id,
                    patientName: fullName,
                    type: activeAppointment.type,
                  }}
                  initialDraft={soapDraft}
                  onSaveDraft={handleSaveDraft}
                  onComplete={async (d) => {
                    setSoapDraft(d);
                    await handleEndConsult(d);
                  }}
                  onAttach={handleAttach}
                />
                )}
              </div>
            </>
          )}

          {/* Tab bar móvil sticky — sólo visible <1024 (donde el quick-nav
              está oculto). Patrón iOS-style: scroll horizontal con buttons
              tappables, sticky bajo el hero para que el usuario pueda
              cambiar de sección sin scrollear arriba. */}
          <div
            className={patientDetailStyles.mobileTabBar}
            role="tablist"
            aria-label={t("patients.tabs.sectionsAria")}
            // Con el rediseño el menú de arriba es el MISMO en todas las
            // pantallas —seis fijos y tres grupos, también en el teléfono—, así
            // que esta tira plana de pastillas sobraría: serían dos menús con
            // el mismo contenido, uno encima del otro.
            hidden={rediseno || undefined}
          >
            {tabs.map((tabItem) => {
              const isActive = tab === tabItem.id;
              const count = tabCounts[tabItem.id];
              const isDisabled = tabItem.disabled === true;
              return (
                <button
                  key={tabItem.id}
                  type="button"
                  role="tab"
                  id={`patient-tab-${tabItem.id}`}
                  aria-selected={isActive}
                  aria-controls={`patient-panel-${tabItem.id}`}
                  aria-disabled={isDisabled || undefined}
                  disabled={isDisabled}
                  title={isDisabled ? tabItem.disabledReason : undefined}
                  className={`${patientDetailStyles.mobileTabBtn} ${
                    isActive ? patientDetailStyles.mobileTabBtnActive : ""
                  } ${isDisabled ? patientDetailStyles.mobileTabBtnDisabled : ""}`}
                  onClick={() => { if (!isDisabled) setTab(tabItem.id); }}
                >
                  {t(tabItem.labelKey)}
                  {count !== undefined && count > 0 && (
                    <span className={patientDetailStyles.mobileTabCount}>{count}</span>
                  )}
                </button>
              );
            })}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>

          {/* ===== TAB: RESUMEN (rediseño) =====
              Las cinco tarjetas que pidió Rafael por su nombre: información
              del paciente, cobros, citas, estado de cuenta y tratamiento
              activo. La línea de tiempo pasa DEBAJO — sigue estando, pero ya
              no es lo primero y lo más grande de la portada. */}
          {tab === "resumen" && rediseno && (
            <ResumenRediseno
              patient={patient}
              finanzas={{
                total: totalPlan,
                pagado: totalPaid,
                saldo: saldoQueSeDebe,
                aunNoSeDebe: porHacerCompleto,
                pagadoDeLoPorHacer: pagadoPorAdelantado,
                cuotasPorVencer,
                credito: creditBalance,
                cargando: montosCargando, fallo: montosFallo, onReintentar: reintentarMontos,
                plan: totalPlanesActivos,
              }}
              citas={appointments}
              facturas={invoices}
              tratamientos={treatments}
              casoOrtodoncia={casoOrtodoncia}
              canViewBilling={canViewBilling}
              canEditPatient={canEditPatient}
              onCobrar={openChargeShortcut}
              onAgendar={openNewAppointmentForPatient}
              onEditar={() => setShowEdit(true)}
              onIrA={setTab}
              movimientos={
                <>
                  {showQuestionnaireWarning && (
                    <div style={{ marginBottom: 12 }}>{questionnaireBanner}</div>
                  )}
                  {/* ws1-t12 — «Movimientos recientes» ya no es la línea de tiempo
                      clínica (esa sigue en «Historia clínica»): son los cambios
                      hechos al paciente, con fecha y quién. */}
                  <MovimientosRecientes patientId={patient.id} onVerCompleto={() => setTab("movimientos")} clave={claveMovimientos} />
                  <div style={{ marginTop: 14 }}>
                    <RecentPhotosStrip
                      patientId={patient.id}
                      count={fotosCount}
                      onOpenTab={() => setTab("fotos")}
                    />
                  </div>
                </>
              }
            />
          )}

          {/* ===== TAB: RESUMEN ===== */}
          {tab === "resumen" && !rediseno && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {showQuestionnaireWarning && <div className="md:col-span-2">{questionnaireBanner}</div>}
              <div className="bg-card border border-border rounded-[var(--radius-lg)] shadow-[var(--shadow-1)] p-4 transition-all duration-200 hover:shadow-[var(--shadow-2)] hover:border-[var(--border-brand)] motion-safe:hover:-translate-y-0.5">
                <div className="flex items-center gap-2.5 mb-3">
                  <span className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand)]">
                    <ClipboardList size={15} strokeWidth={1.75} aria-hidden />
                  </span>
                  <span className="text-[15px] font-semibold text-[var(--text-1)]">{t("patients.summary.clinicalSummary")}</span>
                </div>
                <HistoriaTimeline
                  patientId={patient.id}
                  compact
                  limit={8}
                  onOpenSoap={(recordId) => {
                    const record = records.find((r) => r.id === recordId);
                    if (record) setNoteDetailOpen(record as ClinicalNote);
                  }}
                  onOpenXray={(fileId) => router.push(`/dashboard/xrays/${patient.id}?fileId=${fileId}`)}
                  onOpenAppointment={() => setTab("agenda")}
                  onOpenTreatment={() => setTab("tratamiento")}
                  onOpenReferral={() => setTab("referencias")}
                  emptyState={(() => {
                    const ageYears = ageFromDob(patient.dob);
                    const suggestion = buildEmptySuggestion({
                      ageYears,
                      isChild: Boolean(patient.isChild) || (ageYears !== null && ageYears < 18),
                      dentition: pediatricsData?.dentition,
                      hasPerioModule: perioData !== null && perioData !== undefined,
                      hasOrthoModule: !orthoSoloLectura && ((orthoData !== null && orthoData !== undefined) || orthoRedesignVM !== null),
                      hasEndoModule: endoSummaries !== null && endoSummaries !== undefined,
                      hasImplantsModule: implants !== null && implants !== undefined,
                      clinicSpecialty: specialty ?? "",
                    });
                    return (
                      <div className="rounded-[var(--radius-lg)] bg-[var(--brand-softer)] border border-[var(--border-brand)] px-4 py-6 text-center">
                        <span className="mx-auto mb-2.5 grid h-11 w-11 place-items-center rounded-2xl bg-[var(--brand-soft)] text-[var(--brand)]">
                          <Play size={18} strokeWidth={1.75} aria-hidden />
                        </span>
                        <p className="text-[13px] font-bold text-foreground mb-1">{suggestion.headline}</p>
                        <p className="text-xs text-muted-foreground mb-3.5 max-w-xs mx-auto">{suggestion.hint}</p>
                        <button
                          type="button"
                          onClick={() => setTab("expediente")}
                          style={{ background: "var(--brand-grad)" }}
                          className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-bold rounded-lg text-white shadow-[var(--shadow-1)] hover:shadow-[var(--shadow-2)] focus-visible:outline-none focus-visible:[box-shadow:var(--ring)] active:scale-[.98] motion-safe:hover:-translate-y-px transition duration-150"
                        >
                          <Play size={12} strokeWidth={1.75} aria-hidden /> {t("patients.summary.startConsult")}
                        </button>
                      </div>
                    );
                  })()}
                />
                {records[0]?.specialtyData?.periodontal && (
                  <div className="mt-3">
                    <div className="text-[11px] font-semibold text-[var(--text-3)] uppercase tracking-wide mb-2">{t("patients.summary.clinicalTrafficLight")}</div>
                    <div className="grid grid-cols-3 gap-1.5 text-[11px] font-semibold text-center">
                      <div className="bg-[var(--success-soft)] text-[var(--success-strong)] rounded-lg py-1.5"><Check size={11} strokeWidth={1.75} className="inline -mt-0.5" aria-hidden /> {t("patients.summary.hygiene")}<br/>{t("patients.summary.hygieneGood")}</div>
                      <div className="bg-[var(--warning-soft)] text-[var(--warning-strong)] rounded-lg py-1.5"><AlertTriangle size={11} strokeWidth={1.75} className="inline -mt-0.5" aria-hidden /> {t("patients.summary.caries")}<br/>{t("patients.summary.cariesModerate")}</div>
                      <div className="bg-[var(--danger-soft)] text-[var(--danger-strong)] rounded-lg py-1.5"><XIcon size={11} strokeWidth={1.75} className="inline -mt-0.5" aria-hidden /> {t("patients.summary.perio")}<br/>{records[0]?.specialtyData?.periodontal?.gingival ?? t("patients.summary.noData")}</div>
                    </div>
                  </div>
                )}

                {/* Tratamiento activo — una sola representación con progreso;
                    el detalle vive en el tab Plan de tratamiento. */}
                {(() => {
                  const activePlan = treatments.find((p: any) => p.status === "ACTIVE");
                  if (!activePlan) return null;
                  // P10 (ws1-t5): sesiones HECHAS, no creadas — la misma cuenta que la pestaña del plan.
                  const done = sesionesHechas(activePlan.sessions);
                  const pctPlan = activePlan.totalSessions > 0 ? Math.round((done / activePlan.totalSessions) * 100) : 0;
                  return (
                    <div className="mt-3 pt-3 border-t border-[var(--border-soft)]">
                      <div className="flex items-center justify-between mb-1.5">
                        <div className="text-[11px] font-semibold text-[var(--text-3)] uppercase tracking-wide flex items-center gap-1.5">
                          <Pill size={12} strokeWidth={1.75} aria-hidden /> {t("patients.summary.activeTreatment")}
                        </div>
                        <button
                          type="button"
                          onClick={() => setTab("tratamiento")}
                          className="text-[11px] font-semibold text-[var(--brand)] hover:underline rounded-[4px] focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                        >
                          {t("patients.summary.viewPlan")} →
                        </button>
                      </div>
                      <div className="text-xs font-semibold text-foreground truncate">{activePlan.name}</div>
                      <div className="flex items-center gap-3 mt-1.5">
                        <div className="flex-1 h-1.5 bg-muted rounded-full overflow-hidden">
                          <div className="h-full bg-[var(--brand)] rounded-full" style={{ width: `${pctPlan}%` }} />
                        </div>
                        <span className="text-[11px] font-bold text-muted-foreground tabular-nums">
                          {t("patients.summary.sessionsOf", { done, total: activePlan.totalSessions })}
                        </span>
                      </div>
                      {activePlan.nextExpectedDate && (
                        <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">
                          {t("patients.summary.nextSessionDate", { date: fechaPanel(activePlan.nextExpectedDate, null, locale) })}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Mini-grid de fotos clínicas recientes → tab Fotos. */}
                <div className="mt-3 pt-3 border-t border-[var(--border-soft)]">
                  <RecentPhotosStrip
                    patientId={patient.id}
                    count={fotosCount}
                    onOpenTab={() => setTab("fotos")}
                  />
                </div>
              </div>

              <div className="bg-card border border-border rounded-[var(--radius-lg)] shadow-[var(--shadow-1)] p-4 transition-all duration-200 hover:shadow-[var(--shadow-2)] hover:border-[var(--border-brand)] motion-safe:hover:-translate-y-0.5">
                <div className="flex items-center gap-2.5 mb-3">
                  <span className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-lg bg-[var(--success-soft)] text-[var(--success-strong)]">
                    <Stethoscope size={15} strokeWidth={1.75} aria-hidden />
                  </span>
                  <span className="text-[15px] font-semibold text-[var(--text-1)]">{t("patients.summary.medicalHistory")}</span>
                </div>
                {/* Ficha v3: alergias/medicamentos/crónicas viven SOLO en los
                    chips de la cabecera única — aquí quedan los datos duros. */}
                <div className="space-y-1.5 text-xs">
                  {[
                    { label: t("patients.summary.bloodType"), val: patient.bloodType || t("patients.summary.notRegistered") },
                    { label: t("patients.summary.insurance"),  val: patient.insuranceProvider || t("patients.summary.noInsurance") },
                    { label: t("common.notes"),                val: patient.notes?.slice(0, 60) || "—" },
                    { label: t("patients.summary.emergencyContact"), val: patient.emergencyContactName ? [patient.emergencyContactName, patient.emergencyContactPhone, patient.emergencyContactRelation].filter(Boolean).join(" · ") : "—" },
                  ].map(r => (
                    <div key={r.label} className="flex justify-between items-start py-1.5 border-b border-[var(--border-soft)]">
                      <span className="text-muted-foreground">{r.label}</span>
                      <span className="font-semibold text-right max-w-[55%]">{r.val}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Ficha v3 — dedupe: "Próxima cita" vive en la métrica de la
                  cabecera y "Finanzas" en el Estado de cuenta del rail
                  derecho. Una sola representación por dato. */}
            </div>
          )}

          {/* ===== TAB: CUESTIONARIO DE SALUD =====
              Las MISMAS preguntas y el mismo endpoint; cambia cómo se ven y
              cómo se guardan (un «Sí» pinta la pregunta, el botón de guardar
              deja de vivir al fondo de cuatro pantallas de scroll). */}
          {tab === "cuestionario" && (
            rediseno ? (
              <CuestionarioRediseno patientId={patient.id} onSaved={() => router.refresh()} />
            ) : (
              <HealthQuestionnaireTab patientId={patient.id} onSaved={() => router.refresh()} />
            )
          )}

          {/* ===== TAB: HISTORIA CLINICA (rediseño) =====
              El mismo contenido: la línea de tiempo entera y la bitácora de
              accesos que exige la NOM-024. La bitácora pasa a estar PLEGADA:
              es un requisito legal, no lectura diaria. */}
          {/* Sin "medicalRecord.view": el menú ya no ofrece estas pestañas, pero se
              puede llegar con un botón interno o por enlace. Aquí va solo el
              aviso, sin herramientas (ver `sinPermisoClinico`). */}
          {tab === TAB_SIN_PERMISO_CLINICO && (
            <div
              role="alert"
              data-testid="sin-permiso-clinico"
              className="bg-card border border-border rounded-xl px-5 py-10 text-center"
            >
              <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{t("patients.tabs.sinPermisoClinico")}</h2>
              <p className="mt-2 text-[13px] text-muted-foreground max-w-[460px] mx-auto">{t("patients.tabs.sinPermisoClinicoDetalle")}</p>
            </div>
          )}

          {tab === "historia" && rediseno && (
            <HistoriaRediseno
              timeline={
                <HistoriaTimeline
                  patientId={patient.id}
                  onOpenSoap={(recordId) => {
                    const record = records.find((r) => r.id === recordId);
                    if (record) setNoteDetailOpen(record as ClinicalNote);
                  }}
                  onOpenXray={(fileId) => router.push(`/dashboard/xrays/${patient.id}?fileId=${fileId}`)}
                  onOpenAppointment={() => setTab("agenda")}
                  onOpenTreatment={() => setTab("tratamiento")}
                  onOpenReferral={() => setTab("referencias")}
                />
              }
              bitacora={<PatientAuditHistory patientId={patient.id} />}
            />
          )}

          {/* ===== TAB: HISTORIA CLINICA ===== */}
          {tab === "historia" && !rediseno && (
            <div className="space-y-4">
            <div className="bg-card border border-border rounded-[var(--radius-lg)] shadow-[var(--shadow-1)] p-5">
              <div className="flex items-baseline justify-between mb-4">
                <h2 className="text-[15px] font-semibold text-[var(--text-1)]">{t("patients.history.title")}</h2>
                <p className="text-[12.5px] text-[var(--text-3)]">
                  {t("patients.history.subtitle")}
                </p>
              </div>
              <HistoriaTimeline
                patientId={patient.id}
                onOpenSoap={(recordId) => {
                  const record = records.find((r) => r.id === recordId);
                  if (record) setNoteDetailOpen(record as ClinicalNote);
                }}
                onOpenXray={(fileId) => router.push(`/dashboard/xrays/${patient.id}?fileId=${fileId}`)}
                onOpenAppointment={() => setTab("agenda")}
                onOpenTreatment={() => setTab("tratamiento")}
                onOpenReferral={() => setTab("referencias")}
              />
            </div>
            <PatientAuditHistory patientId={patient.id} />
            </div>
          )}

          {/* ===== TAB: PEDIATRÍA ===== */}
          {tab === "pediatria" && pediatricsData && (
            <PediatricsTab data={pediatricsData} />
          )}

          {/* ===== TAB: PERIODONCIA ===== */}
          {tab === "periodoncia" && perioData && (
            <PeriodonticsPatientTab data={perioData} />
          )}

          {/* ===== TAB: ENDODONCIA ===== */}
          {tab === "endodoncia" && endoSummaries && (
            <EndodonticsTab
              patientId={patient.id}
              patientName={fullName}
              summaries={endoSummaries}
            />
          )}

          {/* ===== TAB: IMPLANTES ===== */}
          {tab === "implantes" && implants && (
            <ImplantsTab
              patientId={patient.id}
              patientName={fullName}
              doctorId={currentUser.id}
              doctorName={`${currentUser.firstName} ${currentUser.lastName}`.trim()}
              doctorCedula={currentUser.cedulaProfesional ?? null}
              implants={implants}
            />
          )}

          {/* ===== TAB: ORTODONCIA =====
              Ola 0 (ws1-t1): todo el cableado vive ahora en
              OrthodonticsPatientTab (movimiento mecánico, mismo
              comportamiento) — ver REPORTE-ws1-t1.md. Esta ficha ya NO
              importa acciones ni tipos de ortodoncia directamente. */}
          {tab === "ortodoncia" && orthoSoloAdministrativo && (
            <OrtodonciaAdministrativa
              onVerCitas={() => setTab("agenda")}
              onVerCobro={canViewBilling ? openBillingTab : null}
              casoId={orthoCasoAdministrativoId}
              casos={orthoCasosAdministrativos}
              zonaHoraria={orthoZonaHoraria}
              soloLectura={orthoSoloLectura}
            />
          )}
          {tab === "ortodoncia" && !orthoSoloAdministrativo && (
            <SoloLectura activo={orthoSoloLectura}>
            <SelectorDeCasos patientId={patient.id} casos={orthoCasos} actualId={orthoData?.plan?.id ?? null} />
            <OrthodonticsPatientTab
              // Al cambiar de caso la pestaña arranca limpia (cajones y avisos del caso anterior).
              key={orthoData?.plan?.id ?? "sin-caso"}
              patient={patient}
              fullName={fullName}
              nextAppt={nextAppt}
              lastAppt={lastAppt}
              completedCount={completedCount}
              pediatricsModuleActive={pediatricsModuleActive}
              rediseno={rediseno}
              orthoData={orthoData}
              soloLectura={orthoSoloLectura}
              questionnaireStatus={questionnaireStatus}
              riskFlags={questionnaireRiskFlags}
              orthoRedesignVM={orthoRedesignVM}
              orthoRedesignBundle={orthoRedesignBundle}
              // H12: «Agendar próxima» abre directamente el alta de cita, con el
              // paciente, «Control de ortodoncia» y el doctor tratante del caso.
              onScheduleNext={() =>
                openNewAppointment({
                  initialPatient: { id: patient.id, name: `${patient.firstName} ${patient.lastName}`.trim() },
                  initialReason: TIPO_CITA_CONTROL_ORTO,
                  ...(orthoData?.plan?.treatingDoctorId ? { initialDoctorId: orthoData.plan.treatingDoctorId } : {}),
                  openAgendaAfter: false,
                  onCreated: () => router.refresh(),
                })
              }
              // ws1-t4: la pestaña abre la ventana completa de la factura del
              // caso por su cuenta (OrthodonticsRedesignClient); esto queda
              // como respaldo cuando no hay nada que cobrar o aún no carga.
              onCollect={openBillingTab}
              abrirControlAlEntrar={abrirControlOrto}
              onControlAbierto={alAbrirControlOrto}
              citaEnCursoId={activeAppointment?.id ?? null}
              citaDeLaDireccionId={consultClosed ? null : consultAppointmentId}
              onConsultaCerradaPorLaHoja={cerrarConsultaPorLaHoja}
              onIniciarConsulta={() => void iniciarConsulta()}
            />
            </SoloLectura>
          )}

          {/* ===== TAB: ODONTOGRAMA (rediseño) =====
              El mismo OdontogramV2, con el MARCO vestido (cabecera, controles,
              leyenda, paleta, panel del diente). El dibujo no se toca. */}
          {tab === "odontograma" && rediseno && (
            <OdontogramaRediseno patientId={patient.id} sesion={sesionOdontograma} />
          )}

          {/* ===== TAB: ODONTOGRAMA ===== */}
          {tab === "odontograma" && !rediseno && (
            <OdontogramV2
              patientId={patient.id}
              sesion={sesionOdontograma}
              dedupeLegend={rediseno}
              edgeScrollHint={rediseno}
            />
          )}

          {/* ===== TAB: NUEVA CONSULTA (rediseño) =====
              Los antecedentes del paciente se ENSEÑAN arriba en vez de
              volverse a pedir en un cuadro vacío. El formulario de
              especialidad es exactamente el mismo de siempre. */}
          {tab === "expediente" && rediseno && (
            <NuevaConsultaRediseno
              especialidad={formularioConsulta}
              tipos={tiposConsulta}
              onCambiarEspecialidad={cambiarTipoDeConsulta}
              onRestablecerEspecialidad={puedeRestablecerTipo ? () => setOverrideSpecialty(null) : undefined}
              antecedentes={{
                riskFlags: questionnaireRiskFlags,
                allergies: patient.allergies ?? [],
                chronicConditions: patient.chronicConditions ?? [],
                currentMedications: patient.currentMedications ?? [],
                bloodType: patient.bloodType ?? null,
              }}
              aviso={showQuestionnaireWarning ? questionnaireBanner : undefined}
              onIrACuestionario={() => setTab("cuestionario")}
              formulario={
                <>
                  {formularioConsulta === "dental"     && <DentalForm          patientId={patient.id} isChild={!!patient.isChild} onSaved={handleRecordSaved} registrarGuardado={registrarGuardadoDeConsulta} citaEnCursoId={activeAppointment?.id ?? null} citaElegida={citaParaLaNota} onQuitarCitaElegida={() => setCitaParaLaNota(null)} rediseno armarPlan={armarPlanConsulta} />}
                  {formularioConsulta === "nutrition"  && <NutritionForm       patientId={patient.id} patient={patient} onSaved={handleRecordSaved} />}
                  {formularioConsulta === "psychology" && <PsychologyForm      patientId={patient.id} sessionNum={records.length + 1} onSaved={handleRecordSaved} />}
                  {formularioConsulta === "medicine"   && <GeneralMedicineForm patientId={patient.id} onSaved={handleRecordSaved} />}
                </>
              }
            />
          )}

          {/* ===== TAB: NUEVA CONSULTA (specialty form) ===== */}
          {tab === "expediente" && !rediseno && (
            <div className="bg-card border border-border rounded-xl p-5 shadow-[var(--shadow-1)]">
              <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
                <h2 className="text-[15px] font-semibold tracking-[-0.01em]">
                  {formularioConsulta === "dental"     ? t("patients.newConsult.titleDental") :
                   formularioConsulta === "nutrition"  ? t("patients.newConsult.titleNutrition") :
                   formularioConsulta === "psychology" ? t("patients.newConsult.titlePsychology") :
                   t("patients.newConsult.titleMedicine")}
                </h2>
                <div className="flex items-center gap-2">
                  <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t("patients.newConsult.typeLabel")}</label>
                  <select
                    value={formularioConsulta}
                    onChange={(e) => cambiarTipoDeConsulta(e.target.value)}
                    className="flex h-9 rounded-lg border border-border bg-card px-3 text-xs focus:outline-none focus:ring-2 focus:ring-[var(--brand-soft)] focus:border-[var(--border-brand)]"
                  >
                    {tiposConsulta.map((tipo) => (
                      <option key={tipo.valor} value={tipo.valor}>{t(tipo.labelKey)}</option>
                    ))}
                  </select>
                  {puedeRestablecerTipo && (
                    <button
                      type="button"
                      onClick={() => setOverrideSpecialty(null)}
                      className="text-xs text-muted-foreground hover:text-foreground underline rounded-[4px] focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                      title={t("patients.newConsult.resetTitle")}
                    >
                      {t("patients.newConsult.reset")}
                    </button>
                  )}
                </div>
              </div>
              {showQuestionnaireWarning && <div className="mb-4">{questionnaireBanner}</div>}
              {formularioConsulta === "dental"     && <DentalForm          patientId={patient.id} isChild={!!patient.isChild} onSaved={handleRecordSaved} registrarGuardado={registrarGuardadoDeConsulta} citaEnCursoId={activeAppointment?.id ?? null} citaElegida={citaParaLaNota} onQuitarCitaElegida={() => setCitaParaLaNota(null)} />}
              {formularioConsulta === "nutrition"  && <NutritionForm       patientId={patient.id} patient={patient} onSaved={handleRecordSaved} />}
              {formularioConsulta === "psychology" && <PsychologyForm      patientId={patient.id} sessionNum={records.length + 1} onSaved={handleRecordSaved} />}
              {formularioConsulta === "medicine"   && <GeneralMedicineForm patientId={patient.id} onSaved={handleRecordSaved} />}
            </div>
          )}

          {/* ===== TAB: NOTA DE EVOLUCIÓN (documento con plantilla) =====
              Camino nuevo AL LADO de «Nueva consulta» (medical_records): no lo
              sustituye. Lista + crear + leer viven en el panel. */}
          {tab === "nota-evolucion" && (
            <NotaEvolucionPanel
              patientId={patient.id}
              currentUserId={currentUser.id}
              currentUserRole={currentUser.role ?? ""}
              canWrite={canEditRecords}
              // 28-nov-2026: la nota es del doctor de ESTA cita (la de la dirección), no de la sesión.
              appointmentId={searchParams.get("appointment")}
              // «Abrir» desde la bandeja «Pendientes de mi firma».
              notaInicialId={searchParams.get("nota")}
            />
          )}

          {/* ===== TAB: HISTORIAL DE CONSULTAS (expanded) ===== */}
          {tab === "historial-consultas" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{t("patients.consultHistory.title", { count: records.length })}</h2>
                <button
                  onClick={() => setTab("expediente")}
                  className="text-xs font-semibold text-[var(--brand)] hover:underline rounded-[4px] focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                >
                  {t("patients.consultHistory.newConsult")}
                </button>
              </div>

              {records.length === 0 ? (
                <div className="bg-card border border-border rounded-xl px-5 py-10 text-center text-muted-foreground">
                  {/* Sin emoji con el rediseño: la ficha usa íconos de línea
                      en todo lo demás y estos se colaban dentro del texto.
                      Las dos ramas cambiaron este mismo icono; queda el del
                      rediseño de la ficha, que es el tamaño y el grosor que
                      llevan los demás vacíos de esa pantalla. */}
                  <div className="mb-2 flex justify-center">
                    {rediseno
                      ? <ClipboardList size={28} strokeWidth={1.5} aria-hidden className="text-[var(--text-3)]" />
                      : <span className="text-3xl">📋</span>}
                  </div>
                  <div className="text-sm font-semibold">{t("patients.consultHistory.empty")}</div>
                  <button
                    onClick={() => setTab("expediente")}
                    className="text-xs text-[var(--brand)] hover:underline mt-2 inline-block rounded-[4px] focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                  >
                    {t("patients.consultHistory.registerFirst")}
                  </button>
                </div>
              ) : records.map((record: any, idx: number) => {
                const isExpanded = expandedConsultas.has(record.id);
                const noteStatus: "DRAFT" | "SIGNED" = record.specialtyData?.status ?? "DRAFT";
                const isSigned = noteStatus === "SIGNED";
                const specialtyType = record.specialtyData?.type ?? null;
                const isDental = specialtyType === "dental" || currentSpecialty === "dental";

                const visitDateLong = new Intl.DateTimeFormat("es-MX", {
                  day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit",
                }).format(new Date(record.visitDate));

                return (
                  <div key={record.id} className="bg-card border border-border rounded-xl overflow-hidden">
                    {/* Header colapsable */}
                    <button
                      type="button"
                      onClick={() => toggleConsulta(record.id)}
                      className="w-full flex items-center justify-between gap-3 px-5 py-3 border-b border-border bg-muted/30 hover:bg-muted/50 transition-colors text-left focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                      aria-expanded={isExpanded}
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-[var(--violet-100)] flex items-center justify-center text-[11px] font-bold text-[var(--violet-700)] tabular-nums">
                          {records.length - idx}
                        </div>
                        <div>
                          <div className="text-sm font-bold">{t("patients.consultHistory.consultLabel")} · {visitDateLong}</div>
                          <div className="text-[11px] text-muted-foreground">
                            {t("patients.doctorPrefix")} {record.doctor?.firstName} {record.doctor?.lastName}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
                          isSigned
                            ? "bg-[var(--success-soft)] text-[var(--success-strong)]"
                            : "bg-[var(--warning-soft)] text-[var(--warning-strong)]"
                        }`}>
                          {isSigned ? t("patients.note.signed") : t("patients.note.draft")}
                        </span>
                        <span className={`text-muted-foreground text-lg transition-transform ${isExpanded ? "rotate-180" : ""}`}>
                          ⌄
                        </span>
                      </div>
                    </button>

                    {/* Body expandido: form completo con datos pre-llenados */}
                    {isExpanded && (
                      <div className="p-5 border-t border-border bg-background">
                        {isDental ? (
                          <DentalForm
                            patientId={patient.id}
                            isChild={!!patient.isChild}
                            // También al EDITAR una consulta ya escrita: sin
                            // esto, la clínica con el diseño nuevo volvía a ver
                            // los emoji sueltos al abrir una nota vieja.
                            rediseno={rediseno}
                            initialRecord={{
                              id: record.id,
                              subjective: record.subjective ?? null,
                              objective: record.objective ?? null,
                              assessment: record.assessment ?? null,
                              plan: record.plan ?? null,
                              specialtyData: record.specialtyData ?? {},
                              aiAssist: record.aiAssist ?? null,
                            }}
                            onSaved={handleRecordUpdated}
                            onAiAssistChange={handleAiAssistChange}
                          />
                        ) : (
                          <div className="bg-amber-50 border border-amber-200 dark:bg-amber-950/30 dark:border-amber-800 rounded-lg p-4 text-sm">
                            <div className="font-semibold text-amber-800 dark:text-amber-300 mb-1">
                              {t("patients.consultHistory.editUnavailableTitle")}
                            </div>
                            <div className="text-xs text-amber-700 dark:text-amber-400">
                              {t("patients.consultHistory.editUnavailableBody")}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Footer simple: solo eliminar borrador */}
                    {!isExpanded && noteStatus === "DRAFT" && (
                      <div className="flex items-center justify-end gap-2 px-5 py-2 border-t border-border bg-muted/20">
                        <button
                          type="button"
                          onClick={() => handleDeleteRecord(record)}
                          className="text-xs font-semibold text-[var(--danger)] hover:underline rounded-[4px] focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                        >
                          {t("patients.consultHistory.deleteDraft")}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* ===== TAB: PLAN DE TRATAMIENTO ===== */}
          {tab === "tratamiento" && (() => {
            // N8 (MAPA-pacientes §9): las sesiones vienen TODAS las creadas —
            // completedAt null = agendada, no hecha. Contar sessions.length a
            // secas cuenta las creadas, no las hechas: un plan de 18 sesiones
            // creadas de una vez con 4 hechas decía "18/18" y "0 pendientes".
            // P10 (ws1-t5): ya con o sin el rediseño, igual que el Resumen
            // (antes iba detrás de la bandera; ver DECISIONES del reporte ws1-t5).
            const sessionsDone = (s: any[] | undefined) => sesionesHechas(s);
            const pendingSessionsTotal = treatments
              .filter((t: any) => t.status === "ACTIVE")
              .reduce((acc: number, t: any) => acc + Math.max(0, (t.totalSessions || 0) - sessionsDone(t.sessions)), 0);
            const activeCount = treatments.filter((t: any) => t.status === "ACTIVE").length;
            const completedCount = treatments.filter((t: any) => t.status === "COMPLETED").length;

            const COMMON_TREATMENTS = [
              t("patients.commonTreatment.bracesOrtho"),
              t("patients.commonTreatment.invisibleOrtho"),
              t("patients.commonTreatment.dentalImplant"),
              t("patients.commonTreatment.perioRehab"),
              t("patients.commonTreatment.whitening"),
              t("patients.commonTreatment.rootCanal"),
              t("patients.commonTreatment.nutritionPlan"),
              t("patients.commonTreatment.psychProgram"),
            ];

            return (
              <div className="space-y-4">
                {/* Rediseño: la misma lista con la ropa nueva. Las ventanas de
                    Nuevo/Ver/Editar plan de abajo tienen también las dos ropas:
                    con la bandera, las de `plan-tratamiento-rediseno`; sin ella,
                    las de siempre, tal cual. Mismo estado y mismos handlers. */}
                {rediseno && (
                  <PlanTratamientoRediseno
                    tratamientos={treatments}
                    puedeEditar={canEditTreatments}
                    cuentas={canViewBilling ? cuentasDePlanes.cuentas : undefined}
                    cargandoCuentas={cuentasDePlanes.cargando}
                    onCobrarPlan={canViewBilling ? () => setCobrarHoyAbierto(true) : undefined}
                    onCuentaCambio={alCambiarDineroDePlanes}
                    onCuentaNueva={cuentasDePlanes.poner}
                    patientId={patient.id}
                    puedeMarcarHecho={canEditTreatments || currentUser.role === "SUPER_ADMIN"}
                    refresco={`${refrescoCuentas}|${planesDelServidor.map((p: any) => p.id + p.updatedAt).join(",")}`}
                    // v17: «Hecho» en una cita sin nota → a escribirla. v18 (t5, m2): en «Nueva consulta» (dental), LIGADA
                    // a esa cita; solo donde ese formulario existe y quien marca puede escribir notas.
                    onEscribirNota={canEditRecords && formularioConsulta === "dental" && consultLandingPermitido(CONSULT_FORM_TAB)
                      ? (cita) => { setCitaParaLaNota(cita); setTab(CONSULT_FORM_TAB); }
                      : undefined}
                    // v17 (decisión 3): «Convertir en presupuesto» también en la tarjeta (mismo permiso que en «Ver plan»).
                    onAbrirPresupuesto={canCreateQuotes ? (q) => { setPresupuestoAbrir(q.id); setTab("presupuestos"); } : undefined}
                    usuario={{ id: currentUser.id, esDoctor: currentUser.role === "DOCTOR" }}
                    onNuevo={() => setShowNewTreatment(true)}
                    onVer={(plan) => setViewPlan(plan)}
                    onEditar={(plan) => setEditPlan(plan)}
                    onEliminar={(plan) => handleDeleteTreatment(plan)}
                    casoOrtodoncia={casoOrtodoncia}
                    onAbrirCaso={() => setTab("ortodoncia")}
                  />
                )}
                {!rediseno && (
                  <>
                    <div className="flex items-center justify-between">
                      <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{t("patients.treatment.title")}</h2>
                      {canEditTreatments && (
                        <button
                          type="button"
                          onClick={() => setShowNewTreatment(true)}
                          className="inline-flex items-center text-xs font-semibold bg-[var(--brand)] text-white px-3 h-9 rounded-lg hover:bg-[var(--violet-700)] shadow-[var(--shadow-1)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)] active:scale-[0.98]"
                        >
                          {t("patients.treatment.newTreatment")}
                        </button>
                      )}
                    </div>
    
                    {treatments.length > 0 && (
                      <div className="grid grid-cols-3 gap-2">
                        <div className="bg-[var(--brand-softer)] border border-[var(--border-brand)] rounded-xl p-3 text-center">
                          <div className="text-xl font-bold tabular-nums text-[var(--brand)]">{pendingSessionsTotal}</div>
                          <div className="text-[11px] uppercase tracking-wide text-muted-foreground mt-0.5">{t("patients.treatment.pendingSessions")}</div>
                        </div>
                        <div className="bg-[var(--success-soft)] border border-[var(--border-soft)] rounded-xl p-3 text-center">
                          <div className="text-xl font-bold tabular-nums text-[var(--success-strong)]">{activeCount}</div>
                          <div className="text-[11px] uppercase tracking-wide text-muted-foreground mt-0.5">{t("patients.treatment.active")}</div>
                        </div>
                        <div className="bg-muted border border-border rounded-xl p-3 text-center">
                          <div className="text-xl font-bold tabular-nums text-muted-foreground">{completedCount}</div>
                          <div className="text-[11px] uppercase tracking-wide text-muted-foreground mt-0.5">{t("patients.treatment.completed")}</div>
                        </div>
                      </div>
                    )}
    
                    {treatments.length === 0 ? (
                      <div className="bg-card border border-border rounded-xl px-5 py-10 text-center text-muted-foreground">
                        <Pill className="w-5 h-5 mx-auto mb-2 text-[var(--text-3)]" strokeWidth={1.75} aria-hidden="true" />
                        <div className="text-sm font-semibold">{t("patients.treatment.empty")}</div>
                        {canEditTreatments && (
                          <button
                            type="button"
                            onClick={() => setShowNewTreatment(true)}
                            className="text-xs text-[var(--brand)] hover:underline mt-2 inline-block rounded-[4px] focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                          >
                            {t("patients.treatment.createFirst")}
                          </button>
                        )}
                      </div>
                    ) : treatments.map((plan: any) => {
                      const completed = sessionsDone(plan.sessions);
                      const pct = plan.totalSessions > 0 ? Math.round((completed / plan.totalSessions) * 100) : 0;
                      const pendingThis = Math.max(0, (plan.totalSessions || 0) - completed);
                      const STATUS_CFG: Record<string,{labelKey:string;cls:string}> = {
                        ACTIVE:    { labelKey:"patients.treatmentStatus.active",    cls:"bg-[var(--success-soft)] text-[var(--success-strong)] border-transparent" },
                        COMPLETED: { labelKey:"patients.treatmentStatus.completed", cls:"bg-muted text-muted-foreground border-transparent" },
                        ABANDONED: { labelKey:"patients.treatmentStatus.abandoned", cls:"bg-[var(--danger-soft)] text-[var(--danger-strong)] border-transparent" },
                        PAUSED:    { labelKey:"patients.treatmentStatus.paused",    cls:"bg-[var(--warning-soft)] text-[var(--warning-strong)] border-transparent" },
                      };
                      const cfg = STATUS_CFG[plan.status] ?? STATUS_CFG.ACTIVE;
                      return (
                        <div
                          key={plan.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => setViewPlan(plan)}
                          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setViewPlan(plan); } }}
                          className="bg-card border border-border rounded-xl p-4 cursor-pointer shadow-[var(--shadow-1)] hover:border-[var(--border-brand)] hover:shadow-[var(--shadow-2)] transition-all w-full text-left focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                        >
                          <div className="flex items-start justify-between gap-3 mb-3">
                            <div>
                              <div className="font-bold text-sm">{plan.name}</div>
                              <div className="text-xs text-muted-foreground mt-0.5">
                                {nombreDeProfesional(plan.doctor)}
                              </div>
                              {plan.description && (
                                <div className="text-xs text-muted-foreground mt-1">{plan.description}</div>
                              )}
                            </div>
                            <div className="flex items-center gap-2 flex-shrink-0">
                              <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${cfg.cls}`}>
                                {t(cfg.labelKey)}
                              </span>
                              {canEditTreatments && (
                                <>
                                  <button type="button" onClick={(e) => { e.stopPropagation(); setEditPlan(plan); }} className="p-1.5 rounded-lg text-muted-foreground hover:text-[var(--brand)] hover:bg-[var(--brand-soft)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)]" aria-label={t("patients.treatment.editAria", { name: plan.name })} title={t("patients.treatment.editBtn")}>
                                    <Edit className="w-4 h-4" strokeWidth={1.75} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); handleDeleteTreatment(plan); }}
                                    className="p-1.5 rounded-lg text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                                    aria-label={t("patients.treatment.deletePlanAria", { name: plan.name })}
                                    title={t("patients.treatment.deletePlanTitle")}
                                  >
                                    <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-3 mb-2">
                            <div className="flex-1 h-2 bg-muted rounded-full overflow-hidden">
                              <div className="h-full bg-[var(--brand)] rounded-full" style={{ width: `${pct}%` }} />
                            </div>
                            <span className="text-xs font-bold text-muted-foreground tabular-nums">
                              {completed}/{plan.totalSessions}
                            </span>
                          </div>
                          <div className="flex gap-4 text-xs text-muted-foreground flex-wrap">
                            <span className="tabular-nums inline-flex items-center gap-1">
                              {rediseno
                                ? <CreditCard size={12} strokeWidth={1.75} aria-hidden />
                                : "💰"} {dineroExacto(plan.totalCost)}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              {rediseno
                                ? <Calendar size={12} strokeWidth={1.75} aria-hidden />
                                : "📅"} {t("patients.treatment.everyDays", { days: plan.sessionIntervalDays })}
                            </span>
                            {pendingThis > 0 && plan.status === "ACTIVE" && (
                              <span className="text-[var(--brand)] font-semibold">⏳ {t("patients.treatment.pendingCount", { count: pendingThis })}</span>
                            )}
                            {plan.nextExpectedDate && (
                              <span>⏰ {t("patients.treatment.next", { date: new Date(plan.nextExpectedDate).toLocaleDateString("es-MX",{day:"numeric",month:"short"}) })}</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </>
                )}

                {showNewTreatment && (rediseno ? (
                  <VentanaNuevoPlan
                    paciente={{ id: patient.id, nombre: `${patient.firstName} ${patient.lastName}`, esNino: !!patient.isChild }}
                    doctores={doctors ?? []}
                    form={treatmentForm}
                    setForm={setTreatmentForm}
                    sugerencias={COMMON_TREATMENTS.slice(0, 5)}
                    guardando={savingTreatment}
                    onCerrar={() => setShowNewTreatment(false)}
                    onCrear={handleCreateTreatment}
                    // La ventana rápida guarda ella misma sus filas (ws1-t5, P3): aquí solo se enseña ya.
                    onGuardado={(plan) => {
                      setPlanesRecienCreados((prev) => agregarRecienCreado(prev, { sessions: [], ...plan }));
                      setShowNewTreatment(false);
                      router.refresh();
                    }}
                  />
                ) : (
                  <div
                    style={{ position:"fixed", inset:0, background:"rgba(15,10,30,0.55)", backdropFilter:"blur(4px)", zIndex:80, display:"grid", placeItems:"center" }}
                    onClick={() => !savingTreatment && setShowNewTreatment(false)}
                  >
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="bg-card border border-border rounded-2xl w-[min(92vw,560px)] max-h-[90vh] overflow-auto"
                    >
                      <div className="flex items-center justify-between px-5 py-4 border-b border-border">
                        <h3 className="text-[15px] font-bold">{t("patients.treatment.modalTitle", { name: `${patient.firstName} ${patient.lastName}` })}</h3>
                        <button
                          type="button"
                          onClick={() => !savingTreatment && setShowNewTreatment(false)}
                          className="w-9 h-9 grid place-items-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-[var(--bg-hover)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                          aria-label={t("common.close")}
                        >
                          ×
                        </button>
                      </div>
                      <div className="p-5 space-y-3">
                        <div className="space-y-1.5">
                          <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t("patients.treatment.doctorLabel")}</label>
                          <select
                            className="flex h-10 w-full rounded-lg border border-border bg-card px-3 text-sm"
                            value={treatmentForm.doctorId}
                            onChange={(e) => setTreatmentForm(f => ({ ...f, doctorId: e.target.value }))}
                          >
                            {/* Mismo formateador que los selectores de la Agenda (ws1-t10): sin «Dr/a. Dr …». */}
                            {(doctors ?? []).map((d: any) => (
                              <option key={d.id} value={d.id}>{etiquetasDoctoresPlan.get(d.id)?.nombre}</option>
                            ))}
                          </select>
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t("patients.treatment.nameLabel")}</label>
                          <input
                            type="text"
                            className="flex h-10 w-full rounded-lg border border-border bg-card px-3 text-sm"
                            placeholder={t("patients.treatment.namePlaceholder")}
                            value={treatmentForm.name}
                            onChange={(e) => setTreatmentForm(f => ({ ...f, name: e.target.value }))}
                          />
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {COMMON_TREATMENTS.slice(0, 5).map(suggestion => (
                              <button
                                key={suggestion}
                                type="button"
                                onClick={() => setTreatmentForm(f => ({ ...f, name: suggestion }))}
                                className="text-[11px] px-2.5 py-1 rounded-full border border-border bg-muted hover:bg-[var(--brand-soft)] hover:border-[var(--border-brand)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                              >
                                {suggestion}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t("patients.treatment.descLabel")}</label>
                          <textarea
                            className="flex w-full rounded-lg border border-border bg-card px-3 py-2 text-sm resize-none"
                            rows={2}
                            placeholder={t("patients.treatment.descPlaceholder")}
                            value={treatmentForm.description}
                            onChange={(e) => setTreatmentForm(f => ({ ...f, description: e.target.value }))}
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-1.5">
                            <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t("patients.treatment.totalSessions")}</label>
                            <input
                              type="number"
                              min={1}
                              max={100}
                              className="flex h-10 w-full rounded-lg border border-border bg-card px-3 text-sm"
                              value={treatmentForm.totalSessions}
                              onChange={(e) => setTreatmentForm(f => ({ ...f, totalSessions: e.target.value }))}
                            />
                          </div>
                          <div className="space-y-1.5">
                            <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t("patients.treatment.daysBetween")}</label>
                            <input
                              type="number"
                              min={1}
                              max={365}
                              className="flex h-10 w-full rounded-lg border border-border bg-card px-3 text-sm"
                              value={treatmentForm.sessionIntervalDays}
                              onChange={(e) => setTreatmentForm(f => ({ ...f, sessionIntervalDays: e.target.value }))}
                            />
                          </div>
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t("patients.treatment.totalCost")}</label>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            className="flex h-10 w-full rounded-lg border border-border bg-card px-3 text-sm"
                            placeholder="0.00"
                            value={treatmentForm.totalCost}
                            onChange={(e) => setTreatmentForm(f => ({ ...f, totalCost: e.target.value }))}
                          />
                        </div>
                      </div>
                      <div className="flex justify-end gap-2 px-5 py-4 border-t border-border">
                        <button
                          type="button"
                          onClick={() => setShowNewTreatment(false)}
                          disabled={savingTreatment}
                          className="text-xs font-semibold border border-border px-4 py-2 rounded-lg hover:bg-muted disabled:opacity-[.45] disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                        >
                          {t("common.cancel")}
                        </button>
                        <button
                          type="button"
                          onClick={handleCreateTreatment}
                          disabled={savingTreatment}
                          className="text-xs font-semibold bg-[var(--brand)] text-white px-4 py-2 rounded-lg hover:bg-[var(--violet-700)] disabled:opacity-[.45] disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)] active:scale-[0.98]"
                        >
                          {savingTreatment ? t("patients.treatment.creating") : t("patients.treatment.createBtn")}
                        </button>
                      </div>
                    </div>
                  </div>
                ))}

                {viewPlan && (() => {
                  if (rediseno) {
                    return (
                      <VentanaVerPlan
                        plan={viewPlan}
                        puedeEditar={canEditTreatments}
                        puedeDescargar={canViewTreatments}
                        onCerrar={() => setViewPlan(null)}
                        onEditar={() => { const p = viewPlan; setViewPlan(null); setEditPlan(p); }}
                        onAbrirPresupuesto={canCreateQuotes ? (q) => { setViewPlan(null); setPresupuestoAbrir(q.id); setTab("presupuestos"); } : undefined}
                      />
                    );
                  }
                  const vp = viewPlan;
                  const vCompleted = sessionsDone(vp.sessions);
                  const vPct = vp.totalSessions > 0 ? Math.round((vCompleted / vp.totalSessions) * 100) : 0;
                  const vCls: Record<string,string> = {
                    ACTIVE:"bg-[var(--success-soft)] text-[var(--success-strong)] border-transparent",
                    COMPLETED:"bg-muted text-muted-foreground border-transparent",
                    ABANDONED:"bg-[var(--danger-soft)] text-[var(--danger-strong)] border-transparent",
                    PAUSED:"bg-[var(--warning-soft)] text-[var(--warning-strong)] border-transparent",
                  };
                  const vKey: Record<string,string> = { ACTIVE:"patients.treatmentStatus.active", COMPLETED:"patients.treatmentStatus.completed", ABANDONED:"patients.treatmentStatus.abandoned", PAUSED:"patients.treatmentStatus.paused" };
                  return (
                    <div style={{ position:"fixed", inset:0, background:"rgba(15,10,30,0.55)", backdropFilter:"blur(4px)", zIndex:80, display:"grid", placeItems:"center" }} onClick={() => setViewPlan(null)}>
                      <div onClick={(e)=>e.stopPropagation()} className="bg-card border border-border rounded-2xl w-[min(92vw,560px)] max-h-[90vh] overflow-auto">
                        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
                          <h3 className="text-[15px] font-bold">{t("patients.treatment.viewTitle")}</h3>
                          <button type="button" onClick={() => setViewPlan(null)} className="w-9 h-9 grid place-items-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-[var(--bg-hover)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)]" aria-label={t("common.close")}>×</button>
                        </div>
                        <div className="p-5 space-y-4">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <div className="font-bold text-base">{vp.name}</div>
                              <div className="text-xs text-muted-foreground mt-0.5">{t("patients.doctorPrefix")} {vp.doctor?.firstName} {vp.doctor?.lastName}</div>
                            </div>
                            <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${vCls[vp.status] ?? vCls.ACTIVE}`}>{t(vKey[vp.status] ?? vKey.ACTIVE)}</span>
                          </div>
                          {vp.description && <div className="text-sm text-muted-foreground">{vp.description}</div>}
                          <div>
                            <div className="flex items-center justify-between text-xs text-muted-foreground mb-1">
                              <span>{t("patients.treatment.progressLabel")}</span>
                              <span className="font-bold tabular-nums">{vCompleted}/{vp.totalSessions} ({vPct}%)</span>
                            </div>
                            <div className="h-2 bg-muted rounded-full overflow-hidden"><div className="h-full bg-[var(--brand)] rounded-full" style={{ width: `${vPct}%` }} /></div>
                          </div>
                          <div className="grid grid-cols-2 gap-3 text-sm">
                            <div><div className="text-[11px] uppercase tracking-wide text-muted-foreground">{t("patients.treatment.totalCost")}</div><div className="font-semibold tabular-nums">{dineroExacto(vp.totalCost)}</div></div>
                            <div><div className="text-[11px] uppercase tracking-wide text-muted-foreground">{t("patients.treatment.daysBetween")}</div><div className="font-semibold">{vp.sessionIntervalDays}</div></div>
                            <div><div className="text-[11px] uppercase tracking-wide text-muted-foreground">{t("patients.treatment.startLabel")}</div><div className="font-semibold">{new Date(vp.startDate).toLocaleDateString("es-MX",{day:"numeric",month:"short",year:"numeric"})}</div></div>
                            {vp.nextExpectedDate && <div><div className="text-[11px] uppercase tracking-wide text-muted-foreground">{t("patients.treatment.nextLabel")}</div><div className="font-semibold">{new Date(vp.nextExpectedDate).toLocaleDateString("es-MX",{day:"numeric",month:"short"})}</div></div>}
                          </div>
                          <div>
                            <div className="text-[11px] uppercase tracking-wide text-muted-foreground mb-1.5">{t("patients.treatment.sessionsTitle")}</div>
                            {(vp.sessions?.length ?? 0) === 0 ? (
                              <div className="text-sm text-muted-foreground">{t("patients.treatment.noSessions")}</div>
                            ) : (
                              <ul className="space-y-1">
                                {vp.sessions.map((s:any)=>(
                                  <li key={s.id} className="flex items-center justify-between text-sm border border-border rounded-lg px-3 py-1.5">
                                    <span>{t("patients.treatment.sessionN",{n:s.sessionNumber})}</span>
                                    <span className="text-xs text-muted-foreground">{s.completedAt ? new Date(s.completedAt).toLocaleDateString("es-MX",{day:"numeric",month:"short",year:"numeric"}) : "—"}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center justify-end gap-2 px-5 py-4 border-t border-border">
                          <button type="button" onClick={() => setViewPlan(null)} className="px-3 h-9 rounded-lg border border-border text-sm font-semibold hover:bg-muted transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)]">{t("common.close")}</button>
                          {canViewTreatments && <DescargarPlanPdf antigua planId={vp.id} />}
                          {canCreateQuotes && (
                            <ConvertirEnPresupuesto antigua planId={vp.id} planCosto={Number(vp.totalCost) || 0} onAbrirPresupuesto={(q) => { setViewPlan(null); setPresupuestoAbrir(q.id); setTab("presupuestos"); }} />
                          )}
                          {canEditTreatments && (
                            <button type="button" onClick={() => { const p = viewPlan; setViewPlan(null); setEditPlan(p); }} className="px-3 h-9 rounded-lg bg-[var(--brand)] text-white text-sm font-semibold hover:bg-[var(--violet-700)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)] active:scale-[0.98] inline-flex items-center gap-1.5"><Edit className="w-4 h-4" strokeWidth={1.75} />{t("patients.treatment.editBtn")}</button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {editPlan && (rediseno ? (
                  <VentanaEditarPlan
                    form={editPlanForm}
                    setForm={setEditPlanForm}
                    guardando={savingEditPlan}
                    onCerrar={() => setEditPlan(null)}
                    onGuardar={handleUpdatePlan}
                  />
                ) : (
                  <div style={{ position:"fixed", inset:0, background:"rgba(15,10,30,0.55)", backdropFilter:"blur(4px)", zIndex:80, display:"grid", placeItems:"center" }} onClick={() => !savingEditPlan && setEditPlan(null)}>
                    <div onClick={(e)=>e.stopPropagation()} className="bg-card border border-border rounded-2xl w-[min(92vw,560px)] max-h-[90vh] overflow-auto">
                      <div className="flex items-center justify-between px-5 py-4 border-b border-border">
                        <h3 className="text-[15px] font-bold">{t("patients.treatment.editTitle")}</h3>
                        <button type="button" onClick={() => !savingEditPlan && setEditPlan(null)} className="w-9 h-9 grid place-items-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-[var(--bg-hover)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)]" aria-label={t("common.close")}>×</button>
                      </div>
                      <div className="p-5 space-y-3">
                        <div className="space-y-1.5">
                          <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t("patients.treatment.nameLabel")}</label>
                          <input type="text" className="flex h-10 w-full rounded-lg border border-border bg-card px-3 text-sm" placeholder={t("patients.treatment.namePlaceholder")} value={editPlanForm.name} onChange={(e)=>setEditPlanForm(f=>({...f,name:e.target.value}))} />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t("patients.treatment.descLabel")}</label>
                          <textarea className="flex w-full rounded-lg border border-border bg-card px-3 py-2 text-sm resize-none" rows={2} placeholder={t("patients.treatment.descPlaceholder")} value={editPlanForm.description} onChange={(e)=>setEditPlanForm(f=>({...f,description:e.target.value}))} />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t("patients.treatment.statusLabel")}</label>
                          <select className="flex h-10 w-full rounded-lg border border-border bg-card px-3 text-sm" value={editPlanForm.status} onChange={(e)=>setEditPlanForm(f=>({...f,status:e.target.value}))}>
                            <option value="ACTIVE">{t("patients.treatmentStatus.active")}</option>
                            <option value="PAUSED">{t("patients.treatmentStatus.paused")}</option>
                            <option value="COMPLETED">{t("patients.treatmentStatus.completed")}</option>
                            <option value="ABANDONED">{t("patients.treatmentStatus.abandoned")}</option>
                          </select>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-1.5">
                            <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t("patients.treatment.totalSessions")}</label>
                            <input type="number" min={1} className="flex h-10 w-full rounded-lg border border-border bg-card px-3 text-sm" value={editPlanForm.totalSessions} onChange={(e)=>setEditPlanForm(f=>({...f,totalSessions:e.target.value}))} />
                          </div>
                          <div className="space-y-1.5">
                            <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t("patients.treatment.daysBetween")}</label>
                            <input type="number" min={1} className="flex h-10 w-full rounded-lg border border-border bg-card px-3 text-sm" value={editPlanForm.sessionIntervalDays} onChange={(e)=>setEditPlanForm(f=>({...f,sessionIntervalDays:e.target.value}))} />
                          </div>
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t("patients.treatment.totalCost")}</label>
                          <input type="number" min={0} className="flex h-10 w-full rounded-lg border border-border bg-card px-3 text-sm" value={editPlanForm.totalCost} onChange={(e)=>setEditPlanForm(f=>({...f,totalCost:e.target.value}))} />
                        </div>
                      </div>
                      <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-border">
                        <button type="button" disabled={savingEditPlan} onClick={() => setEditPlan(null)} className="px-3 h-9 rounded-lg border border-border text-sm font-semibold hover:bg-muted disabled:opacity-[.45] disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)]">{t("common.cancel")}</button>
                        <button type="button" disabled={savingEditPlan} onClick={handleUpdatePlan} className="px-3 h-9 rounded-lg bg-[var(--brand)] text-white text-sm font-semibold hover:bg-[var(--violet-700)] disabled:opacity-[.45] disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)] active:scale-[0.98]">{savingEditPlan ? t("patients.treatment.saving") : t("patients.treatment.saveBtn")}</button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            );
          })()}

          {/* ===== TAB: RECETAS ===== */}
          {tab === "recetas" && canViewPrescriptions && (
            <PrescriptionsTab patientId={patient.id} pacientesRediseno={rediseno} />
          )}

          {/* ===== TAB: SUBIDOS POR EL PACIENTE ===== */}
          {tab === "subidos" && (
            <PatientUploadsSection patientId={patient.id} />
          )}

          {/* ===== TAB: CITAS ===== */}
          {/* ===== TAB: REFERENCIAS ===== */}
          {tab === "referencias" && (
            <ReferralsTab patientId={patient.id} pacientesRediseno={rediseno} />
          )}

          {/* Citas (rediseño): la misma tabla y los mismos botones, con la
              ropa nueva. El estado sale del mismo APPT_STATUS_FULL de arriba. */}
          {tab === "agenda" && rediseno && (
            <CitasRediseno
              citas={appointments}
              estado={(st) => {
                const full = APPT_STATUS_FULL[st] ?? APPT_STATUS_FULL.PENDING;
                return { texto: t(full.labelKey), tono: full.tono };
              }}
              onAgendar={openNewAppointmentForPatient}
              onCancelar={(a) => handleCancelAppointment(a)}
              onAbrir={agendaCitas ? (a) => setCitaAbiertaId(a.id) : undefined}
              abrible={agendaCitas ? (a) => citaAbrible(a.status, agendaCitas.permisos) : undefined}
            />
          )}
          {/* «Editar cita», la MISMA ventana de la agenda. La cita se busca por
              id en cada render: tras guardar, la tabla y la ventana leen la
              fila fresca que trae `router.refresh()`. */}
          {rediseno && agendaCitas && (
            <VentanaCita
              cita={citaAbiertaId ? appointments.find((a) => a.id === citaAbiertaId) ?? null : null}
              pacienteId={patient.id}
              pacienteNombre={`${patient.firstName} ${patient.lastName}`.trim()}
              agenda={agendaCitas}
              userRole={currentUser.role}
              userId={currentUser.id}
              estado={(st) => {
                const full = APPT_STATUS_FULL[st] ?? APPT_STATUS_FULL.PENDING;
                return { texto: t(full.labelKey), tono: full.tono };
              }}
              onClose={() => setCitaAbiertaId(null)}
              onEstadoCambiado={marcarEstadoDeCita}
            />
          )}

          {/* ws1-t1 (F7): «Reagendar próxima» en la ficha de siempre — la ventana de mover de la agenda de siempre. */}
          {!rediseno && prestadoParaMover && (
            <AgendaEditAppointmentModal
              appt={citaParaMover}
              isOpen={citaParaMover !== null}
              onClose={() => setCitaMoverId(null)}
              prestado={prestadoParaMover}
            />
          )}

          {tab === "agenda" && !rediseno && (
            <div className="bg-card border border-border rounded-xl overflow-hidden shadow-[var(--shadow-1)]">
              <div className="flex items-center justify-between px-5 py-4 border-b border-border">
                <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{t("patients.agenda.title", { count: appointments.length })}</h2>
                <button onClick={openNewAppointmentForPatient} className="text-xs font-semibold text-[var(--brand)] hover:underline rounded-[4px] focus-visible:outline-none focus-visible:shadow-[var(--ring)]">{t("patients.agenda.schedule")}</button>
              </div>

              <div className={patientDetailStyles.tableScrollB}>
              <table className={patientDetailStyles.tableB}>
                <thead>
                  <tr>
                    {[
                      { id: "date", label: t("common.date") },
                      { id: "time", label: t("patients.agenda.colTime") },
                      { id: "type", label: t("patients.agenda.colType") },
                      { id: "doctor", label: t("patients.agenda.colDoctor") },
                      { id: "status", label: t("common.status") },
                      { id: "actions", label: "" },
                    ].map(h => (
                      <th key={h.id}>{h.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {appointments.length === 0 ? (
                    <tr><td colSpan={6} className={patientDetailStyles.tdEmptyB}>{t("patients.agenda.empty")}</td></tr>
                  ) : appointments.map(a => {
                    return (
                      <tr key={a.id}>
                        <td className="font-medium">{formatDate(a.date)}</td>
                        <td className="text-muted-foreground font-mono tabular-nums">{a.startTime}</td>
                        <td>{a.type}</td>
                        <td className="text-muted-foreground">{nombreDoctorDeCita(a.doctor, t("agenda.sinDoctor.nombre"))}</td>
                        <td>
                          {rediseno ? (() => {
                            const full = APPT_STATUS_FULL[a.status] ?? APPT_STATUS_FULL.PENDING;
                            return (
                              <span className={[redisenoStyles.etiqueta, (redisenoStyles as any)[full.tono]].filter(Boolean).join(" ")}>
                                {t(full.labelKey)}
                              </span>
                            );
                          })() : (() => {
                            const s = APPT_STATUS[a.status] ?? APPT_STATUS.PENDING;
                            return <span className={`inline-flex items-center text-[11px] font-semibold px-2.5 py-0.5 rounded-full whitespace-nowrap ${s.cls}`}>{t(s.labelKey)}</span>;
                          })()}
                        </td>
                        <td className="text-right">
                          {a.status !== "CANCELLED" && a.status !== "COMPLETED" && (
                            <button
                              type="button"
                              onClick={() => handleCancelAppointment(a)}
                              className="p-1.5 rounded-lg text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                              aria-label={t("patients.agenda.cancelAppt")}
                              title={t("patients.agenda.cancelAppt")}
                            >
                              <XCircle className="w-4 h-4" strokeWidth={1.75} />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </div>
          )}

          {/* ===== TAB: FACTURACION ===== */}
          {/* ===== TAB: RADIOGRAFIAS ===== */}
          {tab === "radiografias" && canViewXrays && (() => {
            if (!filesLoaded) loadFiles();
            return (
              <div className="space-y-4">
                {/* Upload bar */}
                <div className="bg-card border border-border rounded-xl p-4 flex items-center justify-between gap-3 flex-wrap shadow-[var(--shadow-1)]">
                  <div>
                    <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{t("patients.xrays.title")}</h2>
                    {/* «0 archivos» mientras carga hacía creer que el paciente
                        no tiene placas: los archivos tardan entre cuatro y ocho
                        segundos en llegar. Hasta que llegan, se dice que se
                        están cargando. */}
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {rediseno && !filesLoaded
                        ? t("pacientesRediseno.archivos.cargando")
                        : t("patients.xrays.fileCount", { count: files.length })}
                    </p>
                  </div>
                  {canUploadXrays && (
                    <label className="flex items-center gap-1.5 text-xs font-semibold bg-[var(--brand)] text-white px-3 h-9 rounded-lg cursor-pointer hover:bg-[var(--violet-700)] transition-colors shadow-[var(--shadow-1)]">
                      <Plus className="w-4 h-4" strokeWidth={1.75} />
                      {uploadingFile ? t("patients.xrays.uploading") : t("patients.xrays.uploadFile")}
                      <input type="file" className="hidden" accept="image/*,application/pdf" onChange={elegirArchivo} disabled={uploadingFile} />
                    </label>
                  )}
                </div>

                <ChipsFiltroArchivos archivos={files} filtro={filtroArchivos} onChange={setFiltroArchivos} />

                {files.length === 0 && filesLoaded && (
                  <div className="bg-card border border-border rounded-xl p-10 text-center">
                    <div className="mb-2 flex justify-center">
                      {rediseno
                        ? <FileImage size={28} strokeWidth={1.5} aria-hidden className="text-[var(--text-3)]" />
                        : <span className="text-3xl">🩻</span>}
                    </div>
                    <p className="text-sm font-semibold text-muted-foreground">{t("patients.xrays.empty")}</p>
                    <p className="text-xs text-muted-foreground mt-1">{t("patients.xrays.emptyHint")}</p>
                  </div>
                )}

                {files.length > 0 && filtrarArchivosPorGrupo(files, filtroArchivos).length === 0 && (
                  <p className="text-xs text-muted-foreground text-center py-6">{t("patients.xrays.filtro.vacio")}</p>
                )}

                {/* File cards */}
                {filtrarArchivosPorGrupo(files, filtroArchivos).map((f: any) => {
                  const isImage = tipoVisual(f) === "imagen";
                  const result  = analyses[f.id];
                  const isExp   = expandedFile === f.id;
                  const openInViewer = () =>
                    router.push(`/dashboard/xrays/${patient.id}?fileId=${f.id}`);

                  return (
                    <div key={f.id} className="bg-card border border-border rounded-xl overflow-hidden">
                      <div className="flex gap-4 p-4">
                        {/* Thumbnail (click → visor con anotaciones) */}
                        {isImage && (
                          <button
                            type="button"
                            onClick={openInViewer}
                            className="w-32 h-24 bg-black rounded-lg overflow-hidden flex-shrink-0 relative cursor-pointer hover:opacity-90 transition-opacity group focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                            aria-label={t("patients.xrays.openViewerAria", { name: f.name })}
                          >
                            <img src={f.previewUrl || f.url} alt={f.name} className="w-full h-full object-cover opacity-90" onError={() => void alFallarMiniatura(f)} />
                            <div className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/40 transition-colors">
                              <span className="text-white text-[10px] font-bold opacity-0 group-hover:opacity-100 transition-opacity">
                                {t("patients.xrays.openViewer")}
                              </span>
                            </div>
                          </button>
                        )}
                        {/* Info */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1">
                            <button
                              type="button"
                              onClick={openInViewer}
                              className="text-sm font-bold truncate hover:text-[var(--brand)] hover:underline text-left rounded-[4px] focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                            >
                              {f.name}
                            </button>
                            <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-muted text-muted-foreground border border-border whitespace-nowrap">
                              {FILE_CAT_LABELS[f.category] ? t(FILE_CAT_LABELS[f.category]) : f.category}
                            </span>
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {f.toothNumber && <span>{t("patients.xrays.tooth", { num: f.toothNumber })} · </span>}
                            {f.size ? `${(f.size / 1024).toFixed(0)} KB · ` : ""}
                            {new Date(f.createdAt).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" })}
                          </div>
                          {f.notes && <p className="text-xs text-muted-foreground mt-1">{f.notes}</p>}

                          {/* Action buttons */}
                          <div className="flex gap-2 mt-3 flex-wrap">
                            {isImage && (
                              <button
                                type="button"
                                onClick={openInViewer}
                                className="flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg bg-card text-foreground border border-border hover:bg-muted/50 transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                              >
                                <span>🔍</span> {t("patients.xrays.openInViewer")}
                              </button>
                            )}
                            {isImage && canAnalyzeXrays && (
                              <button
                                type="button"
                                onClick={() => analyzeFile(f.id)}
                                disabled={analyzing === f.id}
                                className={`flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)] ${
                                  result
                                    ? "bg-[var(--success-soft)] text-[var(--success-strong)] border border-transparent"
                                    : "bg-[var(--brand)] text-white hover:bg-[var(--violet-700)]"
                                } disabled:opacity-[.45]`}
                              >
                                {analyzing === f.id ? (
                                  <><span className="inline-block w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin" /> {t("patients.xrays.analyzing")}</>
                                ) : result ? (
                                  <><span>✓</span> {t("patients.xrays.findingsView", { count: result.analysis.findings?.length ?? 0 })}</>
                                ) : (
                                  <><span>🔬</span> {t("patients.xrays.analyzeAI")}</>
                                )}
                              </button>
                            )}
                            {result && (
                              <button
                                type="button"
                                onClick={() => setExpandedFile(isExp ? null : f.id)}
                                className="text-xs font-semibold text-muted-foreground border border-border px-3 py-1.5 rounded-lg hover:bg-muted/50 transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                              >
                                {isExp ? t("patients.xrays.hideResults") : t("patients.xrays.showResults")}
                              </button>
                            )}
                            {canUploadXrays && puedeCambiarTipo(f.category, f.mimeType) && (
                              <button
                                type="button"
                                onClick={() => setArchivoACambiar({ id: f.id, name: f.name, category: f.category, mimeType: f.mimeType })}
                                className="text-xs font-semibold text-muted-foreground border border-border px-3 py-1.5 rounded-lg hover:bg-muted/50 transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                              >
                                {t("patients.xrays.cambiarTipo.boton")}
                              </button>
                            )}
                            {canEditRecords && (
                              <button
                                type="button"
                                onClick={() => handleDeleteFile(f)}
                                className="flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg text-[var(--danger)] border border-[var(--danger-border-strong)] hover:bg-[var(--danger-soft)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--ring)]"
                                aria-label={t("patients.xrays.deleteFileAria", { name: f.name })}
                                title={t("patients.xrays.deleteFileTitle")}
                              >
                                <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                                {t("common.delete")}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* AI Analysis results (expanded) */}
                      {result && isExp && (
                        <div className="border-t border-border bg-muted p-4 space-y-3">
                          {/* Summary */}
                          <div className="bg-[var(--brand-soft)] border border-[var(--border-brand)] rounded-xl p-3">
                            <h4 className="text-xs font-bold text-[var(--violet-700)] dark:text-[var(--violet-300)] mb-1">{t("patients.xrays.aiSummaryTitle")}</h4>
                            <p className="text-xs text-[var(--text-1)] leading-relaxed">{result.analysis.summary}</p>
                          </div>

                          {/* Findings */}
                          {result.analysis.findings?.map((finding: any, i: number) => {
                            const sev = SEV_STYLES[finding.severity] ?? SEV_STYLES.informativo;
                            return (
                              <div key={i} className={`border rounded-xl p-3 ${sev.bg}`}>
                                <div className="flex items-center gap-2 mb-1">
                                  <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-extrabold ${sev.text} bg-card border`}>
                                    {finding.id ?? i + 1}
                                  </span>
                                  <span className={`text-xs font-bold ${sev.text}`}>{finding.title}</span>
                                  <span className={`ml-auto text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${sev.bg} ${sev.text}`}>
                                    {t(sev.labelKey)}
                                  </span>
                                </div>
                                <p className="text-xs text-muted-foreground ml-7 leading-relaxed">{finding.description}</p>
                                {finding.tooth && (
                                  <p className="text-[10px] text-muted-foreground ml-7 mt-1">{finding.tooth}</p>
                                )}
                                <div className="flex items-center gap-1.5 ml-7 mt-1.5">
                                  <div className="w-14 h-1 bg-muted rounded-full overflow-hidden">
                                    <div className="h-full rounded-full" style={{
                                      width: `${finding.confidence}%`,
                                      backgroundColor: finding.confidence > 80 ? "var(--success)" : finding.confidence > 60 ? "var(--warning)" : "var(--danger)",
                                    }} />
                                  </div>
                                  <span className="text-[11px] text-muted-foreground tabular-nums">{t("patients.xrays.confidence", { pct: finding.confidence })}</span>
                                </div>
                              </div>
                            );
                          })}

                          {/* Recommendations */}
                          {result.analysis.recommendations && (
                            <div className="bg-[var(--info-soft)] border border-[var(--border-soft)] rounded-xl p-3">
                              <h4 className="text-xs font-bold text-[var(--info-strong)] mb-1">{t("patients.xrays.recommendations")}</h4>
                              <p className="text-xs text-[var(--text-1)]">{result.analysis.recommendations}</p>
                            </div>
                          )}

                          {/* Disclaimer + tokens */}
                          <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-xl p-3">
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 flex-shrink-0 mt-0.5" />
                            <div>
                              <p className="text-[10px] text-amber-700 leading-relaxed">
                                <strong>{t("patients.xrays.disclaimerLead")}</strong> {t("patients.xrays.disclaimerBody")}
                              </p>
                              <p className="text-[10px] text-amber-600 mt-1">
                                {t("patients.xrays.tokens", {
                                  used: result.tokensUsed?.toLocaleString(),
                                  remaining: result.tokensRemaining?.toLocaleString(),
                                  limit: result.tokensLimit?.toLocaleString(),
                                })}
                              </p>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })()}

          {/* ===== TAB: FOTOS CLÍNICAS (ficha v3) ===== */}
          {tab === "fotos" && (
            <PatientPhotosTab patientId={patient.id} onCountChange={setFotosCount} />
          )}

          {tab === "modelos-3d" && (
            <Models3DTab patientId={patient.id} pacientesRediseno={rediseno} />
          )}

          {/* ws1-t12 — «Movimientos Completo». Sin permiso propio: el servidor
              enmascara lo clínico y lo económico según quién mira. */}
          {tab === "movimientos" && <MovimientosCompleto patientId={patient.id} clave={claveMovimientos} />}

          {/* Pestaña gateada por "consents.view": sin el permiso el ítem no
              existe en el menú (ver buildPatientNavItems) y el server manda []
              en vez de las cartas. El panel vive en consents-tab.tsx para no
              engordar más este archivo. */}
          {tab === "consentimientos" && canViewConsents && (
            <ConsentsTab
              patientId={patient.id}
              patientDob={patient.dob ? String(patient.dob) : null}
              pacientesRediseno={rediseno}
              initialConsents={consents}
              doctors={doctors}
              currentUserId={currentUser.id}
              defaultDoctorId={orthoTreatingDoctorId}
              defaultRepresentative={orthoResponsibleGuardian}
              canCreate={canCreateConsents}
              canRevoke={canRevokeConsents}
              canSendWhatsApp={canSendWhatsApp}
              // La contrafirma es la firma del profesional responsable: la API
              // la limita a DOCTOR/ADMIN/SUPER_ADMIN y aquí se refleja para no
              // ofrecer un botón que va a devolver 403.
              canCountersign={["DOCTOR", "ADMIN", "SUPER_ADMIN"].includes(currentUser.role ?? "")}
            />
          )}

          {/* Presupuestos ya no está en el menú NUEVO de la ficha (se unió con
              Facturación), pero la pestaña sigue viva: se llega por
              `?tab=presupuestos` y por el enlace de Facturación. Este aviso
              dice dónde se hace ahora lo que se hacía aquí. Solo con la bandera. */}
          {tab === "presupuestos" && rediseno && (
            <AvisoPresupuestosMovidos onIrAFacturacion={canViewBilling ? openBillingTab : undefined} />
          )}

          {tab === "presupuestos" && (
            <QuotesTab
              patientId={patient.id}
              // Interruptor `menu-dos-niveles`: encendido, Presupuestos usa el
              // rediseño de WS1-T8 (formas de pago incluidas); apagado, el de
              // siempre, sin un píxel de diferencia.
              rediseno={rediseno}
              onViewInvoice={(invoiceId) => {
                const inv = (invoices as any[]).find((i) => i.id === invoiceId);
                if (inv) setInvoiceDetailOpen(inv);
                else openBillingTab(); // factura recién creada aún no en el snapshot
              }}
              onViewPlan={() => setTab("tratamiento")}
              onCambio={() => alCambiarDineroDePlanes()}
              abrirId={presupuestoAbrir}
              onInvoiceCreated={(inv) =>
                // Nueva → al frente; ya conocida (el borrador ligado que el PATCH
                // del presupuesto acaba de re-sincronizar) → se reemplaza en su
                // sitio para que Facturación pinte el total nuevo.
                setInvoices((prev: any[]) =>
                  prev.some((i: any) => i.id === inv.id)
                    ? prev.map((i: any) => (i.id === inv.id ? { ...i, ...inv } : i))
                    : [inv, ...prev]
                )
              }
            />
          )}

          {/* ws1-t10 — «Paga otra persona»: SOLO en Facturación, arriba del estado de
              cuenta. Alta/edición con cobrar o editar facturas (el servidor lo vuelve a mirar). */}
          {tab === "facturacion" && canViewBilling && (
            <SeccionPagaOtraPersona patientId={patient.id} puedeEditar={permisosCobro?.cobrar !== false || permisosCobro?.editar === true} />
          )}

          {/* El camino de vuelta a los presupuestos que el paciente YA tenía:
              solo sale si tiene alguno, y solo con la bandera (con ella,
              Presupuestos no está en el menú). */}
          {tab === "facturacion" && canViewBilling && rediseno && (
            <EnlaceAPresupuestos patientId={patient.id} onVerPresupuestos={() => setTab("presupuestos")} />
          )}

          {/* Pestaña gateada por "billing.view" (mismo permiso que Caja). El
              ítem del menú tampoco existe sin el permiso — ver buildPatientNavItems
              — y el server ni siquiera manda las facturas. El tab vive en
              billing-tab.tsx (design system, mismo molde que Caja); el resumen
              reusa los totales que ya alimentan el rail. */}
          {/* Facturación (rediseño): la PESTAÑA con la ropa nueva, mismas
              columnas y mismos callbacks. Los diálogos que abre (detalle,
              pago, nueva factura) son de abajo y los viste otra pantalla. */}
          {tab === "facturacion" && canViewBilling && rediseno && (
            <FacturacionRediseno
              patientId={patient.id}
              facturas={invoices}
              facturApiEnabled={facturApiEnabled}
              onNueva={() => setShowNewInvoice(true)}
              onAbrir={(inv) => setInvoiceDetailOpen(inv)}
              onCobrar={(inv, condiciones) => { void openDirectPayment(inv, condiciones); }}
              onTimbrar={(inv) => { setInvoiceDetailAction("cfdi"); setInvoiceDetailOpen(inv); }}
              permisosCobro={permisosCobro}
              onEditar={(inv) => setEditandoFactura(inv)}
              // «Duplicar» de la ficha: Nueva factura abre con los mismos
              // conceptos y el mismo trato (solo diseño nuevo).
              onDuplicar={(inv, condiciones) => {
                setDuplicarFactura(borradorDesdeFactura(inv, condiciones));
                setShowNewInvoice(true);
              }}
            />
          )}

          {tab === "facturacion" && canViewBilling && !rediseno && (
            <BillingTab
              patientId={patient.id}
              invoices={invoices}
              summary={{ total: totalPlan, paid: totalPaid, balance: saldoQueSeDebe, aunNoSeDebe: porHacerCompleto, pagadoDeLoPorHacer: pagadoPorAdelantado, cuotasPorVencer, cargando: montosCargando, fallo: montosFallo, onReintentar: reintentarMontos }}
              facturApiEnabled={facturApiEnabled}
              onNewInvoice={() => setShowNewInvoice(true)}
              onOpenInvoice={(inv) => setInvoiceDetailOpen(inv)}
              onChargeInvoice={(inv) => { void openDirectPayment(inv); }}
              onStampInvoice={(inv) => { setInvoiceDetailAction("cfdi"); setInvoiceDetailOpen(inv); }}
              permisosCobro={permisosCobro}
              redesignOn={rediseno}
            />
          )}

          </div>
        </div>

        {/* Ficha v3: la card "Próxima cita" salió del rail (la cabecera ya
            la muestra); el rail queda con Estado de cuenta + reglas + WA.
            Solo se monta en los tabs con rail (ver showRail); en los demás el
            grid ya colapsó a 2 columnas y el contenido usa el ancho completo. */}
        {showRail && (
          <SideCards
            finance={{
              total: totalPlan,
              paid: totalPaid,
              balance: saldoQueSeDebe,
              aunNoSeDebe: porHacerCompleto,
              pagadoDeLoPorHacer: pagadoPorAdelantado,
              cuotasPorVencer,
              credit: creditBalance,
              cargando: montosCargando, fallo: montosFallo, onReintentar: reintentarMontos,
              pct: pctPaid,
              plan: totalPlanesActivos,
            }}
            patientId={patient.id}
            patientName={fullName}
            patientPhone={patient.phone ?? null}
            onCharge={openChargeShortcut}
            onCobrarHoy={canViewBilling ? () => setCobrarHoyAbierto(true) : undefined}
            puedeCobrar={permisosCobro?.cobrar !== false}
            onOpenBilling={openBillingTab}
            canViewBilling={canViewBilling}
            stampedInvoices={stampedInvoices}
            canStartConversation={canStartConversation}
            reminderOutcome={reminderOutcome}
          />
        )}
      </div>

      {/* ws1-t10: «Consulta terminada · Ver indicaciones» (un aviso, no otra ventana). */}
      <OfertaIndicacionesFicha citaTerminada={citaTerminada} />

      {/* Treatments detected modal — post-firmar consulta */}
      <TreatmentsModal
        open={treatmentsModal.open}
        appointmentId={treatmentsModal.appointmentId}
        initialTreatments={treatmentsModal.treatments}
        consultaDesde={treatmentsModal.consultaDesde ?? null}
        onClose={() => setTreatmentsModal((m) => ({ ...m, open: false }))}
        onInvoiced={() => {
          setTreatmentsModal((m) => ({ ...m, open: false }));
          router.refresh();
        }}
        patientId={canViewTreatments ? patient.id : undefined}
        puedeMarcarHecho={canEditTreatments || currentUser.role === "SUPER_ADMIN"}
        onCobrarHoy={canViewBilling ? () => setCobrarHoyAbierto(true) : undefined}
        onHechos={() => { setRefrescoCuentas((n) => n + 1); router.refresh(); }}
      />

      {/* Eliminar paciente — archivar (seguro) vs. borrado definitivo. */}
      {canDeletePatient && (
        <DeletePatientModal
          open={showDelete}
          onOpenChange={setShowDelete}
          patient={{
            id: patient.id,
            firstName: patient.firstName,
            lastName: patient.lastName,
            patientNumber: patient.patientNumber,
          }}
        />
      )}

      {/* Expediente clínico completo en un PDF — con sus dos casillas, las dos
          apagadas al abrir. Solo se monta con el permiso; la ruta lo revalida. */}
      {canExportRecord && (
        <ExpedientePdfDialog
          open={showExpediente}
          onOpenChange={setShowExpediente}
          patient={{
            id: patient.id,
            firstName: patient.firstName,
            lastName: patient.lastName,
            patientNumber: patient.patientNumber,
          }}
        />
      )}

      <CambiarTipoDialog
        archivo={archivoACambiar}
        onClose={() => setArchivoACambiar(null)}
        onCambiado={(id, categoria) => setFiles((prev: any[]) => prev.map((x) => (x.id === id ? { ...x, category: categoria } : x)))}
      />

      {/* Edit patient modal */}
      <Dialog open={!!archivoPorTipificar} onOpenChange={(o) => { if (!o && !uploadingFile) setArchivoPorTipificar(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle className="text-foreground font-bold">{t("patients.xrays.tipo.titulo")}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground break-all">{archivoPorTipificar?.name}</p>
            <div className="space-y-1.5">
              <Label htmlFor="tipo-archivo">{t("patients.xrays.tipo.etiqueta")}</Label>
              <select
                id="tipo-archivo"
                className="flex h-10 w-full rounded-lg border border-border bg-card px-3 text-sm"
                value={tipoArchivo}
                onChange={(e) => setTipoArchivo(e.target.value)}
              >
                {!tipoArchivo && <option value="">{t("patients.xrays.tipo.elige")}</option>}
                {CATEGORIAS_SUBIDA_FICHA.map((c) => (
                  <option key={c} value={c}>{t(FILE_CAT_LABELS[c])}</option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">
                {tipoArchivo ? t("patients.xrays.tipo.sugerido") : t("patients.xrays.tipo.sinPista")}
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setArchivoPorTipificar(null)} disabled={uploadingFile}>{t("common.cancel")}</Button>
            <Button onClick={uploadFile} disabled={!tipoArchivo || uploadingFile}>
              {uploadingFile ? t("patients.xrays.uploading") : t("patients.xrays.tipo.subir")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showEdit} onOpenChange={setShowEdit}>
        <DialogContent className="max-w-lg max-h-[90vh]">
          <DialogHeader><DialogTitle className="text-foreground font-bold">{t("patients.edit.title")}</DialogTitle></DialogHeader>
          <div className="px-6 py-4 space-y-4 flex-1 overflow-y-auto min-h-0">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5"><Label>{t("patients.edit.firstName")}</Label><Input value={editForm.firstName} onChange={e => setEditForm(f => ({ ...f, firstName: e.target.value }))} /></div>
              <div className="space-y-1.5"><Label>{t("patients.edit.lastName")}</Label><Input value={editForm.lastName} onChange={e => setEditForm(f => ({ ...f, lastName: e.target.value }))} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5"><Label>{t("patients.edit.email")}</Label><Input type="email" value={editForm.email} onChange={e => setEditForm(f => ({ ...f, email: e.target.value }))} /></div>
              <div className="space-y-1.5"><Label>{t("patients.edit.phone")}</Label><Input value={editForm.phone} onChange={e => setEditForm(f => ({ ...f, phone: e.target.value }))} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5"><Label>{t("patients.edit.dob")}</Label><DateField className="flex h-10 w-full rounded-lg border border-border bg-card px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-brand-600/20 focus:border-brand-600 disabled:opacity-50 transition-colors" value={editForm.dob} onChange={e => setEditForm(f => ({ ...f, dob: e.target.value }))} /></div>
              <div className="space-y-1.5"><Label>{t("patients.edit.gender")}</Label>
                <select className="flex h-10 w-full rounded-lg border border-border bg-card px-3 py-2 text-sm" value={editForm.gender} onChange={e => setEditForm(f => ({ ...f, gender: e.target.value }))}>
                  <option value="M">{t("patients.edit.genderMale")}</option><option value="F">{t("patients.edit.genderFemale")}</option><option value="OTHER">{t("patients.edit.genderOther")}</option>
                </select>
              </div>
            </div>
            <div className="space-y-1.5"><Label>{t("patients.edit.address")}</Label><Input value={editForm.address} onChange={e => setEditForm(f => ({ ...f, address: e.target.value }))} /></div>

            {/* NOM-024 — Identificación oficial */}
            <div className="space-y-1.5">
              <Label>{t("patients.edit.officialId")}</Label>
              <div className="flex gap-2">
                {(["COMPLETE","PENDING","FOREIGN"] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setEditForm(f => ({ ...f, curpStatus: s }))}
                    className={`flex-1 px-3 py-1.5 text-xs rounded-lg border ${editForm.curpStatus === s ? "bg-brand-600 text-white border-brand-600" : "bg-card text-foreground border-border"}`}
                  >
                    {s === "COMPLETE" ? t("patients.edit.haveCurp") : s === "PENDING" ? t("patients.edit.noCurp") : t("patients.edit.foreigner")}
                  </button>
                ))}
              </div>
            </div>
            {editForm.curpStatus === "COMPLETE" && (
              <div className="space-y-1.5">
                <Label>{t("patients.edit.curpLabel")}</Label>
                <Input
                  className="font-mono uppercase tracking-wide"
                  maxLength={18}
                  value={editForm.curp}
                  onChange={e => setEditForm(f => ({ ...f, curp: e.target.value.toUpperCase() }))}
                  placeholder="GOPA850623HDFRRR03"
                />
              </div>
            )}
            {editForm.curpStatus === "FOREIGN" && (
              <div className="space-y-1.5">
                <Label>{t("patients.edit.passportLabel")}</Label>
                <Input
                  maxLength={20}
                  value={editForm.passportNo}
                  onChange={e => setEditForm(f => ({ ...f, passportNo: e.target.value.trim() }))}
                  placeholder="A12345678"
                />
              </div>
            )}

            <div className="space-y-1.5"><Label>{t("patients.edit.allergiesLabel")}</Label><Input value={editForm.allergies} onChange={e => setEditForm(f => ({ ...f, allergies: e.target.value }))} /></div>
            {/* Contacto de emergencia (anamnesis WS1-T2) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5"><Label>Contacto de emergencia</Label><Input value={editForm.emergencyContactName} onChange={e => setEditForm(f => ({ ...f, emergencyContactName: e.target.value }))} placeholder="Nombre" /></div>
              <div className="space-y-1.5"><Label>Tel. de emergencia</Label><Input value={editForm.emergencyContactPhone} onChange={e => setEditForm(f => ({ ...f, emergencyContactPhone: e.target.value }))} placeholder="+52 55…" /></div>
            </div>
            <div className="space-y-1.5"><Label>Parentesco</Label><Input value={editForm.emergencyContactRelation} onChange={e => setEditForm(f => ({ ...f, emergencyContactRelation: e.target.value }))} placeholder="Ej. Cónyuge, madre…" /></div>
            <div className="space-y-1.5"><Label>{t("common.notes")}</Label>
              <textarea className="flex min-h-[60px] w-full rounded-lg border border-border bg-card px-3 py-2 text-sm placeholder:text-muted-foreground resize-none"
                value={editForm.notes} onChange={e => setEditForm(f => ({ ...f, notes: e.target.value }))} />
            </div>

            {/* NOM-004 — Antecedentes */}
            <div className="space-y-1.5">
              <Label>{t("patients.edit.familyHistory")}</Label>
              <textarea
                className="flex min-h-[64px] w-full rounded-lg border border-border bg-card px-3 py-2 text-sm placeholder:text-muted-foreground resize-y"
                placeholder={t("patients.edit.familyHistoryPlaceholder")}
                value={editForm.familyHistory}
                onChange={e => setEditForm(f => ({ ...f, familyHistory: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t("patients.edit.personalHistory")}</Label>
              <textarea
                className="flex min-h-[64px] w-full rounded-lg border border-border bg-card px-3 py-2 text-sm placeholder:text-muted-foreground resize-y"
                placeholder={t("patients.edit.personalHistoryPlaceholder")}
                value={editForm.personalNonPathologicalHistory}
                onChange={e => setEditForm(f => ({ ...f, personalNonPathologicalHistory: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            {/* Cambiar la visibilidad después de creado es SOLO de admin (el
                server lo vuelve a validar en el PUT). */}
            {isVisibilityAdmin ? (
              <PatientVisibilityPicker
                value={editVisibleUserIds}
                onChange={setEditVisibleUserIds}
                disabled={editSaving}
              />
            ) : <span />}
            <div style={{ display: "flex", gap: 8, marginLeft: "auto" }}>
            <Button variant="outline" onClick={() => setShowEdit(false)}>{t("common.cancel")}</Button>
            <Button disabled={editSaving || !editForm.firstName || !editForm.lastName} onClick={async () => {
              setEditSaving(true);
              try {
                const res = await fetch(`/api/patients/${patient.id}`, {
                  method: "PUT", headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    ...editForm,
                    allergies: editForm.allergies ? editForm.allergies.split(",").map((s: string) => s.trim()).filter(Boolean) : [],
                    curp:        editForm.curpStatus === "COMPLETE" ? editForm.curp.toUpperCase() : null,
                    curpStatus:  editForm.curpStatus,
                    passportNo:  editForm.curpStatus === "FOREIGN" ? editForm.passportNo : null,
                    // Solo el admin la manda; el server igual la ignora al resto.
                    ...(isVisibilityAdmin && { visibleUserIds: editVisibleUserIds }),
                  }),
                });
                if (!res.ok) throw new Error((await res.json()).error);
                toast.success(t("patients.edit.saved"));
                setShowEdit(false);
                router.refresh();
              } catch (err: any) { toast.error(mensajeDeError(err, t, { porDefecto: t("patients.edit.saveError") })); }
              finally { setEditSaving(false); }
            }}>{editSaving ? t("common.saving") : t("common.saveChanges")}</Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Nueva factura para este paciente — editor completo (paridad con presupuestos) */}
      <InvoiceEditorModal
        rediseno={rediseno}
        open={showNewInvoice}
        patientId={patient.id}
        patientName={fullName}
        clinicTaxMode={clinicTaxMode}
        inicial={duplicarFactura}
        onClose={() => { setShowNewInvoice(false); setDuplicarFactura(null); }}
        onCreated={(inv) => {
          setInvoices((prev: any[]) => (prev.some((i: any) => i.id === inv.id) ? prev : [inv, ...prev]));
          setShowNewInvoice(false);
          setDuplicarFactura(null);
          router.refresh();
        }}
      />

      {/* ws1-t4 (8d): «Cobrar hoy» — crea la nota y registra el pago con las rutas de
       *  siempre; no manda avisos de cobro (comprobante del pago, opcional y apagado). */}
      <CobrarHoy
        open={cobrarHoyAbierto}
        onClose={() => setCobrarHoyAbierto(false)}
        patientId={patient.id}
        patientName={fullName}
        clinicTaxMode={clinicTaxMode}
        puedeCobrar={permisosCobro?.cobrar !== false}
        puedeEnviarComprobante={permisosCobro?.enviar === true}
        // v7: «Además tiene $X por cobrar en notas anteriores» cuenta lo que se debe, no lo por hacer del plan.
        pendientes={montosListos ? pendientesPrevios(invoices, aunNoSeDebePorFactura) : null}
        onCobrarPendientes={() => { setCobrarHoyAbierto(false); openChargeShortcut(); }}
        // C-14 (auditoría de uso): la nota nueva entra a la lista al instante (sin esperar al refresco).
        onListo={(nota) => {
          setRefrescoCuentas((n) => n + 1);
          fetch(`/api/invoices/${nota.id}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((f) => { if (f?.id) setInvoices((prev: any[]) => (prev.some((i: any) => i.id === f.id) ? prev.map((i: any) => (i.id === f.id ? { ...i, ...f } : i)) : [f, ...prev])); })
            .catch(() => {});
          router.refresh();
        }}
      />

      {/* Modal de detalle de nota SOAP — abre al hacer click en una row del
       *  tab Notas SOAP. */}
      <NoteDetailModal
        open={noteDetailOpen !== null}
        note={noteDetailOpen}
        onClose={() => setNoteDetailOpen(null)}
        currentUserId={currentUser.id}
        onUpdated={(updated) => {
          setRecords((prev) => prev.map((r) => (r.id === updated.id ? { ...r, ...updated } : r)));
          setNoteDetailOpen(null);
        }}
      />

      {/* Modal de detalle de factura — abre al hacer click en una row del
       *  tab Facturación. Reusa el componente del módulo /dashboard/billing,
       *  que ya soporta editar precio, descuento, cancelar, cobrar y
       *  reembolsar. Tras una mutación, router.refresh() re-fetchea las
       *  facturas desde el servidor. */}
      <InvoiceDetailModal
        rediseno={rediseno}
        open={invoiceDetailOpen !== null}
        invoice={invoiceDetailOpen}
        patientName={fullName}
        onClose={() => { setInvoiceDetailOpen(null); setInvoiceDetailAction(null); setCobroMontoSugerido(null); }}
        onMutated={() => router.refresh()}
        // C-14 (auditoría de uso): la factura cobrada/reembolsada se pinta al instante.
        onFacturaActualizada={(f: any) => setInvoices((prev: any[]) => prev.map((i: any) => (i.id === f.id ? { ...i, ...f } : i)))}
        initialAction={invoiceDetailAction}
        clinicTaxMode={clinicTaxMode ?? null}
        // ws1-t4: abierto desde «Cobrar» / «Cobrar ahora» → el pago ya abierto.
        abrirCobro={cobroMontoSugerido !== null}
        montoSugerido={cobroMontoSugerido ?? undefined}
        // ws1-t4: «Editar factura» del detalle (borrador sin pagos) → el editor.
        onEditar={puedeEditarFacturas ? (inv) => { setInvoiceDetailOpen(null); setInvoiceDetailAction(null); setCobroMontoSugerido(null); setEditandoFactura(inv); } : undefined}
      />

      {/* ws1-t4: «Editar» abre el editor con los conceptos de ESA factura. */}
      {editandoFactura && (
        <InvoiceEditorModal
          rediseno={rediseno}
          open
          patientId={patient.id}
          patientName={fullName}
          clinicTaxMode={clinicTaxMode}
          editar={editandoFactura}
          onClose={() => setEditandoFactura(null)}
          onCreated={() => {}}
          onGuardada={(guardada) => {
            setInvoices((prev: any[]) => prev.map((i: any) => (i.id === guardada?.id ? { ...i, ...guardada } : i)));
            setEditandoFactura(null);
            router.refresh();
          }}
        />
      )}

    </div>
    </>
  );
}
