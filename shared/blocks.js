// =============================================================================
//  Registre des blocs — partagé par le client, les Web Workers et le serveur.
//  Chaque bloc décrit : ses textures (couches du Texture Array), son type de
//  rendu (opaque / cutout / eau / forme spéciale), sa lumière émise, sa dureté,
//  l'outil préféré, ses drops et sa famille sonore.
// =============================================================================

export const CHUNK_SIZE = 16;
export const CHUNK_HEIGHT = 128;
export const SEA_LEVEL = 52;

// --- Couches du Texture Array (une tuile 16x16 par couche) -------------------
export const TILE_NAMES = [
  'grass_top', 'grass_side', 'dirt', 'stone', 'cobblestone', 'sand', 'gravel', 'bedrock',
  'water', 'oak_log', 'oak_log_top', 'oak_leaves', 'oak_planks',
  'birch_log', 'birch_log_top', 'birch_leaves', 'birch_planks',
  'spruce_log', 'spruce_log_top', 'spruce_leaves', 'spruce_planks',
  'snow', 'snow_grass_side', 'ice',
  'coal_ore', 'iron_ore', 'gold_ore', 'diamond_ore', 'redstone_ore', 'amethyst',
  'glass', 'torch', 'glowstone',
  'crafting_table_top', 'crafting_table_side', 'crafting_table_front',
  'tall_grass', 'flower_red', 'flower_yellow', 'cactus_side', 'cactus_top', 'dead_bush',
  'sandstone_side', 'sandstone_top', 'stone_bricks', 'clay',
  'iron_block', 'gold_block', 'diamond_block', 'bricks', 'obsidian', 'lantern'
];
export const TILE = Object.fromEntries(TILE_NAMES.map((n, i) => [n, i]));

// --- Identifiants de blocs ----------------------------------------------------
export const B = {
  AIR: 0, GRASS: 1, DIRT: 2, STONE: 3, COBBLESTONE: 4, SAND: 5, GRAVEL: 6, BEDROCK: 7,
  WATER: 8, OAK_LOG: 9, OAK_LEAVES: 10, OAK_PLANKS: 11,
  BIRCH_LOG: 12, BIRCH_LEAVES: 13, BIRCH_PLANKS: 14,
  SPRUCE_LOG: 15, SPRUCE_LEAVES: 16, SPRUCE_PLANKS: 17,
  SNOW: 18, SNOW_GRASS: 19, ICE: 20,
  COAL_ORE: 21, IRON_ORE: 22, GOLD_ORE: 23, DIAMOND_ORE: 24, REDSTONE_ORE: 25, AMETHYST: 26,
  GLASS: 27, TORCH: 28, GLOWSTONE: 29, CRAFTING_TABLE: 30,
  TALL_GRASS: 31, FLOWER_RED: 32, FLOWER_YELLOW: 33, CACTUS: 34, DEAD_BUSH: 35,
  SANDSTONE: 36, STONE_BRICKS: 37, CLAY: 38,
  IRON_BLOCK: 39, GOLD_BLOCK: 40, DIAMOND_BLOCK: 41, BRICKS: 42, OBSIDIAN: 43, LANTERN: 44,
  // Torches murales : même item "torche", orientation encodée dans l'ID.
  TORCH_WALL_N: 45, TORCH_WALL_S: 46, TORCH_WALL_E: 47, TORCH_WALL_W: 48
};

// Types de rendu
export const RENDER = { NONE: 0, OPAQUE: 1, CUTOUT: 2, WATER: 3, CROSS: 4, TORCH: 5 };

const t3 = (top, side, bottom = top) => ({ top: TILE[top], side: TILE[side], bottom: TILE[bottom] });
const t1 = (all) => t3(all, all, all);

// Valeurs par défaut d'un bloc
const DEF = {
  render: RENDER.OPAQUE, solid: true, opaque: true, light: 0, lightAtten: 0, ao: true,
  hardness: 1, tool: null, tier: 0, sound: 'stone', drop: undefined, replaceable: false,
  needsSupport: false, label: '?'
};

export const BLOCKS = [];
function def(id, props) { BLOCKS[id] = { ...DEF, id, ...props, drop: props.drop === undefined ? id : props.drop }; }

