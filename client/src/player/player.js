// =============================================================================
//  Joueur : contrôles FPS, physique AABB (glissement contre les parois),
//  saut, sprint, sneak (sécurité aux rebords), vol (double Espace), nage.
// =============================================================================
import * as THREE from 'three';
import { B, BLOCKS, IS_SOLID } from '../../../shared/blocks.js';

const HALF_W = 0.3;
const HEIGHT = 1.8;
const SNEAK_HEIGHT = 1.5;
const EYE = 1.62;
const GRAVITY = 28;
const JUMP_V = 8.7;
const EPS = 1e-4;

export class Player {
  constructor(world) {
    this.world = world;
    this.pos = new THREE.Vector3(0.5, 90, 0.5);
    this.vel = new THREE.Vector3();
    this.yaw = 0; this.pitch = 0;
    this.onGround = false;
    this.inWater = false; this.headInWater = false; this.wasInWater = false;
    this.flying = false; this.sneaking = false; this.sprinting = false;
    this.creative = false;
    this.keys = new Set();
    this.lastSpace = 0;
    this.lastForward = 0;
    this.eyeOffset = EYE;
    this.walkDist = 0; this.stepAccum = 0;
    this.bob = 0;
    this.horizontalCollision = false;
    this.events = { onStep: null, onLand: null, onJump: null, onSplash: null, onFlyToggle: null };
    this.fallStartY = null;
    this.frozen = true; // tant que le terrain n'est pas prêt
  }

  get height() { return this.sneaking && !this.flying ? SNEAK_HEIGHT : HEIGHT; }

  eyePosition(out) { return out.set(this.pos.x, this.pos.y + this.eyeOffset, this.pos.z); }

  lookDir(out) {
    const cp = Math.cos(this.pitch);
    return out.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
  }

  // ------------------------------------------------------------- entrées
  keyDown(code) {
    if (this.keys.has(code)) return;
    this.keys.add(code);
    const now = performance.now();
    if (code === 'Space') {
      if (this.creative && now - this.lastSpace < 300) {
        this.flying = !this.flying;
        this.vel.y = 0;
        this.events.onFlyToggle?.(this.flying);
        this.lastSpace = 0;
      } else this.lastSpace = now;
    }
    if (code === 'KeyW' || code === 'KeyZ') {
      if (now - this.lastForward < 280) this.sprinting = true;
      this.lastForward = now;
    }
    if (code === 'ControlLeft' || code === 'ControlRight') this.sprinting = true;
  }
  keyUp(code) { this.keys.delete(code); }
  clearKeys() { this.keys.clear(); this.sprinting = false; }

  look(dx, dy, sensitivity) {
    const s = 0.0022 * sensitivity;
    this.yaw -= dx * s;
    this.pitch = Math.max(-Math.PI / 2 + 0.01, Math.min(Math.PI / 2 - 0.01, this.pitch - dy * s));
  }

  // ------------------------------------------------------------- monde
  solidAt(x, y, z) {
    const id = this.world.getBlock(x, y, z);
    if (id < 0) return true; // chunk non chargé : mur invisible
    return IS_SOLID[id] === 1;
  }

