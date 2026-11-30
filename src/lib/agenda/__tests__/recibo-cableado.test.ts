/**
 * ws1-t11 (arreglos 6 y 7, Rafael 24-nov-2026): que las pantallas usen las reglas nuevas (lectura del código).
 *  · El panel de la cita: «Ver recibo» abre el recibo de la visita (no «Cobrar hoy»), y con la visita ya pagada el
 *    botón grande no es «Cobrar».
 *  · «Completar consulta»: la ruta filtra lo de esta consulta y lo ya facturado, y la ficha le pasa el corte a la
 *    ventana.
 *
 * Run: npm run test:recibo-de-la-visita
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const leer = (r: string) => readFileSync(join(process.cwd(), r), "utf8");

test("panel de la cita: «Ver recibo» abre el recibo de la visita; ya pagada, el botón grande es el siguiente paso", () => {
  const p = leer("src/components/dashboard/agenda-nueva/panel-cita.tsx");
  assert.match(p, /\/api\/appointments\/\$\{encodeURIComponent\(citaTerminadaId\)\}\/recibo/, "lee el recibo de la cita terminada");
  assert.match(p, /botonDeCitaTerminada\(/, "el botón grande sale de la regla");
  assert.match(p, /botonGrande === "ver_recibo" \? verRecibo\(\) : void abrirCobro\(\)/, "«Ver recibo» ya no es «Cobrar»");
  assert.doesNotMatch(p, /\? "Ver recibo"\s*: "Cobrar"/, "el «Ver recibo» de antes (que llamaba a abrirCobro) ya no está");
  assert.match(p, /\(botonGrande === "siguiente_paso" \|\| \(botonGrande === "cobrar" && \(reciboListo\?\.notas\.length \?\? 0\) > 0\)\) && \(/, "ya pagada (o con notas por cobrar): «Ver recibo» va con los secundarios");
  // «Cobrar» con el recibo leído: la nota que DEBE, no la ligada (que puede estar pagada); varias, el recibo.
  assert.match(p, /const deben = yaLeido\.notas\.filter\(\(n\) => n\.debe > 0\.005 && n\.status !== "DRAFT"\);/);
  assert.match(p, /<ReciboDeLaVisitaVentana/);
  // «Cobrar» sin nota ligada: si la visita ya tiene notas (cobradas desde el expediente), su recibo, no una nota nueva.
  const cobrar = p.slice(p.indexOf("const abrirCobro = useCallback"), p.indexOf("setCobrarHoy({ id: dto.id"));
  assert.match(cobrar, /if \(datos && Array\.isArray\(datos\.notas\) && datos\.notas\.length > 0\) \{\s*setRecibo\(\{ cita: dto\.id, datos \}\);\s*setViendoRecibo\(true\);\s*return;/);
  // «Cobrar» desde el recibo (nada cobrado) no vuelve a abrir el recibo (sin bucle).
  assert.match(p, /abrirCobro\(\{ sinMirarElRecibo: true \}\)/);
});

test("la ventana del recibo: comprobante PDF de cada nota, y si no se cobró nada lo dice y ofrece «Cobrar»", () => {
  const v = leer("src/components/dashboard/agenda-nueva/recibo-de-la-visita.tsx");
  assert.match(v, /^"use client";/);
  assert.match(v, /\/api\/invoices\/\$\{encodeURIComponent\(n\.id\)\}\/print/);
  assert.match(v, /listo\.estado === "sin_cobro" && \(/);
  assert.match(v, /t\("agenda\.recibo\.nadaTitulo"\)/);
  assert.match(v, /listo\.estado === "sin_cobro" && onCobrar && \(/);
  for (const dic of ["src/i18n/dictionaries/es.json", "src/i18n/dictionaries/en.json"]) {
    const d = JSON.parse(leer(dic));
    for (const k of ["titulo", "nadaTitulo", "cobrar", "pagada", "debe", "comprobante", "verRecibo", "totalCobrado"]) {
      assert.equal(typeof d.agenda.recibo[k], "string", `${dic}: agenda.recibo.${k}`);
    }
  }
});

test("«Completar consulta»: solo lo de esta consulta, nada ya facturado, y el corte viaja a la ventana", () => {
  const r = leer("src/app/api/appointments/[id]/complete/route.ts");
  assert.match(r, /const consultaDesde = inicioDeLaConsulta\(existing, completedAt, /);
  assert.match(r, /soloCambiosDeEstaConsulta\(changes, await marcasTocadasDesde\(existing\.patientId, consultaDesde\)\)/);
  assert.match(r, /sinLoYaFacturado\(\s*propuestos,\s*await lineasYaFacturadasEnLaVisita\(\{ clinicId: session\.clinic\.id,/);
  assert.match(r, /checkedInAt: true/);
  assert.match(r, /consultaDesde: consultaDesde\.toISOString\(\)/);
  assert.doesNotMatch(r, /todas las\s*\/\/\s*condiciones activas son tratamientos hechos hoy/, "la regla de «primera consulta = todo es de hoy» ya no está");
  const f = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  assert.match(f, /consultaDesde: typeof data\.consultaDesde === "string" \? data\.consultaDesde : null/);
  assert.match(f, /consultaDesde=\{treatmentsModal\.consultaDesde \?\? null\}/);
  const m = leer("src/components/dashboard/patient-detail/treatments-modal.tsx");
  assert.match(m, /hechaEnEstaConsulta\(f\.dto, appointmentId, consultaDesde\)/, "«Ya hecho» solo con lo de esta consulta");
});
