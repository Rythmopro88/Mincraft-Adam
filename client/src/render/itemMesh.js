// =============================================================================
//  Maillages 3D des objets tenus (vue 1re personne et avatars distants).
//  Blocs : cube texturé par face. Objets / plantes / torches : sprite "extrudé".
// =============================================================================
import * as THREE from 'three';
import { BLOCKS, RENDER } from '../../../shared/blocks.js';
import { TS } from './textures.js';

const GRASS_TINT = [0.50, 0.76, 0.33];
const texCache = new Map();
const meshProtoCache = new Map();

function tintFor(blockId) {
  if (blockId === 1 || blockId === 10 || blockId === 31) return GRASS_TINT;
  if (blockId === 13) return [0.56, 0.70, 0.36];
  if (blockId === 16) return [0.38, 0.56, 0.40];
  return null;
}

export function tileTexture(tiles, tileIndex, tint) {
  const k = `${tileIndex}|${tint ? tint.join(',') : ''}`;
  if (texCache.has(k)) return texCache.get(k);
  const tile = tiles[tileIndex];
  const c = document.createElement('canvas'); c.width = c.height = TS;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(TS, TS);
  for (let i = 0; i < TS * TS; i++) {
    const m = tile.m[i * 4 + 3] / 255;
    for (let j = 0; j < 3; j++) img.data[i * 4 + j] = tile.c[i * 4 + j] * (tint ? 1 + (tint[j] - 1) * m : 1);
    img.data[i * 4 + 3] = tile.c[i * 4 + 3];
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  texCache.set(k, tex);
  return tex;
}

function canvasTexture(canvas) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Sprite épaissi : plusieurs plans superposés (illusion d'extrusion pixel). */
function extruded(tex) {
  const g = new THREE.Group();
  const geo = new THREE.PlaneGeometry(1, 1);
  for (let i = 0; i < 4; i++) {
    const m = new THREE.MeshLambertMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide, color: i === 0 || i === 3 ? 0xffffff : 0xb0b0b0 });
    const p = new THREE.Mesh(geo, m);
    p.position.z = (i - 1.5) * (1 / 32);
    g.add(p);
  }
  return g;
}

/**
 * Crée un maillage pour l'objet `id`.
 * @param {{tiles: any[], iconCanvas: (id:number)=>HTMLCanvasElement}} assets
 */
export function createHeldMesh(id, assets) {
  if (!id) return null;
  if (meshProtoCache.has(id)) return meshProtoCache.get(id).clone();
  let obj;
  const b = id < 256 ? BLOCKS[id] : null;
  if (b && b.render !== RENDER.CROSS && b.render !== RENDER.TORCH && b.tex) {
    const t = tintFor(id);
    const T = (tile, tinted) => new THREE.MeshLambertMaterial({ map: tileTexture(assets.tiles, tile, tinted ? t : null), alphaTest: 0.4, transparent: false });
    const sideTint = id === 1 || (b.render === RENDER.CUTOUT && t);
    const mats = [T(b.tex.side, sideTint), T(b.tex.side, sideTint), T(b.tex.top, !!t), T(b.tex.bottom, !!t && b.render === RENDER.CUTOUT), T(b.tex.front ?? b.tex.side, sideTint), T(b.tex.side, sideTint)];
    obj = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mats);
  } else if (b) {
    obj = extruded(tileTexture(assets.tiles, b.tex.side, tintFor(id)));
  } else {
    obj = extruded(canvasTexture(assets.iconCanvas(id, 16)));
  }
  obj.userData.isBlock = !!(b && b.render !== RENDER.CROSS && b.render !== RENDER.TORCH);
  meshProtoCache.set(id, obj);
  return obj.clone();
}
