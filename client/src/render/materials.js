// =============================================================================
//  Matériaux & shaders.
//  - Terrain : MeshStandardMaterial (PBR Three.js + ombres) étendu via
//    onBeforeCompile : texture array albedo + carte matériau (metal/rough/
//    émissif/teinte), AO par sommet, lumière ciel/blocs (torches), lumière de la
//    torche tenue en main, reflets du ciel (IBL procédurale), balancement des
//    feuilles, brouillard qui épouse exactement la couleur du ciel.
//  - Eau : réfraction écran + absorption selon l'épaisseur, Fresnel, reflets du
//    ciel, spéculaire solaire, vagues pixelisées (normal procédurale).
//  - Ciel : dégradé + halo solaire, soleil & lune carrés, étoiles scintillantes.
//  - Nuages : couche de nuages "voxel" dérivants.
// =============================================================================
import * as THREE from 'three';

/** Uniforms partagés par tous les matériaux (mis à jour une fois par frame). */
export const U = {
  uTime: { value: 0 },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
  uSkyZenith: { value: new THREE.Color(0.2, 0.4, 0.9) },
  uSkyHorizon: { value: new THREE.Color(0.6, 0.75, 0.95) },
  uSunGlow: { value: new THREE.Color(1, 0.6, 0.3) },
  uSunColor: { value: new THREE.Color(1, 1, 1) },
  uNight: { value: 0 },
  uSkyAmbient: { value: new THREE.Color(0.4, 0.45, 0.55) },
  uTorchColor: { value: new THREE.Color(0.9, 0.55, 0.26) },
  uHeldLight: { value: new THREE.Vector4(0, -1000, 0, 0) },
  uUnderwater: { value: 0 },
  uWaterFog: { value: new THREE.Color(0.02, 0.12, 0.2) },
  uWind: { value: 1 },
  uEmissive: { value: 1.9 },
  uRefract: { value: null },
  uResolution: { value: new THREE.Vector2(1, 1) },
  uAlbedo: { value: null },
  uMaterial: { value: null }
};

/** Fonction de couleur du ciel partagée (ciel, brouillard, reflets). */
export const SKY_GLSL = /* glsl */`
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uSunGlow;
uniform float uNight;
vec3 skyColor(vec3 dir) {
  float y = dir.y;
  vec3 col = mix(uSkyHorizon, uSkyZenith, pow(max(y, 0.0), 0.5));
  if (y < 0.0) col = mix(uSkyHorizon, uSkyHorizon * 0.45, clamp(-y * 2.5, 0.0, 1.0));
  float sd = max(dot(dir, uSunDir), 0.0);
  float band = pow(1.0 - abs(y), 5.0);
  col += uSunGlow * (pow(sd, 5.0) * 0.45 + pow(sd, 40.0) * 1.1) * (0.3 + 0.7 * band);
  float md = max(dot(dir, uMoonDir), 0.0);
  col += vec3(0.20, 0.28, 0.48) * pow(md, 16.0) * 0.12 * uNight;
  return col;
}
float lightCurveSky(float l) { return pow(clamp(l, 0.0, 1.0), 1.4); }
float lightCurveBlock(float l) { return pow(clamp(l, 0.0, 1.0), 1.9); }
`;

