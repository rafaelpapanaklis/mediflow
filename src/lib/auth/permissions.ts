/**
 * Permisos del panel de la clínica — UNA sola capa.
 *
 * Keys tipo "agenda.view", "billing.charge". Se resuelven con
 * User.permissionsOverride: si está vacío, el default del rol; si tiene keys,
 * ESAS reemplazan al default (no se mergean). Es lo que el SUPER_ADMIN
 * enciende y apaga persona a persona desde el modal de Permisos del equipo, y
 * lo que leen el sidebar, las páginas (requirePermissionOrRedirect) y los
 * endpoints (denyIfMissingPermission).
 *
 * ISO-03 — aquí vivía una segunda capa "entidad.acción"
 * (`hasPermission(role, "prescription.read")`) heredada de los endpoints de
 * compliance de la Fase A. Resolvía contra una tabla por ROL y jamás miraba
 * permissionsOverride, así que el interruptor que la clínica apagaba en el
 * modal no aplicaba a recetas, al borrado de notas SOAP, placas y modelos 3D,
 * al export CDA ni a ARCO. Sus 14 llamadas se pasaron a esta capa y la tabla
 * se retiró: ya no queda forma de comprobar un permiso sin pasar por el
 * override.
 *
 * EQ-07 — regla del catálogo: cada key de ALL_PERMISSIONS la exige de verdad
 * un endpoint o una página. Un interruptor que se guarda y no cambia nada es
 * peor que no tenerlo: la clínica cree que cerró algo. Los tests de
 * `__tests__/permissions-matrix.test.ts` recorren el árbol y fallan si una key
 * deja de tener lector.
 */

import type { Role } from "@prisma/client";

/**
 * Diccionario canónico de permisos. Cada key tiene una descripción legible
 * que se muestra tal cual en el modal de permisos del SUPER_ADMIN, así que la
 * descripción tiene que decir EXACTAMENTE lo que el interruptor protege.
 * El orden importa visualmente — agrupado por área del producto.
 */
