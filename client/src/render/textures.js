// =============================================================================
//  Textures procédurales (pixel-art 16x16) — générées au démarrage, aucun asset.
//  Deux "Texture Arrays" (sampler2DArray, wrap REPEAT => greedy meshing sans
//  coutures, mipmaps propres) :
//    - albedo (sRGB)   : couleur + alpha (cutout)
//    - matériau (lin.) : R = metalness, G = roughness, B = émissif, A = masque de teinte biome
//  + fissures de minage (10 étapes) + icônes isométriques pour l'UI.
// =============================================================================
import * as THREE from 'three';
import { TILE_NAMES, TILE, BLOCKS, RENDER } from '../../../shared/blocks.js';
import { mulberry32 } from '../../../shared/noise.js';

export const TS = 16; // résolution d'une tuile

class Tile {
  constructor(seed) {
    this.c = new Uint8ClampedArray(TS * TS * 4); // sRGB
    this.m = new Uint8ClampedArray(TS * TS * 4); // metal, rough, emissive, tintMask
    this.rnd = mulberry32(seed * 7919 + 13);
    for (let i = 0; i < TS * TS; i++) { this.c[i * 4 + 3] = 255; this.m[i * 4 + 1] = 230; }
  }
  r() { return this.rnd(); }
  px(x, y, rgb, a = 255) {
    x = ((x % TS) + TS) % TS; y = ((y % TS) + TS) % TS;
    const i = (x + y * TS) * 4;
    this.c[i] = rgb[0]; this.c[i + 1] = rgb[1]; this.c[i + 2] = rgb[2]; this.c[i + 3] = a;
  }
  mat(x, y, metal, rough, emi = 0, tint = 0) {
    x = ((x % TS) + TS) % TS; y = ((y % TS) + TS) % TS;
    const i = (x + y * TS) * 4;
    this.m[i] = metal * 255; this.m[i + 1] = rough * 255; this.m[i + 2] = emi * 255; this.m[i + 3] = tint * 255;
  }
  matAll(metal, rough, emi = 0, tint = 0) { for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) this.mat(x, y, metal, rough, emi, tint); }
  get(x, y) { const i = (x + y * TS) * 4; return [this.c[i], this.c[i + 1], this.c[i + 2], this.c[i + 3]]; }
  /** Remplissage bruité autour d'une couleur de base. */
  noise(base, amount = 18, chroma = 0.25) {
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const n = (this.r() - 0.5) * 2 * amount;
      const cn = (this.r() - 0.5) * amount * chroma;
      this.px(x, y, [base[0] + n + cn, base[1] + n, base[2] + n - cn]);
    }
  }
  speckle(colors, density) {
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) if (this.r() < density) this.px(x, y, colors[Math.floor(this.r() * colors.length)]);
  }
  blob(cx, cy, rad, rgb, cb) {
    for (let y = -rad; y <= rad; y++) for (let x = -rad; x <= rad; x++) {
      if (x * x + y * y <= rad * rad + this.r() * rad) { this.px(cx + x, cy + y, rgb); cb && cb(cx + x, cy + y); }
    }
  }
  shade(x, y, f) {
    x = ((x % TS) + TS) % TS; y = ((y % TS) + TS) % TS;
    const i = (x + y * TS) * 4;
    this.c[i] *= f; this.c[i + 1] *= f; this.c[i + 2] *= f;
  }
  /** Pixels transparents : RGB = moyenne des pixels opaques (évite les franges sombres des mipmaps). */
  fixAlphaBleed() {
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < TS * TS; i++) if (this.c[i * 4 + 3] > 127) { r += this.c[i * 4]; g += this.c[i * 4 + 1]; b += this.c[i * 4 + 2]; n++; }
    if (!n) return;
    for (let i = 0; i < TS * TS; i++) if (this.c[i * 4 + 3] <= 127) { this.c[i * 4] = r / n; this.c[i * 4 + 1] = g / n; this.c[i * 4 + 2] = b / n; }
  }
}

const lerpC = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const mul = (c, f) => [c[0] * f, c[1] * f, c[2] * f];

