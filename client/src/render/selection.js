// =============================================================================
//  Contour de sélection du bloc visé + fissures de destruction progressive.
// =============================================================================
import * as THREE from 'three';
import { BLOCKS, RENDER } from '../../../shared/blocks.js';

export class Selection {
  constructor(transScene, crackTex) {
    const box = new THREE.BoxGeometry(1.004, 1.004, 1.004);
    const edges = new THREE.EdgesGeometry(box);
    this.outline = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.65, depthWrite: false }));
    this.outline.renderOrder = 20;
    this.outline.visible = false;
    transScene.add(this.outline);

    // Contour intérieur clair (meilleure lisibilité de nuit)
    this.inner = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.012, 1.012, 1.012)), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.18, depthWrite: false }));
    this.inner.renderOrder = 21;
    this.outline.add(this.inner);

    this.crackMat = new THREE.ShaderMaterial({
      uniforms: { uCracks: { value: crackTex }, uStage: { value: 0 } },
      transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */`
        precision highp sampler2DArray;
        uniform sampler2DArray uCracks; uniform float uStage; varying vec2 vUv;
        void main(){ vec4 c = texture(uCracks, vec3(vUv.x, 1.0 - vUv.y, uStage)); if (c.a < 0.1) discard; gl_FragColor = vec4(c.rgb * 0.02, c.a * 0.85); }`
    });
    this.crack = new THREE.Mesh(new THREE.BoxGeometry(1.006, 1.006, 1.006), this.crackMat);
    this.crack.renderOrder = 19;
    this.crack.visible = false;
    transScene.add(this.crack);
  }

  update(hit, progress) {
    if (!hit) { this.outline.visible = false; this.crack.visible = false; return; }
    const b = BLOCKS[hit.id];
    const small = b && (b.render === RENDER.CROSS || b.render === RENDER.TORCH);
    this.outline.visible = true;
    if (small) {
      this.outline.scale.set(0.45, 0.7, 0.45);
      this.outline.position.set(hit.x + 0.5, hit.y + 0.35, hit.z + 0.5);
    } else {
      this.outline.scale.set(1, 1, 1);
      this.outline.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
    }
    if (progress > 0 && !small) {
      this.crack.visible = true;
      this.crack.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
      this.crackMat.uniforms.uStage.value = Math.min(9, Math.floor(progress * 10));
    } else this.crack.visible = false;
  }
}