export const ALL_PERMISSIONS = {
  // Hoy
  "today.view":           "Ver pestaña Hoy",
  // Agenda
  "agenda.view":          "Ver agenda",
  "agenda.create":        "Crear citas",
  "agenda.edit":          "Editar/mover citas",
  "agenda.delete":        "Cancelar citas",
  // WS1-T2. Cerrar días y horas de la agenda (festivos, vacaciones,
  // mantenimiento). Es una key propia y no un extra de `agenda.edit` porque no
  // son la misma acción: mover una cita afecta a un paciente, y cerrar un día
  // le cierra la puerta a todos los que aún no han llamado — al bot, a la
  // página web y a Sabina a la vez. El SERVIDOR acota además el alcance por
  // rol (un DOCTOR solo cierra SU agenda, nunca la de la clínica), así que
  // esta key abre la pantalla; no decide hasta dónde llega quien la abre.
  "agenda.bloqueos":      "Cerrar días y horas de la agenda (festivos, vacaciones)",
  // Pacientes
  "patients.view":        "Ver lista de pacientes",
  "patients.create":      "Crear pacientes",
  "patients.edit":        "Editar pacientes",
  "patients.delete":      "Archivar/eliminar pacientes",
  // Expediente clínico. `medicalRecord.edit` cubre también BORRAR notas SOAP
  // (solo borradores), placas y modelos 3D, y anotar/interpretar placas: no hay
  // una key aparte de borrado y darle el borrado a "Subir radiografías" se lo
  // regalaría a recepción.
  "medicalRecord.view":   "Ver expediente clínico",
  "medicalRecord.edit":   "Editar el expediente clínico (notas, firmas, radiografías y modelos)",
  // Sacar el expediente COMPLETO en un PDF (GET /api/patients/[id]/expediente-pdf).
  // Es una key aparte de `medicalRecord.view` y no un extra de ella porque no
  // son la misma acción: ver la ficha en pantalla deja al dato dentro del
  // sistema; armar el expediente entero en un archivo lo saca, y es el acceso
  // más grande que existe en el panel (NOM-004 §5.5 — la información es del
  // paciente y puede pedir copia). Por default SOLO SUPER_ADMIN y ADMIN —les
  // llega por `[...ALL_PERMISSION_KEYS]`—, y como cualquier otra se puede
  // conceder persona a persona desde Equipo → Permisos.
  "medicalRecord.export": "Descargar el expediente clínico completo en PDF",
  // Recetas. `prescription.create` cubre también ANULAR (el inverso de firmar,
  // mismo criterio que consents.revoke) y el chequeo de contraindicaciones.
  "prescription.view":    "Ver recetas (lista, PDF y envío al paciente)",
  "prescription.create":  "Crear/firmar y anular recetas",
  // Consentimientos informados
  "consents.view":        "Ver consentimientos",
  "consents.create":      "Crear, enviar y firmar como doctor los consentimientos",
  "consents.revoke":      "Revocar y eliminar consentimientos",
  // Radiografías. POST /api/xrays es también la subida genérica de archivos
  // del paciente (fotos, PDFs, adjuntos de la nota), de ahí la etiqueta.
  "xrays.view":           "Ver radiografías y archivos del paciente",
  "xrays.upload":         "Subir radiografías y archivos del paciente",
  "xrays.analyze":        "Analizar radiografías con IA (cobra tokens)",
  // Planes de tratamiento (TreatmentPlan de cada paciente; el catálogo de
  // precios es "procedures"). Antes decía "Editar tratamientos (admin)" y
  // vivía en Catálogo: mentía dos veces — son planes, y el autor natural del
  // plan es el doctor.
  "treatments.view":      "Ver planes de tratamiento",
  "treatments.edit":      "Crear y editar planes de tratamiento (y registrar sesiones)",
  // Inbox / Mensajes
  "inbox.view":           "Ver la bandeja de mensajes",
  "inbox.send":           "Enviar mensajes",
  "inbox.delete":         "Borrar conversaciones de la bandeja de mensajes",
  "whatsapp.view":        "Ver WhatsApp",
  "whatsapp.send":        "Enviar WhatsApp",
  // Catálogo
  "resources.view":       "Ver sillones / consultorios",
  "resources.edit":       "Editar sillones / consultorios",
  "inventory.view":       "Ver inventario",
  "inventory.edit":       "Editar inventario (altas, ajustes de existencias y precios, bajas)",
  // Proveedores / Compras (marketplace B2B)
  "suppliers.view":       "Ver proveedores y laboratorios",
  "suppliers.order":      "Hacer y pagar pedidos a proveedores y laboratorios",
  // Administración
  "billing.view":         "Ver facturación",
  "billing.create":       "Crear facturas",
  "billing.charge":       "Cobrar pagos",
  "billing.refund":       "Reembolsar / cancelar",
  "billing.edit":         "Editar precio / descuento de facturas",
  // Pedir un anticipo (cita o factura) — ws1-t3. Key APARTE de billing.charge
  // a propósito (decisión de Rafael): pedir anticipo se le da también al
  // DOCTOR por default, sin tocar qué más puede cobrar (Caja, pagos de
  // factura siguen exigiendo billing.charge, que el doctor no tiene).
  "billing.deposit":      "Pedir anticipos",
  // REGISTRAR el anticipo que recepción/el doctor ya tiene en la mano
  // (efectivo, transferencia o terminal) — POST /api/invoices/[id]/anticipo/
  // registrar. Key APARTE de "billing.charge" (decisión de Rafael,
  // sep-2026): "billing.charge" abre TODA la Caja (cobrar cualquier pago de
  // cualquier factura); esto solo aplica el anticipo de UNA factura ya
  // identificada. Quien ya tiene "billing.charge" también puede — no se le
  // quita nada a quien ya cobraba en Caja, ver los dos route handlers.
  "billing.deposit.register": "Registrar anticipo recibido",
  // ws1-t11 (30-nov-2026, White Smile): corregir DESPUÉS «Doctor que cobró» de un
  // pago ya registrado (solo la atribución interna: no toca dinero, ni la caja,
  // ni lo que ve el paciente). ADMIN y SUPER_ADMIN pueden SIEMPRE, aunque su
  // override no lo traiga (puedeCambiarDoctorDePago, en lib/dinero); los demás roles
  // no lo traen por default: se da persona a persona en Equipo → Permisos. No
  // acaba en ".view": READONLY no lo hereda. Sin backfill (decisión de Rafael).
  "billing.paymentDoctor": "Cambiar el doctor de un pago",
  "analytics.view":       "Ver Analítica y Finanzas",
  // ws1-t4: POST/DELETE /api/gastos pedían "analytics.view" — key que
  // TERMINA en ".view", así que READONLY la recibía por construcción (línea
  // 302 más abajo) y de paso podía crear y borrar gastos, no solo verlos.
  // Key aparte, que NO termina en ".view" a propósito: por default solo la
  // tienen SUPER_ADMIN/ADMIN (vía ALL_PERMISSION_KEYS), igual que hoy podía
  // "dirección financiera" — ver GET /api/gastos, que sigue en analytics.view.
  "expenses.edit":        "Crear y borrar gastos (Finanzas)",
  "tvModes.view":         "Ver Pantallas TV",
  "tvModes.edit":         "Configurar Pantallas TV",
  "reports.view":         "Ver reportes",
  "team.view":            "Ver equipo",
  // El modal de Permisos y el reset de contraseña siguen siendo SOLO del
  // SUPER_ADMIN por ROL en su endpoint: no dependen de este interruptor.
  "team.edit":            "Editar equipo (dar de alta, editar y dar de baja miembros)",
  "settings.view":        "Ver configuración",
  "settings.edit":        "Editar configuración (datos de la clínica, horarios, recordatorios, CFDI e integraciones)",
  "landing.view":         "Ver página web pública",
  "landing.edit":         "Editar la página web pública",
  "procedures.view":      "Ver procedimientos",
  "procedures.edit":      "Editar procedimientos",
  "clinicLayout.view":    "Ver Mi Clínica Visual",
  "clinicLayout.edit":    "Editar Mi Clínica Visual",
  // ws1-t4 (25-oct-2026, Rafael): la «Clave de la sede» de Configuración →
  // Seguridad. Con ella activa NADIE entra a la sede sin teclearla, tampoco el
  // dueño. El SUPER_ADMIN la gestiona por ROL; un ADMIN solo con esta key, que
  // a propósito NO va en ningún default (ni en el de ADMIN): se la da el dueño
  // persona a persona desde Equipo → Permisos. Ver src/lib/sede-clave/core.ts.
  "sede.clave":           "Crear y cambiar la clave de la sede",
  // Privacidad — solicitudes ARCO (acceso, rectificación, cancelación y
  // oposición) que llegan desde el aviso de privacidad. Ver y resolver van
  // juntas: quien atiende una solicitud tiene que leerla. A propósito NO acaba
  // en ".view" para que READONLY no la herede por el filtro de abajo: son datos
  // personales de terceros, del mismo calibre que el expediente.
  "arco.manage":          "Ver y atender solicitudes ARCO (privacidad)",
  // Marketplace — todos los roles ven por default (es el catálogo de módulos
  // de la clínica). Comprar es admin-only y se valida en server actions.
  "marketplace.view":     "Ver marketplace de módulos",
  // Especialidades — gating de páginas dedicadas de los módulos del
  // marketplace. La visibilidad real ADEMÁS exige el módulo activo en
  // ClinicModule (canAccessModule). Estas keys solo cubren la dimensión
  // de "tiene permiso UI"; el módulo se valida server-side.
  "specialties.pediatrics":   "Ver Odontopediatría",
  "specialties.endodontics":  "Ver Endodoncia",
  "specialties.periodontics": "Ver Periodoncia",
  // Es EL interruptor del módulo de Ortodoncia por persona (ws1-t3): menú,
  // pestaña del paciente, hoja de control, Sabina y agenda de controles. Se
  // suma a que la sede lo tenga contratado. Qué hace cada quien dentro lo
  // siguen decidiendo «Editar expediente» (clínico) y «Cobrar» (mensualidades).
  "specialties.orthodontics": "Acceso al módulo de Ortodoncia (casos, controles y cobro de mensualidades)",
  "specialties.implants":     "Ver Implantología",
  // Saldo IA (decisión de Rafael, 27-oct-2026): recargar el monedero de IA de la
  // clínica (tarjeta, Mercado Pago, SPEI y la auto-recarga). NO es solo del dueño
  // como el plan: lo hace quien lo tenga aquí; el SUPER_ADMIN siempre puede
  // (src/lib/ai-wallet/permiso-recarga.ts). No acaba en ".view": READONLY no lo
  // hereda. Ver el saldo no lo pide.
  "aiWallet.topup":           "Recargar Saldo IA (tarjeta, Mercado Pago, SPEI y recarga automática)",
} as const;