// ---------------------------------------------------------------------------
//  Terrain
// ---------------------------------------------------------------------------
const TERRAIN_VERT_PARS = /* glsl */`
attribute vec2 aUv;
attribute vec4 aData;
attribute vec4 aTint;
varying vec3 vTUv;
varying vec4 vLightData;
varying vec3 vTint;
varying vec3 vWPos;
uniform float uTime;
uniform float uWind;
`;
const SWAY_GLSL = /* glsl */`
  vTUv = vec3(aUv, aData.x);
  float aoBits = aData.y;
  float swayF = mod(floor(aoBits / 4.0 + 0.01), 2.0);
  vLightData = vec4(mod(aoBits, 4.0) / 3.0, aData.z / 240.0, aData.w / 240.0, swayF);
  vTint = aTint.rgb;
  #ifdef VOXEL_SWAY
  if (swayF > 0.5) {
    vec3 wp0 = (modelMatrix * vec4(transformed, 1.0)).xyz;
    float ph = uTime * 1.6 + wp0.x * 0.37 + wp0.z * 0.29 + wp0.y * 0.21;
    transformed.x += (sin(ph) * 0.04 + sin(ph * 2.3 + 1.3) * 0.015) * uWind;
    transformed.z += cos(ph * 0.83 + 0.7) * 0.035 * uWind;
    transformed.y += sin(ph * 1.4) * 0.01 * uWind;
  }
  #endif
`;

export function createTerrainMaterial({ cutout = false } = {}) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 1, side: THREE.FrontSide });
  mat.defines = { VOXEL_TERRAIN: '' };
  if (cutout) { mat.defines.VOXEL_CUTOUT = ''; mat.defines.VOXEL_SWAY = ''; }
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${TERRAIN_VERT_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${SWAY_GLSL}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n  vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', /* glsl */`#include <common>
precision highp sampler2DArray;
uniform sampler2DArray uAlbedo;
uniform sampler2DArray uMaterial;
uniform float uTime;
uniform vec3 uSkyAmbient;
uniform vec3 uTorchColor;
uniform vec4 uHeldLight;
uniform float uUnderwater;
uniform vec3 uWaterFog;
uniform float uEmissive;
varying vec3 vTUv;
varying vec4 vLightData;
varying vec3 vTint;
varying vec3 vWPos;
${SKY_GLSL}`)
      .replace('#include <map_fragment>', /* glsl */`
  vec3 tuv = vec3(vTUv.x, -vTUv.y, vTUv.z);
  vec4 texel = texture(uAlbedo, tuv);
  vec4 matS = texture(uMaterial, tuv);
  #ifdef VOXEL_CUTOUT
    if (texel.a < 0.42) discard;
  #endif
  vec3 alb = texel.rgb * mix(vec3(1.0), vTint, matS.a);
  diffuseColor.rgb *= alb;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = max(0.04, roughness * matS.g);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = metalness * matS.r;')
      .replace('#include <emissivemap_fragment>', /* glsl */`
  float pulse = 0.85 + 0.15 * sin(uTime * 2.0 + vWPos.x * 0.7 + vWPos.y * 1.3 + vWPos.z * 0.9);
  totalEmissiveRadiance += alb * matS.b * uEmissive * mix(1.0, pulse, step(0.5, 1.0 - matS.b));`)
      .replace('#include <lights_fragment_end>', /* glsl */`
  float skyL = vLightData.y;
  float blkL = vLightData.z;
  float heldD = distance(vWPos, uHeldLight.xyz);
  blkL = max(blkL, clamp((uHeldLight.w - heldD) / 15.0, 0.0, 1.0));
  float flick = 0.9 + 0.1 * sin(uTime * 9.0 + vWPos.x * 1.3 + vWPos.z * 1.7) * sin(uTime * 5.3 + vWPos.y);
  vec3 voxelAmbient = uSkyAmbient * lightCurveSky(skyL) + uTorchColor * lightCurveBlock(blkL) * flick + vec3(0.010, 0.010, 0.014);
  irradiance = voxelAmbient * PI;
  vec3 reflW = transformDirectionByInverseViewMatrix(reflect(-geometryViewDir, geometryNormal), viewMatrix);
  radiance = skyColor(normalize(vec3(reflW.x, abs(reflW.y), reflW.z))) * lightCurveSky(skyL) + uTorchColor * lightCurveBlock(blkL) * 0.5;
#include <lights_fragment_end>
  float sunVis = smoothstep(0.4, 0.95, skyL);
  reflectedLight.directDiffuse *= sunVis;
  reflectedLight.directSpecular *= sunVis;`)
      .replace('#include <aomap_fragment>', /* glsl */`
  float vao = mix(0.32, 1.0, vLightData.x);
  reflectedLight.indirectDiffuse *= vao;
  reflectedLight.indirectSpecular *= vao;
  reflectedLight.directDiffuse *= mix(1.0, vao, 0.35);`)
      .replace('#include <fog_fragment>', /* glsl */`
#ifdef USE_FOG
  vec3 fogRay = vWPos - cameraPosition;
  float fogDist = length(fogRay);
  float fogF = smoothstep(fogNear, fogFar, fogDist);
  vec3 fogC = uUnderwater > 0.5 ? uWaterFog : skyColor(fogRay / max(fogDist, 1e-4));
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogC, fogF);
#endif`);
  };
  mat.customProgramCacheKey = () => (cutout ? 'voxel-cutout' : 'voxel-opaque');
  return mat;
}

