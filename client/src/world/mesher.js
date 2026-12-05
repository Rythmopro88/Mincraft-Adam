// =============================================================================
//  Mesher voxel (exécuté dans un Web Worker).
//  1. Assemble un volume 48x48xH (chunk central + 8 voisins).
//  2. Propage la lumière du ciel et la lumière des blocs (BFS, 0..15) — exact
//     pour le chunk central car la lumière ne voyage pas plus de 15 blocs.
//  3. Génère la géométrie : face culling + GREEDY MESHING qui ne fusionne que
//     des faces de même matériau / teinte / AO / lumière (pas d'artefacts),
//     smooth lighting + AO par sommet, formes spéciales (plantes, torches).
//  Sortie : 3 passes (opaque, cutout, eau) en typed arrays transférables.
// =============================================================================
import {
  CHUNK_SIZE as CS, CHUNK_HEIGHT as CH, B, RENDER,
  IS_OPAQUE, RENDER_TYPE, LIGHT_EMIT, LIGHT_ATTEN, AO_OCCLUDER, SWAYS,
  TEX_TOP, TEX_SIDE, TEX_BOTTOM, TEX_FRONT, BLOCKS
} from '../../../shared/blocks.js';
import { TINT_BIRCH, TINT_SPRUCE } from '../../../shared/worldgen.js';

const P = CS * 3;            // largeur du volume rembourré (48)
const PP = P * P;            // taille d'une tranche Y
const VOL = PP * CH;
const vol = new Uint8Array(VOL);
const sky = new Uint8Array(VOL);
const blk = new Uint8Array(VOL);
const QUEUE_SIZE = 1 << 20;  // file circulaire (puissance de 2)
const queue = new Int32Array(QUEUE_SIZE);
const pIdx = (x, y, z) => x + z * P + y * PP;

// ----------------------------------------------------------------------------
//  Constructeur de géométrie extensible
// ----------------------------------------------------------------------------
class GeoBuilder {
  constructor() { this.cap = 0; this.vc = 0; this.ic = 0; this.grow(4096); }
  grow(n) {
    const cap = Math.max(n, this.cap * 2);
    const np = new Float32Array(cap * 3), nn = new Int8Array(cap * 3), nu = new Float32Array(cap * 2);
    const nd = new Uint8Array(cap * 4), nt = new Uint8Array(cap * 4), ni = new Uint32Array(cap * 1.5);
    if (this.cap) { np.set(this.pos); nn.set(this.nrm); nu.set(this.uv); nd.set(this.data); nt.set(this.tint); ni.set(this.idx); }
    this.pos = np; this.nrm = nn; this.uv = nu; this.data = nd; this.tint = nt; this.idx = ni; this.cap = cap;
  }
  reset() { this.vc = 0; this.ic = 0; }
  /** Ajoute un sommet. */
  v(x, y, z, nx, ny, nz, u, vv, layer, aoFlags, s, b, tr, tg, tb) {
    if (this.vc >= this.cap) this.grow(this.cap * 2);
    const i = this.vc++;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.nrm[i * 3] = nx; this.nrm[i * 3 + 1] = ny; this.nrm[i * 3 + 2] = nz;
    this.uv[i * 2] = u; this.uv[i * 2 + 1] = vv;
    this.data[i * 4] = layer; this.data[i * 4 + 1] = aoFlags; this.data[i * 4 + 2] = s; this.data[i * 4 + 3] = b;
    this.tint[i * 4] = tr; this.tint[i * 4 + 1] = tg; this.tint[i * 4 + 2] = tb; this.tint[i * 4 + 3] = 255;
    return i;
  }
  quad(a, b, c, d, flip) {
    if (this.ic + 6 > this.idx.length) this.grow(this.cap * 2);
    const I = this.idx; let k = this.ic;
    if (flip) { I[k++] = a; I[k++] = b; I[k++] = d; I[k++] = b; I[k++] = c; I[k++] = d; }
    else { I[k++] = a; I[k++] = b; I[k++] = c; I[k++] = a; I[k++] = c; I[k++] = d; }
    this.ic = k;
  }
  export() {
    if (this.vc === 0) return null;
    return {
      pos: this.pos.slice(0, this.vc * 3), nrm: this.nrm.slice(0, this.vc * 3), uv: this.uv.slice(0, this.vc * 2),
      data: this.data.slice(0, this.vc * 4), tint: this.tint.slice(0, this.vc * 4), idx: this.idx.slice(0, this.ic)
    };
  }
}
const geo = [null, new GeoBuilder(), new GeoBuilder(), new GeoBuilder()]; // indexé par RENDER (OPAQUE/CUTOUT/WATER)