export type PermissionKey = keyof typeof ALL_PERMISSIONS;

export const ALL_PERMISSION_KEYS = Object.keys(ALL_PERMISSIONS) as PermissionKey[];

/**
 * Agrupación visual para el modal del SUPER_ADMIN. Cada grupo se renderiza
 * como una sección con su título. Las keys aquí deben coincidir 1:1 con las
 * de ALL_PERMISSIONS (TypeScript lo verifica vía PermissionKey, y el test de
 * la matriz comprueba que ninguna key se quede fuera de los grupos).
 */
export const PERMISSION_GROUPS: { title: string; keys: PermissionKey[] }[] = [
  { title: "Hoy",            keys: ["today.view"] },
  { title: "Agenda",         keys: ["agenda.view", "agenda.create", "agenda.edit", "agenda.delete", "agenda.bloqueos"] },
  { title: "Pacientes",      keys: ["patients.view", "patients.create", "patients.edit", "patients.delete"] },
  { title: "Expediente",     keys: ["medicalRecord.view", "medicalRecord.edit", "medicalRecord.export"] },
  { title: "Recetas",        keys: ["prescription.view", "prescription.create"] },
  { title: "Consentimientos", keys: ["consents.view", "consents.create", "consents.revoke"] },
  { title: "Radiografías",   keys: ["xrays.view", "xrays.upload", "xrays.analyze"] },
  { title: "Planes de tratamiento", keys: ["treatments.view", "treatments.edit"] },
  { title: "Comunicación",   keys: ["inbox.view", "inbox.send", "inbox.delete", "whatsapp.view", "whatsapp.send"] },
  { title: "Catálogo",       keys: ["resources.view", "resources.edit", "inventory.view", "inventory.edit", "suppliers.view", "suppliers.order"] },
  { title: "Facturación",    keys: ["billing.view", "billing.create", "billing.charge", "billing.deposit", "billing.deposit.register", "billing.refund", "billing.edit", "billing.paymentDoctor"] },
  { title: "Reportes y TV",  keys: ["analytics.view", "reports.view", "expenses.edit", "tvModes.view", "tvModes.edit"] },
  { title: "Equipo",         keys: ["team.view", "team.edit"] },
  { title: "Configuración",  keys: ["settings.view", "settings.edit", "landing.view", "landing.edit", "procedures.view", "procedures.edit", "clinicLayout.view", "clinicLayout.edit", "sede.clave"] },
  { title: "Privacidad",     keys: ["arco.manage"] },
  { title: "Marketplace",    keys: ["marketplace.view"] },
  { title: "Especialidades", keys: ["specialties.pediatrics", "specialties.endodontics", "specialties.periodontics", "specialties.orthodontics", "specialties.implants"] },
  { title: "Saldo IA",       keys: ["aiWallet.topup"] },
];

