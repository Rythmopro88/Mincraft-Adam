// =============================================================================
//  Génération procédurale déterministe du monde.
//  - Relief : continentalité + érosion + crêtes (montagnes) + rivières.
//  - Climat : température / humidité -> biomes et teinte de l'herbe.
//  - Grottes : bruit 3D "spaghetti" (tunnels) + "fromage" (cavernes profondes).
//  - Strates, minerais par profondeur, arbres & végétation par biome.
//  Le même code tourne dans les Web Workers ET sur le serveur (validation).
// =============================================================================
import { Simplex, hash2, hash3, mulberry32 } from './noise.js';
import { B, CHUNK_SIZE as CS, CHUNK_HEIGHT as CH, SEA_LEVEL as SEA, idx } from './blocks.js';

export const BIOME = {
  OCEAN: 0, BEACH: 1, PLAINS: 2, FOREST: 3, BIRCH_FOREST: 4, DESERT: 5,
  TAIGA: 6, MOUNTAINS: 7, RIVER: 8, FROZEN_OCEAN: 9
};
export const BIOME_NAMES = ['Océan', 'Plage', 'Plaines', 'Forêt', 'Forêt de bouleaux', 'Désert', 'Taïga enneigée', 'Montagnes', 'Rivière', 'Océan gelé'];

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const srgbToLin = (c) => Math.pow(c, 2.2);

function spline(x, pts) {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      const t = (x - x0) / (x1 - x0);
      return lerp(y0, y1, t * t * (3 - 2 * t));
    }
  }
  return pts[pts.length - 1][1];
}
const CONT_SPLINE = [[-1, SEA - 30], [-0.45, SEA - 16], [-0.25, SEA - 4], [-0.1, SEA + 2], [0.1, SEA + 6], [0.4, SEA + 13], [1, SEA + 22]];

// Teintes (linéaires, 0..255) de végétation à couleur fixe
const toLin8 = (r, g, b) => [r, g, b].map((c) => Math.round(srgbToLin(c) * 255));
export const TINT_BIRCH = toLin8(0.56, 0.70, 0.36);
export const TINT_SPRUCE = toLin8(0.38, 0.56, 0.40);
const G_COLD_DRY = [0.56, 0.69, 0.52], G_HOT_DRY = [0.78, 0.74, 0.38];
const G_COLD_WET = [0.40, 0.62, 0.44], G_HOT_WET = [0.33, 0.74, 0.22];