/** Matériau de profondeur pour les ombres des feuilles / plantes (alpha test + balancement). */
export function createCutoutDepthMaterial() {
  const mat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  mat.defines = { VOXEL_SWAY: '' };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${TERRAIN_VERT_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${SWAY_GLSL}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nprecision highp sampler2DArray;\nuniform sampler2DArray uAlbedo;\nvarying vec3 vTUv;`)
      .replace('#include <map_fragment>', `if (texture(uAlbedo, vec3(vTUv.x, -vTUv.y, vTUv.z)).a < 0.42) discard;`);
  };
  mat.customProgramCacheKey = () => 'voxel-cutout-depth';
  return mat;
}

// ---------------------------------------------------------------------------
//  Eau
// ---------------------------------------------------------------------------
const NOISE_GLSL = /* glsl */`
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
`;

export function createWaterMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: Object.assign({}, U, {
      fogNear: { value: 50 }, fogFar: { value: 100 }, fogColor: { value: new THREE.Color() }, fogDensity: { value: 0 }
    }),
    fog: true,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */`
      attribute vec2 aUv;
      attribute vec4 aData;
      varying vec3 vWPos;
      varying float vViewZ;
      varying vec3 vN;
      varying float vSky;
      varying float vBlk;
      varying float vTop;
      void main() {
        vTop = step(7.5, aData.y);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vN = normal;
        vSky = aData.z / 240.0;
        vBlk = aData.w / 240.0;
        vWPos = wp.xyz;
        vec4 mv = viewMatrix * wp;
        vViewZ = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uRefract;
      uniform vec2 uResolution;
      uniform float uTime;
      uniform vec3 uSunColor;
      uniform vec3 uSkyAmbient;
      uniform vec3 uTorchColor;
      uniform float uUnderwater;
      uniform vec3 uWaterFog;
      uniform float fogNear;
      uniform float fogFar;
      varying vec3 vWPos;
      varying float vViewZ;
      varying vec3 vN;
      varying float vSky;
      varying float vBlk;
      varying float vTop;
      ${SKY_GLSL}
      ${NOISE_GLSL}
      float waveH(vec2 p) {
        float t = uTime;
        float h = sin(dot(p, vec2(0.82, 0.57)) * 1.1 + t * 1.3) * 0.10;
        h += sin(dot(p, vec2(-0.47, 0.88)) * 1.7 + t * 1.7) * 0.06;
        h += vnoise(p * 1.6 + vec2(t * 0.35, t * 0.22)) * 0.14;
        h += vnoise(p * 3.7 - vec2(t * 0.5, -t * 0.33)) * 0.05;
        return h;
      }
      vec3 waveNormal(vec2 p) {
        p = floor(p * 16.0) / 16.0 + 1.0 / 32.0; // vagues pixelisées (identité voxel)
        float e = 0.0625;
        float h = waveH(p);
        float dx = (waveH(p + vec2(e, 0.0)) - h) / e;
        float dz = (waveH(p + vec2(0.0, e)) - h) / e;
        return normalize(vec3(-dx * 0.55, 1.0, -dz * 0.55));
      }
      void main() {
        bool under = !gl_FrontFacing;
        vec3 N = vTop > 0.5 ? waveNormal(vWPos.xz) : normalize(vN);
        if (under) N = -N;
        vec3 toCam = cameraPosition - vWPos;
        float camDist = length(toCam);
        vec3 V = toCam / camDist;
        float skyVis = lightCurveSky(vSky);
        float blkVis = lightCurveBlock(vBlk);

        vec2 suv = gl_FragCoord.xy / uResolution;
        float sceneZ = texture2D(uRefract, suv).a;
        float thick = max(sceneZ - vViewZ, 0.0);
        vec2 ruv = suv + N.xz * 0.035 * clamp(thick * 0.6, 0.0, 1.0);
        float rz = texture2D(uRefract, ruv).a;
        if (rz < vViewZ) { ruv = suv; rz = sceneZ; }
        vec3 refr = texture2D(uRefract, ruv).rgb;
        float dist = max(rz - vViewZ, 0.0) * camDist / max(vViewZ, 1e-3);

        vec3 lightAmt = uSkyAmbient * skyVis + uTorchColor * blkVis * 0.6 + vec3(0.005, 0.01, 0.015);
        vec3 scatter = vec3(0.04, 0.22, 0.30) * lightAmt;
        vec3 body;
        if (under) body = refr;
        else body = refr * exp(-dist * vec3(0.40, 0.12, 0.075)) + scatter * (1.0 - exp(-dist * 0.25));

        vec3 R = reflect(-V, N);
        vec3 refl = skyColor(normalize(vec3(R.x, abs(R.y), R.z))) * skyVis;
        float ndv = max(dot(N, V), 0.0);
        float fres = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
        if (under) { fres = smoothstep(0.75, 0.55, ndv); refl = uWaterFog; }
        vec3 col = mix(body, refl, clamp(fres, 0.0, 1.0));

        if (!under) {
          vec3 H = normalize(V + uSunDir);
          float nh = max(dot(N, H), 0.0);
          col += uSunColor * (pow(nh, 420.0) * 7.0 + pow(nh, 60.0) * 0.12) * skyVis * step(0.0, uSunDir.y + 0.05);
        }
        // brouillard (identique au terrain)
        float fogF = smoothstep(fogNear, fogFar, camDist);
        vec3 fogC = uUnderwater > 0.5 ? uWaterFog : skyColor(-V);
        col = mix(col, fogC, fogF);
        gl_FragColor = vec4(col, 1.0);
      }`
  });
}

// ---------------------------------------------------------------------------
//  Ciel
// ---------------------------------------------------------------------------
export function createSkyMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: U,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = position;
        vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position = vec4(p.xy, p.w * 0.99999, p.w);
      }`,
    fragmentShader: /* glsl */`
      uniform float uTime;
      uniform vec3 uSunColor;
      varying vec3 vDir;
      ${SKY_GLSL}
      ${NOISE_GLSL}
      vec2 squareCoords(vec3 dir, vec3 axis) {
        vec3 up = abs(axis.y) > 0.95 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
        vec3 t = normalize(cross(up, axis));
        vec3 b = cross(axis, t);
        return vec2(dot(dir, t), dot(dir, b)) / max(dot(dir, axis), 1e-3);
      }
      void main() {
        vec3 dir = normalize(vDir);
        vec3 col = skyColor(dir);
        // Étoiles (grille sur la sphère, scintillement)
        if (uNight > 0.01 && dir.y > -0.05) {
          vec3 sp = dir * 180.0;
          vec3 cell = floor(sp);
          float h = hash12(cell.xz + cell.y * 17.13);
          if (h > 0.9965) {
            vec3 f = fract(sp) - 0.5;
            float star = smoothstep(0.32, 0.0, length(f));
            float tw = 0.6 + 0.4 * sin(uTime * (2.0 + h * 6.0) + h * 40.0);
            col += vec3(0.9, 0.95, 1.0) * star * tw * uNight * 2.2 * smoothstep(-0.05, 0.2, dir.y);
          }
        }
        // Soleil carré
        if (dot(dir, uSunDir) > 0.0) {
          vec2 s = squareCoords(dir, uSunDir);
          float m = max(abs(s.x), abs(s.y));
          float disc = 1.0 - smoothstep(0.075, 0.08, m);
          col += uSunColor * disc * 14.0 + uSunColor * smoothstep(0.25, 0.0, m) * 0.25;
        }
        // Lune carrée pixelisée avec cratères
        if (dot(dir, uMoonDir) > 0.0) {
          vec2 s = squareCoords(dir, uMoonDir);
          float m = max(abs(s.x), abs(s.y));
          if (m < 0.06) {
            vec2 px = floor((s / 0.06 * 0.5 + 0.5) * 8.0);
            float crater = hash12(px + 3.7) > 0.75 ? 0.72 : 1.0;
            col += vec3(0.85, 0.88, 1.0) * crater * 2.2 * clamp(uNight + 0.3, 0.0, 1.0);
          }
          col += vec3(0.25, 0.3, 0.45) * smoothstep(0.3, 0.0, m) * 0.15 * uNight;
        }
        gl_FragColor = vec4(col, 1.0);
      }`
  });
}

