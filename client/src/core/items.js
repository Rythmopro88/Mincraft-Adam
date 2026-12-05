// =============================================================================
//  Objets, outils, recettes & logique de craft (grilles 2x2 et 3x3).
//  Les blocs utilisent leur ID (0..255), les objets des IDs >= 256.
// =============================================================================
import { B, BLOCKS, RENDER } from '../../../shared/blocks.js';

export const ITEM = {
  STICK: 256, COAL: 257, IRON_INGOT: 258, GOLD_INGOT: 259, DIAMOND: 260,
  WOOD_PICKAXE: 270, STONE_PICKAXE: 271, IRON_PICKAXE: 272, DIAMOND_PICKAXE: 273,
  WOOD_AXE: 274, STONE_AXE: 275, IRON_AXE: 276, DIAMOND_AXE: 277,
  WOOD_SHOVEL: 278, STONE_SHOVEL: 279, IRON_SHOVEL: 280, DIAMOND_SHOVEL: 281,
  WOOD_SWORD: 282, STONE_SWORD: 283, IRON_SWORD: 284, DIAMOND_SWORD: 285
};

const TIERS = [
  { key: 'WOOD', name: 'en bois', tier: 1, speed: 2, durability: 60, color: [168, 132, 78] },
  { key: 'STONE', name: 'en pierre', tier: 2, speed: 4, durability: 132, color: [140, 140, 140] },
  { key: 'IRON', name: 'en fer', tier: 3, speed: 6, durability: 251, color: [226, 226, 226] },
  { key: 'DIAMOND', name: 'en diamant', tier: 4, speed: 8, durability: 1562, color: [96, 236, 226] }
];
const TOOL_TYPES = [
  { key: 'PICKAXE', tool: 'pickaxe', name: 'Pioche' },
  { key: 'AXE', tool: 'axe', name: 'Hache' },
  { key: 'SHOVEL', tool: 'shovel', name: 'Pelle' },
  { key: 'SWORD', tool: 'sword', name: 'Épée' }
];

export const ITEMS = {
  [ITEM.STICK]: { id: ITEM.STICK, label: 'Bâton', icon: { pattern: 'stick', color: [136, 100, 56] }, maxStack: 64 },
  [ITEM.COAL]: { id: ITEM.COAL, label: 'Charbon', icon: { pattern: 'lump', color: [52, 52, 56] }, maxStack: 64 },
  [ITEM.IRON_INGOT]: { id: ITEM.IRON_INGOT, label: 'Lingot de fer', icon: { pattern: 'ingot', color: [216, 216, 216] }, maxStack: 64 },
  [ITEM.GOLD_INGOT]: { id: ITEM.GOLD_INGOT, label: "Lingot d'or", icon: { pattern: 'ingot', color: [250, 214, 64] }, maxStack: 64 },
  [ITEM.DIAMOND]: { id: ITEM.DIAMOND, label: 'Diamant', icon: { pattern: 'gem', color: [96, 236, 230] }, maxStack: 64 }
};
for (const t of TIERS) for (const tt of TOOL_TYPES) {
  const id = ITEM[`${t.key}_${tt.key}`];
  ITEMS[id] = {
    id, label: `${tt.name} ${t.name}`, icon: { pattern: tt.tool, color: t.color }, maxStack: 1,
    tool: tt.tool, tier: t.tier, speed: tt.tool === 'sword' ? 1.5 : t.speed, durability: t.durability, damage: tt.tool === 'sword' ? 4 + t.tier : 1
  };
}

const DROP_NAMES = { coal: ITEM.COAL, diamond: ITEM.DIAMOND, stick: ITEM.STICK };

export const isBlockItem = (id) => id > 0 && id < 256 && !!BLOCKS[id];
export const itemDef = (id) => (id >= 256 ? ITEMS[id] : BLOCKS[id]);
export const itemLabel = (id) => itemDef(id)?.label ?? '?';
export const maxStack = (id) => (id >= 256 ? ITEMS[id]?.maxStack ?? 64 : 64);

