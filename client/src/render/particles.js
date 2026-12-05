// =============================================================================
//  Particules :
//   - éclats de minage / casse (cubes instanciés, couleurs tirées de la texture,
//     gravité + collisions avec le monde)
//   - braises & étincelles des torches (points additifs HDR -> bloom)
//   - poussières ambiantes flottantes autour du joueur
// =============================================================================
import * as THREE from 'three';
import { IS_SOLID } from '../../../shared/blocks.js';
import { TS } from './textures.js';

const MAX_DEBRIS = 700;

export class Particles {
  constructor(scene, transScene, world, tiles, blocks) {
    this.world = world;
    this.tiles = tiles;
    this.blocks = blocks;
    // --- éclats
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.debris = new THREE.InstancedMesh(geo, mat, MAX_DEBRIS);
    this.debris.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debris.count = 0;
    this.debris.frustumCulled = false;
    this.debris.setColorAt(0, new THREE.Color());
    scene.add(this.debris);
    this.items = [];
    this.m4 = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.s = new THREE.Vector3(); this.p = new THREE.Vector3();
    this.col = new THREE.Color();

    // --- braises (points additifs)
    this.emberMax = 300;
    this.embers = [];
    const eg = new THREE.BufferGeometry();
    this.emberPos = new Float32Array(this.emberMax * 3);
    this.emberData = new Float32Array(this.emberMax * 2); // taille, intensité
    eg.setAttribute('position', new THREE.BufferAttribute(this.emberPos, 3).setUsage(THREE.DynamicDrawUsage));
    eg.setAttribute('aData', new THREE.BufferAttribute(this.emberData, 2).setUsage(THREE.DynamicDrawUsage));
    this.emberPoints = new THREE.Points(eg, new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 400 } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */`
        attribute vec2 aData; varying float vI; uniform float uScale;
        void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vI = aData.y; gl_PointSize = aData.x * uScale / -mv.z; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: /* glsl */`
        varying float vI;
        void main() { vec2 c = gl_PointCoord - 0.5; if (max(abs(c.x), abs(c.y)) > 0.5) discard; gl_FragColor = vec4(vec3(4.0, 1.6, 0.45) * vI, 1.0); }`
    }));
    this.emberPoints.frustumCulled = false;
    transScene.add(this.emberPoints);
    this.emitters = [];
    this.emitterTimer = 0;

    // --- poussières ambiantes
    this.dustCount = 260;
    const dg = new THREE.BufferGeometry();
    this.dustPos = new Float32Array(this.dustCount * 3);
    this.dustSeed = new Float32Array(this.dustCount);
    for (let i = 0; i < this.dustCount; i++) this.dustSeed[i] = Math.random() * 100;
    dg.setAttribute('position', new THREE.BufferAttribute(this.dustPos, 3).setUsage(THREE.DynamicDrawUsage));
    dg.setAttribute('aSeed', new THREE.BufferAttribute(this.dustSeed, 1));
    this.dustMat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(1, 0.95, 0.8) }, uTime: { value: 0 }, uScale: { value: 400 } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */`
        attribute float aSeed; varying float vA; uniform float uTime; uniform float uScale;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vA = (0.5 + 0.5 * sin(uTime * 0.8 + aSeed * 6.0)) * smoothstep(18.0, 4.0, -mv.z);
          gl_PointSize = (0.035 + fract(aSeed) * 0.03) * uScale / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        uniform vec3 uColor; varying float vA;
        void main() { float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(uColor * vA * (1.0 - d * 2.0) * 0.35, 1.0); }`
    });
    this.dust = new THREE.Points(dg, this.dustMat);
    this.dust.frustumCulled = false;
    transScene.add(this.dust);
    this.dustInit = false;
  }

  /** Couleur aléatoire tirée de la tuile du bloc. */
  sampleColor(blockId, out) {
    const b = this.blocks[blockId];
    const tile = this.tiles[b?.tex?.side ?? 0];
    for (let tries = 0; tries < 6; tries++) {
      const i = Math.floor(Math.random() * TS * TS);
      if (tile.c[i * 4 + 3] < 128) continue;
      const tint = tile.m[i * 4 + 3] > 128 ? [0.55, 0.8, 0.35] : [1, 1, 1];
      out.setRGB(tile.c[i * 4] / 255 * tint[0], tile.c[i * 4 + 1] / 255 * tint[1], tile.c[i * 4 + 2] / 255 * tint[2], THREE.SRGBColorSpace);
      return out;
    }
    return out.setRGB(0.5, 0.5, 0.5);
  }

  spawnDebris(x, y, z, blockId, count = 24, burst = true) {
    for (let i = 0; i < count; i++) {
      if (this.items.length >= MAX_DEBRIS) this.items.shift();
      const col = this.sampleColor(blockId, new THREE.Color());
      this.items.push({
        x: x + (burst ? Math.random() : 0.5 + (Math.random() - 0.5) * 0.9),
        y: y + (burst ? Math.random() : 0.5 + (Math.random() - 0.5) * 0.9),
        z: z + (burst ? Math.random() : 0.5 + (Math.random() - 0.5) * 0.9),
        vx: (Math.random() - 0.5) * (burst ? 4 : 2), vy: Math.random() * (burst ? 5 : 2.5), vz: (Math.random() - 0.5) * (burst ? 4 : 2),
        life: 0.6 + Math.random() * 0.8, size: 0.07 + Math.random() * 0.08, col, rx: Math.random() * 6, ry: Math.random() * 6
      });
    }
  }

  /** Petits éclats sur la face visée pendant le minage. */
  spawnHit(x, y, z, nx, ny, nz, blockId) {
    for (let i = 0; i < 3; i++) {
      if (this.items.length >= MAX_DEBRIS) this.items.shift();
      const px = x + 0.5 + nx * 0.52 + (nx ? 0 : (Math.random() - 0.5) * 0.9);
      const py = y + 0.5 + ny * 0.52 + (ny ? 0 : (Math.random() - 0.5) * 0.9);
      const pz = z + 0.5 + nz * 0.52 + (nz ? 0 : (Math.random() - 0.5) * 0.9);
      this.items.push({
        x: px, y: py, z: pz, vx: nx * 2 + (Math.random() - 0.5), vy: ny * 2 + Math.random() * 2, vz: nz * 2 + (Math.random() - 0.5),
        life: 0.35 + Math.random() * 0.3, size: 0.05 + Math.random() * 0.05, col: this.sampleColor(blockId, new THREE.Color()), rx: 0, ry: 0
      });
    }
  }

  update(dt, camPos, env, time) {
    // --- éclats
    const w = this.world;
    let n = 0;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const p = this.items[i];
      p.life -= dt;
      if (p.life <= 0) { this.items.splice(i, 1); continue; }
      p.vy -= 18 * dt;
      const nx = p.x + p.vx * dt, ny = p.y + p.vy * dt, nz = p.z + p.vz * dt;
      const id = w.getBlock(Math.floor(nx), Math.floor(ny), Math.floor(nz));
      if (id > 0 && IS_SOLID[id]) {
        if (w.getBlock(Math.floor(p.x), Math.floor(ny), Math.floor(p.z)) > 0 && IS_SOLID[w.getBlock(Math.floor(p.x), Math.floor(ny), Math.floor(p.z))]) { p.vy *= -0.25; p.vx *= 0.6; p.vz *= 0.6; }
        else { p.vx *= -0.3; p.vz *= -0.3; }
      } else { p.x = nx; p.y = ny; p.z = nz; }
      p.rx += dt * 4; p.ry += dt * 3;
    }
    for (const p of this.items) {
      const s = p.size * Math.min(1, p.life * 3);
      this.q.setFromEuler(new THREE.Euler(p.rx, p.ry, 0));
      this.m4.compose(this.p.set(p.x, p.y, p.z), this.q, this.s.set(s, s, s));
      this.debris.setMatrixAt(n, this.m4);
      this.debris.setColorAt(n, p.col);
      n++;
    }
    this.debris.count = n;
    this.debris.instanceMatrix.needsUpdate = true;
    if (this.debris.instanceColor) this.debris.instanceColor.needsUpdate = true;

    // --- braises des torches
    this.emitterTimer -= dt;
    if (this.emitterTimer <= 0) { this.emitterTimer = 0.5; w.emittersNear(camPos.x, camPos.z, 28, this.emitters); }
    const em = this.emitters;
    for (let i = 0; i < em.length; i += 3) {
      if (Math.random() < dt * 2.2 && this.embers.length < this.emberMax) {
        this.embers.push({ x: em[i] + (Math.random() - 0.5) * 0.06, y: em[i + 1], z: em[i + 2] + (Math.random() - 0.5) * 0.06, vx: (Math.random() - 0.5) * 0.25, vy: 0.5 + Math.random() * 0.7, vz: (Math.random() - 0.5) * 0.25, life: 0.6 + Math.random() * 0.9, max: 1.5, size: 0.025 + Math.random() * 0.025 });
      }
    }
    let k = 0;
    for (let i = this.embers.length - 1; i >= 0; i--) {
      const e = this.embers[i];
      e.life -= dt;
      if (e.life <= 0) { this.embers.splice(i, 1); continue; }
      e.x += (e.vx + Math.sin(time * 3 + i) * 0.15) * dt; e.y += e.vy * dt; e.z += e.vz * dt;
    }
    for (const e of this.embers) {
      this.emberPos[k * 3] = e.x; this.emberPos[k * 3 + 1] = e.y; this.emberPos[k * 3 + 2] = e.z;
      this.emberData[k * 2] = e.size; this.emberData[k * 2 + 1] = Math.min(1, e.life * 1.5);
      k++;
    }
    this.emberPoints.geometry.setDrawRange(0, k);
    this.emberPoints.geometry.attributes.position.needsUpdate = true;
    this.emberPoints.geometry.attributes.aData.needsUpdate = true;

    // --- poussières ambiantes : boîte qui se répète autour de la caméra
    const R = 14;
    for (let i = 0; i < this.dustCount; i++) {
      const sd = this.dustSeed[i];
      let x = this.dustPos[i * 3], y = this.dustPos[i * 3 + 1], z = this.dustPos[i * 3 + 2];
      if (!this.dustInit) { x = camPos.x + (Math.random() - 0.5) * 2 * R; y = camPos.y + (Math.random() - 0.5) * 2 * R; z = camPos.z + (Math.random() - 0.5) * 2 * R; }
      x += Math.sin(time * 0.3 + sd) * 0.12 * dt; y += Math.sin(time * 0.21 + sd * 2) * 0.08 * dt + 0.03 * dt; z += Math.cos(time * 0.27 + sd) * 0.12 * dt;
      if (x - camPos.x > R) x -= 2 * R; else if (x - camPos.x < -R) x += 2 * R;
      if (y - camPos.y > R) y -= 2 * R; else if (y - camPos.y < -R) y += 2 * R;
      if (z - camPos.z > R) z -= 2 * R; else if (z - camPos.z < -R) z += 2 * R;
      this.dustPos[i * 3] = x; this.dustPos[i * 3 + 1] = y; this.dustPos[i * 3 + 2] = z;
    }
    this.dustInit = true;
    this.dust.geometry.attributes.position.needsUpdate = true;
    this.dustMat.uniforms.uTime.value = time;
    this.dustMat.uniforms.uColor.value.copy(env.dustColor);
  }

  setViewportScale(h, fov) {
    const s = h / (2 * Math.tan((fov * Math.PI) / 360));
    this.emberPoints.material.uniforms.uScale.value = s;
    this.dustMat.uniforms.uScale.value = s;
  }
}