// ---------------------------------------------------------------------------
//  Nuages voxel
// ---------------------------------------------------------------------------
export function createCloudMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: Object.assign({}, U, { uCloudLit: { value: new THREE.Color(1, 1, 1) }, uCloudShade: { value: new THREE.Color(0.7, 0.75, 0.85) }, uFade: { value: 300 } }),
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */`
      varying vec3 vWPos;
      void main() { vec4 wp = modelMatrix * vec4(position, 1.0); vWPos = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`,
    fragmentShader: /* glsl */`
      uniform float uTime;
      uniform vec3 uCloudLit;
      uniform vec3 uCloudShade;
      uniform float uFade;
      varying vec3 vWPos;
      ${SKY_GLSL}
      ${NOISE_GLSL}
      float coverAt(vec2 cell) {
        float n = vnoise(cell * 0.11) * 0.65 + vnoise(cell * 0.29 + 7.0) * 0.35;
        return step(0.6, n);
      }
      void main() {
        vec2 p = (vWPos.xz + vec2(uTime * 1.6, uTime * 0.5)) / 12.0;
        vec2 cell = floor(p);
        float c = coverAt(cell);
        if (c < 0.5) discard;
        vec2 f = fract(p);
        // biseau : bords plus sombres si la cellule voisine est vide (faux volume)
        float edge = 1.0;
        if (f.x < 0.12 && coverAt(cell + vec2(-1.0, 0.0)) < 0.5) edge = 0.82;
        if (f.x > 0.88 && coverAt(cell + vec2(1.0, 0.0)) < 0.5) edge = 0.78;
        if (f.y < 0.12 && coverAt(cell + vec2(0.0, -1.0)) < 0.5) edge = 0.86;
        if (f.y > 0.88 && coverAt(cell + vec2(0.0, 1.0)) < 0.5) edge = 0.8;
        vec3 col = mix(uCloudShade, uCloudLit, gl_FrontFacing ? 1.0 : 0.6) * edge;
        float d = length(vWPos.xz - cameraPosition.xz);
        float a = 0.86 * (1.0 - smoothstep(uFade * 0.55, uFade, d));
        vec3 dir = normalize(vWPos - cameraPosition);
        col = mix(col, skyColor(dir), smoothstep(uFade * 0.3, uFade, d) * 0.7);
        gl_FragColor = vec4(col, a);
      }`
  });
}