// ----------------------------------------------------------------------------
//  Lumière
// ----------------------------------------------------------------------------
function propagate(light, head, tail) {
  const M = QUEUE_SIZE - 1;
  while (head !== tail) {
    const i = queue[head]; head = (head + 1) & M;
    const l = light[i];
    if (l <= 1) continue;
    const x = i % P, z = ((i / P) | 0) % P, y = (i / PP) | 0;
    // 6 voisins
    for (let n = 0; n < 6; n++) {
      let j;
      if (n === 0) { if (x === P - 1) continue; j = i + 1; }
      else if (n === 1) { if (x === 0) continue; j = i - 1; }
      else if (n === 2) { if (z === P - 1) continue; j = i + P; }
      else if (n === 3) { if (z === 0) continue; j = i - P; }
      else if (n === 4) { if (y === CH - 1) continue; j = i + PP; }
      else { if (y === 0) continue; j = i - PP; }
      const id = vol[j];
      if (IS_OPAQUE[id]) continue;
      const nl = l - 1 - LIGHT_ATTEN[id];
      if (nl > light[j]) { light[j] = nl; queue[tail] = j; tail = (tail + 1) & M; }
    }
  }
}

function computeLight(maxY) {
  const M = QUEUE_SIZE - 1;
  sky.fill(0); blk.fill(0);
  // Lumière du ciel : descente verticale par colonne
  const colTop = new Int16Array(PP); // y le plus bas encore à 15 dans la colonne
  for (let c = 0; c < PP; c++) {
    let l = 15, y = CH - 1;
    for (; y >= 0; y--) {
      const i = c + y * PP, id = vol[i];
      if (IS_OPAQUE[id]) break;
      if (LIGHT_ATTEN[id]) l -= LIGHT_ATTEN[id];
      if (l <= 0) break;
      sky[i] = l;
      if (l === 15) colTop[c] = y;
    }
  }
  // Semences de propagation : cellules éclairées à côté d'une cellule plus sombre
  let tail = 0;
  for (let z = 0; z < P; z++) for (let x = 0; x < P; x++) {
    const c = x + z * P;
    let hmax = colTop[c];
    if (x > 0) hmax = Math.max(hmax, colTop[c - 1]);
    if (x < P - 1) hmax = Math.max(hmax, colTop[c + 1]);
    if (z > 0) hmax = Math.max(hmax, colTop[c - P]);
    if (z < P - 1) hmax = Math.max(hmax, colTop[c + P]);
    const top = Math.min(maxY, hmax + 1);
    for (let y = 0; y <= top; y++) {
      const i = c + y * PP;
      if (sky[i] > 1) { queue[tail] = i; tail = (tail + 1) & M; }
    }
  }
  propagate(sky, 0, tail);
  // Lumière des blocs (torches, pierre lumineuse, minerais émissifs…)
  tail = 0;
  for (let i = 0; i < PP * (maxY + 1); i++) {
    const e = LIGHT_EMIT[vol[i]];
    if (e) { blk[i] = e; queue[tail] = i; tail = (tail + 1) & M; }
  }
  propagate(blk, 0, tail);
}

// ----------------------------------------------------------------------------
//  Meshing
// ----------------------------------------------------------------------------
// Directions : 0 +X, 1 -X, 2 +Y, 3 -Y, 4 +Z, 5 -Z
const DIRS = [
  { n: [1, 0, 0], d: 0, u: 2, v: 1 }, { n: [-1, 0, 0], d: 0, u: 2, v: 1 },
  { n: [0, 1, 0], d: 1, u: 0, v: 2 }, { n: [0, -1, 0], d: 1, u: 0, v: 2 },
  { n: [0, 0, 1], d: 2, u: 0, v: 1 }, { n: [0, 0, -1], d: 2, u: 0, v: 1 }
];
const STRIDE = [1, PP, P]; // pas d'index par axe (x, y, z)

