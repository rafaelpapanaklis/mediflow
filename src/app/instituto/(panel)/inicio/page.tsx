export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getEduContext, eduUserDisplayName } from "@/lib/edu-auth";
import { hasEduPermission } from "@/lib/edu/permissions";
import { eduVisibility } from "@/lib/edu/visibility";
import {
  eduContractNotice,
  eduContractNoticeIsFor,
  formatEduContractDate,
} from "@/lib/edu/contract";
import {
  EDU_ROLE_DESCRIPTIONS,
  EDU_ROLE_LABELS,
  EDU_UPCOMING_AREAS,
} from "@/lib/edu/types";
import { getEduCampusScope, listEduCampusToday } from "@/lib/edu/campus";
import { eduDirFiltrosDeSearchParams } from "@/lib/edu/direccion-core";
import { eduDirContextFrom, getEduDireccionInicio } from "@/lib/edu/direccion";
import { getEduAlmacenamientoPanel } from "@/lib/edu/almacenamiento";
import type { EduDirInicio } from "@/lib/edu/direccion-core";
import type { EduAlmMedidor } from "@/lib/edu/almacenamiento-core";
import { EduInicioVista } from "./inicio-vista";
import { armarInicioPorRol } from "./inicio-por-rol";

export const metadata: Metadata = {
  title: "Inicio · DaleControl Institucional",
  robots: { index: false, follow: false },
};

/**
 * Inicio del panel del instituto.
 *
 * EXIGE "inicio.view". El layout ya comprobó la SESIÓN; el permiso se
 * comprueba aquí, que es donde vive el contenido — si solo lo mirara el
 * sidebar, esconder el item no cerraría la puerta y bastaría con teclear la
 * URL.
 *
 * Sin el permiso NO se redirige: en la Ola 0 ésta es la única pantalla del
 * vertical, así que mandar a /instituto haría un bucle (ese router manda
 * justo aquí). Se pinta el motivo, que además es lo que la dirección
 * necesita leer para arreglarlo.
 *
 * ═══════════════════════════════════════════════════════════════════════
 * 🔴 CADA ROL ABRE SU PORTADA, Y EL TABLERO ES SOLO PARA DIRECCIÓN.
 *
 * · DOCENTE, ESTUDIANTE y CAJA ven lo que les toca hacer hoy (inicio.ts):
 *   firmas, calificaciones, atrasados y sillón; próxima cita y lo que falta;
 *   llegadas, saldos y turno. Cada bloque pide el permiso de la pantalla de
 *   la que sale (eduInicioPlan) y recorta sus filas con visibility.ts. Nunca
 *   gráficas ni cifras de la escuela: a un docente "se cobraron $84 300 esta
 *   semana" no le dice qué hacer a continuación, y no es asunto suyo.
 * · DIRECCIÓN ve un TABLERO: tres gráficas del día a día, lo que está
 *   esperando y el medidor de almacenamiento. Quien dirige la escuela abre
 *   el panel para saber cómo va, y hacerle dar un clic más a Dirección para
 *   enterarse es hacerle dar un clic más todos los días.
 *
 * 🔴 LAS DOS CERRADURAS. El PERMISO "direccion.panel" (que solo trae
 * DIRECCIÓN) decide si se PIDEN los datos; el ALCANCE de visibility.ts
 * decide si se pueden dar, y NIEGA —no recorta— a quien no ve la clínica
 * entera. Hacen falta las dos porque el permiso se puede encender a mano
 * desde el equipo (permissionsOverride) y el rol no: a una cuenta de caja
 * con el permiso encendido por error, `getEduDireccionInicio` le lanza un
 * 403 y aquí se cae a la portada de su rol.
 *
 * 🔴 Y SI ALGO FALLA, EL INICIO SIGUE ABRIENDO. El tablero va dentro de un
 * try/catch que degrada al saludo. Es la PORTADA del panel: dejarla en
 * blanco porque una consulta de gráficas se cayó dejaría a la dirección sin
 * puerta de entrada a todo lo demás.
 * ═══════════════════════════════════════════════════════════════════════
 */