export function createGenerator(seed) {
  seed = seed >>> 0;
  const n = new Simplex(seed);
  const nCave = new Simplex(seed ^ 0x9e3779b9);
  const nClimate = new Simplex(seed ^ 0x85ebca6b);

  /** Informations de colonne (déterministes) : hauteur, biome, climat. */
  function column(x, z) {
    const cont = n.fbm2(x * 0.0011, z * 0.0011, 5) * 1.25;
    const ero = n.fbm2(x * 0.0021 + 500, z * 0.0021 - 300, 3);
    const detail = n.fbm2(x * 0.018, z * 0.018, 3);
    const temp = nClimate.fbm2(x * 0.0009 + 1000, z * 0.0009, 3) * 1.4;
    const hum = nClimate.fbm2(x * 0.0011 - 800, z * 0.0011 + 400, 3) * 1.4;

    let h = spline(cont, CONT_SPLINE);
    const landF = smooth(-0.15, 0.05, cont);
    h += detail * (2 + 7 * smooth(-0.2, 0.4, ero)) * (0.4 + 0.6 * landF);
    const mMask = smooth(-0.05, 0.3, cont) * smooth(0.25, -0.3, ero);
    if (mMask > 0) {
      const pk = n.ridged2(x * 0.0042, z * 0.0042, 5);
      h += Math.pow(pk, 1.7) * 78 * mMask;
    }
    // Rivières : vallée creusée le long d'une isoligne de bruit
    const rv = Math.abs(n.fbm2(x * 0.0016 + 2000, z * 0.0016 - 2000, 3));
    const k = 1 - smooth(0.0, 0.055, rv);
    let river = 0;
    if (k > 0 && h > SEA - 3) {
      const f = Math.pow(k, 1.6) * (1 - mMask * 0.8) * smooth(-0.25, -0.05, cont);
      h = lerp(h, SEA - 4, f);
      river = f;
    }
    h = clamp(Math.floor(h), 6, CH - 10);

    let biome;
    if (h < SEA - 1) biome = river > 0.4 ? BIOME.RIVER : temp < -0.45 ? BIOME.FROZEN_OCEAN : BIOME.OCEAN;
    else if (h <= SEA + 1 && river < 0.3) biome = temp < -0.35 ? BIOME.TAIGA : BIOME.BEACH;
    else if (river > 0.5 && h <= SEA + 1) biome = BIOME.RIVER;
    else if (h > SEA + 30 && mMask > 0.25) biome = BIOME.MOUNTAINS;
    else if (temp > 0.3 && hum < 0.15) biome = BIOME.DESERT;
    else if (temp < -0.3) biome = BIOME.TAIGA;
    else if (hum > 0.18) biome = temp < 0.02 ? BIOME.BIRCH_FOREST : BIOME.FOREST;
    else biome = BIOME.PLAINS;
    return { h, biome, temp, hum, detail };
  }

  /** Teinte d'herbe linéaire (quantifiée pour favoriser le greedy meshing). */
  function grassTint(temp, hum) {
    const t = Math.round(clamp((temp + 0.7) / 1.4, 0, 1) * 12) / 12;
    const w = Math.round(clamp((hum + 0.7) / 1.4, 0, 1) * 12) / 12;
    const out = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      const c = lerp(lerp(G_COLD_DRY[i], G_HOT_DRY[i], t), lerp(G_COLD_WET[i], G_HOT_WET[i], t), w);
      out[i] = Math.round(srgbToLin(c) * 255);
    }
    return out;
  }

  /** Grottes : vrai si le voxel (x,y,z) doit être creusé. */
  function isCave(x, y, z, surface, underwater) {
    if (y < 3 || y > surface) return false;
    if (underwater && y > surface - 6) return false;
    const a = nCave.noise3(x * 0.021, y * 0.038, z * 0.021);
    const b = nCave.noise3(x * 0.021 + 71.3, y * 0.038 + 33.1, z * 0.021 - 19.7);
    const nearSurface = y > surface - 5;
    const thr = nearSurface ? 0.0055 : 0.011;
    if (a * a + b * b < thr) return true;
    if (y < 44) {
      const c = nCave.noise3(x * 0.012 - 300, y * 0.022, z * 0.012 + 300);
      if (c > 0.6 + (y / 44) * 0.16) return true;
    }
    return false;
  }

  function surfaceBlock(col, y) {
    const { h, biome } = col;
    if (biome === BIOME.OCEAN || biome === BIOME.FROZEN_OCEAN || biome === BIOME.RIVER) {
      if (y === h && col.detail > 0.35 && h < SEA - 4) return B.CLAY;
      return h < SEA - 9 && col.detail < -0.1 ? B.GRAVEL : B.SAND;
    }
    if (biome === BIOME.BEACH || biome === BIOME.DESERT) return y >= h - 3 ? B.SAND : B.SANDSTONE;
    if (biome === BIOME.MOUNTAINS) {
      if (h > SEA + 54) return y === h ? B.SNOW : B.STONE;
      if (h < SEA + 40 && col.detail > -0.2) return y === h ? B.GRASS : B.DIRT;
      return col.detail > 0.45 ? B.GRAVEL : B.STONE;
    }
    if (biome === BIOME.TAIGA) return y === h ? (h <= SEA ? B.SAND : B.SNOW_GRASS) : B.DIRT;
    return y === h ? B.GRASS : B.DIRT;
  }

  // ---- Arbres -------------------------------------------------------------
  const TREE_CELL = 5;
  const TREE_DENSITY = [0, 0, 0.07, 0.85, 0.8, 0.13, 0.55, 0.12, 0, 0];

  function treeAt(cellX, cellZ) {
    const hx = hash2(cellX, cellZ, seed ^ 0x1234);
    const x = cellX * TREE_CELL + Math.floor(hash2(cellX, cellZ, seed ^ 0x51) * (TREE_CELL - 1));
    const z = cellZ * TREE_CELL + Math.floor(hash2(cellX, cellZ, seed ^ 0x77) * (TREE_CELL - 1));
    const col = column(x, z);
    if (col.h <= SEA) return null;
    const dens = TREE_DENSITY[col.biome];
    if (hx > dens) return null;
    if (isCave(x, col.h, z, col.h, false) || isCave(x, col.h - 1, z, col.h, false)) return null;
    const top = surfaceBlock(col, col.h);
    const r = hash2(x, z, seed ^ 0xabc);
    let type;
    if (col.biome === BIOME.DESERT) { if (top !== B.SAND) return null; type = 'cactus'; }
    else {
      if (top !== B.GRASS && top !== B.SNOW_GRASS) return null;
      if (col.biome === BIOME.TAIGA || col.biome === BIOME.MOUNTAINS) type = 'spruce';
      else if (col.biome === BIOME.BIRCH_FOREST) type = r < 0.85 ? 'birch' : 'oak';
      else if (col.biome === BIOME.FOREST) type = r < 0.22 ? 'birch' : 'oak';
      else type = 'oak';
    }
    return { x, z, y: col.h + 1, type, r };
  }

  function placeTree(data, ox, oz, t) {
    const set = (wx, wy, wz, id, force) => {
      const lx = wx - ox, lz = wz - oz;
      if (lx < 0 || lx >= CS || lz < 0 || lz >= CS || wy < 1 || wy >= CH) return;
      const i = idx(lx, wy, lz);
      const cur = data[i];
      if (force ? (cur === B.AIR || cur === B.OAK_LEAVES || cur === B.BIRCH_LEAVES || cur === B.SPRUCE_LEAVES || cur === B.TALL_GRASS) : cur === B.AIR) data[i] = id;
    };
    const { x, y, z, r } = t;
    const rr = (a, b, c) => hash3(a, b, c, seed ^ 0xfeed);
    if (t.type === 'cactus') {
      const hgt = 1 + Math.floor(r * 3);
      for (let i = 0; i < hgt; i++) set(x, y + i, z, B.CACTUS, true);
      return;
    }
    if (t.type === 'spruce') {
      const hgt = 7 + Math.floor(r * 4);
      for (let i = 0; i < hgt; i++) set(x, y + i, z, B.SPRUCE_LOG, true);
      set(x, y + hgt, z, B.SPRUCE_LEAVES); set(x, y + hgt + 1, z, B.SPRUCE_LEAVES);
      let radius = 0;
      for (let i = hgt; i >= 2; i--) {
        const yy = y + i;
        const rad = radius;
        for (let dx = -rad; dx <= rad; dx++) for (let dz = -rad; dz <= rad; dz++) {
          if ((dx || dz) && Math.abs(dx) + Math.abs(dz) <= rad + (rad > 1 ? 1 : 0)) set(x + dx, yy, z + dz, B.SPRUCE_LEAVES);
        }
        radius = radius >= 3 || (i % 3 === 0 && radius >= 2) ? 1 : radius + 1;
      }
      return;
    }
    const isBirch = t.type === 'birch';
    const log = isBirch ? B.BIRCH_LOG : B.OAK_LOG, leaf = isBirch ? B.BIRCH_LEAVES : B.OAK_LEAVES;
    const hgt = (isBirch ? 5 : 4) + Math.floor(r * 3);
    const top = y + hgt;
    for (let yy = top - 3; yy <= top + 1; yy++) {
      const rad = yy >= top ? 1 : 2;
      for (let dx = -rad; dx <= rad; dx++) for (let dz = -rad; dz <= rad; dz++) {
        const corner = Math.abs(dx) === rad && Math.abs(dz) === rad;
        if (corner && (yy >= top || rr(x + dx, yy, z + dz) < 0.55)) continue;
        if (yy === top + 1 && corner) continue;
        set(x + dx, yy, z + dz, leaf);
      }
    }
    for (let i = 0; i < hgt; i++) set(x, y + i, z, log, true);
  }

  // ---- Minerais -----------------------------------------------------------
  const ORES = [
    { id: B.COAL_ORE, tries: 18, ymin: 5, ymax: 110, size: [6, 12] },
    { id: B.IRON_ORE, tries: 11, ymin: 5, ymax: 64, size: [4, 8] },
    { id: B.GOLD_ORE, tries: 3, ymin: 5, ymax: 32, size: [3, 7] },
    { id: B.REDSTONE_ORE, tries: 5, ymin: 4, ymax: 18, size: [3, 7] },
    { id: B.DIAMOND_ORE, tries: 2, ymin: 4, ymax: 16, size: [2, 5] },
    { id: B.AMETHYST, tries: 1, ymin: 6, ymax: 34, size: [4, 9] },
    { id: B.GRAVEL, tries: 4, ymin: 5, ymax: 90, size: [10, 22] },
    { id: B.DIRT, tries: 4, ymin: 20, ymax: 100, size: [10, 22] }
  ];

  function placeOres(data, cx, cz) {
    const rnd = mulberry32((seed ^ Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) >>> 0);
    for (const ore of ORES) {
      for (let t = 0; t < ore.tries; t++) {
        let x = Math.floor(rnd() * CS), z = Math.floor(rnd() * CS);
        let y = ore.ymin + Math.floor(rnd() * (ore.ymax - ore.ymin));
        const size = ore.size[0] + Math.floor(rnd() * (ore.size[1] - ore.size[0]));
        for (let s = 0; s < size; s++) {
          if (x >= 0 && x < CS && z >= 0 && z < CS && y > 0 && y < CH) {
            const i = idx(x, y, z);
            if (data[i] === B.STONE) data[i] = ore.id;
          }
          const d = Math.floor(rnd() * 6);
          if (d === 0) x++; else if (d === 1) x--; else if (d === 2) y++; else if (d === 3) y--; else if (d === 4) z++; else z--;
        }
      }
    }
  }

  /**
   * Génère un chunk complet.
   * @returns {{blocks: Uint8Array, biomes: Uint8Array, tints: Uint8Array, heights: Uint8Array}}
   */
  function generateChunk(cx, cz) {
    const data = new Uint8Array(CS * CS * CH);
    const biomes = new Uint8Array(CS * CS);
    const tints = new Uint8Array(CS * CS * 3);
    const heights = new Uint8Array(CS * CS);
    const ox = cx * CS, oz = cz * CS;
    const cols = new Array(CS * CS);

    for (let z = 0; z < CS; z++) for (let x = 0; x < CS; x++) {
      const wx = ox + x, wz = oz + z;
      const col = column(wx, wz);
      const ci = x + z * CS;
      cols[ci] = col;
      biomes[ci] = col.biome;
      heights[ci] = col.h;
      const tint = grassTint(col.temp, col.hum);
      tints[ci * 3] = tint[0]; tints[ci * 3 + 1] = tint[1]; tints[ci * 3 + 2] = tint[2];
      const h = col.h;
      const underwater = h < SEA;
      const bedrockTop = 1 + Math.floor(hash2(wx, wz, seed) * 3);
      const dirtDepth = 3 + Math.floor(hash2(wx, wz, seed ^ 0x33) * 2);
      for (let y = 0; y <= h; y++) {
        let id;
        if (y === 0 || y < bedrockTop && hash3(wx, y, wz, seed) < 0.6) id = B.BEDROCK;
        else if (y > h - dirtDepth) id = surfaceBlock(col, y);
        else id = B.STONE;
        if (id !== B.BEDROCK && isCave(wx, y, wz, h, underwater)) id = B.AIR;
        data[idx(x, y, z)] = id;
      }
      // Remplissage des océans / rivières
      for (let y = h + 1; y <= SEA; y++) {
        const frozen = y === SEA && (col.biome === BIOME.FROZEN_OCEAN || (col.biome === BIOME.TAIGA && col.temp < -0.4));
        data[idx(x, y, z)] = frozen ? B.ICE : B.WATER;
      }
      // Un tunnel qui débouche sous l'eau se remplit d'eau
      if (underwater) for (let y = h; y > h - 8 && y > 0; y--) { const i = idx(x, y, z); if (data[i] === B.AIR) data[i] = B.WATER; }
    }

    placeOres(data, cx, cz);

    // Arbres (y compris ceux des chunks voisins qui débordent)
    const c0x = Math.floor((ox - 3) / TREE_CELL), c1x = Math.floor((ox + CS + 3) / TREE_CELL);
    const c0z = Math.floor((oz - 3) / TREE_CELL), c1z = Math.floor((oz + CS + 3) / TREE_CELL);
    for (let gx = c0x; gx <= c1x; gx++) for (let gz = c0z; gz <= c1z; gz++) {
      const t = treeAt(gx, gz);
      if (t) placeTree(data, ox, oz, t);
    }

    // Végétation basse
    for (let z = 0; z < CS; z++) for (let x = 0; x < CS; x++) {
      const col = cols[x + z * CS];
      const y = col.h + 1;
      if (y >= CH - 1 || col.h < SEA) continue;
      const below = data[idx(x, col.h, z)], here = data[idx(x, y, z)];
      if (here !== B.AIR) continue;
      const r = hash2(ox + x, oz + z, seed ^ 0x5eed);
      if (below === B.GRASS) {
        const g = col.biome === BIOME.PLAINS ? 0.24 : col.biome === BIOME.MOUNTAINS ? 0.1 : 0.16;
        if (r < g) data[idx(x, y, z)] = B.TALL_GRASS;
        else if (r < g + 0.025) data[idx(x, y, z)] = r < g + 0.012 ? B.FLOWER_RED : B.FLOWER_YELLOW;
      } else if (below === B.SAND && col.biome === BIOME.DESERT && r < 0.012) {
        data[idx(x, y, z)] = B.DEAD_BUSH;
      }
    }
    return { blocks: data, biomes, tints, heights };
  }

  /** Point d'apparition : colonne terrestre proche de l'origine. */
  function findSpawn() {
    for (let r = 0; r < 600; r += 8) {
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        const x = Math.round(Math.cos(ang) * r), z = Math.round(Math.sin(ang) * r);
        const col = column(x, z);
        if (col.h > SEA + 1 && col.biome !== BIOME.MOUNTAINS && !isCave(x, col.h, z, col.h, false)) return { x: x + 0.5, y: col.h + 1, z: z + 0.5 };
        if (r === 0) break;
      }
    }
    return { x: 0.5, y: CH - 20, z: 0.5 };
  }

  return { seed, column, generateChunk, findSpawn, grassTint };
}