/** Liste des blocs disponibles dans la palette créative. */
export const CREATIVE_LIST = [
  ...BLOCKS.filter((b) => b && b.id !== B.AIR && b.id !== B.WATER && !b.hidden).map((b) => b.id),
  ...Object.keys(ITEMS).map(Number)
];

// ---------------------------------------------------------------- minage
/** Durée de minage (s) d'un bloc avec l'objet tenu. */
export function breakTime(blockId, heldId, creative) {
  const b = BLOCKS[blockId];
  if (!b || b.hardness < 0) return Infinity;
  if (creative) return 0;
  if (b.hardness === 0) return 0.05;
  const tool = heldId >= 256 ? ITEMS[heldId] : null;
  const right = tool && tool.tool && b.tool === tool.tool;
  const speed = right ? tool.speed : (tool?.tool === 'sword' && b.sound === 'grass' ? 1.5 : 1);
  return (b.hardness * (canHarvest(blockId, heldId) ? 1.5 : 5)) / speed;
}

export function canHarvest(blockId, heldId) {
  const b = BLOCKS[blockId];
  if (!b) return false;
  if (!b.tier) return true;
  const tool = heldId >= 256 ? ITEMS[heldId] : null;
  return !!tool && tool.tool === b.tool && tool.tier >= b.tier;
}

/** Objet obtenu en cassant le bloc (null = rien). */
export function dropFor(blockId, heldId) {
  const b = BLOCKS[blockId];
  if (!b || b.drop === null || !canHarvest(blockId, heldId)) return null;
  // petite chance d'obtenir un bâton en cassant des feuilles
  if (b.sway && b.render === RENDER.CUTOUT) return Math.random() < 0.08 ? ITEM.STICK : null;
  if (typeof b.drop === 'string') return DROP_NAMES[b.drop] ?? null;
  return b.drop;
}

// ---------------------------------------------------------------- recettes
const TAGS = {
  planks: [B.OAK_PLANKS, B.BIRCH_PLANKS, B.SPRUCE_PLANKS],
  log: [B.OAK_LOG, B.BIRCH_LOG, B.SPRUCE_LOG]
};
const matches = (key, id) => (typeof key === 'string' ? TAGS[key].includes(id) : key === id);

export const RECIPES = [];
const shaped = (out, count, shape, keys) => RECIPES.push({ out, count, shape, keys });
const shapeless = (out, count, items) => RECIPES.push({ out, count, items });

