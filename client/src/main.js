// =============================================================================
//  VoxelCraft Ultra — point d'entrée client.
//  Assemble : rendu (pipeline HDR, environnement, particules), monde (chunks
//  en workers), joueur (physique, interactions), UI (menu, HUD, inventaire,
//  chat), audio procédural et réseau (salles par code).
// =============================================================================
import * as THREE from 'three';
import { B, BLOCKS, IS_SOLID, IS_OPAQUE, RENDER, LIGHT_EMIT, CHUNK_SIZE as CS, CHUNK_HEIGHT as CH, isReplaceable } from '../../shared/blocks.js';
import { createGenerator, BIOME_NAMES } from '../../shared/worldgen.js';
import { FLAG, STATE_HZ, DAY_LENGTH_SEC } from '../../shared/protocol.js';

import { createTextures } from './render/textures.js';
import { U, createTerrainMaterial, createCutoutDepthMaterial, createWaterMaterial } from './render/materials.js';
import { Pipeline } from './render/pipeline.js';
import { Environment } from './render/environment.js';
import { Particles } from './render/particles.js';
import { Selection } from './render/selection.js';
import { World } from './world/world.js';
import { Player, blockSound } from './player/player.js';
import { ViewModel } from './player/viewmodel.js';
import { AudioEngine } from './audio/audio.js';
import { NetClient } from './net/client.js';
import { AvatarManager } from './net/avatars.js';
import { Inventory } from './core/inventory.js';
import { ITEMS, breakTime, dropFor, itemLabel, maxStack } from './core/items.js';
import { settings, loadSettings, saveSettings } from './core/settings.js';
import { raycast } from './core/raycast.js';
import { createIconFactory } from './ui/icons.js';
import { Hud } from './ui/hud.js';
import { Chat } from './ui/chat.js';
import { InventoryUI } from './ui/inventoryUI.js';
import { Menu, bindSettings, copyText, inviteLink } from './ui/menu.js';

const $ = (id) => document.getElementById(id);
const SAVE_KEY = 'voxelcraft.save.v1';
const BACKDROP_SEED = 20261205;
const REACH = 5;

loadSettings();

// ----------------------------------------------------------------------------- rendu
const canvas = $('game');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, stencil: false, powerPreference: 'high-performance' });
} catch (e) {
  $('menu').classList.add('hidden');
  $('webgl-error').classList.remove('hidden');
  throw e;
}
renderer.toneMapping = THREE.NoToneMapping;          // ACES appliqué dans le composite HDR
renderer.shadowMap.enabled = settings.shadows > 0;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.info.autoReset = false;

const scene = new THREE.Scene();       // opaque : terrain, ciel, avatars
const transScene = new THREE.Scene();  // transparents : eau, nuages, contours, particules
const fog = new THREE.Fog(0x8fb3ff, 60, 120);
scene.fog = fog; transScene.fog = fog;
const camera = new THREE.PerspectiveCamera(settings.fov, innerWidth / innerHeight, 0.05, 1500);
camera.rotation.order = 'YXZ';

const textures = createTextures();
U.uAlbedo.value = textures.albedo;
U.uMaterial.value = textures.material;
const materials = {
  opaque: createTerrainMaterial(),
  cutout: createTerrainMaterial({ cutout: true }),
  water: createWaterMaterial(),
  cutoutDepth: createCutoutDepthMaterial()
};

const pipeline = new Pipeline(renderer, { fxaa: settings.fxaa, bloom: settings.bloom });
const env = new Environment(scene, transScene);
env.dayLength = DAY_LENGTH_SEC;
env.setShadowSize(settings.shadows);

const world = new World({ scene, transScene, materials });
const player = new Player(world);
const particles = new Particles(scene, transScene, world, textures.tiles, BLOCKS);
const selection = new Selection(transScene, textures.cracks);
const icons = createIconFactory(textures.tiles);
const assets = { tiles: textures.tiles, iconCanvas: icons.iconCanvas };
const vm = new ViewModel(env, assets);
const avatarGroup = new THREE.Group();
scene.add(avatarGroup);
const avatars = new AvatarManager(avatarGroup, assets);
const audio = new AudioEngine();
audio.setVolume(settings.volume);
const net = new NetClient();
const inventory = new Inventory();
const hud = new Hud(inventory, icons);

// ----------------------------------------------------------------------------- état du jeu
const G = {
  state: 'menu',          // menu | loading | playing
  session: null,          // { type:'solo'|'multi', seed, creative, code }
  locked: false,
  showHud: true,
  debug: false,
  time: 0,
  hit: null,
  mining: false, rightHeld: false,
  breakKey: '', breakProgress: 0, breakSoundT: 0, breakCooldown: 0, swingT: 0, swingNetT: 0, placeCooldown: 0,
  stateTimer: 0, lastStateSig: '', lastStateSent: 0,
  saveTimer: 0, loadStart: 0, savePos: false,
  backdrop: null,
  underwater: false,
  pendingCreate: null,
  toastTimes: new Map(),
  fps: 0, frames: 0, fpsT: 0, dbgT: 0
};

const isMulti = () => G.session?.type === 'multi';
const isCreative = () => !!G.session?.creative;
const tmpV = new THREE.Vector3(), tmpD = new THREE.Vector3();

/** Toast limité (évite le spam d'un même message). */
function toastOnce(msg, type = '', gap = 2500) {
  const now = performance.now();
  if (now - (G.toastTimes.get(msg) || 0) < gap) return;
  G.toastTimes.set(msg, now);
  hud.toast(msg, type);
}

// ----------------------------------------------------------------------------- UI
const invUI = new InventoryUI(inventory, icons, {
  onClick: () => audio.click(),
  onCraft: () => audio.craft(),
  onMissing: () => toastOnce('Ingrédients insuffisants pour cette recette', 'err')
});