/**
 * Defaults por rol. Estos son los permisos que aplican cuando
 * User.permissionsOverride está vacío.
 *
 * Regla al EMPEZAR A EXIGIR una key (EQ-07): el default de cada rol tiene que
 * cubrir lo que ese rol ya hacía en su trabajo diario, y nada más. Lo que se
 * añadió aquí al cablear los interruptores muertos, con el porqué:
 *   · RECEPTIONIST + xrays.view/upload — la asistente sube la placa y los
 *     archivos del paciente desde la ficha (y ese POST es la subida genérica).
 *     NO xrays.analyze: interpretar la placa con IA es clínico y cobra tokens.
 *   · DOCTOR y RECEPTIONIST + treatments.edit — el doctor es el autor del
 *     plan; recepción arma presupuestos y registra sesiones. Antes el default
 *     decía "solo admin" y el endpoint no lo comprobaba, así que ambos lo
 *     hacían igual.
 *   · ADMIN + team.edit — POST/PATCH/DELETE /api/team ya lo dejaban pasar por
 *     rol; el default lo excluía por una etiqueta ("solo SUPER_ADMIN") que no
 *     describía el gate real. Lo que sí es solo del dueño (modal de Permisos y
 *     reset de contraseña) se gatea por ROL en su endpoint.
 *   · DOCTOR + billing.view/create/edit — al cerrar los agujeros de
 *     presupuestos (PR #190 y siguientes) el doctor se quedó con los botones a
 *     la vista y un 403 al pulsarlos: presupuestar exige billing.* y él no
 *     tenía ninguna. Se le devuelve cotizar y facturar, NO cobrar ni
 *     reembolsar. El porqué completo está junto a las keys, más abajo.
 *
 * ⚠️ N10 (QA ronda 4, ws1-t2) — al añadir una key NUEVA a un default de aquí
 * abajo: como el override REEMPLAZA (no mergea), cualquier usuario que YA
 * tenía permisos personalizados ANTES de que esa key existiera se queda sin
 * ella para siempre, aunque su rol sí la traiga de fábrica — nunca tuvo
 * oportunidad de marcarla. No es un bug de este archivo, es el precio de que
 * el override pueda NEGAR de verdad (ver el test "override lleno REEMPLAZA"
 * en __tests__/permissions-matrix.test.ts). Si la key nueva debe alcanzar
 * también a los overrides ya guardados, hace falta un backfill SQL puntual
 * — ver sql/ws1-t2-backfill-permisos-anticipo-override.sql como plantilla
 * (billing.deposit / billing.deposit.register).
 */