  collides(px, py, pz, h = this.height) {
    const x0 = Math.floor(px - HALF_W + EPS), x1 = Math.floor(px + HALF_W - EPS);
    const y0 = Math.floor(py + EPS), y1 = Math.floor(py + h - EPS);
    const z0 = Math.floor(pz - HALF_W + EPS), z1 = Math.floor(pz + HALF_W - EPS);
    for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      if (this.solidAt(x, y, z)) return true;
    }
    return false;
  }

  /** Le joueur occupe-t-il cette cellule ? (pose de bloc sécurisée) */
  intersectsBlock(bx, by, bz) {
    const p = this.pos;
    return bx + 1 > p.x - HALF_W && bx < p.x + HALF_W && by + 1 > p.y && by < p.y + this.height && bz + 1 > p.z - HALF_W && bz < p.z + HALF_W;
  }

  blockBelow() {
    const id = this.world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y - 0.2), Math.floor(this.pos.z));
    return id;
  }

  // ------------------------------------------------------------- simulation
  update(dt) {
    if (this.frozen) return;
    const steps = Math.ceil(dt / (1 / 120));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) this.step(h);
    // hauteur des yeux lissée (sneak)
    const targetEye = this.sneaking && !this.flying ? EYE - 0.28 : EYE;
    this.eyeOffset += (targetEye - this.eyeOffset) * Math.min(1, dt * 14);
  }

  step(dt) {
    const k = this.keys;
    const fwd = (k.has('KeyW') || k.has('KeyZ') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const strafe = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('KeyQ') || k.has('ArrowLeft') ? 1 : 0);
    const jump = k.has('Space');
    this.sneaking = k.has('ShiftLeft') || k.has('ShiftRight');
    if (fwd <= 0 || this.sneaking) this.sprinting = false;

    // milieu aquatique
    const feetId = this.world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y + 0.1), Math.floor(this.pos.z));
    const waistId = this.world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y + 0.8), Math.floor(this.pos.z));
    const headId = this.world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y + this.eyeOffset), Math.floor(this.pos.z));
    this.inWater = feetId === B.WATER || waistId === B.WATER;
    this.headInWater = headId === B.WATER;
    if (this.inWater && !this.wasInWater && this.vel.y < -4) this.events.onSplash?.(this.vel.y);
    this.wasInWater = this.inWater;

    // vitesse cible
    let speed = 4.3;
    if (this.flying) speed = this.sprinting ? 21 : 10.9;
    else if (this.inWater) speed = this.sprinting ? 3.4 : 2.3;
    else if (this.sneaking) speed = 1.35;
    else if (this.sprinting) speed = 5.7;

    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    let mx = -sin * fwd + cos * strafe, mz = -cos * fwd - sin * strafe;
    const len = Math.hypot(mx, mz);
    if (len > 0) { mx /= len; mz /= len; }
    const tx = mx * speed, tz = mz * speed;
    const accel = this.flying ? 6 : this.inWater ? 5 : this.onGround ? 14 : 3.2;
    const a = Math.min(1, dt * accel);
    this.vel.x += (tx - this.vel.x) * a;
    this.vel.z += (tz - this.vel.z) * a;

    // vertical
    if (this.flying) {
      const vy = (jump ? 1 : 0) - (this.sneaking ? 1 : 0);
      this.vel.y += (vy * 9 - this.vel.y) * Math.min(1, dt * 8);
    } else if (this.inWater) {
      this.vel.y -= 7 * dt;
      if (jump) this.vel.y = Math.min(this.vel.y + 24 * dt, this.horizontalCollision ? 5.5 : 3.2);
      this.vel.y *= Math.pow(0.12, dt);
      this.vel.y = Math.max(this.vel.y, -3.5);
    } else {
      this.vel.y -= GRAVITY * dt;
      this.vel.y = Math.max(this.vel.y, -60);
      if (jump && this.onGround) {
        this.vel.y = JUMP_V;
        if (this.sprinting) { this.vel.x += -sin * 1.6; this.vel.z += -cos * 1.6; }
        this.events.onJump?.();
      }
    }

    // déplacements axe par axe (glissement)
    const wasGround = this.onGround;
    const fallSpeed = this.vel.y;
    this.onGround = false;
    this.horizontalCollision = false;
    // Y
    let ny = this.pos.y + this.vel.y * dt;
    if (this.collides(this.pos.x, ny, this.pos.z)) {
      if (this.vel.y < 0) {
        ny = Math.floor(ny) + 1;
        if (this.collides(this.pos.x, ny, this.pos.z)) ny = this.pos.y;
        this.onGround = true;
      } else {
        ny = Math.floor(ny + this.height) - this.height - EPS * 2;
        if (this.collides(this.pos.x, ny, this.pos.z)) ny = this.pos.y;
      }
      this.vel.y = 0;
    }
    this.pos.y = ny;
    if (this.onGround && this.flying) { this.flying = false; this.events.onFlyToggle?.(false); }

    // sécurité aux rebords : en sneak on ne tombe pas
    const edgeGuard = this.sneaking && !this.flying && !this.inWater && (this.onGround || wasGround);
    const supported = (px, pz) => this.collides(px, this.pos.y - 0.6, pz, 0.55);
    // X
    let nx = this.pos.x + this.vel.x * dt;
    if (this.collides(nx, this.pos.y, this.pos.z) || (edgeGuard && !supported(nx, this.pos.z))) {
      this.horizontalCollision = !edgeGuard || this.collides(nx, this.pos.y, this.pos.z);
      nx = this.pos.x; this.vel.x = 0;
    }
    this.pos.x = nx;
    // Z
    let nz = this.pos.z + this.vel.z * dt;
    if (this.collides(this.pos.x, this.pos.y, nz) || (edgeGuard && !supported(this.pos.x, nz))) {
      this.horizontalCollision = this.horizontalCollision || !edgeGuard || this.collides(this.pos.x, this.pos.y, nz);
      nz = this.pos.z; this.vel.z = 0;
    }
    this.pos.z = nz;

    // atterrissage / pas
    if (this.onGround && !wasGround && fallSpeed < -6) this.events.onLand?.(-fallSpeed, this.blockBelow());
    const hs = Math.hypot(this.vel.x, this.vel.z);
    if ((this.onGround || this.inWater) && hs > 0.5 && !this.flying) {
      const d = hs * dt;
      this.walkDist += d;
      this.stepAccum += d;
      const stride = this.inWater ? 2.6 : this.sprinting ? 2.4 : this.sneaking ? 1.4 : 2.0;
      if (this.stepAccum > stride) { this.stepAccum = 0; this.events.onStep?.(this.inWater && !this.onGround ? B.WATER : this.blockBelow()); }
    }
    this.bob += (this.onGround && !this.flying ? hs : 0) * dt;
    if (this.pos.y < -40) { this.pos.y = 140; this.vel.set(0, 0, 0); }
  }

  /** Place le joueur au-dessus du sol au point (x, z). */
  placeAt(x, y, z) {
    this.pos.set(x, y, z);
    this.vel.set(0, 0, 0);
    for (let i = 0; i < 160 && this.collides(this.pos.x, this.pos.y, this.pos.z); i++) this.pos.y += 1;
  }

  speedHorizontal() { return Math.hypot(this.vel.x, this.vel.z); }
  isOnSolid() { return this.onGround; }
}

export function blockSound(id) { return BLOCKS[id]?.sound ?? 'stone'; }