const chat = new Chat({
  onSend: (text) => onChatSend(text),
  onOpenChange: (open) => { if (!open && G.state === 'playing') lockPointer(); }
});

const menu = new Menu({
  settings,
  hasSave: () => !!localStorage.getItem(SAVE_KEY),
  onNameChange: () => saveSettings(),
  onSolo: ({ seed, creative }) => { localStorage.removeItem(SAVE_KEY); startSolo({ seed, creative }); },
  onContinue: () => {
    try { const save = JSON.parse(localStorage.getItem(SAVE_KEY)); startSolo({ seed: save.seed, creative: save.creative }, save); }
    catch { hud.toast('Sauvegarde illisible', 'err'); localStorage.removeItem(SAVE_KEY); menu.refreshContinue(); }
  },
  onCreate: (o) => createRoom(o),
  onEnterCreated: () => { if (G.pendingCreate && net.connected) enterMulti(G.pendingCreate); },
  onJoin: (code) => joinRoom(code),
  onCopy: (msg, ok) => hud.toast(ok ? msg : 'Copie impossible — sélectionnez le code manuellement', ok ? 'ok' : 'err')
});

bindSettings(settings, (key) => { applySetting(key); saveSettings(); });

function applySetting(key) {
  switch (key) {
    case 'renderDistance': if (G.state !== 'menu') world.setRenderDistance(settings.renderDistance); break;
    case 'shadows': renderer.shadowMap.enabled = settings.shadows > 0; env.setShadowSize(settings.shadows); break;
    case 'fov': resize(); break;
    case 'volume': audio.setVolume(settings.volume); break;
    case 'renderScale': resize(); break;
    case 'bloom': pipeline.bloomEnabled = settings.bloom; break;
    case 'fxaa': pipeline.fxaa = settings.fxaa; break;
    case 'clouds': env.clouds.visible = settings.clouds; break;
    default: break;
  }
}
env.clouds.visible = settings.clouds;

// ----------------------------------------------------------------------------- redimensionnement
function resize() {
  const pr = Math.min(window.devicePixelRatio || 1, 1.5) * settings.renderScale;
  const w = innerWidth, h = innerHeight;
  renderer.setPixelRatio(pr);
  renderer.setSize(w, h, false);
  pipeline.setSize(w * pr, h * pr);
  camera.aspect = w / h;
  camera.fov = settings.fov;
  camera.updateProjectionMatrix();
  particles.setViewportScale(h * pr, settings.fov);
}
addEventListener('resize', resize);
resize();

// ----------------------------------------------------------------------------- pointeur
function lockPointer() {
  if (G.state !== 'playing' || invUI.isOpen || chat.isOpen) return;
  try {
    const p = canvas.requestPointerLock({ unadjustedMovement: true });
    if (p && p.catch) p.catch(() => {
      // unadjustedMovement non supporté (Linux/Firefox) ou délai après Échap
      const q = canvas.requestPointerLock();
      if (q && q.catch) q.catch(() => updateOverlays());
    });
  } catch { updateOverlays(); }
}

document.addEventListener('pointerlockchange', () => {
  G.locked = document.pointerLockElement === canvas;
  if (G.locked) {
    $('pause').classList.add('hidden');
    audio.unlock();
  } else {
    player.clearKeys();
    G.mining = false; G.rightHeld = false;
    if (G.state === 'playing' && !invUI.isOpen && !chat.isOpen) openPause();
  }
  updateOverlays();
});

function updateOverlays() {
  const playing = G.state === 'playing';
  const pauseOpen = !$('pause').classList.contains('hidden');
  $('click-to-play').classList.toggle('hidden', !playing || G.locked || pauseOpen || invUI.isOpen || chat.isOpen);
  $('hud').classList.toggle('hidden', G.state === 'menu' || !G.showHud);
  $('crosshair').classList.toggle('hidden', !G.locked);
}

function openPause() {
  $('pause').classList.remove('hidden');
  $('pause-room').classList.toggle('hidden', !isMulti());
  if (isMulti()) $('pause-code').textContent = net.code || G.session.code;
  hud.setPlayers(isMulti() ? roster() : null);
  updateOverlays();
}

function resume() {
  $('pause').classList.add('hidden');
  $('tab-settings').appendChild($('settings-panel'));
  hud.setPlayers(null);
  lockPointer();
  updateOverlays();
}

$('btn-resume').addEventListener('click', resume);
$('btn-pause-settings').addEventListener('click', () => {
  const slot = $('pause-settings-slot'), panel = $('settings-panel');
  if (panel.parentElement === slot) $('tab-settings').appendChild(panel); else slot.appendChild(panel);
});
$('btn-quit').addEventListener('click', () => quitToMenu());
const copyCode = async () => hud.toast((await copyText(net.code || G.session?.code || '')) ? 'Code copié !' : 'Copie impossible', 'ok');
const copyLink = async () => hud.toast((await copyText(inviteLink(net.code || G.session?.code || ''))) ? "Lien d'invitation copié !" : 'Copie impossible', 'ok');
$('btn-copy-code').addEventListener('click', (e) => { e.stopPropagation(); copyCode(); });
$('btn-copy-link').addEventListener('click', (e) => { e.stopPropagation(); copyLink(); });
$('room-badge').addEventListener('click', copyCode);
$('pause-copy-code').addEventListener('click', copyCode);
$('pause-copy-link').addEventListener('click', copyLink);