export const ROLE_DEFAULT_PERMISSIONS: Record<Role, PermissionKey[]> = {
  SUPER_ADMIN: [...ALL_PERMISSION_KEYS], // todo
  // todo (ver nota de team.edit arriba) MENOS "sede.clave" (ws1-t4): el admin
  // que debe poder poner la clave de su sede la recibe a mano del dueño.
  ADMIN: ALL_PERMISSION_KEYS.filter((k) => k !== "sede.clave"),
  DOCTOR: [
    "today.view",
    "agenda.view", "agenda.create", "agenda.edit", "agenda.delete",
    // El doctor cierra SU propia agenda (vacaciones, un congreso) sin pedir
    // permiso a nadie: eso es lo que sustituye al flujo de aprobación que no
    // existe. Lo que NO puede es cerrar la clínica entera ni la agenda de un
    // compañero — eso lo corta el servidor (resolverAlcance en
    // src/lib/agenda-bloqueos/service.ts), no este catálogo.
    "agenda.bloqueos",
    "patients.view", "patients.create", "patients.edit",
    "medicalRecord.view", "medicalRecord.edit",
    "prescription.view", "prescription.create",
    // El consentimiento lo explica y lo firma el profesional que va a tratar:
    // revocarlo también es suyo (mismo criterio que prescription.*).
    "consents.view", "consents.create", "consents.revoke",
    "xrays.view", "xrays.upload", "xrays.analyze",
    "treatments.view", "treatments.edit",
    // El doctor PRESUPUESTA y FACTURA, pero no toca el dinero.
    //
    // El plan de tratamiento y su presupuesto son la misma pieza vista por sus
    // dos caras: el doctor explora, marca el odontograma y dice qué hay que
    // hacer y cuánto cuesta. Ya tenía "treatments.edit" (la cara clínica) y no
    // la cara del importe, así que sus dos botones —"Crear presupuesto" al
    // cerrar la consulta, y presentar / aceptar / generar factura en la pestaña
    // Presupuestos— se veían en pantalla y devolvían 403 al pulsarlos: los
    // endpoints piden billing.* desde que se taparon los agujeros del PR #190
    // (y sus continuaciones), y este rol no tenía NINGUNA billing.*.
    //
    //   · billing.view   — ver la factura que nace al pulsar "Generar factura"
    //                      en su presupuesto aceptado (hasta sep-2026, el
    //                      borrador que el presupuesto creaba al guardarse).
    //                      Sin ella creaba facturas que no podía abrir. NO le
    //                      abre la Caja: eso lo cierra aparte canUseCaja
    //                      (bandera por usuario, no por rol).
    //   · billing.create — "Crear presupuesto" y "Generar factura".
    //   · billing.edit   — presentar / aceptar / rechazar y corregir el
    //                      presupuesto antes de que el paciente lo firme.
    //
    // Lo que se le NIEGA a propósito, y es la línea entera de esta decisión:
    // "billing.charge" (registrar cobros) y "billing.refund" (reembolsar y
    // cancelar). Cotizar no es cobrar — el dinero lo mueve recepción o el
    // administrador, y el arqueo tiene que seguir cuadrando con quien lo hizo.
    //
    // "billing.deposit" SÍ (ws1-t3, decisión explícita de Rafael): pedir un
    // anticipo no es "cobrar" en el sentido de Caja — es mandar un link de
    // pago, el paciente paga en línea y el webhook lo aplica solo. El doctor
    // sigue sin poder registrar pagos a mano ni reembolsar.
    //
    // "billing.deposit.register" TAMBIÉN por default (decisión de Rafael,
    // sep-2026): registrar el anticipo que ya se recibió (efectivo,
    // transferencia, terminal) es una extensión natural de poder pedirlo —
    // la clínica que no quiera dárselo se lo quita en Equipo → Permisos, key
    // por key, sin tocar el resto de lo que el doctor ya puede hacer.
    "billing.view", "billing.create", "billing.edit", "billing.deposit", "billing.deposit.register",
    "resources.view", "suppliers.view",
    // ws1-t4: GET /api/inventory ahora exige "inventory.view" (antes no
    // exigía nada). El doctor lo necesita para el selector de insumos al
    // registrar una sesión de tratamiento (treatments-client.tsx pega a este
    // mismo endpoint) — sin esto, se quedaría viendo el selector vacío/403.
    "inventory.view",
    "inbox.view", "inbox.send",
    "marketplace.view",
    "specialties.pediatrics",
    "specialties.endodontics",
    "specialties.periodontics",
    "specialties.orthodontics",
    "specialties.implants",
  ],
  RECEPTIONIST: [
    "today.view",
    "agenda.view", "agenda.create", "agenda.edit", "agenda.delete",
    // ⚠️ `agenda.bloqueos` NO está aquí A PROPÓSITO (decisión de Rafael):
    // recepción agenda y mueve citas todo el día, pero cerrar el 25 de
    // diciembre para toda la clínica es una decisión de la dirección. Si una
    // clínica quiere dárselo, el SUPER_ADMIN lo enciende persona a persona
    // desde Equipo → Permisos, como el resto. No lo añadas aquí "porque
    // falta".
    "patients.view", "patients.create", "patients.edit",
    // billing.edit: la recepción con Caja borra borradores y edita facturas desde
    // el detalle — DELETE y PATCH de /api/invoices/[id] ahora lo exigen (edit-price ya).
    // billing.deposit (ws1-t3): pedir un anticipo desde la cita o la factura.
    // billing.deposit.register: ya tiene billing.charge, así que registrar
    // el anticipo recibido ya le funcionaba por ahí — se agrega igual de
    // forma explícita (decisión de Rafael, sep-2026) para que la clínica
    // pueda apagar una sin apagar la otra desde Equipo → Permisos.
    "billing.view", "billing.create", "billing.charge", "billing.edit", "billing.deposit", "billing.deposit.register",
    // Recepción prepara la carta y se la manda al paciente por WhatsApp (el
    // envío exige consents.create además de whatsapp.send). Revocar NO: eso es
    // del profesional responsable.
    "consents.view", "consents.create",
    // Sube placas y archivos del paciente; no los interpreta con IA.
    "xrays.view", "xrays.upload",
    "treatments.view", "treatments.edit",
    "inbox.view", "inbox.send",
    "whatsapp.view", "whatsapp.send",
    "resources.view", "inventory.view", "suppliers.view",
    "marketplace.view",
    "specialties.pediatrics",
    "specialties.endodontics",
    "specialties.periodontics",
    "specialties.orthodontics",
    "specialties.implants",
  ],
  // READONLY: solo *.view excepto medical/prescription/xrays/consentimientos.
  // El consentimiento es un documento clínico con el mismo contenido sensible
  // que la receta y el expediente — se excluye por el mismo motivo. Y por
  // construcción tampoco recibe nada que no acabe en ".view" (arco.manage,
  // specialties.*): un rol de solo lectura no atiende solicitudes ni entra a
  // los módulos clínicos.
  READONLY: ALL_PERMISSION_KEYS.filter((k) =>
    k.endsWith(".view") &&
    !k.startsWith("medicalRecord.") &&
    !k.startsWith("prescription.") &&
    !k.startsWith("consents.") &&
    !k.startsWith("xrays."),
  ),
};