// ---- Peintres réutilisables ---------------------------------------------------
function paintStone(t) {
  t.noise([126, 126, 128], 16, 0.1);
  for (let k = 0; k < 7; k++) { // veines sombres
    let x = Math.floor(t.r() * TS), y = Math.floor(t.r() * TS);
    const len = 2 + Math.floor(t.r() * 4);
    for (let i = 0; i < len; i++) { t.shade(x, y, 0.78); x += t.r() < 0.5 ? 1 : 0; y += t.r() < 0.6 ? 1 : 0; }
  }
  for (let k = 0; k < 10; k++) t.shade(Math.floor(t.r() * TS), Math.floor(t.r() * TS), 1.15);
  t.matAll(0, 0.82);
}
function paintDirt(t) {
  t.noise([128, 90, 62], 14, 0.3);
  t.speckle([[96, 66, 44], [108, 76, 52], [150, 112, 80]], 0.18);
  for (let k = 0; k < 4; k++) t.px(Math.floor(t.r() * TS), Math.floor(t.r() * TS), [140, 132, 122]);
  t.matAll(0, 0.95);
}
function paintGrassGray(t, x, y) {
  const v = 165 + (t.r() - 0.5) * 60;
  t.px(x, y, [v, v + 8, v * 0.9]);
  t.mat(x, y, 0, 0.88, 0, 1);
}
function paintOre(t, color, light, opts = {}) {
  paintStone(t);
  const spots = opts.spots ?? 5;
  for (let k = 0; k < spots; k++) {
    const cx = 2 + Math.floor(t.r() * 12), cy = 2 + Math.floor(t.r() * 12);
    const cells = [[0, 0], [1, 0], [0, 1], [1, 1], [-1, 0], [0, -1]].slice(0, 3 + Math.floor(t.r() * 3));
    for (const [dx, dy] of cells) {
      const c = (dx + dy) % 2 === 0 ? color : light;
      t.px(cx + dx, cy + dy, mul(c, 0.9 + t.r() * 0.2));
      t.mat(cx + dx, cy + dy, opts.metal ?? 0, opts.rough ?? 0.5, opts.emi ?? 0);
    }
    t.shade(cx + 2, cy + 1, 0.7); t.shade(cx, cy + 2, 0.7);
  }
}
function paintLeaves(t, density = 0.28, needle = false) {
  for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
    const v = 140 + (t.r() - 0.5) * 70;
    t.px(x, y, [v, v + 10, v * 0.85]);
    t.mat(x, y, 0, 0.75, 0, 1);
  }
  for (let k = 0; k < 14; k++) t.shade(Math.floor(t.r() * TS), Math.floor(t.r() * TS), 0.65);
  for (let k = 0; k < 10; k++) t.shade(Math.floor(t.r() * TS), Math.floor(t.r() * TS), 1.25);
  for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
    const hole = needle ? ((x + y * 3) % 5 === 0 && t.r() < 0.8) || t.r() < density * 0.5 : t.r() < density;
    if (hole) t.px(x, y, t.get(x, y), 0);
  }
}
function paintPlanks(t, base) {
  t.noise(base, 10, 0.2);
  for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
    if (y % 4 === 3) t.shade(x, y, 0.68);
    else if (t.r() < 0.12) t.shade(x, y, 0.88);
  }
  for (let row = 0; row < 4; row++) { // joints verticaux décalés
    const x = (row * 7 + 3) % TS;
    for (let y = row * 4; y < row * 4 + 3; y++) t.shade(x, y, 0.72);
  }
  t.matAll(0, 0.78);
}
function paintLogSide(t, base, dark, birch = false) {
  for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
    const stripe = Math.sin(x * 1.9 + Math.sin(y * 0.7) * 0.8) * 0.5 + 0.5;
    t.px(x, y, lerpC(base, dark, stripe * 0.5 + t.r() * 0.25));
  }
  if (birch) {
    for (let k = 0; k < 9; k++) {
      const x = Math.floor(t.r() * TS), y = Math.floor(t.r() * TS), w = 1 + Math.floor(t.r() * 3);
      for (let i = 0; i < w; i++) t.px(x + i, y, [40, 38, 34]);
    }
  }
  t.matAll(0, 0.9);
}
function paintLogTop(t, inner, bark) {
  for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
    const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
    if (d > 6.5) t.px(x, y, mul(bark, 0.9 + t.r() * 0.2));
    else { const ring = Math.floor(d) % 2 === 0; t.px(x, y, mul(inner, (ring ? 0.85 : 1) * (0.95 + t.r() * 0.1))); }
  }
  t.matAll(0, 0.85);
}
function paintBricks(t, brick, mortar, bw = 8, bh = 4) {
  for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
    const row = Math.floor(y / bh);
    const off = row % 2 ? bw / 2 : 0;
    const mx = (x + off) % bw === 0, my = y % bh === 0;
    if (mx || my) t.px(x, y, mul(mortar, 0.92 + t.r() * 0.16));
    else t.px(x, y, mul(brick, 0.85 + t.r() * 0.25));
  }
  t.matAll(0, 0.85);
}
function paintMetalBlock(t, base, metal, rough, emi = 0) {
  for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
    const edge = x === 0 || y === 0 ? 1.18 : x === TS - 1 || y === TS - 1 ? 0.72 : 1;
    const inner = (x === 1 || y === 1) ? 1.08 : (x === TS - 2 || y === TS - 2) ? 0.88 : 1;
    t.px(x, y, mul(base, edge * inner * (0.96 + t.r() * 0.08)));
    t.mat(x, y, metal, rough + t.r() * 0.08, emi);
  }
}
function paintCross(t, fn) {
  for (let i = 0; i < TS * TS; i++) t.c[i * 4 + 3] = 0;
  fn();
}