// ----------------------------------------------------------------------------- inventaire
function openInventory(gridSize) {
  invUI.open(gridSize, isCreative());
  document.exitPointerLock?.();
  updateOverlays();
}
function closeInventory() {
  invUI.close();
  lockPointer();
  updateOverlays();
}
function openChat(prefix) {
  chat.open(prefix);
  document.exitPointerLock?.();
  updateOverlays();
}

// ----------------------------------------------------------------------------- entrées
const PREVENT = new Set(['Space', 'Tab', 'F1', 'F3', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Slash']);

addEventListener('keydown', (e) => {
  if (G.state !== 'playing' || chat.isOpen) return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  const code = e.code;
  if (PREVENT.has(code)) e.preventDefault();
  if (invUI.isOpen) {
    if (code === 'KeyE' || code === 'Escape') { e.preventDefault(); closeInventory(); }
    return;
  }
  if (!G.locked) {
    if (code === 'Escape' && !$('pause').classList.contains('hidden')) resume();
    return;
  }
  if (e.key === '/') { e.preventDefault(); openChat('/'); return; }
  switch (code) {
    case 'KeyE': openInventory(2); return;
    case 'KeyT': case 'Enter': case 'NumpadEnter': e.preventDefault(); openChat(''); return;
    case 'F3': G.debug = !G.debug; hud.showDebug(G.debug); return;
    case 'F1': G.showHud = !G.showHud; updateOverlays(); return;
    case 'KeyG': toggleMode(); return;
    case 'Tab': if (isMulti()) hud.setPlayers(roster()); return;
    default: break;
  }
  if (/^Digit[1-9]$/.test(code)) { inventory.selected = Number(code.slice(5)) - 1; inventory.changed(); return; }
  player.keyDown(code);
});

addEventListener('keyup', (e) => {
  player.keyUp(e.code);
  if (e.code === 'Tab' && G.state === 'playing' && $('pause').classList.contains('hidden')) hud.setPlayers(null);
});

canvas.addEventListener('mousedown', (e) => {
  audio.unlock();
  if (G.state !== 'playing') return;
  if (!G.locked) { lockPointer(); return; }
  if (e.button === 0) { G.mining = true; G.breakCooldown = 0; swing(); }
  else if (e.button === 2) { G.rightHeld = true; useOrPlace(false); G.placeCooldown = 0.28; }
  else if (e.button === 1) { e.preventDefault(); pickBlock(); }
});
addEventListener('mouseup', (e) => {
  if (e.button === 0) { G.mining = false; G.breakProgress = 0; G.breakKey = ''; }
  if (e.button === 2) G.rightHeld = false;
});
addEventListener('mousemove', (e) => {
  if (!G.locked) return;
  // certains navigateurs envoient un saut énorme lors du verrouillage
  const dx = Math.max(-300, Math.min(300, e.movementX)), dy = Math.max(-300, Math.min(300, e.movementY));
  player.look(dx, dy, settings.sensitivity);
});
addEventListener('wheel', (e) => {
  if (!G.locked) return;
  inventory.selected = (inventory.selected + (e.deltaY > 0 ? 1 : -1) + 9) % 9;
  inventory.changed();
}, { passive: true });
addEventListener('contextmenu', (e) => { if (G.state === 'playing') e.preventDefault(); });
addEventListener('pointerdown', () => audio.unlock());

// ----------------------------------------------------------------------------- audio du joueur
player.events.onStep = (id) => audio.step(blockSound(id));
player.events.onLand = (force, id) => audio.land(force, blockSound(id));
player.events.onJump = () => audio.jump();
player.events.onSplash = (vy) => {
  audio.splash(Math.min(1, -vy / 14));
  particles.spawnDebris(player.pos.x, player.pos.y + 0.3, player.pos.z, B.WATER, 18);
};
player.events.onFlyToggle = (on) => toastOnce(on ? 'Vol activé (Espace/Maj pour monter/descendre)' : 'Vol désactivé', '', 800);

// ----------------------------------------------------------------------------- interactions avec les blocs
function swing() {
  vm.triggerSwing();
  if (isMulti() && G.swingNetT <= 0) { net.send({ t: 'action', a: 'swing' }); G.swingNetT = 0.2; }
}

function canEdit() {
  if (isMulti() && !net.connected) { toastOnce('Connexion perdue — les modifications sont désactivées', 'err'); return false; }
  return true;
}

/** Modification locale + envoi au serveur (prédiction côté client). */
function applyLocalEdit(x, y, z, id, prev, meta = {}) {
  world.setBlock(x, y, z, id, 'local');
  if (isMulti()) net.sendBlock(x, y, z, id, prev, meta);
}

/** Cellule d'appui d'une torche murale (n = mur au nord, etc.). */
const WALL_SUPPORT = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] };

function breakBlock(x, y, z, id) {
  if (id === B.BEDROCK || !canEdit()) return;
  const held = inventory.heldId;
  const drop = isCreative() ? null : dropFor(id, held);
  applyLocalEdit(x, y, z, B.AIR, id, { drop });
  particles.spawnDebris(x + 0.5, y + 0.5, z + 0.5, id, 26);
  audio.breakBlock(blockSound(id));
  if (!isCreative()) {
    if (drop) { if (inventory.add(drop, 1) > 0) toastOnce('Inventaire plein', 'err'); else audio.pop(); }
    const tool = ITEMS[held];
    if (tool?.durability && BLOCKS[id].hardness > 0 && inventory.damageHeld(1)) {
      audio.toolBreak();
      hud.toast(`${itemLabel(held)} s'est cassé(e) !`, 'err');
    }
  }
  breakUnsupported(x, y, z);
}