const MAXM = CS * CH;
const mLayer = new Int16Array(MAXM), mPass = new Uint8Array(MAXM), mAO = new Uint8Array(MAXM);
const mSky = new Uint32Array(MAXM), mBlk = new Uint32Array(MAXM), mTint = new Uint32Array(MAXM);
const mFlags = new Uint8Array(MAXM), mUni = new Uint8Array(MAXM), mDone = new Uint8Array(MAXM);
let centerTints = null;

function tintFor(id, cx, cz) {
  if (id === B.BIRCH_LEAVES) return (TINT_BIRCH[0] << 16) | (TINT_BIRCH[1] << 8) | TINT_BIRCH[2];
  if (id === B.SPRUCE_LEAVES) return (TINT_SPRUCE[0] << 16) | (TINT_SPRUCE[1] << 8) | TINT_SPRUCE[2];
  if (id === B.GRASS || id === B.TALL_GRASS || id === B.OAK_LEAVES) {
    const ci = (cx + cz * CS) * 3;
    let r = centerTints[ci], g = centerTints[ci + 1], b = centerTints[ci + 2];
    if (id === B.OAK_LEAVES) { r = (r * 0.82) | 0; g = (g * 0.86) | 0; b = (b * 0.8) | 0; }
    return (r << 16) | (g << 8) | b;
  }
  return 0xffffff;
}

function faceVisible(id, nb, rt) {
  if (IS_OPAQUE[nb]) return false;
  if (rt === RENDER.OPAQUE) return true;
  if (rt === RENDER.WATER) return nb !== B.WATER && nb !== B.ICE;
  if (rt === RENDER.CUTOUT) return !(BLOCKS[id].connected && nb === id);
  return false;
}

function layerFor(id, dir) {
  if (dir === 2) return TEX_TOP[id];
  if (dir === 3) return TEX_BOTTOM[id];
  if (dir === 4) return TEX_FRONT[id];
  return TEX_SIDE[id];
}

/** Calcule AO + lumière lissée des 4 coins d'une face (cellule avant f). */
function cornerInfo(f, uStep, vStep, out) {
  // ordre des coins : (u-,v-), (u+,v-), (u+,v+), (u-,v+)
  const s0 = sky[f], b0 = blk[f];
  for (let c = 0; c < 4; c++) {
    const su = c === 1 || c === 2 ? uStep : -uStep;
    const sv = c >= 2 ? vStep : -vStep;
    const i1 = f + su, i2 = f + sv, i3 = f + su + sv;
    const v1 = vol[i1], v2 = vol[i2], v3 = vol[i3];
    const o1 = AO_OCCLUDER[v1], o2 = AO_OCCLUDER[v2], o3 = AO_OCCLUDER[v3];
    out.ao[c] = o1 && o2 ? 0 : 3 - (o1 + o2 + o3);
    let ss = s0, bb = b0, n = 1;
    const op1 = IS_OPAQUE[v1], op2 = IS_OPAQUE[v2];
    if (!op1) { ss += sky[i1]; bb += blk[i1]; n++; }
    if (!op2) { ss += sky[i2]; bb += blk[i2]; n++; }
    if (!IS_OPAQUE[v3] && !(op1 && op2)) { ss += sky[i3]; bb += blk[i3]; n++; }
    out.s[c] = Math.round((ss / n) * 16);
    out.b[c] = Math.round((bb / n) * 16);
  }
}
const CI = { ao: new Uint8Array(4), s: new Uint8Array(4), b: new Uint8Array(4) };

