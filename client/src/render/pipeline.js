// =============================================================================
//  Pipeline de rendu HDR personnalisé :
//   1. Scène opaque (ciel, terrain, avatars) -> rtMain (HalfFloat + depth texture)
//   2. Copie couleur + profondeur linéaire -> rtRefract (utilisée par l'eau)
//   3. Passe transparente (eau réfractive, nuages, sélection, particules)
//   4. Vue "première personne" (main / bloc tenu) après effacement du depth
//   5. Bloom HDR (UnrealBloom) additif
//   6. Composite final : exposition, tone mapping ACES Filmic, color grading
//      (balance des blancs selon l'heure, contraste, saturation), teinte et
//      ondulation sous-marine, vignettage, dithering anti-banding, sRGB.
//   7. FXAA (anti-aliasing post-process, désactivable).
//  NB : pas de MSAA sur rtMain — la résolution MSAA de WebGL invalide le
//  color buffer après chaque passe, incompatible avec le rendu multi-passes.
// =============================================================================
import * as THREE from 'three';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';
import { U } from './materials.js';

export class Pipeline {
  constructor(renderer, { fxaa = true, bloom = true } = {}) {
    this.renderer = renderer;
    this.fxaa = fxaa;
    this.bloomEnabled = bloom;
    this.size = new THREE.Vector2(1, 1);
    this.createTargets(1, 1);

    this.copyQuad = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: { tColor: { value: null }, tDepth: { value: null }, cameraNear: { value: 0.1 }, cameraFar: { value: 1000 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */`
        #include <packing>
        uniform sampler2D tColor;
        uniform sampler2D tDepth;
        uniform float cameraNear;
        uniform float cameraFar;
        varying vec2 vUv;
        void main() {
          float d = texture2D(tDepth, vUv).x;
          float viewZ = -perspectiveDepthToViewZ(d, cameraNear, cameraFar);
          gl_FragColor = vec4(texture2D(tColor, vUv).rgb, viewZ);
        }`,
      depthTest: false, depthWrite: false
    }));

    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.45, 0.6, 1.1);

    this.grade = {
      exposure: 1.0, saturation: 1.08, contrast: 1.04,
      whiteBalance: new THREE.Color(1, 1, 1), vignette: 0.28
    };
    this.fxaaQuad = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(FXAAShader.uniforms),
      vertexShader: FXAAShader.vertexShader, fragmentShader: FXAAShader.fragmentShader,
      depthTest: false, depthWrite: false
    }));
    this.compositeQuad = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: null }, uExposure: { value: 1 }, uSaturation: { value: 1 }, uContrast: { value: 1 },
        uWhiteBalance: { value: new THREE.Color(1, 1, 1) }, uVignette: { value: 0.3 },
        uUnderwater: U.uUnderwater, uTime: U.uTime, uFlash: { value: 0 }
      },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */`
        uniform sampler2D tScene;
        uniform float uExposure;
        uniform float uSaturation;
        uniform float uContrast;
        uniform vec3 uWhiteBalance;
        uniform float uVignette;
        uniform float uUnderwater;
        uniform float uTime;
        uniform float uFlash;
        varying vec2 vUv;
        vec3 RRTAndODTFit(vec3 v) {
          vec3 a = v * (v + 0.0245786) - 0.000090537;
          vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
          return a / b;
        }
        vec3 ACESFitted(vec3 c) {
          const mat3 inM = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
          const mat3 outM = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
          return clamp(outM * RRTAndODTFit(inM * c), 0.0, 1.0);
        }
        vec3 linearToSRGB(vec3 c) {
          return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
        }
        float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
          vec2 uv = vUv;
          if (uUnderwater > 0.5) {
            uv += vec2(sin(uv.y * 22.0 + uTime * 2.1), cos(uv.x * 18.0 + uTime * 1.7)) * 0.0028;
          }
          vec3 c = texture2D(tScene, uv).rgb;
          c *= uExposure * uWhiteBalance;
          if (uUnderwater > 0.5) c *= vec3(0.55, 0.85, 1.05);
          c = ACESFitted(c);
          c = linearToSRGB(c);
          // grading en espace affichage
          float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
          c = mix(vec3(l), c, uSaturation);
          c = (c - 0.5) * uContrast + 0.5;
          vec2 vq = vUv - 0.5;
          float vig = 1.0 - dot(vq, vq) * uVignette * (uUnderwater > 0.5 ? 2.6 : 1.0);
          c *= vig;
          c += uFlash;
          c += (hash(gl_FragCoord.xy + fract(uTime)) - 0.5) / 255.0;
          gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
        }`,
      depthTest: false, depthWrite: false
    }));
  }

  createTargets(w, h) {
    this.rtMain?.dispose(); this.rtRefract?.dispose(); this.rtLDR?.dispose();
    this.rtLDR = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    const depthTexture = new THREE.DepthTexture(w, h);
    depthTexture.type = THREE.UnsignedIntType;
    this.rtMain = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType, depthTexture,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter
    });
    this.rtRefract = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter
    });
    U.uRefract.value = this.rtRefract.texture;
    U.uResolution.value.set(w, h);
    if (this.fxaaQuad) this.fxaaQuad.material.uniforms.resolution.value.set(1 / w, 1 / h);
  }

  setSize(w, h) {
    w = Math.max(1, Math.floor(w)); h = Math.max(1, Math.floor(h));
    if (w === this.size.x && h === this.size.y) return;
    this.size.set(w, h);
    this.createTargets(w, h);
    this.bloom.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
  }

  render({ scene, transScene, camera, vmScene, vmCamera }) {
    const r = this.renderer;
    r.autoClear = false;
    // 1. opaque
    r.setRenderTarget(this.rtMain);
    r.setClearColor(0x000000, 1);
    r.clear(true, true, true);
    r.render(scene, camera);
    // 2. copie couleur + profondeur linéaire
    const cm = this.copyQuad.material.uniforms;
    cm.tColor.value = this.rtMain.texture;
    cm.tDepth.value = this.rtMain.depthTexture;
    cm.cameraNear.value = camera.near; cm.cameraFar.value = camera.far;
    r.setRenderTarget(this.rtRefract);
    this.copyQuad.render(r);
    // 3. transparents
    r.setRenderTarget(this.rtMain);
    r.render(transScene, camera);
    // 4. vue première personne
    if (vmScene) { r.clearDepth(); r.render(vmScene, vmCamera); }
    // 5. bloom
    if (this.bloomEnabled) this.bloom.render(r, null, this.rtMain, 0, false);
    // 6. composite
    const u = this.compositeQuad.material.uniforms;
    u.tScene.value = this.rtMain.texture;
    u.uExposure.value = this.grade.exposure;
    u.uSaturation.value = this.grade.saturation;
    u.uContrast.value = this.grade.contrast;
    u.uWhiteBalance.value.copy(this.grade.whiteBalance);
    u.uVignette.value = this.grade.vignette;
    r.setRenderTarget(this.fxaa ? this.rtLDR : null);
    this.compositeQuad.render(r);
    // 7. FXAA
    if (this.fxaa) {
      this.fxaaQuad.material.uniforms.tDiffuse.value = this.rtLDR.texture;
      r.setRenderTarget(null);
      this.fxaaQuad.render(r);
    }
  }
}