/** Casse les blocs qui dépendaient du bloc retiré (plantes, torches). */
function breakUnsupported(x, y, z) {
  const remove = (bx, by, bz, bid) => {
    const drop = isCreative() ? null : dropFor(bid, 0);
    applyLocalEdit(bx, by, bz, B.AIR, bid, { drop });
    particles.spawnDebris(bx + 0.5, by + 0.3, bz + 0.5, bid, 8);
    if (drop) inventory.add(drop, 1);
  };
  const above = world.getBlock(x, y + 1, z);
  if (above > 0 && BLOCKS[above].needsSupport && !BLOCKS[above].wall) remove(x, y + 1, z, above);
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const id = world.getBlock(x + dx, y, z + dz);
    const w = id > 0 && BLOCKS[id].wall;
    if (w && WALL_SUPPORT[w][0] === -dx && WALL_SUPPORT[w][1] === -dz) remove(x + dx, y, z + dz, id);
  }
}

function useOrPlace(isRepeat) {
  const hit = G.hit;
  if (!hit) return;
  if (!isRepeat && hit.id === B.CRAFTING_TABLE && !player.sneaking) { openInventory(3); return; }
  const held = inventory.held;
  if (!held || held.id >= 256) return;
  let id = held.id;
  // Remplacer directement les blocs "remplaçables" (hautes herbes) sinon poser contre la face
  const onReplaceable = isReplaceable(hit.id);
  const n = onReplaceable ? { nx: 0, ny: 1, nz: 0 } : hit;
  const tx = onReplaceable ? hit.x : hit.x + hit.nx;
  const ty = onReplaceable ? hit.y : hit.y + hit.ny;
  const tz = onReplaceable ? hit.z : hit.z + hit.nz;
  if (ty < 1 || ty >= CH) return;
  const cur = world.getBlock(tx, ty, tz);
  if (cur < 0 || !isReplaceable(cur)) return;
  const def = BLOCKS[id];
  const solidOpaque = (bid) => bid > 0 && IS_SOLID[bid] && IS_OPAQUE[bid];

  if (def.render === RENDER.TORCH) {
    if (n.ny === 1) { id = B.TORCH; if (!solidOpaque(world.getBlock(tx, ty - 1, tz))) return; }
    else if (n.ny === -1) return;
    else {
      id = n.nz === 1 ? B.TORCH_WALL_N : n.nz === -1 ? B.TORCH_WALL_S : n.nx === 1 ? B.TORCH_WALL_W : B.TORCH_WALL_E;
      if (!solidOpaque(world.getBlock(tx - n.nx, ty, tz - n.nz))) return;
    }
  } else if (def.needsSupport) {
    const below = world.getBlock(tx, ty - 1, tz);
    if (!(below > 0 && IS_SOLID[below])) return;
  }
  if (def.solid && (player.intersectsBlock(tx, ty, tz) || avatars.intersectsBlock(tx, ty, tz))) return;
  if (!canEdit()) return;
  applyLocalEdit(tx, ty, tz, id, cur, { placed: held.id });
  audio.place(blockSound(id));
  swing();
  if (!isCreative()) inventory.consumeHeld(1);
}

/** Clic molette : sélectionne (ou obtient en créatif) le bloc visé. */
function pickBlock() {
  const hit = G.hit;
  if (!hit) return;
  let id = BLOCKS[hit.id].wall ? B.TORCH : hit.id;
  if (id === B.GRASS && !isCreative()) id = B.DIRT;
  const slot = inventory.slots.findIndex((s, i) => i < 9 && s && s.id === id);
  if (slot >= 0) inventory.selected = slot;
  else if (isCreative()) {
    const empty = inventory.slots.findIndex((s, i) => i < 9 && !s);
    if (empty >= 0) inventory.selected = empty;
    inventory.slots[inventory.selected] = { id, count: maxStack(id), dmg: 0 };
  }
  inventory.changed();
}

function removeItem(id, n) {
  for (let i = 0; i < 36 && n > 0; i++) {
    const s = inventory.slots[i];
    if (s && s.id === id) { const k = Math.min(n, s.count); s.count -= k; n -= k; if (!s.count) inventory.slots[i] = null; }
  }
  inventory.changed();
}

function updateInteraction(dt) {
  G.breakCooldown -= dt; G.swingNetT -= dt; G.placeCooldown -= dt;
  const active = G.state === 'playing' && G.locked;
  const eye = player.eyePosition(tmpV), dir = player.lookDir(tmpD);
  const hit = active ? raycast(world, eye, dir, REACH, (id) => id !== B.WATER) : null;
  G.hit = hit;

  if (G.mining && hit) {
    const key = `${hit.x},${hit.y},${hit.z},${hit.id}`;
    if (key !== G.breakKey) { G.breakKey = key; G.breakProgress = 0; }
    G.swingT -= dt;
    if (G.swingT <= 0) { swing(); G.swingT = 0.25; }
    if (isCreative()) {
      if (G.breakCooldown <= 0) { breakBlock(hit.x, hit.y, hit.z, hit.id); G.breakCooldown = 0.2; G.breakKey = ''; }
    } else if (G.breakCooldown <= 0) {
      const t = breakTime(hit.id, inventory.heldId, false);
      if (Number.isFinite(t)) {
        G.breakProgress += dt / Math.max(t, 0.05);
        G.breakSoundT -= dt;
        if (G.breakSoundT <= 0) {
          audio.dig(blockSound(hit.id));
          particles.spawnHit(hit.px, hit.py, hit.pz, hit.nx, hit.ny, hit.nz, hit.id);
          G.breakSoundT = 0.2;
        }
        if (G.breakProgress >= 1) {
          breakBlock(hit.x, hit.y, hit.z, hit.id);
          G.breakProgress = 0; G.breakKey = ''; G.breakCooldown = 0.15;
        }
      }
    }
  } else { G.breakProgress = 0; G.breakKey = ''; }

  if (G.rightHeld && active && G.placeCooldown <= 0) { useOrPlace(true); G.placeCooldown = 0.22; }
  selection.update(hit, isCreative() ? 0 : G.breakProgress);
}