function meshCubes() {
  for (let dir = 0; dir < 6; dir++) {
    const D = DIRS[dir];
    const [nx, ny, nz] = D.n;
    const d = D.d, ua = D.u, va = D.v;
    const nStep = nx * STRIDE[0] + ny * STRIDE[1] + nz * STRIDE[2];
    const uStep = STRIDE[ua], vStep = STRIDE[va];
    const sliceCount = d === 1 ? CH : CS;
    const uSize = CS, vSize = va === 1 ? CH : CS;
    const flipWinding = dir === 0 || dir === 2 || dir === 5;
    const flipU = dir === 0 || dir === 5;

    for (let s = 0; s < sliceCount; s++) {
      // --- construction du masque 2D de la tranche ---
      let any = false;
      for (let v = 0; v < vSize; v++) for (let u = 0; u < uSize; u++) {
        const m = u + v * uSize;
        mLayer[m] = -1;
        let px, py, pz;
        if (d === 0) { px = s; py = v; pz = u; } else if (d === 1) { px = u; py = s; pz = v; } else { px = u; py = v; pz = s; }
        px += CS; pz += CS;
        const i = pIdx(px, py, pz);
        const id = vol[i];
        const rt = RENDER_TYPE[id];
        if (rt !== RENDER.OPAQUE && rt !== RENDER.CUTOUT && rt !== RENDER.WATER) continue;
        const ny2 = py + ny;
        let nb;
        if (ny2 < 0) continue;            // pas de face sous la bedrock
        nb = ny2 >= CH ? B.AIR : vol[i + nStep];
        if (!faceVisible(id, nb, rt)) continue;
        const f = ny2 >= CH ? i : i + nStep;
        let flags = 0;
        if (rt === RENDER.WATER) {
          const above = py + 1 < CH ? vol[i + PP] : B.AIR;
          if (above !== B.WATER) flags |= 2;  // surface (sommet abaissé)
          mAO[m] = 0xff; mSky[m] = sky[f] * 16; mBlk[m] = blk[f] * 16; mUni[m] = 1;
        } else {
          cornerInfo(f, uStep, vStep, CI);
          const ao = CI.ao, sk = CI.s, bl = CI.b;
          mAO[m] = ao[0] | (ao[1] << 2) | (ao[2] << 4) | (ao[3] << 6);
          mSky[m] = sk[0] | (sk[1] << 8) | (sk[2] << 16) | (sk[3] << 24);
          mBlk[m] = bl[0] | (bl[1] << 8) | (bl[2] << 16) | (bl[3] << 24);
          mUni[m] = ao[0] === ao[1] && ao[1] === ao[2] && ao[2] === ao[3] &&
            sk[0] === sk[1] && sk[1] === sk[2] && sk[2] === sk[3] &&
            bl[0] === bl[1] && bl[1] === bl[2] && bl[2] === bl[3] ? 1 : 0;
          if (SWAYS[id]) flags |= 1;
        }
        mLayer[m] = layerFor(id, dir);
        mPass[m] = rt;
        mTint[m] = tintFor(id, px - CS, pz - CS);
        mFlags[m] = flags;
        mDone[m] = 0;
        any = true;
      }
      if (!any) continue;

      // --- fusion gloutonne ---
      for (let v = 0; v < vSize; v++) for (let u = 0; u < uSize; u++) {
        const m = u + v * uSize;
        if (mLayer[m] < 0 || mDone[m]) continue;
        let w = 1, h = 1;
        if (mUni[m]) {
          const same = (k) => mLayer[k] === mLayer[m] && !mDone[k] && mUni[k] && mPass[k] === mPass[m] &&
            mAO[k] === mAO[m] && mSky[k] === mSky[m] && mBlk[k] === mBlk[m] && mTint[k] === mTint[m] && mFlags[k] === mFlags[m];
          while (u + w < uSize && same(m + w)) w++;
          outer: while (v + h < vSize) {
            for (let k = 0; k < w; k++) if (!same(m + k + h * uSize)) break outer;
            h++;
          }
        }
        for (let hv = 0; hv < h; hv++) for (let k = 0; k < w; k++) mDone[m + k + hv * uSize] = 1;
        emitQuad(dir, s, u, v, w, h, m, flipWinding, flipU);
      }
    }
  }
}

