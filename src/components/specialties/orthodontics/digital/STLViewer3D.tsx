"use client";
// Orthodontics — STL viewer 3D dynamic con Three.js + STLLoader. SPEC §6.10.

import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
// Giro en ejes de pantalla sin topes y mando manual, igual que el visor de Modelos 3D.
import { crearGiroLibre, poseDeVista } from "@/components/patient-3d/giro-libre";
import { MandoVisor3D, type AccionesMando } from "@/components/patient-3d/mando-visor-3d";

export interface STLViewer3DProps {
  url: string;
  onClose?: () => void;
}

export default function STLViewer3D({ url, onClose }: STLViewer3DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mandoRef = useRef<AccionesMando | null>(null);
  const [listo, setListo] = useState(false);
  const obtenerMando = useCallback(() => mandoRef.current, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = container.clientWidth;
    const height = 600;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0d11);

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 1000);
    camera.position.set(0, 0, 80);

    const renderer = new THREE.WebGLRenderer({ antialias: false });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    container.appendChild(renderer.domElement);

    const ambient = new THREE.AmbientLight(0xffffff, 0.55);
    const directional = new THREE.DirectionalLight(0xffffff, 0.6);
    directional.position.set(50, 50, 50);
    scene.add(ambient);
    scene.add(directional);

    // Render on-demand: un frame solo cuando la cámara cambia (arrastre,
    // inercia, zoom), en un resize o al cargar el STL (./giro-libre).
    const giro = crearGiroLibre(camera, renderer.domElement, {
      dibujar: () => renderer.render(scene, camera),
      alDobleClic: () => controls.irAInicio(),
    });
    const controls = giro.controles;
    mandoRef.current = {
      paso: (tipo, signo) => controls.paso(tipo, signo),
      iniciarContinuo: giro.iniciarContinuo,
      detenerContinuo: giro.detenerContinuo,
      enderezar: () => controls.enderezar(),
      inicio: () => controls.irAInicio(),
    };
    const requestRender = giro.pedirFrame;

    let mesh: THREE.Mesh | null = null;
    const loader = new STLLoader();
    loader.load(
      url,
      (geometry) => {
        geometry.center();
        const material = new THREE.MeshPhongMaterial({
          color: 0xc8d4e2,
          specular: 0x222222,
          shininess: 80,
        });
        mesh = new THREE.Mesh(geometry, material);
        scene.add(mesh);

        // Auto-fit camera al bounding box.
        const box = new THREE.Box3().setFromObject(mesh);
        const size = box.getSize(new THREE.Vector3()).length() || 1;
        controls.minDistance = size * 0.05;
        controls.maxDistance = size * 20;
        controls.ponerPose(poseDeVista("front", size * 1.4));
        controls.guardarInicio();
        setListo(true);
        requestRender();
      },
      undefined,
      (err) => {
        console.error("STL load failed", err);
      },
    );

    requestRender();

    const onResize = () => {
      const w = container.clientWidth;
      camera.aspect = w / height;
      camera.updateProjectionMatrix();
      renderer.setSize(w, height);
      giro.medir();
      requestRender();
    };
    window.addEventListener("resize", onResize);

    return () => {
      window.removeEventListener("resize", onResize);
      giro.dispose();
      mandoRef.current = null;
      if (mesh) {
        mesh.geometry.dispose();
        if (Array.isArray(mesh.material)) {
          mesh.material.forEach((m) => m.dispose());
        } else {
          mesh.material.dispose();
        }
      }
      renderer.dispose();
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [url]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span style={{ fontSize: 12, color: "var(--text-2)" }}>
          Modelo 3D STL · arrastra para girar, rueda para zoom, doble clic para volver al inicio
        </span>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: "4px 10px",
              borderRadius: 4,
              border: "1px solid var(--border)",
              background: "transparent",
              color: "var(--text-1)",
              fontSize: 11,
              cursor: "pointer",
            }}
          >
            Cerrar
          </button>
        ) : null}
      </header>
      <div
        ref={containerRef}
        style={{
          position: "relative",
          width: "100%",
          height: 600,
          background: "#0b0d11",
          borderRadius: 8,
          border: "1px solid var(--border)",
        }}
      >
        {listo && <MandoVisor3D acciones={obtenerMando} />}
      </div>
    </div>
  );
}
