/**
 * Foto de perfil (ws1-t5) — la geometría del encuadre.
 *
 *  · zoom 1 = el lado corto llena el marco, centrado;
 *  · mover nunca deja hueco (se acota) y el zoom queda en [1, 4];
 *  · el rectángulo que se recorta es cuadrado y cae dentro de la imagen;
 *  · el zoom con la rueda / pellizco deja quieto el punto bajo el cursor.
 *
 * Corre con: npm run test:foto-paciente
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ENCUADRE_INICIAL,
  ZOOM_MAX,
  escalaBase,
  limitarEncuadre,
  rectanguloFuente,
  zoomHacia,
} from "../recorte";

const cerca = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

describe("recorte de la foto de perfil", () => {
  it("foto horizontal 4000×3000 en un marco de 300: zoom 1 recorta el cuadrado central de 3000", () => {
    const r = rectanguloFuente(ENCUADRE_INICIAL, 4000, 3000, 300);
    cerca(r.sw, 3000);
    cerca(r.sh, 3000);
    cerca(r.sx, 500);
    cerca(r.sy, 0);
  });

  it("foto vertical: el lado corto (ancho) llena el marco", () => {
    cerca(escalaBase(3000, 4000, 300), 0.1);
    const r = rectanguloFuente(ENCUADRE_INICIAL, 3000, 4000, 300);
    cerca(r.sx, 0);
    cerca(r.sy, 500);
  });

  it("mover más allá del borde se acota: nunca queda hueco", () => {
    const e = limitarEncuadre({ zoom: 1, x: 9999, y: -9999 }, 4000, 3000, 300);
    // Sobra (4000·0.1 − 300)/2 = 50 px a cada lado en horizontal y nada en vertical.
    cerca(e.x, 50);
    cerca(e.y, 0);
    const r = rectanguloFuente(e, 4000, 3000, 300);
    cerca(r.sx, 0, 1e-6); // pegado al borde izquierdo de la imagen
  });

  it("el zoom queda entre 1 y 4 y valores raros no rompen", () => {
    assert.equal(limitarEncuadre({ zoom: 0.2, x: 0, y: 0 }, 100, 100, 300).zoom, 1);
    assert.equal(limitarEncuadre({ zoom: 99, x: 0, y: 0 }, 100, 100, 300).zoom, ZOOM_MAX);
    const raro = limitarEncuadre({ zoom: Number.NaN, x: Number.NaN, y: Infinity }, 100, 100, 300);
    assert.deepEqual(raro, { zoom: 1, x: 0, y: 0 });
  });

  it("zoom 2 al centro recorta la mitad, centrada", () => {
    const r = rectanguloFuente({ zoom: 2, x: 0, y: 0 }, 1000, 1000, 250);
    cerca(r.sw, 500);
    cerca(r.sx, 250);
    cerca(r.sy, 250);
  });

  it("el rectángulo siempre es cuadrado y cae dentro de la imagen", () => {
    for (const [w, h] of [[4032, 3024], [3024, 4032], [640, 480], [512, 512], [1080, 1920]]) {
      for (const zoom of [1, 1.7, 3.3, 4]) {
        for (const [x, y] of [[0, 0], [400, -400], [-1e6, 1e6]]) {
          const r = rectanguloFuente({ zoom, x, y }, w, h, 288);
          cerca(r.sw, r.sh);
          assert.ok(r.sx >= -1e-9 && r.sy >= -1e-9, `${w}×${h} z${zoom} (${x},${y}) empieza fuera`);
          assert.ok(r.sx + r.sw <= w + 1e-6 && r.sy + r.sh <= h + 1e-6, `${w}×${h} z${zoom} (${x},${y}) se sale`);
        }
      }
    }
  });

  it("el zoom hacia un punto deja quieto lo que hay bajo ese punto", () => {
    const W = 2000, H = 2000, L = 300;
    const antes = { zoom: 1.5, x: 20, y: -10 };
    const px = 60, py = -40; // relativo al centro del marco
    const despues = zoomHacia(antes, 2.5, px, py, W, H, L);
    // Píxel de la imagen bajo (px, py) antes y después.
    const bajo = (e: typeof antes) => {
      const s = escalaBase(W, H, L) * e.zoom;
      return [W / 2 + (px - e.x) / s, H / 2 + (py - e.y) / s];
    };
    const [ax, ay] = bajo(antes);
    const [dx, dy] = bajo(despues);
    cerca(ax, dx, 1e-6);
    cerca(ay, dy, 1e-6);
  });
});
