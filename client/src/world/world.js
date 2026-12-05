// =============================================================================
//  World : gestion des chunks côté client.
//  - Pool de Web Workers (génération + maillage non bloquants).
//  - Chargement / déchargement circulaire autour du joueur, priorisé par distance.
//  - Stockage compact (Uint8Array 16x128x16 = 32 Ko / chunk).
//  - Couche d'éditions persistante (rejouée à la régénération / au réseau).
// =============================================================================
import * as THREE from 'three';
import { CHUNK_SIZE as CS, CHUNK_HEIGHT as CH, B, idx, BLOCKS } from '../../../shared/blocks.js';

const key = (cx, cz) => `${cx},${cz}`;
const MAX_INFLIGHT_PER_WORKER = 2;

export class World {
  /**
   * @param {{scene: THREE.Scene, transScene: THREE.Scene, materials: {opaque, cutout, water, cutoutDepth}}} opts
   */
  constructor(opts) {
    this.scene = opts.scene;
    this.transScene = opts.transScene;
    this.materials = opts.materials;
    this.seed = 1;
    this.renderDistance = 8;
    this.chunks = new Map();
    this.edits = new Map();          // chunkKey -> Map(localIdx -> blockId)
    this.listeners = new Set();
    this.jobId = 1;
    this.jobs = new Map();
    this.centerCx = 1e9; this.centerCz = 1e9;
    this.genWanted = [];
    this.needsMesh = new Set();
    this.meshResults = [];
    this.lastWantedUpdate = 0;
    this.stats = { chunks: 0, meshed: 0, triangles: 0, pendingGen: 0, pendingMesh: 0 };

    const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1));
    this.workers = [];
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      w.inflight = 0;
      w.onmessage = (e) => this.onWorkerMessage(w, e.data);
      w.onerror = (e) => console.error('[worker]', e.message || e);
      this.workers.push(w);
    }
  }

  // ---------------------------------------------------------------- API blocs
  getChunk(cx, cz) { return this.chunks.get(key(cx, cz)); }

  getBlock(x, y, z) {
    if (y < 0) return B.BEDROCK;
    if (y >= CH) return B.AIR;
    const cx = Math.floor(x / CS), cz = Math.floor(z / CS);
    const c = this.chunks.get(key(cx, cz));
    if (!c || !c.blocks) return -1; // inconnu (non chargé)
    return c.blocks[idx(x - cx * CS, y, z - cz * CS)];
  }

  isLoadedAt(x, z) {
    const c = this.chunks.get(key(Math.floor(x / CS), Math.floor(z / CS)));
    return !!(c && c.blocks);
  }

  isMeshedAt(x, z) {
    const c = this.chunks.get(key(Math.floor(x / CS), Math.floor(z / CS)));
    return !!(c && c.meshedVersion >= 0);
  }

  biomeAt(x, z) {
    const cx = Math.floor(x / CS), cz = Math.floor(z / CS);
    const c = this.chunks.get(key(cx, cz));
    if (!c || !c.biomes) return -1;
    return c.biomes[(Math.floor(x) - cx * CS) + (Math.floor(z) - cz * CS) * CS];
  }

  /** Modifie un bloc. source : 'local' | 'net' | 'revert'. */
  setBlock(x, y, z, id, source = 'local') {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    if (y < 0 || y >= CH) return false;
    const cx = Math.floor(x / CS), cz = Math.floor(z / CS);
    const lx = x - cx * CS, lz = z - cz * CS;
    const k = key(cx, cz);
    const li = idx(lx, y, lz);
    let em = this.edits.get(k);
    if (!em) { em = new Map(); this.edits.set(k, em); }
    em.set(li, id);
    const c = this.chunks.get(k);
    let prev = -1;
    if (c && c.blocks) {
      prev = c.blocks[li];
      if (prev === id) return false;
      c.blocks[li] = id;
      c.version++;
      c.urgent = true;
      this.needsMesh.add(c);
      // La lumière peut voyager jusqu'à 15 blocs : on remaille les voisins concernés
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        if (dx === -1 && lx > 14 || dx === 1 && lx < 1 || dz === -1 && lz > 14 || dz === 1 && lz < 1) continue;
        const n = this.chunks.get(key(cx + dx, cz + dz));
        if (n && n.blocks) { n.version++; n.urgent = true; this.needsMesh.add(n); }
      }
    }
    for (const fn of this.listeners) fn({ x, y, z, id, prev, source });
    return true;
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  exportEdits() {
    const out = [];
    for (const [k, em] of this.edits) {
      const [cx, cz] = k.split(',').map(Number);
      for (const [li, id] of em) {
        const lx = li & 15, lz = (li >> 4) & 15, y = li >> 8;
        out.push([cx * CS + lx, y, cz * CS + lz, id]);
      }
    }
    return out;
  }

  importEdits(list, source = 'net') {
    for (const [x, y, z, id] of list) this.setBlock(x, y, z, id, source);
  }

  // ------------------------------------------------------------ cycle de vie
  /** Réinitialise totalement le monde (nouvelle seed / nouvelle salle). */
  reset(seed) {
    for (const c of this.chunks.values()) this.disposeChunk(c);
    this.chunks.clear();
    this.edits.clear();
    this.needsMesh.clear();
    this.meshResults.length = 0;
    this.jobs.clear();
    for (const w of this.workers) w.inflight = 0;
    this.seed = seed >>> 0;
    this.epoch = (this.epoch || 0) + 1;
    this.centerCx = 1e9;
  }

  setRenderDistance(d) { this.renderDistance = d; this.centerCx = 1e9; }

  update(px, pz, camDir) {
    const cx = Math.floor(px / CS), cz = Math.floor(pz / CS);
    const now = performance.now();
    if (cx !== this.centerCx || cz !== this.centerCz || now - this.lastWantedUpdate > 500) {
      this.centerCx = cx; this.centerCz = cz; this.lastWantedUpdate = now;
      this.refreshWanted(camDir);
    }
    this.dispatch(camDir);
    this.applyMeshResults();
  }

  refreshWanted(camDir) {
    const R = this.renderDistance, cx = this.centerCx, cz = this.centerCz;
    // Déchargement
    for (const c of this.chunks.values()) {
      if (Math.max(Math.abs(c.cx - cx), Math.abs(c.cz - cz)) > R + 2) {
        this.disposeChunk(c); this.chunks.delete(c.key); this.needsMesh.delete(c);
      }
    }
    // Chunks à générer (rayon R+1 pour disposer des voisins nécessaires au maillage)
    const list = [];
    const G = R + 1;
    for (let dz = -G; dz <= G; dz++) for (let dx = -G; dx <= G; dx++) {
      if (dx * dx + dz * dz > (G + 0.5) * (G + 0.5)) continue;
      const k = key(cx + dx, cz + dz);
      if (this.chunks.has(k)) continue;
      list.push({ cx: cx + dx, cz: cz + dz, d: this.priority(dx, dz, camDir) });
    }
    list.sort((a, b) => a.d - b.d);
    this.genWanted = list;
  }

  priority(dx, dz, camDir) {
    const d = Math.sqrt(dx * dx + dz * dz);
    if (!camDir || d < 1.5) return d;
    const dot = (dx * camDir.x + dz * camDir.z) / (d || 1);
    return d * (1.25 - 0.35 * dot); // favorise ce qui est devant la caméra
  }

  freeWorker() {
    let best = null;
    for (const w of this.workers) if (w.inflight < MAX_INFLIGHT_PER_WORKER && (!best || w.inflight < best.inflight)) best = w;
    return best;
  }

  dispatch(camDir) {
    // 1) maillage (urgent d'abord, puis par distance)
    if (this.needsMesh.size) {
      const cands = [];
      for (const c of this.needsMesh) {
        if (c.meshPending || !c.blocks) continue;
        if (!this.neighborsReady(c)) continue;
        const dx = c.cx - this.centerCx, dz = c.cz - this.centerCz;
        if (Math.max(Math.abs(dx), Math.abs(dz)) > this.renderDistance) { this.needsMesh.delete(c); continue; }
        cands.push({ c, p: (c.urgent ? -1000 : 0) + this.priority(dx, dz, camDir) });
      }
      cands.sort((a, b) => a.p - b.p);
      for (const { c } of cands) {
        const w = this.freeWorker();
        if (!w) break;
        this.sendMesh(w, c);
      }
    }
    // 2) génération
    while (this.genWanted.length) {
      const w = this.freeWorker();
      if (!w) break;
      const g = this.genWanted.shift();
      const k = key(g.cx, g.cz);
      if (this.chunks.has(k)) continue;
      const c = {
        cx: g.cx, cz: g.cz, key: k, blocks: null, biomes: null, tints: null, heights: null,
        version: 0, meshedVersion: -1, meshPending: false, urgent: false, meshes: [], emitters: null
      };
      this.chunks.set(k, c);
      const id = this.jobId++;
      this.jobs.set(id, { type: 'gen', chunk: c, epoch: this.epoch });
      w.inflight++;
      w.postMessage({ id, type: 'gen', seed: this.seed, cx: g.cx, cz: g.cz });
    }
    let pg = 0; for (const c of this.chunks.values()) if (!c.blocks) pg++;
    this.stats.pendingGen = pg; this.stats.pendingMesh = this.needsMesh.size;
  }

  neighborsReady(c) {
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const n = this.chunks.get(key(c.cx + dx, c.cz + dz));
      if (!n || !n.blocks) return false;
    }
    return true;
  }

  sendMesh(w, c) {
    const chunks = [];
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) chunks.push(this.chunks.get(key(c.cx + dx, c.cz + dz)).blocks);
    const id = this.jobId++;
    c.meshPending = true;
    const urgent = c.urgent;
    c.urgent = false;
    this.needsMesh.delete(c);
    this.jobs.set(id, { type: 'mesh', chunk: c, epoch: this.epoch, urgent });
    w.inflight++;
    w.postMessage({ id, type: 'mesh', cx: c.cx, cz: c.cz, version: c.version, chunks, tints: c.tints });
  }

  onWorkerMessage(w, msg) {
    w.inflight = Math.max(0, w.inflight - 1);
    const job = this.jobs.get(msg.id);
    this.jobs.delete(msg.id);
    if (msg.type === 'error') { console.error('[worker error]', msg.error); if (job) job.chunk.meshPending = false; return; }
    if (!job || job.epoch !== this.epoch) return;
    const c = job.chunk;
    if (this.chunks.get(c.key) !== c) return; // déchargé entre-temps
    if (msg.type === 'gen') {
      c.blocks = msg.blocks; c.biomes = msg.biomes; c.tints = msg.tints; c.heights = msg.heights;
      const em = this.edits.get(c.key);
      if (em) for (const [li, id] of em) c.blocks[li] = id;
      this.needsMesh.add(c);
      // les voisins déjà prêts peuvent maintenant être maillés
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const n = this.chunks.get(key(c.cx + dx, c.cz + dz));
        if (n && n.blocks && n.meshedVersion < 0) this.needsMesh.add(n);
      }
    } else if (msg.type === 'mesh') {
      c.meshPending = false;
      if (job.urgent) this.meshResults.unshift({ c, msg }); else this.meshResults.push({ c, msg });
      if (msg.version < c.version) this.needsMesh.add(c);
    }
  }

  applyMeshResults() {
    const t0 = performance.now();
    while (this.meshResults.length) {
      const { c, msg } = this.meshResults.shift();
      if (this.chunks.get(c.key) !== c) continue;
      this.buildMeshes(c, msg);
      if (performance.now() - t0 > 4) break; // budget de 4 ms par frame
    }
  }

  buildMeshes(c, msg) {
    for (const m of c.meshes) { m.parent?.remove(m); m.geometry.dispose(); }
    c.meshes = [];
    let tris = 0;
    const mk = (g, mat, target, shadows, order) => {
      if (!g) return;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(g.pos, 3));
      geom.setAttribute('normal', new THREE.BufferAttribute(g.nrm, 3, true));
      geom.setAttribute('aUv', new THREE.BufferAttribute(g.uv, 2));
      geom.setAttribute('aData', new THREE.BufferAttribute(g.data, 4, false));
      geom.setAttribute('aTint', new THREE.BufferAttribute(g.tint, 4, true));
      geom.setIndex(new THREE.BufferAttribute(g.idx, 1));
      geom.boundingBox = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(CS, CH, CS));
      geom.computeBoundingSphere();
      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.set(c.cx * CS, 0, c.cz * CS);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.castShadow = shadows; mesh.receiveShadow = shadows;
      mesh.renderOrder = order;
      if (mat === this.materials.cutout && this.materials.cutoutDepth) mesh.customDepthMaterial = this.materials.cutoutDepth;
      mesh.userData.chunk = c;
      target.add(mesh);
      c.meshes.push(mesh);
      tris += g.idx.length / 3;
    };
    mk(msg.opaque, this.materials.opaque, this.scene, true, 0);
    mk(msg.cutout, this.materials.cutout, this.scene, true, 1);
    mk(msg.water, this.materials.water, this.transScene, false, 2);
    c.tris = tris;
    c.emitters = msg.emitters;
    c.meshedVersion = msg.version;
  }

  disposeChunk(c) {
    for (const m of c.meshes) { m.parent?.remove(m); m.geometry.dispose(); }
    c.meshes = [];
  }

  /** Positions des flammes de torches proches (pour les particules). */
  emittersNear(x, z, radius, out) {
    out.length = 0;
    const r = Math.ceil(radius / CS);
    const cx = Math.floor(x / CS), cz = Math.floor(z / CS);
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const c = this.chunks.get(key(cx + dx, cz + dz));
      if (!c || !c.emitters) continue;
      const e = c.emitters;
      for (let i = 0; i < e.length; i += 3) {
        const ex = e[i] + c.cx * CS, ez = e[i + 2] + c.cz * CS;
        if ((ex - x) ** 2 + (ez - z) ** 2 < radius * radius) out.push(ex, e[i + 1], ez);
      }
    }
    return out;
  }

  computeStats() {
    let meshed = 0, tris = 0;
    for (const c of this.chunks.values()) if (c.meshedVersion >= 0) { meshed++; tris += c.tris || 0; }
    this.stats.chunks = this.chunks.size; this.stats.meshed = meshed; this.stats.triangles = tris;
    return this.stats;
  }

  /** Hauteur du premier bloc solide sous y (pour le spawn). */
  findGround(x, z, fromY = CH - 1) {
    for (let y = fromY; y > 0; y--) {
      const b = this.getBlock(Math.floor(x), y, Math.floor(z));
      if (b > 0 && BLOCKS[b].solid) return y;
    }
    return -1;
  }
}
