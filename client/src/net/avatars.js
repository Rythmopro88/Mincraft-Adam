// =============================================================================
//  Avatars des joueurs distants : modèle voxel articulé (tête, corps, bras,
//  jambes), animations (marche selon la vitesse, saut, sneak, nage, frappe),
//  pseudo flottant, objet tenu en main, interpolation des positions.
// =============================================================================
import * as THREE from 'three';
import { createHeldMesh } from '../render/itemMesh.js';
import { FLAG } from '../../../shared/protocol.js';

const PX = 1.8 / 32; // un "pixel" de skin = 1/32 de la hauteur du joueur
const INTERP_DELAY = 110; // ms

function pixelCanvas(w, h, painter) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  painter(ctx, w, h);
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const shadeHex = (hex, f) => {
  const c = new THREE.Color(hex); c.multiplyScalar(f);
  return `#${c.getHexString()}`;
};
function noiseFill(ctx, w, h, base, amt = 0.08) {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    ctx.fillStyle = shadeHex(base, 1 - amt + Math.random() * amt * 2);
    ctx.fillRect(x, y, 1, 1);
  }
}

/** Matériaux (6 faces) d'une partie du corps. */
function partMaterials(faces) {
  // ordre BoxGeometry : +x, -x, +y, -y, +z, -z  (le visage regarde -z)
  return faces.map((tex) => new THREE.MeshLambertMaterial({ map: tex }));
}

function buildSkin(color) {
  const skin = '#c8916b', hair = shadeHex(color, 0.35), shirt = color, pants = '#2c3e70', shoes = '#3a3a3a';
  const hairSide = pixelCanvas(8, 8, (c) => { noiseFill(c, 8, 8, skin, 0.04); c.fillStyle = hair; c.fillRect(0, 0, 8, 3); c.fillRect(0, 3, 2, 2); });
  const face = pixelCanvas(8, 8, (c) => {
    noiseFill(c, 8, 8, skin, 0.04);
    c.fillStyle = hair; c.fillRect(0, 0, 8, 2); c.fillRect(0, 2, 1, 1); c.fillRect(7, 2, 1, 1);
    c.fillStyle = '#ffffff'; c.fillRect(1, 4, 2, 1); c.fillRect(5, 4, 2, 1);
    c.fillStyle = '#2b4fa8'; c.fillRect(2, 4, 1, 1); c.fillRect(5, 4, 1, 1);
    c.fillStyle = '#8a5a44'; c.fillRect(3, 6, 2, 1);
  });
  const back = pixelCanvas(8, 8, (c) => { noiseFill(c, 8, 8, hair, 0.1); c.fillStyle = skin; c.fillRect(0, 7, 8, 1); });
  const top = pixelCanvas(8, 8, (c) => noiseFill(c, 8, 8, hair, 0.12));
  const chin = pixelCanvas(8, 8, (c) => noiseFill(c, 8, 8, skin, 0.04));
  const shirtT = pixelCanvas(8, 12, (c) => { noiseFill(c, 8, 12, shirt, 0.06); c.fillStyle = shadeHex(shirt, 0.75); c.fillRect(0, 10, 8, 2); c.fillStyle = skin; c.fillRect(3, 0, 2, 1); });
  const shirtB = pixelCanvas(8, 12, (c) => { noiseFill(c, 8, 12, shirt, 0.06); c.fillStyle = shadeHex(shirt, 0.75); c.fillRect(0, 10, 8, 2); });
  const shirtTop = pixelCanvas(8, 4, (c) => noiseFill(c, 8, 4, shirt, 0.06));
  const arm = pixelCanvas(4, 12, (c) => { noiseFill(c, 4, 12, skin, 0.04); c.fillStyle = shirt; c.fillRect(0, 0, 4, 4); });
  const armTop = pixelCanvas(4, 4, (c) => noiseFill(c, 4, 4, shirt, 0.06));
  const hand = pixelCanvas(4, 4, (c) => noiseFill(c, 4, 4, skin, 0.04));
  const leg = pixelCanvas(4, 12, (c) => { noiseFill(c, 4, 12, pants, 0.06); c.fillStyle = shoes; c.fillRect(0, 10, 4, 2); });
  const legTop = pixelCanvas(4, 4, (c) => noiseFill(c, 4, 4, pants, 0.06));
  const sole = pixelCanvas(4, 4, (c) => noiseFill(c, 4, 4, shoes, 0.06));
  return {
    head: partMaterials([hairSide, hairSide, top, chin, back, face]),
    body: partMaterials([shirtB, shirtB, shirtTop, shirtTop, shirtB, shirtT]),
    arm: partMaterials([arm, arm, armTop, hand, arm, arm]),
    leg: partMaterials([leg, leg, legTop, sole, leg, leg])
  };
}