/**
 * Resuelve los permisos efectivos del usuario.
 * - Si permissionsOverride está vacío → default del role.
 * - Si tiene keys → esas REEMPLAZAN al default (no se mergean).
 *
 * Filtramos keys inválidas que pueda haber quedado en DB tras un cambio
 * de catálogo (defensivo).
 */
export function getEffectivePermissions(user: { role: Role; permissionsOverride?: string[] | null }): PermissionKey[] {
  const override = user.permissionsOverride ?? [];
  if (override.length === 0) return ROLE_DEFAULT_PERMISSIONS[user.role] ?? [];
  return override.filter((k): k is PermissionKey => k in ALL_PERMISSIONS);
}

/**
 * ¿Tiene el usuario esta key? (default del rol + override). Es la ÚNICA forma
 * de comprobar un permiso: recibe el usuario, nunca el rol suelto. La firma
 * anterior `hasPermission(role: Role, "entidad.acción")` —que se saltaba el
 * override— se retiró en ISO-03; pasar un string aquí ya no compila.
 */
export function hasPermission(
  user: { role: Role | string; permissionsOverride?: string[] | null },
  key: PermissionKey,
): boolean {
  // Cinturón por si algo llega casteado (`ctx.role as any`): un rol suelto no
  // es un usuario y no tiene override que consultar → se niega, no se adivina.
  if (typeof user !== "object" || user === null) return false;
  if (!getEffectivePermissions({ role: user.role as Role, permissionsOverride: user.permissionsOverride }).includes(key)) {
    return false;
  }
  const deSabina = permisosDeSabinaEnCurso();
  return deSabina === null || deSabina.has(key);
}