def(B.AIR, { label: 'Air', render: RENDER.NONE, solid: false, opaque: false, ao: false, replaceable: true, drop: null, hardness: 0 });
def(B.GRASS, { label: 'Herbe', tex: t3('grass_top', 'grass_side', 'dirt'), hardness: 0.6, tool: 'shovel', sound: 'grass', drop: B.DIRT });
def(B.DIRT, { label: 'Terre', tex: t1('dirt'), hardness: 0.5, tool: 'shovel', sound: 'gravel' });
def(B.STONE, { label: 'Pierre', tex: t1('stone'), hardness: 1.5, tool: 'pickaxe', tier: 1, drop: B.COBBLESTONE });
def(B.COBBLESTONE, { label: 'Pierre taillée', tex: t1('cobblestone'), hardness: 2, tool: 'pickaxe', tier: 1 });
def(B.SAND, { label: 'Sable', tex: t1('sand'), hardness: 0.5, tool: 'shovel', sound: 'sand' });
def(B.GRAVEL, { label: 'Gravier', tex: t1('gravel'), hardness: 0.6, tool: 'shovel', sound: 'gravel' });
def(B.BEDROCK, { label: 'Bedrock', tex: t1('bedrock'), hardness: -1, drop: null });
def(B.WATER, { label: 'Eau', tex: t1('water'), render: RENDER.WATER, solid: false, opaque: false, ao: false, lightAtten: 2, replaceable: true, hardness: -1, drop: null, sound: 'water' });
def(B.OAK_LOG, { label: 'Bûche de chêne', tex: t3('oak_log_top', 'oak_log'), hardness: 2, tool: 'axe', sound: 'wood' });
def(B.OAK_LEAVES, { label: 'Feuilles de chêne', tex: t1('oak_leaves'), render: RENDER.CUTOUT, opaque: false, lightAtten: 1, hardness: 0.2, tool: 'hoe', sound: 'grass', drop: null, sway: true });
def(B.OAK_PLANKS, { label: 'Planches de chêne', tex: t1('oak_planks'), hardness: 2, tool: 'axe', sound: 'wood' });
def(B.BIRCH_LOG, { label: 'Bûche de bouleau', tex: t3('birch_log_top', 'birch_log'), hardness: 2, tool: 'axe', sound: 'wood' });
def(B.BIRCH_LEAVES, { label: 'Feuilles de bouleau', tex: t1('birch_leaves'), render: RENDER.CUTOUT, opaque: false, lightAtten: 1, hardness: 0.2, tool: 'hoe', sound: 'grass', drop: null, sway: true });
def(B.BIRCH_PLANKS, { label: 'Planches de bouleau', tex: t1('birch_planks'), hardness: 2, tool: 'axe', sound: 'wood' });
def(B.SPRUCE_LOG, { label: 'Bûche de sapin', tex: t3('spruce_log_top', 'spruce_log'), hardness: 2, tool: 'axe', sound: 'wood' });
def(B.SPRUCE_LEAVES, { label: 'Aiguilles de sapin', tex: t1('spruce_leaves'), render: RENDER.CUTOUT, opaque: false, lightAtten: 1, hardness: 0.2, tool: 'hoe', sound: 'grass', drop: null, sway: true });
def(B.SPRUCE_PLANKS, { label: 'Planches de sapin', tex: t1('spruce_planks'), hardness: 2, tool: 'axe', sound: 'wood' });
def(B.SNOW, { label: 'Neige', tex: t1('snow'), hardness: 0.3, tool: 'shovel', sound: 'snow' });
def(B.SNOW_GRASS, { label: 'Herbe enneigée', tex: t3('snow', 'snow_grass_side', 'dirt'), hardness: 0.6, tool: 'shovel', sound: 'snow', drop: B.DIRT });
def(B.ICE, { label: 'Glace', tex: t1('ice'), hardness: 0.5, tool: 'pickaxe', sound: 'glass' });
def(B.COAL_ORE, { label: 'Minerai de charbon', tex: t1('coal_ore'), hardness: 3, tool: 'pickaxe', tier: 1, drop: 'coal' });
def(B.IRON_ORE, { label: 'Minerai de fer', tex: t1('iron_ore'), hardness: 3, tool: 'pickaxe', tier: 2 });
def(B.GOLD_ORE, { label: "Minerai d'or", tex: t1('gold_ore'), hardness: 3, tool: 'pickaxe', tier: 3 });
def(B.DIAMOND_ORE, { label: 'Minerai de diamant', tex: t1('diamond_ore'), hardness: 3, tool: 'pickaxe', tier: 3, drop: 'diamond' });
def(B.REDSTONE_ORE, { label: 'Minerai de redstone', tex: t1('redstone_ore'), hardness: 3, tool: 'pickaxe', tier: 3, light: 7 });
def(B.AMETHYST, { label: 'Améthyste', tex: t1('amethyst'), hardness: 1.5, tool: 'pickaxe', tier: 1, light: 9, sound: 'glass' });
def(B.GLASS, { label: 'Verre', tex: t1('glass'), render: RENDER.CUTOUT, opaque: false, ao: false, hardness: 0.3, sound: 'glass', drop: null, connected: true });
def(B.TORCH, { label: 'Torche', tex: t1('torch'), render: RENDER.TORCH, solid: false, opaque: false, ao: false, light: 14, hardness: 0, sound: 'wood', needsSupport: true });
def(B.GLOWSTONE, { label: 'Pierre lumineuse', tex: t1('glowstone'), light: 15, hardness: 0.3, sound: 'glass' });
def(B.CRAFTING_TABLE, { label: 'Établi', tex: { top: TILE.crafting_table_top, side: TILE.crafting_table_side, bottom: TILE.oak_planks, front: TILE.crafting_table_front }, hardness: 2.5, tool: 'axe', sound: 'wood' });
def(B.TALL_GRASS, { label: 'Hautes herbes', tex: t1('tall_grass'), render: RENDER.CROSS, solid: false, opaque: false, ao: false, hardness: 0, sound: 'grass', drop: null, replaceable: true, needsSupport: true, sway: true });
def(B.FLOWER_RED, { label: 'Coquelicot', tex: t1('flower_red'), render: RENDER.CROSS, solid: false, opaque: false, ao: false, hardness: 0, sound: 'grass', needsSupport: true, sway: true });
def(B.FLOWER_YELLOW, { label: 'Pissenlit', tex: t1('flower_yellow'), render: RENDER.CROSS, solid: false, opaque: false, ao: false, hardness: 0, sound: 'grass', needsSupport: true, sway: true });
def(B.CACTUS, { label: 'Cactus', tex: t3('cactus_top', 'cactus_side'), hardness: 0.4, sound: 'wool' });
def(B.DEAD_BUSH, { label: 'Buisson mort', tex: t1('dead_bush'), render: RENDER.CROSS, solid: false, opaque: false, ao: false, hardness: 0, sound: 'grass', drop: 'stick', replaceable: true, needsSupport: true });
def(B.SANDSTONE, { label: 'Grès', tex: t3('sandstone_top', 'sandstone_side'), hardness: 0.8, tool: 'pickaxe', tier: 1 });
def(B.STONE_BRICKS, { label: 'Briques de pierre', tex: t1('stone_bricks'), hardness: 1.5, tool: 'pickaxe', tier: 1 });
def(B.CLAY, { label: 'Argile', tex: t1('clay'), hardness: 0.6, tool: 'shovel', sound: 'gravel' });
def(B.IRON_BLOCK, { label: 'Bloc de fer', tex: t1('iron_block'), hardness: 5, tool: 'pickaxe', tier: 2, sound: 'metal' });
def(B.GOLD_BLOCK, { label: "Bloc d'or", tex: t1('gold_block'), hardness: 3, tool: 'pickaxe', tier: 3, sound: 'metal' });
def(B.DIAMOND_BLOCK, { label: 'Bloc de diamant', tex: t1('diamond_block'), hardness: 5, tool: 'pickaxe', tier: 3, sound: 'metal' });
def(B.BRICKS, { label: 'Briques', tex: t1('bricks'), hardness: 2, tool: 'pickaxe', tier: 1 });
def(B.OBSIDIAN, { label: 'Obsidienne', tex: t1('obsidian'), hardness: 25, tool: 'pickaxe', tier: 4 });
def(B.LANTERN, { label: 'Lanterne de verre', tex: t1('lantern'), light: 15, hardness: 0.5, sound: 'glass' });
for (const [id, dir] of [[B.TORCH_WALL_N, 'n'], [B.TORCH_WALL_S, 's'], [B.TORCH_WALL_E, 'e'], [B.TORCH_WALL_W, 'w']]) {
  def(id, { ...BLOCKS[B.TORCH], id, wall: dir, drop: B.TORCH, hidden: true });
}