function makeNameTag(name, color) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  ctx.font = 'bold 28px system-ui, sans-serif';
  const w = Math.ceil(ctx.measureText(name).width) + 28;
  c.width = w; c.height = 44;
  ctx.font = 'bold 28px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.beginPath(); ctx.roundRect(0, 0, w, 44, 10); ctx.fill();
  ctx.fillStyle = color; ctx.fillRect(8, 16, 6, 12);
  ctx.fillStyle = '#ffffff'; ctx.textBaseline = 'middle';
  ctx.fillText(name, 20, 23);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sp.scale.set((w / 44) * 0.32, 0.32, 1);
  sp.renderOrder = 50;
  return sp;
}

export class RemotePlayer {
  constructor(info, assets) {
    this.id = info.id;
    this.name = info.name;
    this.color = info.color || '#3498db';
    this.assets = assets;
    this.snaps = [];
    this.root = new THREE.Group();
    const m = buildSkin(this.color);
    const box = (w, h, d) => new THREE.BoxGeometry(w * PX, h * PX, d * PX);

    this.body = new THREE.Group();          // pivot aux hanches
    this.body.position.y = 12 * PX;
    this.root.add(this.body);
    const torso = new THREE.Mesh(box(8, 12, 4), m.body);
    torso.position.y = 6 * PX;
    this.body.add(torso);
    this.headPivot = new THREE.Group(); this.headPivot.position.y = 12 * PX;
    const head = new THREE.Mesh(box(8, 8, 8), m.head);
    head.position.y = 4 * PX;
    this.headPivot.add(head);
    this.body.add(this.headPivot);
    const limb = (mats, x, y, parent) => {
      const pivot = new THREE.Group(); pivot.position.set(x * PX, y * PX, 0);
      const mesh = new THREE.Mesh(box(4, 12, 4), mats); mesh.position.y = -6 * PX;
      pivot.add(mesh); parent.add(pivot);
      return pivot;
    };
    this.armR = limb(m.arm, -6, 12, this.body);
    this.armL = limb(m.arm, 6, 12, this.body);
    this.legR = limb(m.leg, -2, 12, this.root);
    this.legL = limb(m.leg, 2, 12, this.root);
    this.root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });

    this.tag = makeNameTag(this.name, this.color);
    this.tag.position.y = 2.2;
    this.root.add(this.tag);

    this.heldId = -1;
    this.held = null;
    this.walkPhase = 0;
    this.swing = 0;
    this.pos = new THREE.Vector3(); this.prevPos = new THREE.Vector3();
    this.yaw = 0; this.pitch = 0; this.flags = 0; this.speed = 0;
    if (info.p) this.pushSnap(info.p[0], info.p[1], info.p[2], info.r?.[0] ?? 0, info.r?.[1] ?? 0, info.f ?? 0, info.h ?? 0, true);
  }

  pushSnap(x, y, z, yaw, pitch, flags, held, teleport = false) {
    const t = performance.now();
    this.snaps.push({ t, x, y, z, yaw, pitch, flags, held });
    if (this.snaps.length > 30) this.snaps.shift();
    if (teleport) { this.pos.set(x, y, z); this.prevPos.copy(this.pos); this.yaw = yaw; }
  }

  setHeld(id) {
    if (id === this.heldId) return;
    this.heldId = id;
    if (this.held) { this.armR.remove(this.held); this.held = null; }
    if (id) {
      this.held = createHeldMesh(id, this.assets);
      if (this.held) {
        const blk = this.held.userData.isBlock;
        this.held.scale.setScalar(blk ? 0.22 : 0.4);
        this.held.position.set(0, -11 * PX, -3 * PX);
        this.held.rotation.set(blk ? 0 : Math.PI / 2 - 0.3, blk ? Math.PI / 4 : -Math.PI / 2, 0);
        this.held.traverse((o) => { if (o.isMesh) o.castShadow = true; });
        this.armR.add(this.held);
      }
    }
  }

  triggerSwing() { this.swing = 1; }

  update(dt) {
    // interpolation entre deux instantanés encadrant (maintenant - délai)
    const rt = performance.now() - INTERP_DELAY;
    const s = this.snaps;
    if (s.length) {
      let a = s[0], b = s[s.length - 1];
      for (let i = 0; i < s.length - 1; i++) if (s[i].t <= rt && s[i + 1].t >= rt) { a = s[i]; b = s[i + 1]; break; }
      const span = b.t - a.t;
      const k = span > 0 ? Math.min(1, Math.max(0, (rt - a.t) / span)) : 1;
      this.prevPos.copy(this.pos);
      this.pos.set(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k);
      let dy = b.yaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.yaw = a.yaw + dy * k;
      this.pitch = a.pitch + (b.pitch - a.pitch) * k;
      this.flags = b.flags;
      this.setHeld(b.held);
      while (s.length > 2 && s[1].t < rt) s.shift();
    }
    const v = dt > 0 ? Math.hypot(this.pos.x - this.prevPos.x, this.pos.z - this.prevPos.z) / dt : 0;
    this.speed += (Math.min(v, 8) - this.speed) * Math.min(1, dt * 10);

    const sneak = this.flags & FLAG.SNEAK, fly = this.flags & FLAG.FLY, swim = this.flags & FLAG.SWIM, ground = this.flags & FLAG.GROUND;
    this.root.position.copy(this.pos);
    this.root.rotation.y = this.yaw;
    this.headPivot.rotation.x = this.pitch;

    // marche : amplitude proportionnelle à la vitesse
    this.walkPhase += dt * this.speed * 2.2;
    const amp = Math.min(1, this.speed / 4.3) * (fly ? 0.15 : 0.9);
    const sw = Math.sin(this.walkPhase) * amp;
    this.legR.rotation.x = sw; this.legL.rotation.x = -sw;
    this.armR.rotation.x = -sw * 0.8; this.armL.rotation.x = sw * 0.8;
    this.armR.rotation.z = 0.05; this.armL.rotation.z = -0.05;
    if (!ground && !swim && !fly) { this.armR.rotation.z = 0.35; this.armL.rotation.z = -0.35; this.legR.rotation.x = 0.25; this.legL.rotation.x = -0.1; }
    if (swim && !ground) { const p = Math.sin(performance.now() * 0.006); this.armR.rotation.x = 2.6 + p * 0.5; this.armL.rotation.x = 2.6 - p * 0.5; }
    if (this.heldId) this.armR.rotation.x = this.armR.rotation.x * 0.5 + 0.3;
    // frappe
    if (this.swing > 0) {
      this.swing = Math.max(0, this.swing - dt * 4);
      const k = Math.sin((1 - this.swing) * Math.PI);
      this.armR.rotation.x += k * 1.4;
      this.armR.rotation.z += k * 0.3;
    }
    // sneak : buste penché
    this.body.rotation.x = sneak ? -0.45 : 0;
    this.body.position.y = (sneak ? 10.5 : 12) * PX;
    this.headPivot.rotation.x = this.pitch + (sneak ? 0.45 : 0);
    this.tag.position.y = sneak ? 2.0 : 2.2;
  }

  dispose() {
    this.root.traverse((o) => {
      if (o.isMesh) { o.geometry.dispose(); [].concat(o.material).forEach((mm) => { mm.map?.dispose?.(); mm.dispose(); }); }
      if (o.isSprite) { o.material.map.dispose(); o.material.dispose(); }
    });
  }
}