/**
 * Sabina — el recorte que viaja al endpoint.
 *
 * Cuando el doctor confirma una propuesta, la acción de Sabina llama al route
 * handler REAL con la sesión del doctor (src/lib/sabina/engine-propuestas.ts),
 * y ese handler comprueba el permiso del doctor, no el de Sabina. Mientras ese
 * handler corre, `src/lib/sabina/recorte-en-curso.ts` deja aquí el conjunto de
 * keys que Sabina puede en nombre de ese doctor —ya calculado por
 * `permisosDeSabina` al armar el ctx, no se recalcula— y cada `hasPermission`
 * exige además estar en él. Así un endpoint que pida una key que la acción no
 * declaró tampoco le da a Sabina lo que el Super Admin le quitó.
 *
 * Fuera de esa llamada no hay nada registrado y esto devuelve `null`: ningún
 * otro camino del panel cambia. Va por `globalThis` y no por un import porque
 * este archivo lo cargan también componentes de cliente, y `AsyncLocalStorage`
 * es solo de Node.
 */
export const CLAVE_PERMISOS_SABINA_EN_CURSO = Symbol.for("dalecontrol.sabina.permisos-en-curso");

function permisosDeSabinaEnCurso(): ReadonlySet<string> | null {
  const leer = (globalThis as Record<symbol, unknown>)[CLAVE_PERMISOS_SABINA_EN_CURSO];
  if (typeof leer !== "function") return null;
  const conjunto = (leer as () => unknown)();
  if (conjunto === null || conjunto === undefined) return null; // fuera de una llamada de Sabina
  // Algo raro en el almacén: se niega todo en vez de abrir.
  return conjunto instanceof Set ? (conjunto as ReadonlySet<string>) : new Set<string>();
}

