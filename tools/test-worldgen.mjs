// Tests du générateur de monde et du mailleur (Node, sans navigateur).
import { createGenerator, BIOME_NAMES } from '../shared/worldgen.js';
import { B, BLOCKS, CHUNK_SIZE as CS, CHUNK_HEIGHT as CH, idx, RENDER } from '../shared/blocks.js';
import { meshChunk } from '../client/src/world/mesher.js';
import { RECIPES, findRecipe, ITEM } from '../client/src/core/items.js';
import { generateRoomCode, isValidRoomCode, normalizeRoomCode } from '../shared/protocol.js';

let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? '  ✔' : '  ✘'} ${msg}`); if (!cond) failures++; };

console.log('Génération');
const g1 = createGenerator(12345), g2 = createGenerator(12345), g3 = createGenerator(999);
const a = g1.generateChunk(3, -2), b = g2.generateChunk(3, -2), c = g3.generateChunk(3, -2);
ok(a.blocks.length === CS * CS * CH, `chunk ${CS}×${CH}×${CS} stocké en Uint8Array`);
ok(Buffer.compare(Buffer.from(a.blocks), Buffer.from(b.blocks)) === 0, 'déterministe (même graine → même monde)');
ok(Buffer.compare(Buffer.from(a.blocks), Buffer.from(c.blocks)) !== 0, 'graines différentes → mondes différents');

let bedrockOk = true;
for (let z = 0; z < CS; z++) for (let x = 0; x < CS; x++) if (a.blocks[idx(x, 0, z)] !== B.BEDROCK) bedrockOk = false;
ok(bedrockOk, 'couche de bedrock en y = 0');

// Statistiques sur une zone de 8×8 chunks
const counts = new Map(), biomes = new Map();
const t0 = performance.now();
const N = 8;
for (let cz = -N / 2; cz < N / 2; cz++) for (let cx = -N / 2; cx < N / 2; cx++) {
  const ch = g1.generateChunk(cx * 6, cz * 6);
  for (const id of ch.blocks) counts.set(id, (counts.get(id) || 0) + 1);
  for (const bi of ch.biomes) biomes.set(bi, (biomes.get(bi) || 0) + 1);
}
const ms = (performance.now() - t0) / (N * N);
ok(ms < 40, `génération rapide : ${ms.toFixed(1)} ms / chunk`);
for (const [name, id] of [['minerai de charbon', B.COAL_ORE], ['minerai de fer', B.IRON_ORE], ['eau', B.WATER], ['bûches', B.OAK_LOG], ['herbe', B.GRASS], ['sable', B.SAND]]) {
  ok((counts.get(id) || 0) > 0, `contient : ${name} (${counts.get(id) || 0})`);
}
console.log('    biomes :', [...biomes.entries()].sort((x, y) => y[1] - x[1]).map(([k, v]) => `${BIOME_NAMES[k]} ${v}`).join(', '));
ok(biomes.size >= 4, `au moins 4 biomes (${biomes.size})`);

// Grottes : de l'air sous la surface
let caveAir = 0;
for (let cz = 0; cz < 4; cz++) for (let cx = 0; cx < 4; cx++) {
  const ch = g1.generateChunk(cx, cz);
  for (let z = 0; z < CS; z++) for (let x = 0; x < CS; x++) {
    const h = ch.heights[x + z * CS];
    for (let y = 5; y < h - 6; y++) if (ch.blocks[idx(x, y, z)] === B.AIR) caveAir++;
  }
}
ok(caveAir > 0, `grottes 3D présentes (${caveAir} blocs d'air souterrains)`);

const sp = g1.findSpawn();
ok(sp.y > 52, `point d'apparition au-dessus de la mer (${sp.x}, ${sp.y}, ${sp.z})`);

console.log('Maillage');
function neighbourhood(gen, cx, cz) {
  const arr = [];
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) arr.push(gen.generateChunk(cx + dx, cz + dz).blocks);
  return arr;
}
// cherche un chunk boisé pour tester les feuilles (cutout) et les plantes
let found = null;
for (let i = 0; i < 40 && !found; i++) {
  const cx = (i % 8) - 4, cz = Math.floor(i / 8) - 2;
  const ch = g1.generateChunk(cx, cz);
  if (ch.blocks.includes(B.OAK_LEAVES) || ch.blocks.includes(B.SPRUCE_LEAVES) || ch.blocks.includes(B.BIRCH_LEAVES)) found = [cx, cz, ch];
}
ok(!!found, 'chunk avec arbres trouvé');
const [fx, fz, fch] = found;
const t1 = performance.now();
const mesh = meshChunk(neighbourhood(g1, fx, fz), fch.tints);
const mms = performance.now() - t1;
const verts = (m) => (m ? m.pos.length / 3 : 0);
ok(verts(mesh.opaque) > 0, `géométrie opaque : ${verts(mesh.opaque)} sommets`);
ok(verts(mesh.cutout) > 0, `géométrie découpée (feuilles/plantes) : ${verts(mesh.cutout)} sommets`);
ok(mms < 200, `maillage : ${mms.toFixed(1)} ms`);
ok(mesh.opaque.idx.length % 6 === 0, 'indices en quads complets');

// Greedy meshing : un chunk plein de pierre ne doit produire que très peu de faces
const solid = new Uint8Array(CS * CS * CH).fill(B.STONE);
const flat = meshChunk(new Array(9).fill(solid), new Uint8Array(CS * CS * 3).fill(128));
ok(verts(flat.opaque) <= 4 * 8, `greedy meshing : bloc plein → ${verts(flat.opaque) / 4} quads`);

console.log('Artisanat & codes');
const L = B.OAK_LOG, P = B.OAK_PLANKS, S = ITEM.STICK;
ok(findRecipe([L, 0, 0, 0], 2)?.out === B.OAK_PLANKS, 'bûche → planches (2×2)');
ok(findRecipe([0, P, 0, P], 2)?.out === ITEM.STICK, 'planches → bâtons');
ok(findRecipe([P, P, P, 0, S, 0, 0, S, 0], 3)?.out === ITEM.WOOD_PICKAXE, 'pioche en bois (3×3)');
ok(findRecipe([B.BIRCH_PLANKS, P, 0, P, S, 0, 0, S, 0], 3)?.out === ITEM.WOOD_AXE, 'hache (planches mélangées, tag)');
ok(findRecipe([0, P, P, 0, S, P, 0, S, 0], 3)?.out === ITEM.WOOD_AXE, 'recette miroir acceptée');
ok(RECIPES.length > 25, `${RECIPES.length} recettes`);
const codes = new Set();
for (let i = 0; i < 2000; i++) codes.add(generateRoomCode());
ok([...codes].every(isValidRoomCode) && codes.size > 1990, 'codes de salle valides et uniques');
ok(normalizeRoomCode(' a7k 9m2 ') === 'A7K-9M2', 'normalisation de la saisie');
ok(BLOCKS.every((bl) => !bl || bl.render === RENDER.NONE || bl.tex), 'chaque bloc visible a une texture');

console.log(failures ? `\n${failures} échec(s)` : '\nMonde : tous les tests passent ✔');
process.exit(failures ? 1 : 0);
