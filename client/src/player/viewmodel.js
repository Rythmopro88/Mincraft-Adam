// =============================================================================
//  Vue première personne : bras / objet tenu, balancement de marche,
//  animation de frappe (minage / pose) et d'équipement.
// =============================================================================
import * as THREE from 'three';
import { createHeldMesh } from '../render/itemMesh.js';

export class ViewModel {
  constructor(env, assets) {
    this.assets = assets;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.01, 10);
    this.scene.add(env.vmLight, env.vmHemi);
    this.holder = new THREE.Group();
    this.scene.add(this.holder);
    // bras
    const skin = new THREE.MeshLambertMaterial({ color: 0xc8916b });
    const sleeve = new THREE.MeshLambertMaterial({ color: 0x3a7bd5 });
    this.arm = new THREE.Group();
    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, 0.5), skin);
    hand.position.z = -0.1;
    const sl = new THREE.Mesh(new THREE.BoxGeometry(0.235, 0.235, 0.32), sleeve);
    sl.position.z = 0.25;
    this.arm.add(hand, sl);
    this.holder.add(this.arm);
    this.item = null;
    this.itemId = -1;
    this.swing = 0;       // 0..1
    this.equip = 0;       // 0 = levé, 1 = baissé
    this.time = 0;
  }

  setSleeveColor(hex) { this.arm.children[1].material.color.set(hex); }

  setItem(id) {
    if (id === this.itemId) return;
    this.itemId = id;
    this.equip = 1;
    if (this.item) { this.holder.remove(this.item); this.item = null; }
    if (id) {
      this.item = createHeldMesh(id, this.assets);
      this.holder.add(this.item);
    }
    this.arm.visible = !id;
  }

  triggerSwing() { if (this.swing <= 0 || this.swing > 0.5) this.swing = 1; }

  update(dt, player, aspect) {
    this.time += dt;
    this.camera.aspect = aspect; this.camera.updateProjectionMatrix();
    this.equip = Math.max(0, this.equip - dt * 5);
    this.swing = Math.max(0, this.swing - dt * 4.5);
    const speed = Math.min(1, player.speedHorizontal() / 5);
    const bobT = player.bob * 1.8;
    const bobX = Math.sin(bobT) * 0.025 * speed;
    const bobY = -Math.abs(Math.cos(bobT)) * 0.025 * speed + Math.sin(this.time * 1.6) * 0.004;
    const s = 1 - this.swing;
    const swingCurve = Math.sin(s * Math.PI);
    const swingRot = Math.sin(Math.sqrt(s) * Math.PI);

    const h = this.holder;
    h.position.set(0.38 + bobX - swingCurve * 0.12, -0.36 + bobY - this.equip * 0.4 + swingCurve * 0.05, -0.62 - swingCurve * 0.08);
    h.rotation.set(-swingRot * 0.55, -swingRot * 0.25, swingRot * 0.1);
    if (this.item) {
      if (this.item.userData.isBlock) {
        this.item.scale.setScalar(0.32);
        this.item.position.set(0, 0.02, -0.05);
        this.item.rotation.set(0.1, Math.PI / 4 + 0.2, 0);
      } else {
        this.item.scale.setScalar(0.5);
        this.item.position.set(0.02, 0.1, -0.05);
        this.item.rotation.set(0.1, -Math.PI / 2 + 0.25, 0.55);
      }
    } else {
      this.arm.position.set(0.05, -0.05, 0.05);
      this.arm.rotation.set(0.25, 0.1, 0.12);
    }
  }
}