export class AvatarManager {
  constructor(scene, assets) {
    this.scene = scene;
    this.assets = assets;
    this.players = new Map();
  }
  add(info) {
    if (this.players.has(info.id)) return this.players.get(info.id);
    const rp = new RemotePlayer(info, this.assets);
    this.players.set(info.id, rp);
    this.scene.add(rp.root);
    return rp;
  }
  remove(id) {
    const rp = this.players.get(id);
    if (!rp) return;
    this.scene.remove(rp.root);
    rp.dispose();
    this.players.delete(id);
  }
  clear() { for (const id of [...this.players.keys()]) this.remove(id); }
  applyStates(list, selfId) {
    for (const [id, x, y, z, yaw, pitch, f, h] of list) {
      if (id === selfId) continue;
      const rp = this.players.get(id);
      if (rp) rp.pushSnap(x, y, z, yaw, pitch, f, h);
    }
  }
  update(dt) { for (const rp of this.players.values()) rp.update(dt); }
  /** Un joueur distant occupe-t-il cette cellule ? (pose de bloc sécurisée) */
  intersectsBlock(bx, by, bz) {
    for (const rp of this.players.values()) {
      const p = rp.pos;
      if (bx + 1 > p.x - 0.3 && bx < p.x + 0.3 && by + 1 > p.y && by < p.y + 1.8 && bz + 1 > p.z - 0.3 && bz < p.z + 0.3) return true;
    }
    return false;
  }
}