const PAINTERS = {
  grass_top(t) { for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) paintGrassGray(t, x, y); for (let k = 0; k < 18; k++) t.shade(Math.floor(t.r() * TS), Math.floor(t.r() * TS), 0.78); },
  grass_side(t) {
    paintDirt(t);
    for (let x = 0; x < TS; x++) {
      const depth = 3 + Math.floor(t.r() * 2.2) + (t.r() < 0.25 ? 1 : 0);
      for (let y = 0; y < depth; y++) paintGrassGray(t, x, y);
      t.shade(x, depth, 0.85);
    }
  },
  snow_grass_side(t) {
    paintDirt(t);
    for (let x = 0; x < TS; x++) {
      const depth = 3 + Math.floor(t.r() * 2.5);
      for (let y = 0; y < depth; y++) { const v = 236 + t.r() * 18; t.px(x, y, [v - 6, v, 255]); t.mat(x, y, 0, 0.55); }
    }
  },
  dirt: paintDirt,
  stone: paintStone,
  cobblestone(t) {
    t.noise([118, 118, 118], 10, 0.1);
    const pts = []; for (let k = 0; k < 9; k++) pts.push([t.r() * TS, t.r() * TS, 0.8 + t.r() * 0.45]);
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      let d1 = 1e9, d2 = 1e9, best = 0;
      for (let k = 0; k < pts.length; k++) for (let ox = -TS; ox <= TS; ox += TS) for (let oy = -TS; oy <= TS; oy += TS) {
        const d = Math.hypot(x - pts[k][0] - ox, y - pts[k][1] - oy);
        if (d < d1) { d2 = d1; d1 = d; best = k; } else if (d < d2) d2 = d;
      }
      const edge = d2 - d1 < 1.2;
      const v = edge ? 62 + t.r() * 15 : 125 * pts[best][2] + (t.r() - 0.5) * 18;
      t.px(x, y, [v, v, v + 2]);
      t.mat(x, y, 0, edge ? 0.95 : 0.8);
    }
  },
  sand(t) { t.noise([220, 206, 160], 12, 0.15); t.speckle([[200, 184, 136], [234, 224, 186]], 0.15); t.matAll(0, 0.95); },
  gravel(t) {
    t.noise([128, 122, 118], 10);
    for (let k = 0; k < 16; k++) {
      const c = [[96, 90, 88], [150, 142, 136], [116, 104, 96], [170, 165, 160]][k % 4];
      const x = Math.floor(t.r() * TS), y = Math.floor(t.r() * TS);
      t.px(x, y, c); t.px(x + 1, y, c); t.px(x, y + 1, mul(c, 0.8));
    }
    t.matAll(0, 0.92);
  },
  bedrock(t) { t.noise([70, 70, 72], 30, 0.05); t.speckle([[30, 30, 32], [110, 110, 112]], 0.25); t.matAll(0, 0.9); },
  water(t) { t.noise([48, 92, 196], 12, 0.3); t.matAll(0, 0.05); },
  oak_log(t) { paintLogSide(t, [110, 86, 52], [70, 52, 30]); },
  oak_log_top(t) { paintLogTop(t, [176, 142, 88], [96, 74, 44]); },
  oak_leaves(t) { paintLeaves(t, 0.26); },
  oak_planks(t) { paintPlanks(t, [166, 132, 80]); },
  birch_log(t) { paintLogSide(t, [222, 222, 212], [196, 194, 182], true); },
  birch_log_top(t) { paintLogTop(t, [212, 192, 136], [222, 222, 212]); },
  birch_leaves(t) { paintLeaves(t, 0.24); },
  birch_planks(t) { paintPlanks(t, [200, 182, 126]); },
  spruce_log(t) { paintLogSide(t, [64, 44, 26], [44, 30, 18]); },
  spruce_log_top(t) { paintLogTop(t, [120, 88, 52], [58, 40, 24]); },
  spruce_leaves(t) { paintLeaves(t, 0.22, true); },
  spruce_planks(t) { paintPlanks(t, [116, 86, 52]); },
  snow(t) { t.noise([242, 248, 255], 8, 0.05); t.speckle([[220, 232, 250]], 0.12); t.matAll(0, 0.5); },
  ice(t) {
    t.noise([150, 186, 248], 10, 0.1);
    for (let k = 0; k < 5; k++) { let x = Math.floor(t.r() * TS), y = Math.floor(t.r() * TS); for (let i = 0; i < 6; i++) { t.px(x, y, [215, 232, 255]); x++; y += t.r() < 0.5 ? 1 : -1; } }
    t.matAll(0, 0.06);
  },
  coal_ore(t) { paintOre(t, [36, 36, 38], [60, 60, 62], { rough: 0.45 }); },
  iron_ore(t) { paintOre(t, [214, 172, 142], [236, 204, 178], { metal: 0.7, rough: 0.35 }); },
  gold_ore(t) { paintOre(t, [250, 220, 60], [255, 246, 150], { metal: 1, rough: 0.25, emi: 0.06 }); },
  diamond_ore(t) { paintOre(t, [90, 232, 238], [200, 255, 255], { metal: 0.1, rough: 0.08, emi: 0.35 }); },
  redstone_ore(t) { paintOre(t, [210, 16, 16], [255, 90, 70], { rough: 0.3, emi: 0.9 }); },
  amethyst(t) {
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const f = ((x + y) % 6 < 3 ? 1.0 : 0.82) * ((x - y + 32) % 5 < 2 ? 1.15 : 1);
      t.px(x, y, mul([150, 92, 214], f * (0.9 + t.r() * 0.2)));
      t.mat(x, y, 0, 0.12, 0.28);
    }
    for (let k = 0; k < 8; k++) { const x = Math.floor(t.r() * TS), y = Math.floor(t.r() * TS); t.px(x, y, [236, 200, 255]); t.mat(x, y, 0, 0.05, 0.9); }
  },
  glass(t) {
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const border = x === 0 || y === 0 || x === TS - 1 || y === TS - 1;
      if (border) t.px(x, y, [214, 236, 240]);
      else t.px(x, y, [200, 230, 240], 0);
      t.mat(x, y, 0, 0.05);
    }
    for (let i = 0; i < 4; i++) { t.px(3 + i, 3 + i, [240, 250, 255]); t.px(4 + i, 3 + i, [240, 250, 255]); }
    t.px(11, 11, [240, 250, 255]); t.px(12, 12, [240, 250, 255]);
  },
  torch(t) {
    paintCross(t, () => {
      for (let y = 8; y < 16; y++) { t.px(7, y, [120, 86, 48]); t.px(8, y, [92, 64, 34]); }
      const flame = [[7, 6, [255, 250, 200]], [8, 6, [255, 230, 120]], [7, 7, [255, 200, 70]], [8, 7, [255, 160, 40]]];
      for (const [x, y, c] of flame) { t.px(x, y, c); t.mat(x, y, 0, 0.5, 1); }
      t.px(7, 5, [255, 220, 120]); t.mat(7, 5, 0, 0.5, 1);
    });
  },
  glowstone(t) {
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const v = t.r();
      const c = v > 0.7 ? [255, 236, 170] : v > 0.35 ? [232, 180, 92] : [150, 104, 52];
      t.px(x, y, c); t.mat(x, y, 0, 0.6, v > 0.35 ? 1 : 0.35);
    }
  },
  crafting_table_top(t) {
    paintPlanks(t, [176, 140, 86]);
    for (let i = 0; i < TS; i++) { t.px(i, 0, [92, 64, 36]); t.px(i, TS - 1, [92, 64, 36]); t.px(0, i, [92, 64, 36]); t.px(TS - 1, i, [92, 64, 36]); }
    for (let i = 3; i < 13; i++) { t.shade(i, 5, 0.6); t.shade(i, 10, 0.6); t.shade(5, i, 0.6); t.shade(10, i, 0.6); }
  },
  crafting_table_side(t) {
    paintPlanks(t, [150, 116, 70]);
    for (let x = 0; x < TS; x++) for (let y = 0; y < 3; y++) t.px(x, y, mul([176, 140, 86], 0.9 + t.r() * 0.15));
    for (let y = 5; y < 12; y++) { t.px(4, y, [96, 70, 40]); } for (let x = 2; x < 7; x++) t.px(x, 5, [150, 150, 156]);
    for (let y = 6; y < 13; y++) t.px(11, y, [96, 70, 40]); t.px(10, 6, [160, 160, 166]); t.px(12, 6, [160, 160, 166]); t.px(11, 5, [160, 160, 166]);
  },
  crafting_table_front(t) {
    PAINTERS.crafting_table_side(t);
    for (let x = 6; x < 10; x++) for (let y = 8; y < 12; y++) t.px(x, y, [110, 110, 116]);
  },
  tall_grass(t) {
    paintCross(t, () => {
      for (let b = 0; b < 9; b++) {
        let x = 1 + Math.floor(t.r() * 14); const h = 5 + Math.floor(t.r() * 10);
        for (let y = 15; y > 15 - h; y--) { paintGrassGray(t, x, y); if (t.r() < 0.18) x += t.r() < 0.5 ? 1 : -1; }
      }
    });
  },
  flower_red(t) {
    paintCross(t, () => {
      for (let y = 8; y < 16; y++) { t.px(7, y, [60, 130, 40]); t.mat(7, y, 0, 0.8); }
      t.px(6, 12, [70, 150, 50]); t.px(8, 11, [70, 150, 50]);
      for (const [x, y] of [[6, 5], [7, 5], [8, 5], [6, 6], [7, 6], [8, 6], [7, 4], [5, 6], [9, 6], [7, 7]]) t.px(x, y, mul([220, 30, 30], 0.85 + t.r() * 0.3));
      t.px(7, 6, [40, 20, 10]);
    });
  },
  flower_yellow(t) {
    paintCross(t, () => {
      for (let y = 9; y < 16; y++) t.px(7, y, [70, 140, 44]);
      t.px(8, 12, [80, 160, 50]);
      for (const [x, y] of [[6, 6], [7, 6], [8, 6], [6, 7], [7, 7], [8, 7], [7, 5], [6, 8], [8, 8]]) t.px(x, y, mul([250, 220, 40], 0.85 + t.r() * 0.3));
    });
  },
  cactus_side(t) {
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const stripe = x % 4 === 0 ? 0.75 : x % 4 === 2 ? 1.12 : 1;
      t.px(x, y, mul([70, 140, 50], stripe * (0.9 + t.r() * 0.15)));
    }
    for (let k = 0; k < 10; k++) t.px(Math.floor(t.r() * 4) * 4 + 1, Math.floor(t.r() * TS), [230, 230, 190]);
    t.matAll(0, 0.6);
  },
  cactus_top(t) { t.noise([84, 150, 60], 10); for (let i = 0; i < TS; i++) { t.shade(i, 0, 0.7); t.shade(0, i, 0.7); t.shade(i, 15, 0.7); t.shade(15, i, 0.7); } t.matAll(0, 0.6); },
  dead_bush(t) {
    paintCross(t, () => {
      const branch = (x, y, dx, len) => { for (let i = 0; i < len; i++) { t.px(x, y, [120, 84, 44]); y--; if (i % 2) x += dx; } };
      branch(7, 15, 0, 6); branch(7, 11, -1, 6); branch(8, 11, 1, 6); branch(7, 9, 1, 4); branch(6, 12, -1, 4);
    });
  },
  sandstone_side(t) {
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const band = y < 3 ? 1.05 : y % 5 === 0 ? 0.85 : 1;
      t.px(x, y, mul([218, 204, 156], band * (0.95 + t.r() * 0.08)));
    }
    t.matAll(0, 0.88);
  },
  sandstone_top(t) { t.noise([222, 208, 162], 6, 0.1); t.matAll(0, 0.88); },
  stone_bricks(t) { paintBricks(t, [124, 124, 126], [80, 80, 82], 8, 8); for (let k = 0; k < 6; k++) t.shade(Math.floor(t.r() * TS), Math.floor(t.r() * TS), 0.8); },
  clay(t) { t.noise([162, 168, 182], 7, 0.1); t.matAll(0, 0.7); },
  iron_block(t) { paintMetalBlock(t, [222, 222, 226], 1, 0.32); },
  gold_block(t) { paintMetalBlock(t, [252, 214, 70], 1, 0.22, 0.04); },
  diamond_block(t) { paintMetalBlock(t, [110, 232, 226], 0.25, 0.08, 0.18); },
  bricks(t) { paintBricks(t, [152, 74, 58], [190, 180, 168], 8, 4); },
  obsidian(t) {
    t.noise([22, 18, 34], 8, 0.4);
    for (let k = 0; k < 10; k++) { const x = Math.floor(t.r() * TS), y = Math.floor(t.r() * TS); t.px(x, y, [70, 44, 110]); }
    t.matAll(0, 0.12);
  },
  lantern(t) {
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const frame = x < 2 || y < 2 || x > 13 || y > 13 || x === 7 || x === 8;
      if (frame) { t.px(x, y, mul([70, 70, 78], 0.9 + t.r() * 0.2)); t.mat(x, y, 1, 0.4, 0); }
      else { const d = Math.hypot(x - 7.5, y - 7.5) / 8; t.px(x, y, lerpC([255, 240, 190], [240, 150, 60], d)); t.mat(x, y, 0, 0.2, 1); }
    }
  }
};