/**
 * Lo que lee en pantalla quien no tiene un permiso (H14, revisión final): dice
 * QUÉ le falta y a quién pedirlo, no la llave técnica. La llave viaja aparte en
 * el campo `permiso` del 403 para quien la necesite (Sabina, pruebas).
 */
const ACCION_SIN_PERMISO: Partial<Record<PermissionKey, string>> = {
  "billing.charge": "cobrar",
  "billing.refund": "reembolsar o cancelar facturas",
  "billing.deposit": "pedir anticipos",
  "billing.deposit.register": "registrar anticipos recibidos",
  "billing.paymentDoctor": "cambiar el doctor de un pago",
  "billing.edit": "editar facturas",
  "billing.create": "crear facturas",
  "billing.view": "ver la facturación",
};

export function mensajeSinPermiso(keys: PermissionKey[]): string {
  const acciones = keys.map((k) => ACCION_SIN_PERMISO[k] ?? `«${ALL_PERMISSIONS[k] ?? k}»`);
  return `No tienes permiso para ${acciones.join(" ni para ")}. Pídeselo al administrador.`;
}

// ════════════════════════════════════════════════════════════════════
// Helpers de validación (para el endpoint PATCH /api/team/[id]/permissions)
// ════════════════════════════════════════════════════════════════════

/** Devuelve solo las keys válidas, descarta las inventadas. */
export function sanitizePermissionKeys(input: unknown): PermissionKey[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<PermissionKey>();
  for (const k of input) {
    if (typeof k === "string" && k in ALL_PERMISSIONS) seen.add(k as PermissionKey);
  }
  return Array.from(seen);
}

// ════════════════════════════════════════════════════════════════════
// Marketplace modules — extensión pediatría (spec §4.B.4)
//
// Los módulos del marketplace viven en DB (tabla modules + clinic_modules).
// Aquí re-exportamos las helpers puras del módulo pediátrico para que el
// resto del producto pueda gating-ear sin tocar `lib/pediatrics/*`.
// ════════════════════════════════════════════════════════════════════

export {
  canSeePediatrics,
  hasPediatricsModule,
  PEDIATRICS_MODULE_KEY,
  DEFAULT_PEDIATRICS_CUTOFF_YEARS,
  type PediatricsContext,
} from "@/lib/pediatrics/permissions";
