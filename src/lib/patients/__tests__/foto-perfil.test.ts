/**
 * Foto de perfil del paciente (ws1-t5) — dónde vive y cuándo se firma.
 *
 *  · el path nuevo cae SIEMPRE en `<clínica>/<paciente>/foto-perfil/`;
 *  · una foto de otra clínica, de otro paciente, con `../`, `%2e%2e` o en una subcarpeta NO se firma;
 *  · la lista firma en UNA sola llamada a Storage, solo lo que pasó el filtro, y conserva el orden;
 *  · si Storage falla, todas salen `null` (la pantalla pinta iniciales) y nada revienta.
 *
 * Corre con: npm run test:foto-paciente
 */
import { describe, it, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

let llamadas: Array<Array<string | null | undefined>> = [];
let fallar = false;

mock.module("@/lib/storage", {
  namedExports: {
    signMaybeUrls: async (urls: Array<string | null | undefined>) => {
      llamadas.push(urls);
      if (fallar) throw new Error("storage caído");
      return urls.map((u) => (u ? `https://firmada.test/${u}` : ""));
    },
  },
});

const A = "cmclinicaA0000000000001";
const B = "cmclinicaB0000000000002";
const P1 = "cmpaciente1000000000001";
const P2 = "cmpaciente2000000000002";

describe("foto-perfil-core", () => {
  it("el path nuevo cae en la carpeta del paciente en su clínica, con la extensión real", async () => {
    const { pathDeFotoNueva, esFotoDelPaciente } = await import("../foto-perfil-core");
    const p = pathDeFotoNueva(A, P1, "webp", 1700000000000);
    assert.ok(p);
    assert.match(p!, new RegExp(`^${A}/${P1}/foto-perfil/1700000000000_[0-9a-f-]{36}\\.webp$`));
    assert.equal(esFotoDelPaciente(p, A, P1), true);
    assert.equal(esFotoDelPaciente(p, B, P1), false, "otra clínica");
    assert.equal(esFotoDelPaciente(p, A, P2), false, "otro paciente");
  });

  it("no arma path con una extensión que no sea de foto ni con ids raros", async () => {
    const { pathDeFotoNueva } = await import("../foto-perfil-core");
    assert.equal(pathDeFotoNueva(A, P1, "pdf"), null);
    assert.equal(pathDeFotoNueva(A, P1, "svg"), null);
    assert.equal(pathDeFotoNueva("", P1, "jpg"), null);
    assert.equal(pathDeFotoNueva(A, "../x", "jpg"), null);
    assert.equal(pathDeFotoNueva("a/b", P1, "jpg"), null);
    // ids de siembra (no cuid) sí sirven mientras no lleven separadores
    assert.ok(pathDeFotoNueva("seed-clinica_1", "pac-0042", "jpg"));
  });

  it("veta traversal, codificados, subcarpetas y paths vacíos", async () => {
    const { esFotoDelPaciente } = await import("../foto-perfil-core");
    const base = `${A}/${P1}/foto-perfil/`;
    assert.equal(esFotoDelPaciente(`${base}../../${B}/x.jpg`, A, P1), false);
    assert.equal(esFotoDelPaciente(`${base}%2e%2e/x.jpg`, A, P1), false);
    assert.equal(esFotoDelPaciente(`${base}sub/x.jpg`, A, P1), false);
    assert.equal(esFotoDelPaciente(`${base}`, A, P1), false);
    assert.equal(esFotoDelPaciente(null, A, P1), false);
    assert.equal(esFotoDelPaciente(`${base}x.jpg`, undefined, P1), false, "sin clínica no se firma nada");
    assert.equal(esFotoDelPaciente(`${A}/${P1}/xrays/x.jpg`, A, P1), false, "otro archivo del paciente no es su foto");
    assert.equal(esFotoDelPaciente(`https://evil.test/${base}x.jpg`, A, P1), false);
  });
});

describe("firmarFotosDePacientes", () => {
  beforeEach(() => {
    llamadas = [];
    fallar = false;
  });

  it("una sola llamada a Storage para toda la lista, solo con lo que pasa el filtro, en orden", async () => {
    const { firmarFotosDePacientes } = await import("../foto-perfil");
    const r = await firmarFotosDePacientes([
      { id: P1, clinicId: A, photoUrl: `${A}/${P1}/foto-perfil/1_a.webp` },
      { id: P2, clinicId: A, photoUrl: null },
      // plantada con la carpeta de OTRA clínica: no se firma
      { id: P2, clinicId: A, photoUrl: `${B}/${P2}/foto-perfil/1_b.webp` },
      // prestado de otra sede: su foto vive en SU clínica y sí se firma
      { id: P2, clinicId: B, photoUrl: `${B}/${P2}/foto-perfil/1_c.webp` },
    ]);
    assert.equal(llamadas.length, 1);
    assert.deepEqual(llamadas[0], [`${A}/${P1}/foto-perfil/1_a.webp`, null, null, `${B}/${P2}/foto-perfil/1_c.webp`]);
    assert.deepEqual(r, [
      `https://firmada.test/${A}/${P1}/foto-perfil/1_a.webp`,
      null,
      null,
      `https://firmada.test/${B}/${P2}/foto-perfil/1_c.webp`,
    ]);
  });

  it("sin ninguna foto no llama a Storage", async () => {
    const { firmarFotosDePacientes } = await import("../foto-perfil");
    const r = await firmarFotosDePacientes([{ id: P1, clinicId: A, photoUrl: null }, { id: P2, clinicId: A }]);
    assert.deepEqual(r, [null, null]);
    assert.equal(llamadas.length, 0);
  });

  it("si Storage falla, todas null (se ven las iniciales) y no revienta", async () => {
    fallar = true;
    const { firmarFotosDePacientes, firmarFotoDelPaciente } = await import("../foto-perfil");
    const r = await firmarFotosDePacientes([{ id: P1, clinicId: A, photoUrl: `${A}/${P1}/foto-perfil/1_a.webp` }]);
    assert.deepEqual(r, [null]);
    assert.equal(await firmarFotoDelPaciente({ id: P1, clinicId: A, photoUrl: `${A}/${P1}/foto-perfil/1_a.webp` }), null);
    assert.equal(await firmarFotoDelPaciente(null), null);
  });
});

describe("textos de Movimientos", () => {
  it("dicen qué pasó sin el archivo", async () => {
    const { textoFotoDePerfil } = await import("@/lib/movimientos-paciente/textos");
    assert.equal(textoFotoDePerfil.guardada(false), "Puso la foto de perfil");
    assert.equal(textoFotoDePerfil.guardada(true), "Cambió la foto de perfil");
    assert.equal(textoFotoDePerfil.quitada(), "Quitó la foto de perfil");
  });
});