/** Couleurs moyennes par bloc (particules, fumées, icônes de repli). */
export const AVG_COLORS = {};

export function createTextures() {
  const n = TILE_NAMES.length;
  const albedo = new Uint8Array(TS * TS * 4 * n);
  const material = new Uint8Array(TS * TS * 4 * n);
  const tiles = [];
  TILE_NAMES.forEach((name, i) => {
    const t = new Tile(i + 1);
    (PAINTERS[name] || paintStone)(t);
    t.fixAlphaBleed();
    albedo.set(t.c, i * TS * TS * 4);
    material.set(t.m, i * TS * TS * 4);
    tiles.push(t);
  });

  const mkArray = (data, srgb) => {
    const tex = new THREE.DataArrayTexture(data, TS, TS, n);
    tex.format = THREE.RGBAFormat;
    tex.type = THREE.UnsignedByteType;
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestMipmapLinearFilter;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  };

  // Fissures de minage : 10 étapes
  const cracks = new Uint8Array(TS * TS * 4 * 10);
  const rnd = mulberry32(4242);
  const crackPix = new Uint8Array(TS * TS);
  const seeds = [];
  for (let k = 0; k < 8; k++) seeds.push([Math.floor(rnd() * TS), Math.floor(rnd() * TS)]);
  for (let s = 0; s < 10; s++) {
    const steps = 3 + s * 3;
    for (const sd of seeds.slice(0, 2 + Math.floor(s * 0.7))) {
      let [x, y] = sd;
      for (let i = 0; i < steps / 3; i++) {
        crackPix[(x & 15) + (y & 15) * TS] = 1;
        const d = Math.floor(rnd() * 4);
        x += d === 0 ? 1 : d === 1 ? -1 : 0; y += d === 2 ? 1 : d === 3 ? -1 : 0;
        x = (x + TS) % TS; y = (y + TS) % TS;
      }
      sd[0] = x; sd[1] = y;
    }
    for (let i = 0; i < TS * TS; i++) {
      const o = (s * TS * TS + i) * 4;
      cracks[o] = cracks[o + 1] = cracks[o + 2] = 20;
      cracks[o + 3] = crackPix[i] ? 220 : 0;
    }
  }
  const crackTex = new THREE.DataArrayTexture(cracks, TS, TS, 10);
  crackTex.magFilter = THREE.NearestFilter; crackTex.minFilter = THREE.NearestFilter;
  crackTex.generateMipmaps = false; crackTex.needsUpdate = true;

  for (const b of BLOCKS) {
    if (!b || !b.tex) continue;
    const t = tiles[b.tex.side];
    let r = 0, g = 0, bl = 0, k = 0;
    for (let i = 0; i < TS * TS; i++) if (t.c[i * 4 + 3] > 127) { r += t.c[i * 4]; g += t.c[i * 4 + 1]; bl += t.c[i * 4 + 2]; k++; }
    AVG_COLORS[b.id] = k ? [r / k / 255, g / k / 255, bl / k / 255] : [0.5, 0.5, 0.5];
  }

  return { albedo: mkArray(albedo, true), material: mkArray(material, false), cracks: crackTex, tiles };
}