// ----------------------------------------------------------------------------- mode de jeu
function setCreative(on, silent) {
  if (!G.session) return;
  G.session.creative = on;
  player.creative = on;
  if (!on) player.flying = false;
  hud.setMode(on ? '✦ CRÉATIF' : null);
  if (!silent) hud.toast(on ? 'Mode créatif : blocs illimités, vol (Espace ×2)' : 'Mode survie', 'ok');
}

function toggleMode() {
  if (isMulti() && !net.isHost) { toastOnce("Seul l'hôte peut changer de mode (G)", 'err'); return; }
  setCreative(!isCreative());
}

function creativeKit() {
  inventory.clear();
  [B.GRASS, B.OAK_PLANKS, B.STONE_BRICKS, B.GLASS, B.TORCH, B.OAK_LOG, B.GLOWSTONE, B.SANDSTONE, B.LANTERN]
    .forEach((id, i) => { inventory.slots[i] = { id, count: 64, dmg: 0 }; });
  inventory.changed();
}

// ----------------------------------------------------------------------------- cycle de partie
function heightAt(x, z) {
  const fx = Math.floor(x), fz = Math.floor(z);
  const cx = Math.floor(fx / CS), cz = Math.floor(fz / CS);
  const c = world.getChunk(cx, cz);
  return c?.heights ? c.heights[(fx - cx * CS) + (fz - cz * CS) * CS] : 0;
}

/** Prépare le monde, le joueur et l'interface pour une nouvelle session. */
function enterWorld(session, save) {
  G.session = session;
  menu.hide();
  invUI.close();
  $('pause').classList.add('hidden');
  world.reset(session.seed);
  world.setRenderDistance(settings.renderDistance);
  if (save?.edits) world.importEdits(save.edits, 'load');

  player.creative = !!session.creative;
  player.flying = false;
  player.vel.set(0, 0, 0);
  if (save?.player) {
    player.pos.set(save.player.x, save.player.y, save.player.z);
    player.yaw = save.player.yaw || 0; player.pitch = save.player.pitch || 0;
    G.savePos = true;
  } else {
    const sp = createGenerator(session.seed).findSpawn();
    player.pos.set(sp.x, sp.y, sp.z);
    player.yaw = Math.PI * 0.75; player.pitch = -0.1;
    G.savePos = false;
  }
  player.frozen = true;

  if (save?.inv) { inventory.load(save.inv); inventory.selected = save.sel || 0; }
  else if (session.creative) creativeKit();
  else inventory.clear();
  setCreative(!!session.creative, true);

  env.time = save?.time ?? session.time ?? 0.3;
  env.timeFrozen = false;
  G.state = 'loading';
  G.loadStart = performance.now();
  G.saveTimer = 0;
  $('loading').classList.remove('hidden');
  $('loading-title').textContent = isMulti() ? `Connexion au monde ${session.code}…` : 'Génération du monde…';
  hud.renderHotbar();
  hud.setRoom(isMulti() ? session.code : null, 1, 0);
  hud.showDebug(G.debug);
  updateOverlays();
}

function updateLoading() {
  const r = Math.min(2, settings.renderDistance);
  let need = 0, done = 0;
  for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
    need++;
    if (world.isMeshedAt(player.pos.x + dx * CS, player.pos.z + dz * CS)) done++;
  }
  const s = world.stats;
  $('loading-bar').style.width = `${Math.round((done / need) * 100)}%`;
  $('loading-detail').textContent = `Chunks prêts : ${done}/${need} · génération en file : ${s.pendingGen} · maillage : ${s.pendingMesh}`;
  if (done < need && performance.now() - G.loadStart < 30000) return;

  // Ajuste l'apparition sur le sol réel (éditions comprises) et hors des blocs
  if (!G.savePos) {
    const g = world.findGround(player.pos.x, player.pos.z);
    if (g > 0) player.pos.y = g + 1;
  }
  let guard = 0;
  while (player.collides(player.pos.x, player.pos.y, player.pos.z) && guard++ < CH) player.pos.y += 1;
  player.frozen = false;
  G.state = 'playing';
  $('loading').classList.add('hidden');
  updateOverlays();
  if (!isCreative() && !G.savePos) {
    setTimeout(() => hud.toast('Astuce : maintenez le clic gauche sur un arbre, puis E pour fabriquer des planches', '', 6000), 800);
  }
}

function startSolo({ seed, creative }, save) {
  net.close();
  avatars.clear();
  chat.clear();
  history.replaceState(null, '', location.pathname);
  enterWorld({ type: 'solo', seed: seed >>> 0, creative }, save);
  chat.add('', `Monde solo · graine ${seed >>> 0} · tapez /aide pour les commandes`, { sys: true });
}

function saveSolo() {
  if (G.session?.type !== 'solo' || G.state !== 'playing') return;
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({
      v: 1, seed: G.session.seed, creative: G.session.creative, edits: world.exportEdits(),
      inv: inventory.serialize(), sel: inventory.selected, time: env.time, savedAt: Date.now(),
      player: { x: player.pos.x, y: player.pos.y, z: player.pos.z, yaw: player.yaw, pitch: player.pitch }
    }));
  } catch { toastOnce('Sauvegarde impossible (stockage du navigateur plein)', 'err', 60000); }
}