function emitQuad(dir, s, u0, v0, w, h, m, flipWinding, flipU) {
  const D = DIRS[dir];
  const [nx, ny, nz] = D.n;
  const g = geo[mPass[m]];
  const layer = mLayer[m];
  const tint = mTint[m];
  const tr = (tint >> 16) & 255, tg = (tint >> 8) & 255, tb = tint & 255;
  const flags = mFlags[m];
  const isWater = mPass[m] === RENDER.WATER;
  const plane = s + (nx + ny + nz > 0 ? 1 : 0);
  const corners = [[u0, v0], [u0 + w, v0], [u0 + w, v0 + h], [u0, v0 + h]];
  const ids = [0, 0, 0, 0];
  const aoS = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const p = [0, 0, 0];
    p[D.d] = plane; p[D.u] = corners[c][0]; p[D.v] = corners[c][1];
    let ao = isWater ? 3 : (mAO[m] >> (c * 2)) & 3;
    const sk = isWater ? mSky[m] : (mSky[m] >> (c * 8)) & 255;
    const bl = isWater ? mBlk[m] : (mBlk[m] >> (c * 8)) & 255;
    // Eau : surface abaissée de 1/8 (haut des faces latérales aussi)
    if (isWater && (flags & 2)) {
      if (dir === 2) p[1] -= 0.125;
      else if (D.v === 1 && c >= 2) p[1] -= 0.125;
    }
    const uTex = (flipU ? -corners[c][0] : corners[c][0]);
    const vTex = corners[c][1] - (isWater && (flags & 2) && D.v === 1 && c >= 2 ? 0.125 : 0);
    const aoFlags = ao | ((flags & 1) << 2) | (isWater && dir === 2 ? 8 : 0);
    ids[c] = g.v(p[0], p[1], p[2], nx * 127, ny * 127, nz * 127, uTex, vTex, layer, aoFlags, sk, bl, tr, tg, tb);
    aoS[c] = ao * 4 + (sk + bl) / 64;
  }
  // Ordre CCW vu de l'extérieur + diagonale choisie selon l'AO (anisotropie)
  const diagFlip = aoS[0] + aoS[2] < aoS[1] + aoS[3];
  if (flipWinding) g.quad(ids[0], ids[3], ids[2], ids[1], diagFlip);
  else g.quad(ids[0], ids[1], ids[2], ids[3], diagFlip);
}