export const BLOCK_COUNT = BLOCKS.length;

// --- Tables de recherche rapides (utilisées dans les boucles chaudes) --------
export const IS_OPAQUE = new Uint8Array(256);
export const IS_SOLID = new Uint8Array(256);
export const RENDER_TYPE = new Uint8Array(256);
export const LIGHT_EMIT = new Uint8Array(256);
export const LIGHT_ATTEN = new Uint8Array(256);
export const AO_OCCLUDER = new Uint8Array(256);
export const SWAYS = new Uint8Array(256);
export const TEX_TOP = new Uint8Array(256);
export const TEX_SIDE = new Uint8Array(256);
export const TEX_BOTTOM = new Uint8Array(256);
export const TEX_FRONT = new Uint8Array(256);
for (const b of BLOCKS) {
  if (!b) continue;
  IS_OPAQUE[b.id] = b.opaque ? 1 : 0;
  IS_SOLID[b.id] = b.solid ? 1 : 0;
  RENDER_TYPE[b.id] = b.render;
  LIGHT_EMIT[b.id] = b.light;
  LIGHT_ATTEN[b.id] = b.lightAtten;
  AO_OCCLUDER[b.id] = (b.opaque && b.render === RENDER.OPAQUE) || b.render === RENDER.CUTOUT && b.sway ? 1 : 0;
  SWAYS[b.id] = b.sway ? 1 : 0;
  if (b.tex) {
    TEX_TOP[b.id] = b.tex.top; TEX_SIDE[b.id] = b.tex.side; TEX_BOTTOM[b.id] = b.tex.bottom;
    TEX_FRONT[b.id] = b.tex.front ?? b.tex.side;
  }
}

export const isTorch = (id) => RENDER_TYPE[id] === RENDER.TORCH;
export const isReplaceable = (id) => !!BLOCKS[id]?.replaceable;
export const isValidBlockId = (id) => Number.isInteger(id) && id >= 0 && id < BLOCK_COUNT && !!BLOCKS[id];

// Index linéaire dans un chunk : x le plus rapide, puis z, puis y.
export const idx = (x, y, z) => x + (z << 4) + (y << 8);