function quitToMenu() {
  saveSolo();
  net.close();
  avatars.clear();
  chat.clear();
  invUI.close();
  chat.close();
  document.exitPointerLock?.();
  $('pause').classList.add('hidden');
  $('loading').classList.add('hidden');
  $('tab-settings').appendChild($('settings-panel'));
  hud.setRoom(null); hud.setPlayers(null); hud.setMode(null); hud.connBanner(null);
  G.session = null;
  G.pendingCreate = null;
  menu.hideCreated();
  menu.setStatus(null);
  history.replaceState(null, '', location.pathname);
  startBackdrop();
  menu.show();
}

/** Monde de fond animé derrière le menu. */
function startBackdrop() {
  G.state = 'menu';
  player.frozen = true;
  world.reset(BACKDROP_SEED);
  world.setRenderDistance(Math.min(settings.renderDistance, 6));
  const sp = createGenerator(BACKDROP_SEED).findSpawn();
  G.backdrop = { x: sp.x, y: sp.y + 18, z: sp.z, yaw: 0.6 };
  env.time = 0.31;
  updateOverlays();
}

// ----------------------------------------------------------------------------- multijoueur
function playerName() { return (settings.name || 'Joueur').trim() || 'Joueur'; }

async function createRoom({ seed, mode }) {
  menu.setBusy(true);
  menu.hideCreated();
  menu.setStatus('info', 'Création de la salle sur le serveur…', true);
  try {
    const m = await net.connect('create', { name: playerName(), seed, mode });
    G.pendingCreate = m;
    menu.showCreated(m.code);
    menu.setStatus('ok', `Salle ${m.code} créée (graine ${m.seed}, ${m.mode === 'creative' ? 'créatif' : 'survie'}). Partagez le code puis entrez dans le monde.`);
  } catch (err) {
    menu.setStatus('err', `Échec de la création : ${err.message}`);
  } finally { menu.setBusy(false); }
}

async function joinRoom(code) {
  menu.setBusy(true);
  menu.setStatus('info', `Connexion à la salle ${code}…`, true);
  try {
    const m = await net.connect('join', { name: playerName(), code });
    menu.setStatus('ok', `Connecté à ${m.code} !`);
    enterMulti(m);
  } catch (err) {
    menu.setStatus('err', `Impossible de rejoindre ${code} : ${err.message}`);
  } finally { menu.setBusy(false); }
}

function enterMulti(m) {
  G.pendingCreate = null;
  menu.hideCreated();
  chat.clear();
  avatars.clear();
  enterWorld({ type: 'multi', seed: m.seed, creative: m.mode === 'creative', code: m.code, time: m.time });
  world.importEdits(m.edits || [], 'net');
  for (const p of m.players || []) avatars.add(p);
  for (const c of m.chat || []) chat.add(c.name, c.text, { color: c.color, sys: c.sys });
  vm.setSleeveColor(m.color || '#3a7bd5');
  history.replaceState(null, '', `${location.pathname}?join=${m.code}`);
  chat.add('', `Vous êtes « ${m.name} » dans la salle ${m.code}. Invitez vos amis avec ce code !`, { sys: true });
  refreshRoomBadge();
}

function roster() {
  const list = [{ name: net.name || playerName(), color: G.selfColor || '#9ad0ff', host: net.isHost, me: true }];
  for (const rp of avatars.players.values()) list.push({ name: rp.name, color: rp.color, host: rp.id === net.hostId });
  return list;
}

function refreshRoomBadge() {
  if (!isMulti()) return;
  hud.setRoom(net.code || G.session.code, avatars.players.size + 1, net.rtt, !net.connected);
}

net.on('welcome', (m) => {
  G.selfColor = m.color;
  // Reconnexion en cours de partie : resynchronisation complète
  if (isMulti() && G.state !== 'menu' && G.session.code === m.code) {
    world.importEdits(m.edits || [], 'net');
    avatars.clear();
    for (const p of m.players || []) avatars.add(p);
    env.time = m.time;
    refreshRoomBadge();
  }
});
net.on('join', (m) => {
  avatars.add(m.player);
  audio.join();
  if (G.state !== 'menu') hud.toast(`${m.player.name} a rejoint la partie`, 'ok');
  refreshRoomBadge();
});
net.on('leave', (m) => {
  avatars.remove(m.id);
  audio.leave();
  if (G.state !== 'menu') hud.toast(`${m.name} a quitté la partie`);
  refreshRoomBadge();
});
net.on('host', (m) => { if (m.id === net.id) hud.toast("Vous êtes maintenant l'hôte de la salle", 'ok'); });
net.on('states', (m) => avatars.applyStates(m.list, net.id));
net.on('action', (m) => avatars.players.get(m.id)?.triggerSwing());
net.on('time', (m) => { env.time = m.value; });
net.on('chat', (m) => {
  chat.add(m.name, m.text, { color: m.color, sys: m.sys });
  if (!m.sys && m.id !== net.id) audio.chat();
});
net.on('block', (m) => {
  const prev = world.getBlock(m.x, m.y, m.z);
  world.setBlock(m.x, m.y, m.z, m.id, 'net');
  const d2 = (m.x + 0.5 - player.pos.x) ** 2 + (m.y - player.pos.y) ** 2 + (m.z + 0.5 - player.pos.z) ** 2;
  if (d2 < 24 * 24 && G.state === 'playing') {
    if (m.id === B.AIR && prev > 0) { particles.spawnDebris(m.x + 0.5, m.y + 0.5, m.z + 0.5, prev, 18); audio.breakBlock(blockSound(prev)); }
    else if (m.id > 0) audio.place(blockSound(m.id));
  }
});
net.on('blockReject', (m) => {
  world.setBlock(m.x, m.y, m.z, m.id, 'revert');
  const p = m.pending;
  if (p && !isCreative()) {
    if (p.placed) inventory.add(p.placed, 1);
    if (p.drop) removeItem(p.drop, 1);
  }
  const why = { conflict: 'ce bloc a été modifié par un autre joueur', reach: 'bloc trop éloigné', bounds: 'hors des limites du monde', bedrock: 'la bedrock est indestructible', full: "limite d'éditions de la salle atteinte" };
  toastOnce(`Action annulée : ${why[m.reason] || why.conflict}`, 'err');
});
net.on('status', ({ status, detail }) => {
  if (!isMulti() || G.state === 'menu') return;
  if (status === 'reconnecting') hud.connBanner(`⚠ Connexion perdue — reconnexion (tentative ${detail?.attempt ?? 1}/6)…`);
  else if (status === 'connected') hud.connBanner(null);
  refreshRoomBadge();
});
net.on('reconnected', () => { hud.toast('Reconnecté au serveur ✔', 'ok'); hud.connBanner(null); });
net.on('lost', () => {
  if (!isMulti()) return;
  hud.connBanner('✖ Déconnecté du serveur. Échap → « Quitter vers le menu » puis rejoignez à nouveau avec le code.');
  hud.toast('Connexion au serveur perdue', 'err', 5000);
});

