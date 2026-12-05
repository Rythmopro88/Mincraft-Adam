// =============================================================================
//  Environnement : cycle jour/nuit, ciel, soleil/lune, ombres, nuages, grading.
//  Toutes les couleurs sont en espace linéaire HDR (tone-mappées en fin de chaîne).
// =============================================================================
import * as THREE from 'three';
import { U, createSkyMaterial, createCloudMaterial } from './materials.js';

const C = (r, g, b) => new THREE.Color(r, g, b);
// Images-clés indexées par l'élévation du soleil
const KEYS = [
  { e: -1.0, zen: C(0.0035, 0.006, 0.018), hor: C(0.010, 0.016, 0.036), glow: C(0, 0, 0), amb: C(0.035, 0.045, 0.085) },
  { e: -0.22, zen: C(0.0035, 0.006, 0.018), hor: C(0.010, 0.016, 0.036), glow: C(0, 0, 0), amb: C(0.035, 0.045, 0.085) },
  { e: -0.08, zen: C(0.018, 0.028, 0.075), hor: C(0.13, 0.07, 0.08), glow: C(0.28, 0.08, 0.035), amb: C(0.07, 0.065, 0.10) },
  { e: 0.02, zen: C(0.10, 0.17, 0.38), hor: C(0.95, 0.45, 0.20), glow: C(1.3, 0.48, 0.12), amb: C(0.26, 0.22, 0.25) },
  { e: 0.18, zen: C(0.14, 0.30, 0.72), hor: C(0.58, 0.66, 0.84), glow: C(0.65, 0.42, 0.2), amb: C(0.38, 0.42, 0.52) },
  { e: 0.55, zen: C(0.11, 0.29, 0.80), hor: C(0.52, 0.68, 0.95), glow: C(0.32, 0.28, 0.22), amb: C(0.44, 0.50, 0.62) },
  { e: 1.0, zen: C(0.10, 0.28, 0.80), hor: C(0.50, 0.67, 0.95), glow: C(0.30, 0.27, 0.22), amb: C(0.45, 0.51, 0.63) }
];
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export class Environment {
  constructor(scene, transScene) {
    this.time = 0.3;           // 0 minuit, 0.25 lever, 0.5 midi, 0.75 coucher
    this.dayLength = 20 * 60;  // secondes pour un cycle complet
    this.timeFrozen = false;
    this.shadowRange = 64;
    this.shadowSize = 2048;

    this.sky = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), createSkyMaterial());
    this.sky.renderOrder = -1000;
    this.sky.frustumCulled = false;
    scene.add(this.sky);

    this.cloudMat = createCloudMaterial();
    this.clouds = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.cloudMat);
    this.clouds.frustumCulled = false;
    this.clouds.renderOrder = 10;
    transScene.add(this.clouds);

    this.light = new THREE.DirectionalLight(0xffffff, 3);
    this.light.castShadow = true;
    this.light.shadow.bias = -0.0004;
    this.light.shadow.normalBias = 0.04;
    scene.add(this.light, this.light.target);
    this.setShadowSize(this.shadowSize);

    this.hemi = new THREE.HemisphereLight(0x99bbff, 0x443322, 0.6);
    scene.add(this.hemi);
    // copies (sans ombre) pour la vue première personne et la scène transparente
    this.vmLight = new THREE.DirectionalLight(0xffffff, 1.5);
    this.vmHemi = new THREE.HemisphereLight(0x99bbff, 0x443322, 0.6);

    this.tmp = { zen: new THREE.Color(), hor: new THREE.Color(), glow: new THREE.Color(), amb: new THREE.Color() };
    this.state = { daylight: 1, isNight: false, lightColor: new THREE.Color(), sunElevation: 1 };
    this.dustColor = new THREE.Color(1, 1, 1); // poussière en suspension (particules)
  }

  setShadowSize(size) {
    this.shadowSize = size;
    const L = this.light;
    L.castShadow = size > 0;
    if (size > 0) {
      L.shadow.mapSize.set(size, size);
      L.shadow.map?.dispose(); L.shadow.map = null;
      const cam = L.shadow.camera;
      const r = this.shadowRange;
      cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r;
      cam.near = 1; cam.far = 400;
      cam.updateProjectionMatrix();
    }
  }

  /** Heure lisible HH:MM */
  clock() {
    const h = (this.time * 24) % 24;
    return `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;
  }

  update(dt, camera, focus, opts) {
    if (!this.timeFrozen) this.time = (this.time + dt / this.dayLength) % 1;
    const th = (this.time - 0.25) * Math.PI * 2;
    const sunDir = U.uSunDir.value.set(Math.cos(th), Math.sin(th), 0.32).normalize();
    U.uMoonDir.value.copy(sunDir).negate();
    const e = sunDir.y;

    // Interpolation des palettes
    let k = 0;
    while (k < KEYS.length - 2 && e > KEYS[k + 1].e) k++;
    const a = KEYS[k], b = KEYS[k + 1];
    const t = smooth(a.e, b.e, e);
    U.uSkyZenith.value.copy(a.zen).lerp(b.zen, t);
    U.uSkyHorizon.value.copy(a.hor).lerp(b.hor, t);
    U.uSunGlow.value.copy(a.glow).lerp(b.glow, t);
    U.uSkyAmbient.value.copy(a.amb).lerp(b.amb, t);
    const night = smooth(0.05, -0.2, e);
    U.uNight.value = night;

    // Lumière directionnelle : soleil (doré -> blanc) ou lune (bleutée)
    const L = this.light;
    const lc = this.state.lightColor;
    let intensity, dir;
    if (e > -0.04) {
      dir = sunDir;
      const golden = smooth(0.35, 0.02, e);
      lc.setRGB(1.0, 0.95 - 0.42 * golden, 0.88 - 0.66 * golden);
      intensity = 3.1 * smooth(-0.04, 0.12, e);
    } else {
      dir = U.uMoonDir.value;
      lc.setRGB(0.50, 0.62, 1.0);
      intensity = 0.42 * smooth(-0.04, -0.16, e);
    }
    L.color.copy(lc);
    L.intensity = intensity;
    U.uSunColor.value.copy(lc).multiplyScalar(e > -0.04 ? smooth(-0.04, 0.1, e) * 1.2 : 0.15);

    // Zone d'ombre centrée sur le joueur, alignée sur les texels (anti-scintillement)
    const texel = (this.shadowRange * 2) / Math.max(1, this.shadowSize);
    const fwd = dir.clone().negate();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
    if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
    const up = new THREE.Vector3().crossVectors(right, fwd).normalize();
    const cx = Math.round(focus.dot(right) / texel) * texel;
    const cy = Math.round(focus.dot(up) / texel) * texel;
    const cz = focus.dot(fwd);
    const center = right.clone().multiplyScalar(cx).addScaledVector(up, cy).addScaledVector(fwd, cz);
    L.target.position.copy(center);
    L.position.copy(center).addScaledVector(dir, 200);
    L.target.updateMatrixWorld();

    this.vmLight.color.copy(lc); this.vmLight.intensity = intensity * 0.8;
    // La caméra de la vue 1re personne est fixe : on exprime la lumière dans l'espace vue
    this.vmLight.position.copy(dir).transformDirection(camera.matrixWorldInverse);
    if (this.vmLight.position.y < 0.25) this.vmLight.position.y = 0.25;
    const amb = U.uSkyAmbient.value;
    this.hemi.color.copy(amb).multiplyScalar(2.2);
    this.hemi.groundColor.copy(amb).multiplyScalar(0.7);
    this.hemi.intensity = 1.0;
    this.vmHemi.color.copy(this.hemi.color); this.vmHemi.groundColor.copy(this.hemi.groundColor).multiplyScalar(1.6);
    this.vmHemi.intensity = 1.5;

    // Ciel & nuages suivent la caméra
    this.sky.position.copy(camera.position);
    const fade = opts.fogFar * 1.6;
    this.clouds.position.set(camera.position.x, 150, camera.position.z);
    this.clouds.scale.set(fade * 2.2, 1, fade * 2.2);
    this.cloudMat.uniforms.uFade.value = fade;
    this.cloudMat.uniforms.uCloudLit.value.copy(lc).multiplyScalar(intensity * 0.32).add(amb.clone().multiplyScalar(1.6));
    this.cloudMat.uniforms.uCloudShade.value.copy(amb).multiplyScalar(1.5).add(U.uSunGlow.value.clone().multiplyScalar(0.3));

    // Couleur du brouillard sous-marin selon la lumière ambiante
    U.uWaterFog.value.setRGB(0.02, 0.10, 0.16).multiplyScalar(0.2 + 2.0 * Math.max(amb.g, 0.04));

    // Poussière : éclairée par le soleil le jour, bleutée et faible la nuit
    this.dustColor.copy(lc).multiplyScalar(intensity * 0.35).add(amb.clone().multiplyScalar(1.2));

    this.state.daylight = 1 - night;
    this.state.isNight = night > 0.5;
    this.state.sunElevation = e;
    return this.state;
  }

  /** Paramètres de color grading selon l'heure et le milieu. */
  grading(grade, underwater, inCave) {
    const e = this.state.sunElevation;
    const golden = smooth(0.3, 0.0, Math.abs(e)) * (1 - smooth(-0.05, -0.2, e));
    const night = U.uNight.value;
    grade.whiteBalance.setRGB(1, 1, 1)
      .lerp(new THREE.Color(1.07, 0.99, 0.9), golden)
      .lerp(new THREE.Color(0.88, 0.96, 1.14), night);
    grade.exposure = 1.0 + night * 0.45 + (inCave ? 0.25 : 0);
    grade.saturation = 1.1 - night * 0.3 + golden * 0.05;
    grade.contrast = 1.05;
    grade.vignette = underwater ? 0.5 : 0.3;
  }
}