// ---- Formes spéciales : plantes en croix et torches -------------------------
function meshSpecial(emitters) {
  const g = geo[RENDER.CUTOUT];
  for (let y = 1; y < CH; y++) for (let z = 0; z < CS; z++) for (let x = 0; x < CS; x++) {
    const i = pIdx(x + CS, y, z + CS);
    const id = vol[i];
    const rt = RENDER_TYPE[id];
    if (rt !== RENDER.CROSS && rt !== RENDER.TORCH) continue;
    const sk = sky[i] * 16, bl = blk[i] * 16;
    const layer = TEX_SIDE[id];
    if (rt === RENDER.CROSS) {
      const tint = tintFor(id, x, z);
      const tr = (tint >> 16) & 255, tg = (tint >> 8) & 255, tb = tint & 255;
      // Décalage pseudo-aléatoire dans la cellule (aspect naturel)
      const hsh = ((x * 73856093) ^ (z * 19349663) ^ (y * 83492791)) >>> 0;
      const ox = ((hsh & 15) / 15 - 0.5) * 0.3, oz = (((hsh >> 4) & 15) / 15 - 0.5) * 0.3;
      const a = 0.15, b = 0.85;
      const quads = [[x + a + ox, z + a + oz, x + b + ox, z + b + oz], [x + a + ox, z + b + oz, x + b + ox, z + a + oz]];
      for (const [x0, z0, x1, z1] of quads) {
        for (let side = 0; side < 2; side++) {
          const v0 = g.v(x0, y, z0, 0, 127, 0, 0, 0, layer, 3, sk, bl, tr, tg, tb);
          const v1 = g.v(x1, y, z1, 0, 127, 0, 1, 0, layer, 3, sk, bl, tr, tg, tb);
          const v2 = g.v(x1, y + 1, z1, 0, 127, 0, 1, 1, layer, 3 | 4, sk, bl, tr, tg, tb);
          const v3 = g.v(x0, y + 1, z0, 0, 127, 0, 0, 1, layer, 3 | 4, sk, bl, tr, tg, tb);
          if (side === 0) g.quad(v0, v1, v2, v3, false); else g.quad(v0, v3, v2, v1, false);
        }
      }
    } else {
      // Torche : pavé 2x10 px, inclinée contre le mur si murale
      const wall = BLOCKS[id].wall;
      let wx = 0, wz = 0;
      if (wall === 'n') wz = -1; else if (wall === 's') wz = 1; else if (wall === 'e') wx = 1; else if (wall === 'w') wx = -1;
      const lift = wall ? 0.2 : 0;
      const T = (px, py, pz) => {
        // px,pz relatifs au centre ; py de 0 à 10/16
        const lean = wall ? 0.31 - py * 0.42 : 0;
        return [x + 0.5 + px + wx * lean, y + py + lift, z + 0.5 + pz + wz * lean];
      };
      const r = 1 / 16, H = 10 / 16;
      const faces = [
        { n: [1, 0, 0], p: [[r, 0, r], [r, 0, -r], [r, H, -r], [r, H, r]] },
        { n: [-1, 0, 0], p: [[-r, 0, -r], [-r, 0, r], [-r, H, r], [-r, H, -r]] },
        { n: [0, 0, 1], p: [[-r, 0, r], [r, 0, r], [r, H, r], [-r, H, r]] },
        { n: [0, 0, -1], p: [[r, 0, -r], [-r, 0, -r], [-r, H, -r], [r, H, -r]] }
      ];
      for (const f of faces) {
        const uvs = [[7 / 16, 0], [9 / 16, 0], [9 / 16, H], [7 / 16, H]];
        const ids = f.p.map((pp, k) => { const q = T(pp[0], pp[1], pp[2]); return g.v(q[0], q[1], q[2], f.n[0] * 127, f.n[1] * 127, f.n[2] * 127, uvs[k][0], uvs[k][1], layer, 3, sk, 240, 255, 255, 255); });
        g.quad(ids[0], ids[1], ids[2], ids[3], false);
      }
      // dessus
      const tp = [[-r, H, r], [r, H, r], [r, H, -r], [-r, H, -r]].map((pp) => T(pp[0], pp[1], pp[2]));
      const tuv = [[7 / 16, 8 / 16], [9 / 16, 8 / 16], [9 / 16, 10 / 16], [7 / 16, 10 / 16]];
      const tids = tp.map((q, k) => g.v(q[0], q[1], q[2], 0, 127, 0, tuv[k][0], tuv[k][1], layer, 3, sk, 240, 255, 255, 255));
      g.quad(tids[0], tids[1], tids[2], tids[3], false);
      const fl = T(0, H + 0.05, 0);
      emitters.push(fl[0], fl[1], fl[2]);
    }
  }
}

/**
 * Point d'entrée : maille le chunk central.
 * @param {Uint8Array[]} chunks 9 tableaux (ordre (dz+1)*3+(dx+1)), le centre en [4]
 * @param {Uint8Array} tints teintes du chunk central
 */
export function meshChunk(chunks, tints) {
  centerTints = tints;
  let maxY = 0;
  for (let dz = 0; dz < 3; dz++) for (let dx = 0; dx < 3; dx++) {
    const src = chunks[dz * 3 + dx];
    const ox = dx * CS, oz = dz * CS;
    for (let y = 0; y < CH; y++) for (let z = 0; z < CS; z++) {
      const so = (z << 4) + (y << 8);
      const row = src.subarray(so, so + CS);
      vol.set(row, ox + (oz + z) * P + y * PP);
    }
  }
  for (let i = VOL - 1; i >= 0; i--) if (vol[i]) { maxY = Math.min(CH - 1, ((i / PP) | 0) + 1); break; }
  computeLight(maxY);
  geo[1].reset(); geo[2].reset(); geo[3].reset();
  const emitters = [];
  meshCubes();
  meshSpecial(emitters);
  return { opaque: geo[1].export(), cutout: geo[2].export(), water: geo[3].export(), emitters: new Float32Array(emitters) };
}