// =============================================================================
//  Icônes (UI) : blocs en vue isométrique, objets en pixel-art.
// =============================================================================
const ICON_TINT_GRASS = [0.50, 0.76, 0.33], ICON_TINT_BIRCH = [0.56, 0.70, 0.36], ICON_TINT_SPRUCE = [0.38, 0.56, 0.40];

function tileCanvas(tile, tint) {
  const c = document.createElement('canvas'); c.width = c.height = TS;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(TS, TS);
  for (let i = 0; i < TS * TS; i++) {
    const m = tile.m[i * 4 + 3] / 255;
    for (let k = 0; k < 3; k++) {
      const tf = tint ? 1 + (tint[k] - 1) * m : 1;
      img.data[i * 4 + k] = tile.c[i * 4 + k] * tf;
    }
    img.data[i * 4 + 3] = tile.c[i * 4 + 3];
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

export function createBlockIcon(blockId, tiles, size = 64) {
  const b = BLOCKS[blockId];
  const c = document.createElement('canvas'); c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  const tint = blockId === 1 || blockId === 10 || blockId === 31 ? ICON_TINT_GRASS : blockId === 13 ? ICON_TINT_BIRCH : blockId === 16 ? ICON_TINT_SPRUCE : null;
  if (b.render === RENDER.CROSS || b.render === RENDER.TORCH) {
    ctx.drawImage(tileCanvas(tiles[b.tex.side], tint), 0, 0, size, size);
    return c;
  }
  const top = tileCanvas(tiles[b.tex.top], tint);
  const side = tileCanvas(tiles[b.tex.side], b.id === 1 ? tint : tint && b.render === RENDER.CUTOUT ? tint : null);
  const front = tileCanvas(tiles[b.tex.front ?? b.tex.side], b.id === 1 ? tint : tint && b.render === RENDER.CUTOUT ? tint : null);
  const s = size / 2, h = size * 0.28;
  // dessus
  ctx.save();
  ctx.setTransform(s / TS, (h * 0.5) / TS * 1.0, -s / TS, (h * 0.5) / TS * 1.0, size / 2, size * 0.06);
  ctx.drawImage(top, 0, 0);
  ctx.restore();
  // gauche
  ctx.save();
  ctx.setTransform(s / TS, (h * 0.5) / TS, 0, (size * 0.5) / TS, 0, size * 0.06 + h * 0.5);
  ctx.drawImage(front, 0, 0);
  ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(0, 0, TS, TS);
  ctx.restore();
  // droite
  ctx.save();
  ctx.setTransform(s / TS, -(h * 0.5) / TS, 0, (size * 0.5) / TS, size / 2, size * 0.06 + h);
  ctx.drawImage(side, 0, 0);
  ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fillRect(0, 0, TS, TS);
  ctx.restore();
  return c;
}

// Motifs pixel-art des objets (16x16). h/H manche, m/M/l matière (normal/sombre/clair)
const PATTERNS = {
  pickaxe: [
    '................', '...MMMMMMMM.....', '..MmlllllllMM...', '.Mm.MMMMMMMmmM..', '.M......HhMMmM..', '.......HhH..MmM.',
    '......HhH....MM.', '.....HhH.....MM.', '....HhH.........', '...HhH..........', '..HhH...........', '.HhH............',
    '.HH.............', '................', '................', '................'],
  axe: [
    '................', '......MMM.......', '.....MmllM......', '....MmlllMM.....', '....MmllMhH.....', '....MMmMHhH.....',
    '.....MMHhH......', '......HhH.......', '.....HhH........', '....HhH.........', '...HhH..........', '..HhH...........',
    '.HhH............', '.HH.............', '................', '................'],
  shovel: [
    '................', '..........MMM...', '.........MmllM..', '........MmllmM..', '........MmlmM...', '.......HMMMM....',
    '......HhH.......', '.....HhH........', '....HhH.........', '...HhH..........', '..HhH...........', '.HhH............',
    '.HH.............', '................', '................', '................'],
  sword: [
    '................', '.............MM.', '............MlM.', '...........MlmM.', '..........MlmM..', '.........MlmM...',
    '........MlmM....', '...MM..MlmM.....', '....MMMlmM......', '.....MmmM.......', '.....HMMM.......', '....HhH.MM......',
    '...HhH..........', '..HH............', '................', '................'],
  stick: [
    '................', '................', '................', '...........Hh...', '..........HhH...', '.........HhH....',
    '........HhH.....', '.......HhH......', '......HhH.......', '.....HhH........', '....HhH.........', '...HhH..........',
    '...HH...........', '................', '................', '................'],
  ingot: [
    '................', '................', '................', '................', '................', '.....MMMMMMM....',
    '....MllllllmM...', '...MlllllllmmM..', '..MmmmmmmmmmmM..', '..MMMMMMMMMMMM..', '................', '................',
    '................', '................', '................', '................'],
  gem: [
    '................', '................', '.....MMMMMM.....', '....MllllllM....', '...MllmllmllM...', '..MlmmmmmmmmlM..',
    '..MmmmmmmmmmmM..', '...MmmmmmmmmM...', '....MmmmmmmM....', '.....MmmmmM.....', '......MmmM......', '.......MM.......',
    '................', '................', '................', '................'],
  lump: [
    '................', '................', '................', '......MMMM......', '....MMmmmmMM....', '...MmmlmmmmmM...',
    '...MmlmmmmmmM...', '..MmmmmmmlmmmM..', '..MmmmmmmmmmmM..', '...MmmmlmmmmM...', '....MMmmmmMM....', '......MMMM......',
    '................', '................', '................', '................']
};
const HANDLE = [136, 100, 56], HANDLE_D = [86, 60, 32];

export function createItemIcon(pattern, color, size = 64) {
  const c = document.createElement('canvas'); c.width = c.height = TS;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(TS, TS);
  const rows = PATTERNS[pattern];
  const dark = mul(color, 0.62), light = lerpC(color, [255, 255, 255], 0.45);
  for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
    const ch = rows[y][x];
    let col = null;
    if (ch === 'h') col = HANDLE; else if (ch === 'H') col = HANDLE_D;
    else if (ch === 'm') col = color; else if (ch === 'M') col = dark; else if (ch === 'l') col = light;
    if (!col) continue;
    const i = (x + y * TS) * 4;
    img.data[i] = col[0]; img.data[i + 1] = col[1]; img.data[i + 2] = col[2]; img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const out = document.createElement('canvas'); out.width = out.height = size;
  const o = out.getContext('2d'); o.imageSmoothingEnabled = false;
  o.drawImage(c, 0, 0, size, size);
  return out;
}

export { TILE };
