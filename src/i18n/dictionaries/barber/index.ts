// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — árbol de diccionarios PROPIO del vertical.
//
// REGLA (Ola 0): NO se toca src/i18n/dictionaries/{es,en}.json — esos son
// del panel dental. Cada terminal de la Ola 1 crea SU par de archivos
// (<area>.es.json / <area>.en.json) en ESTA carpeta y agrega UNA línea por
// objeto (ES / EN) abajo. Así 8 terminales en paralelo no chocan en un
// mismo JSON gigante.
//
// Todas las llaves viven bajo el namespace `barber.*`:
//   t("barber.shell.nav.agenda") → "Agenda"
//   t("barber.agenda.emptyDay")  → (lo crea la terminal de agenda)
//
// El motor es el mismo makeT de src/i18n/t (puro, sirve en server y client).
// ═══════════════════════════════════════════════════════════════════════
import type { Dictionary } from "@/i18n/t";
import { makeBarberT } from "@/lib/barber/i18n";

import shellEs from "./shell.es.json";
import shellEn from "./shell.en.json";
import reservaEs from "./reserva.es.json";
import reservaEn from "./reserva.en.json";
import clientesEs from "./clientes.es.json";
import clientesEn from "./clientes.en.json";
import webEs from "./web.es.json";
import webEn from "./web.en.json";
import adminEs from "./admin.es.json";
import adminEn from "./admin.en.json";
// ── Ola 1: importa aquí tu área (una línea por idioma) ──
import agendaEs from "./agenda.es.json";
import agendaEn from "./agenda.en.json";
import cajaEs from "./caja.es.json"; // caja + comisiones + productos (T6 dinero)
import cajaEn from "./caja.en.json";
import suscripcionEs from "./suscripcion.es.json";
import suscripcionEn from "./suscripcion.en.json";
import membresiasEs from "./membresias.es.json"; // membresías + anticipos
import membresiasEn from "./membresias.en.json";
import whatsappEs from "./whatsapp.es.json"; // conexión + inbox + plantillas
import whatsappEn from "./whatsapp.en.json";
import campanasEs from "./campanas.es.json"; // campanas de retencion
import campanasEn from "./campanas.en.json";
import botEs from "./bot.es.json"; // bot que agenda por WhatsApp
import botEn from "./bot.en.json";
import inicioEs from "./inicio.es.json"; // inicio (resumen del día) + reportes
import inicioEn from "./inicio.en.json";
import afiliadosEs from "./afiliados.es.json"; // programa de socios
import afiliadosEn from "./afiliados.en.json";
import landingEs from "./landing.es.json"; // landing pública /barberias
import landingEn from "./landing.en.json";
import compararEs from "./comparar.es.json"; // comparativas /barberias/comparar
import compararEn from "./comparar.en.json";
import ajustesEs from "./ajustes.es.json"; // servicios + configuración de la barbería
import ajustesEn from "./ajustes.en.json";
import mensajesEs from "./mensajes.es.json"; // bandeja de WhatsApp (/barber/mensajes)
import mensajesEn from "./mensajes.en.json";
import estrellasEs from "./estrellas.es.json"; // tarjeta de estrellas y bonos (ws6-t5)
import estrellasEn from "./estrellas.en.json";
import cobrosEs from "./cobros.es.json"; // cobros del cliente desde su ficha (ws6-t5)
import cobrosEn from "./cobros.en.json";
import tiendaEs from "./tienda.es.json"; // tienda pública de productos (ws6-t1)
import tiendaEn from "./tienda.en.json";
import tarjetaEs from "./tarjeta.es.json"; // «Mi tarjeta» en la página web + agregar a inicio (ws6-t2)
import tarjetaEn from "./tarjeta.en.json";
import regaloEs from "./regalo.es.json"; // tarjetas de regalo y cupones (ws6-t1 regalo)
import regaloEn from "./regalo.en.json";
import esperaEs from "./espera.es.json"; // lista de espera + reagendar en «Mi cuenta» (ws6-t4)
import esperaEn from "./espera.en.json";
import agendaplusEs from "./agendaplus.es.json"; // precio por barbero, citas que se repiten y grupo (ws6-t8)
import agendaplusEn from "./agendaplus.en.json";
import automaticosEs from "./automaticos.es.json"; // mensajes automáticos: reseña, ya te toca, cumpleaños (ws6-t4)
import automaticosEn from "./automaticos.en.json";
import saldoiaEs from "./saldoia.es.json"; // Saldo IA del bot (ws6-t8)
import saldoiaEn from "./saldoia.en.json";