/** Envoi de l'état du joueur (~15 Hz, seulement s'il a changé ou toutes les 1 s). */
function sendState(dt) {
  if (!isMulti() || !net.connected || G.state !== 'playing') return;
  G.stateTimer -= dt;
  if (G.stateTimer > 0) return;
  G.stateTimer = 1 / STATE_HZ;
  const p = player.pos;
  const f = (player.sneaking ? FLAG.SNEAK : 0) | (player.flying ? FLAG.FLY : 0) | (player.inWater ? FLAG.SWIM : 0)
    | (player.onGround ? FLAG.GROUND : 0) | (player.sprinting ? FLAG.SPRINT : 0);
  const msg = { t: 'state', p: [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2)], r: [+player.yaw.toFixed(3), +player.pitch.toFixed(3)], f, h: inventory.heldId };
  const sig = JSON.stringify(msg);
  const now = performance.now();
  if (sig === G.lastStateSig && now - G.lastStateSent < 1000) return;
  G.lastStateSig = sig; G.lastStateSent = now;
  net.send(msg);
}

// ----------------------------------------------------------------------------- chat & commandes
function onChatSend(text) {
  if (text.startsWith('/')) { runCommand(text); return; }
  if (isMulti()) {
    if (net.connected) net.send({ t: 'chat', text });
    else chat.add('', 'Message non envoyé : connexion perdue.', { sys: true });
  } else chat.add(playerName(), text, { color: '#9ad0ff' });
}

const TIME_WORDS = { jour: 0.3, matin: 0.27, midi: 0.5, soir: 0.72, coucher: 0.74, nuit: 0.85, minuit: 0 };

function runCommand(line) {
  const [cmd, ...args] = line.slice(1).trim().split(/\s+/);
  const sys = (t) => chat.add('', t, { sys: true });
  switch ((cmd || '').toLowerCase()) {
    case 'aide': case 'help': case '?':
      sys('Commandes : /time <jour|midi|soir|nuit|minuit|0-24> · /mode <survie|creatif> · /tp x y z · /seed · /code · /joueurs · /clear · /pos');
      break;
    case 'time': case 'heure': {
      const a = (args[0] || '').toLowerCase();
      let v = TIME_WORDS[a];
      if (v === undefined && a !== '' && Number.isFinite(Number(a))) v = (((Number(a) / 24) % 1) + 1) % 1;
      if (v === undefined) { sys(`Heure actuelle : ${env.clock()} — usage : /time jour|midi|nuit|minuit|<0-24>`); break; }
      if (isMulti()) {
        if (!net.isHost) { sys("Seul l'hôte peut changer l'heure."); break; }
        net.send({ t: 'time', value: v });
      } else { env.time = v; sys(`Il est maintenant ${env.clock()}`); }
      break;
    }
    case 'mode': case 'gamemode': {
      const a = (args[0] || '').toLowerCase();
      if (isMulti() && !net.isHost) { sys("Seul l'hôte peut changer de mode."); break; }
      if (a.startsWith('c')) setCreative(true); else if (a.startsWith('s')) setCreative(false); else sys('Usage : /mode survie | creatif');
      break;
    }
    case 'tp': {
      const [x, y, z] = args.map(Number);
      if (![x, y, z].every(Number.isFinite)) { sys('Usage : /tp x y z'); break; }
      player.pos.set(x, Math.max(1, Math.min(CH + 20, y)), z); player.vel.set(0, 0, 0);
      sys(`Téléporté en ${x} ${y} ${z}`);
      break;
    }
    case 'seed': case 'graine': sys(`Graine du monde : ${G.session.seed}`); break;
    case 'code': sys(isMulti() ? `Code de la salle : ${net.code} — lien : ${inviteLink(net.code)}` : 'Vous jouez en solo.'); break;
    case 'joueurs': case 'list': sys(isMulti() ? `Joueurs : ${roster().map((p) => p.name + (p.host ? ' (hôte)' : '')).join(', ')}` : 'Vous jouez en solo.'); break;
    case 'pos': sys(`Position : ${player.pos.x.toFixed(1)} ${player.pos.y.toFixed(1)} ${player.pos.z.toFixed(1)}`); break;
    case 'clear': inventory.clear(); sys('Inventaire vidé.'); break;
    default: sys(`Commande inconnue : /${cmd} — tapez /aide`);
  }
}

// ----------------------------------------------------------------------------- boucle principale
const clock = new THREE.Timer();
clock.connect?.(document);