shapeless(B.OAK_PLANKS, 4, [B.OAK_LOG]);
shapeless(B.BIRCH_PLANKS, 4, [B.BIRCH_LOG]);
shapeless(B.SPRUCE_PLANKS, 4, [B.SPRUCE_LOG]);
shaped(ITEM.STICK, 4, ['P', 'P'], { P: 'planks' });
shaped(B.CRAFTING_TABLE, 1, ['PP', 'PP'], { P: 'planks' });
shaped(B.TORCH, 4, ['C', 'S'], { C: ITEM.COAL, S: ITEM.STICK });
const MATS = { WOOD: 'planks', STONE: B.COBBLESTONE, IRON: ITEM.IRON_INGOT, DIAMOND: ITEM.DIAMOND };
for (const [k, m] of Object.entries(MATS)) {
  shaped(ITEM[`${k}_PICKAXE`], 1, ['MMM', ' S ', ' S '], { M: m, S: ITEM.STICK });
  shaped(ITEM[`${k}_AXE`], 1, ['MM', 'MS', ' S'], { M: m, S: ITEM.STICK });
  shaped(ITEM[`${k}_SHOVEL`], 1, ['M', 'S', 'S'], { M: m, S: ITEM.STICK });
  shaped(ITEM[`${k}_SWORD`], 1, ['M', 'M', 'S'], { M: m, S: ITEM.STICK });
}
// "Fonte" simplifiée (sans four) : minerai + charbon
shapeless(ITEM.IRON_INGOT, 1, [B.IRON_ORE, ITEM.COAL]);
shapeless(ITEM.GOLD_INGOT, 1, [B.GOLD_ORE, ITEM.COAL]);
shapeless(B.GLASS, 2, [B.SAND, B.SAND, ITEM.COAL]);
shapeless(B.STONE, 2, [B.COBBLESTONE, B.COBBLESTONE, ITEM.COAL]);
shapeless(B.BRICKS, 1, [B.CLAY, ITEM.COAL]);
shaped(B.STONE_BRICKS, 4, ['SS', 'SS'], { S: B.STONE });
shaped(B.SANDSTONE, 1, ['SS', 'SS'], { S: B.SAND });
shaped(B.GLOWSTONE, 1, ['TT', 'TT'], { T: B.TORCH });
shapeless(B.LANTERN, 1, [B.GLASS, B.TORCH]);
for (const [blk, it] of [[B.IRON_BLOCK, ITEM.IRON_INGOT], [B.GOLD_BLOCK, ITEM.GOLD_INGOT], [B.DIAMOND_BLOCK, ITEM.DIAMOND]]) {
  shaped(blk, 1, ['MMM', 'MMM', 'MMM'], { M: it });
  shapeless(it, 9, [blk]);
}
shapeless(B.SNOW, 1, [B.SNOW_GRASS]);

/** Recadre la grille (supprime lignes/colonnes vides). */
function trim(grid, n) {
  let minX = n, minY = n, maxX = -1, maxY = -1;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (grid[x + y * n]) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  if (maxX < 0) return null;
  const w = maxX - minX + 1, h = maxY - minY + 1;
  const cells = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) cells.push(grid[minX + x + (minY + y) * n]);
  return { w, h, cells };
}

function matchShaped(r, t, mirror) {
  const h = r.shape.length, w = Math.max(...r.shape.map((s) => s.length));
  if (w !== t.w || h !== t.h) return false;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const ch = r.shape[y][mirror ? w - 1 - x : x] ?? ' ';
    const id = t.cells[x + y * w];
    if (ch === ' ') { if (id) return false; }
    else if (!id || !matches(r.keys[ch], id)) return false;
  }
  return true;
}

function matchShapeless(r, grid) {
  const ids = grid.filter(Boolean);
  if (ids.length !== r.items.length) return false;
  const pool = [...r.items];
  for (const id of ids) {
    const k = pool.findIndex((p) => matches(p, id));
    if (k < 0) return false;
    pool.splice(k, 1);
  }
  return true;
}

/** @param {(number|0)[]} grid ids (0 = vide), n = 2 ou 3 */
export function findRecipe(grid, n) {
  const t = trim(grid, n);
  if (!t) return null;
  for (const r of RECIPES) {
    if (r.items) { if (matchShapeless(r, grid)) return r; }
    else if (matchShaped(r, t, false) || matchShaped(r, t, true)) return r;
  }
  return null;
}

/** Taille de grille minimale requise par une recette. */
export const recipeSize = (r) => (r.items ? (r.items.length > 4 ? 3 : 2) : Math.max(r.shape.length, ...r.shape.map((s) => s.length)));

/** Ingrédients résumés (pour le livre de recettes). */
export function recipeIngredients(r) {
  const counts = new Map();
  const add = (k) => counts.set(k, (counts.get(k) || 0) + 1);
  if (r.items) r.items.forEach(add);
  else for (const row of r.shape) for (const ch of row) if (ch !== ' ') add(r.keys[ch]);
  return [...counts.entries()].map(([k, n]) => ({ key: k, n, label: typeof k === 'string' ? (k === 'planks' ? 'Planches' : 'Bûches') : itemLabel(k) }));
}

export const tagMatches = matches;