const ES: Dictionary = {
  barber: {
    shell: shellEs as unknown as Dictionary,
    agenda: agendaEs as unknown as Dictionary,
    caja: cajaEs as unknown as Dictionary,
    reserva: reservaEs as unknown as Dictionary,
    suscripcion: suscripcionEs as unknown as Dictionary,
    membresias: membresiasEs as unknown as Dictionary,
    clientes: clientesEs as unknown as Dictionary,
    web: webEs as unknown as Dictionary,
    admin: adminEs as unknown as Dictionary,
    whatsapp: whatsappEs as unknown as Dictionary,
    campanas: campanasEs as unknown as Dictionary,
    bot: botEs as unknown as Dictionary,
    inicio: inicioEs.inicio as unknown as Dictionary,
    reportes: inicioEs.reportes as unknown as Dictionary,
    afiliados: afiliadosEs as unknown as Dictionary,
    landing: landingEs as unknown as Dictionary,
    comparar: compararEs as unknown as Dictionary,
    ajustes: ajustesEs as unknown as Dictionary,
    mensajes: mensajesEs as unknown as Dictionary,
    estrellas: estrellasEs as unknown as Dictionary,
    cobros: cobrosEs as unknown as Dictionary,
    tienda: tiendaEs as unknown as Dictionary,
    tarjeta: tarjetaEs as unknown as Dictionary,
    regalo: regaloEs as unknown as Dictionary,
    espera: esperaEs as unknown as Dictionary,
    agendaplus: agendaplusEs as unknown as Dictionary,
    automaticos: automaticosEs as unknown as Dictionary,
    saldoIa: saldoiaEs as unknown as Dictionary,
  },
};

const EN: Dictionary = {
  barber: {
    shell: shellEn as unknown as Dictionary,
    agenda: agendaEn as unknown as Dictionary,
    caja: cajaEn as unknown as Dictionary,
    reserva: reservaEn as unknown as Dictionary,
    suscripcion: suscripcionEn as unknown as Dictionary,
    membresias: membresiasEn as unknown as Dictionary,
    clientes: clientesEn as unknown as Dictionary,
    web: webEn as unknown as Dictionary,
    admin: adminEn as unknown as Dictionary,
    whatsapp: whatsappEn as unknown as Dictionary,
    campanas: campanasEn as unknown as Dictionary,
    bot: botEn as unknown as Dictionary,
    inicio: inicioEn.inicio as unknown as Dictionary,
    reportes: inicioEn.reportes as unknown as Dictionary,
    afiliados: afiliadosEn as unknown as Dictionary,
    landing: landingEn as unknown as Dictionary,
    comparar: compararEn as unknown as Dictionary,
    ajustes: ajustesEn as unknown as Dictionary,
    mensajes: mensajesEn as unknown as Dictionary,
    estrellas: estrellasEn as unknown as Dictionary,
    cobros: cobrosEn as unknown as Dictionary,
    tienda: tiendaEn as unknown as Dictionary,
    tarjeta: tarjetaEn as unknown as Dictionary,
    regalo: regaloEn as unknown as Dictionary,
    espera: esperaEn as unknown as Dictionary,
    agendaplus: agendaplusEn as unknown as Dictionary,
    automaticos: automaticosEn as unknown as Dictionary,
    saldoIa: saldoiaEn as unknown as Dictionary,
  },
};

export const BARBER_SUPPORTED_LOCALES = ["es", "en"] as const;
export type BarberLocale = (typeof BARBER_SUPPORTED_LOCALES)[number];
export const BARBER_DEFAULT_LOCALE: BarberLocale = "es";

export function resolveBarberLocale(value: unknown): BarberLocale {
  return value === "en" ? "en" : "es";
}

/** Diccionario completo del vertical para el locale dado (default es). */
export function getBarberDict(locale?: string | null): Dictionary {
  return resolveBarberLocale(locale) === "en" ? EN : ES;
}

/**
 * t() del vertical: getBarberT(barbershop.locale)("barber.shell.nav.caja").
 *
 * Va por makeBarberT y no por makeT a secas para que, EN DESARROLLO, una
 * llave que no resuelve grite en consola en vez de pintarse cruda en la
 * pantalla (ver src/lib/barber/i18n.ts). En produccion es makeT tal cual.
 */
export function getBarberT(locale?: string | null) {
  return makeBarberT(getBarberDict(locale));
}