function frame() {
  requestAnimationFrame(frame);
  clock.update();
  const dt = Math.min(0.05, clock.getDelta());
  G.time += dt;
  renderer.info.reset();

  // --- caméra & simulation
  if (G.state === 'menu') {
    const b = G.backdrop;
    b.yaw += dt * 0.035;
    camera.position.set(b.x, b.y, b.z);
    camera.rotation.set(-0.22, b.yaw, 0);
    env.time = (env.time + dt * 0.002) % 1;
  } else {
    player.update(dt);
    player.eyePosition(camera.position);
    let roll = 0;
    if (settings.viewBobbing && player.onGround && !player.flying) {
      const s = Math.min(1, player.speedHorizontal() / 5);
      camera.position.y += Math.abs(Math.cos(player.bob * 1.8)) * 0.05 * s;
      roll = Math.sin(player.bob * 1.8) * 0.006 * s;
    }
    camera.rotation.set(player.pitch, player.yaw, roll);
    const targetFov = settings.fov * (player.sprinting && player.speedHorizontal() > 4 ? 1.1 : 1);
    if (Math.abs(camera.fov - targetFov) > 0.01) { camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 10); camera.updateProjectionMatrix(); }
  }
  camera.updateMatrixWorld();
  const camDir = camera.getWorldDirection(tmpD);
  world.update(camera.position.x, camera.position.z, camDir);

  if (G.state === 'loading') updateLoading();
  if (G.state !== 'menu') {
    updateInteraction(dt);
    sendState(dt);
    avatars.update(dt);
  } else selection.update(null, 0);
  avatarGroup.visible = G.state !== 'menu';

  // --- milieu : sous l'eau, grotte, lumière tenue
  const eyeId = world.getBlock(Math.floor(camera.position.x), Math.floor(camera.position.y), Math.floor(camera.position.z));
  const underwater = eyeId === B.WATER;
  if (underwater !== G.underwater) { G.underwater = underwater; audio.setUnderwater(underwater); }
  const underground = G.state === 'menu' ? 0 : Math.min(1, Math.max(0, (heightAt(camera.position.x, camera.position.z) - camera.position.y - 3) / 8));
  const fogFar = Math.max(24, (world.renderDistance - 0.5) * CS);
  if (underwater) { fog.near = 1; fog.far = 26; } else { fog.near = fogFar * 0.55; fog.far = fogFar; }

  U.uTime.value = G.time;
  U.uUnderwater.value = underwater ? 1 : 0;
  U.uWind.value = 0.75 + 0.35 * Math.sin(G.time * 0.11) * Math.sin(G.time * 0.037 + 1.0);
  const held = G.state === 'menu' ? 0 : inventory.heldId;
  const heldLight = held > 0 && held < 256 ? LIGHT_EMIT[held] : 0;
  U.uHeldLight.value.set(camera.position.x, camera.position.y, camera.position.z, heldLight);

  env.update(dt, camera, G.state === 'menu' ? camera.position : player.pos, { fogFar });
  env.grading(pipeline.grade, underwater, underground > 0.5);
  particles.update(dt, camera.position, env, G.time);
  audio.updateAmbience({ daylight: env.state.daylight, underground, altitude: camera.position.y, dt });

  // --- vue première personne
  const showVm = G.state === 'playing' && G.showHud;
  if (showVm) {
    vm.setItem(held);
    vm.update(dt, player, camera.aspect);
    vm.camera.fov = Math.min(80, camera.fov);
  }

  pipeline.render({ scene, transScene, camera, vmScene: showVm ? vm.scene : null, vmCamera: vm.camera });

  // --- sauvegarde & HUD
  if (G.state === 'playing' && G.session?.type === 'solo') {
    G.saveTimer += dt;
    if (G.saveTimer > 15) { G.saveTimer = 0; saveSolo(); }
  }
  G.frames++; G.fpsT += dt;
  if (G.fpsT >= 0.5) { G.fps = Math.round(G.frames / G.fpsT); G.frames = 0; G.fpsT = 0; }
  G.dbgT -= dt;
  if (G.dbgT <= 0 && G.state !== 'menu') {
    G.dbgT = 0.25;
    if (isMulti()) refreshRoomBadge();
    if (G.debug) {
      const s = world.computeStats();
      const p = player.pos;
      const biome = BIOME_NAMES[world.biomeAt(p.x, p.z)] ?? '?';
      hud.setDebug(
        `<b>VoxelCraft Ultra</b>  ${G.fps} FPS\n` +
        `XYZ  ${p.x.toFixed(1)} / ${p.y.toFixed(1)} / ${p.z.toFixed(1)}\n` +
        `Chunk ${Math.floor(p.x / CS)}, ${Math.floor(p.z / CS)} · Biome ${biome}\n` +
        `Heure ${env.clock()} · Graine ${G.session?.seed}\n` +
        `Chunks ${s.meshed}/${s.chunks} · gen ${s.pendingGen} · mesh ${s.pendingMesh}\n` +
        `Triangles ${(s.triangles / 1000).toFixed(0)} k · Draw calls ${renderer.info.render.calls}\n` +
        `Bloc visé ${G.hit ? `${BLOCKS[G.hit.id].label} (${G.hit.x}, ${G.hit.y}, ${G.hit.z})` : '—'}\n` +
        (isMulti() ? `Réseau ${net.status} · ${Math.round(net.rtt)} ms · ${avatars.players.size + 1} joueur(s)` : 'Solo')
      );
    }
  }
}

addEventListener('beforeunload', () => { saveSolo(); });
addEventListener('visibilitychange', () => { if (document.hidden) saveSolo(); });

// Accès console pour le débogage / les tests automatisés
window.voxelcraft = { G, world, player, env, inventory, net, avatars, pipeline, renderer, settings, startSolo, runCommand };

startBackdrop();
frame();