export default async function InstitutoInicioPage(
  props: {
    searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
  }
) {
  const searchParams = await props.searchParams;
  const ctx = await getEduContext();
  if (!ctx) redirect("/instituto/login");

  const permitido = hasEduPermission(
    { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride },
    "inicio.view",
  );

  if (!permitido) {
    return (
      <div className="edu-page">
        <div className="edu-banner edu-banner--warn" role="alert">
          <div>
            <p className="edu-banner__title">Tu cuenta no tiene acceso al panel</p>
            <p className="edu-banner__detail">
              Alguien te quitó el permiso <code>inicio.view</code> desde la administración
              del instituto. Pídele a la dirección que vuelva a activártelo.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // 🔴 Ola 11 · LAS SEDES. El bloque de abajo solo existe cuando hay más de
  // una: en una escuela de un edificio, un resumen "por sede" con una sola
  // fila no le dice nada a nadie y ocupa la mitad de la pantalla de inicio.
  // Docente y estudiante no lo ven: cuenta las citas de la sede entera y su
  // texto habla de la caja; su Inicio ya trae lo suyo. Dirección y caja, igual.
  const sede = await getEduCampusScope(ctx);
  const sinSedesHoy = ctx.role === "DOCENTE" || ctx.role === "ALUMNO";
  const porSede =
    sede.showPicker && !sinSedesHoy ? await listEduCampusToday(ctx, sede) : [];

  // ── El tablero de DIRECCIÓN ──────────────────────────────────────────
  // Se pide solo con el permiso en la mano, y lo que llega puede ser null:
  // el alcance (visibility.ts) niega a quien ve una parte de la clínica.
  const quiereTablero = hasEduPermission(
    { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride },
    "direccion.panel",
  );

  let tablero: EduDirInicio | null = null;
  let almacenamiento: EduAlmMedidor | null = null;

  if (quiereTablero) {
    try {
      // 🔴 LA SEDE ELEGIDA ARRIBA entra por el mismo embudo que el tablero
      // de Dirección (eduDirContextFrom la EXIGE como segundo argumento),
      // así que las gráficas de citas y de dinero salen recortadas al
      // edificio que se está mirando — igual que allí, y por lo mismo.
      tablero = await getEduDireccionInicio(
        eduDirContextFrom(ctx, sede),
        // El MISMO lector de la URL que usa el tablero de Dirección: lee
        // `?periodo=` con el mismo nombre y normaliza un parámetro
        // repetido, que llega como arreglo.
        eduDirFiltrosDeSearchParams(searchParams),
      );

      // 🔴 EL MEDIDOR NO PASA POR LA SEDE, a propósito: la cuota es del
      // INSTITUTO —tres sedes con 5 TB son 5 TB entre las tres— y
      // recortarla por campus le enseñaría a una escuela con dos edificios
      // la mitad de su consumo. Es la misma decisión (y la misma función)
      // que ya usa /instituto/direccion.
      almacenamiento = await getEduAlmacenamientoPanel(ctx);
    } catch (e) {
      // El 403 del alcance no es un fallo: es la respuesta correcta para
      // una cuenta que ve una parte de la clínica, y aquí se traduce en
      // "esta persona ve el Inicio de siempre". Cualquier otro error
      // (una consulta caída) hace lo mismo: la portada abre igual.
      //
      // 🔴 OLA C · H-135 — PERO SE DEJA RASTRO. El `catch {}` mudo se comía
      // igual el 403 esperado que una consulta rota o un timeout del
      // pooler: la dirección veía el saludo de un alumno y en el servidor
      // no quedaba NI UNA línea con la que empezar a mirar. La degradación
      // no cambia —la portada abre igual—; lo que cambia es que ahora se
      // puede saber que pasó.
      console.error("[instituto/inicio] tablero de dirección degradado:", e);
      tablero = null;
      almacenamiento = null;
    }
  }

  const nombre = eduUserDisplayName(ctx.user);
  const rol = EDU_ROLE_LABELS[ctx.role] ?? ctx.role;
  const aviso = eduContractNoticeIsFor(ctx.role)
    ? eduContractNotice(ctx.institution)
    : null;

  // «Abrir mi agenda» sale para quien tiene «Mi agenda» en el menú, con la
  // MISMA regla que el layout: el permiso de agenda y un alcance recortado
  // (estudiante, docente). Quien ve el día entero trabaja en «Agenda».
  const miAgenda =
    eduVisibility(ctx, "appointments").kind !== "all" &&
    hasEduPermission(
      { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride },
      "agenda.view",
    );

  // ── La portada del docente, del estudiante y de caja ─────────────────
  // Solo cuando no hay tablero. `null` = el saludo de siempre (la dirección
  // con el tablero caído). Cada bloque se cae solo (inicio.ts), así que aquí
  // no hace falta otro try/catch.
  const porRol = tablero ? null : await armarInicioPorRol(ctx, sede, miAgenda);

  // Lo que se VE vive en inicio-vista.tsx; aquí solo se decide y se pide.
  return (
    <EduInicioVista
      saludo={ctx.user.firstName || nombre}
      institucion={ctx.institution.name}
      rol={rol}
      rolDescripcion={EDU_ROLE_DESCRIPTIONS[ctx.role] ?? ""}
      nombreCompleto={nombre}
      correo={ctx.user.email}
      ciudad={[ctx.institution.city, ctx.institution.state].filter(Boolean).join(", ")}
      aviso={
        aviso
          ? {
              title: aviso.title,
              detail: aviso.detail,
              warn: aviso.level === "expired" || aviso.level === "inactive",
            }
          : null
      }
      tablero={tablero}
      almacenamiento={almacenamiento}
      miAgenda={miAgenda}
      porRol={porRol}
      sedeActiva={
        sede.active
          ? { id: sede.active.id, name: sede.active.name, timezone: sede.timezone }
          : null
      }
      sedeTodasLabel={sede.allLabel}
      porSede={porSede}
      proximamente={EDU_UPCOMING_AREAS}
      pie={`Zona horaria del instituto: ${ctx.institution.timezone}${
        ctx.institution.contractEndsAt
          ? ` · Contrato vigente hasta el ${formatEduContractDate(ctx.institution.contractEndsAt)}`
          : ""
      }`}
    />
  );
}
