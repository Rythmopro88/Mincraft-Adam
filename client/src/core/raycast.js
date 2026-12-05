// =============================================================================
//  Lancer de rayon voxel (DDA d'Amanatides & Woo) : bloc visé + face touchée.
// =============================================================================

/**
 * @param {{getBlock:(x:number,y:number,z:number)=>number}} world
 * @param {{x:number,y:number,z:number}} o origine
 * @param {{x:number,y:number,z:number}} d direction normalisée
 * @param {number} maxDist
 * @param {(id:number)=>boolean} accept blocs ciblables
 * @returns {{x,y,z,id,nx,ny,nz,dist,px,py,pz}|null}
 */
export function raycast(world, o, d, maxDist, accept) {
  let x = Math.floor(o.x), y = Math.floor(o.y), z = Math.floor(o.z);
  const sx = d.x > 0 ? 1 : -1, sy = d.y > 0 ? 1 : -1, sz = d.z > 0 ? 1 : -1;
  const tdx = d.x !== 0 ? Math.abs(1 / d.x) : Infinity;
  const tdy = d.y !== 0 ? Math.abs(1 / d.y) : Infinity;
  const tdz = d.z !== 0 ? Math.abs(1 / d.z) : Infinity;
  let tmx = d.x !== 0 ? (d.x > 0 ? x + 1 - o.x : o.x - x) * tdx : Infinity;
  let tmy = d.y !== 0 ? (d.y > 0 ? y + 1 - o.y : o.y - y) * tdy : Infinity;
  let tmz = d.z !== 0 ? (d.z > 0 ? z + 1 - o.z : o.z - z) * tdz : Infinity;
  let nx = 0, ny = 0, nz = 0, t = 0;
  for (let i = 0; i < 64 && t <= maxDist; i++) {
    const id = world.getBlock(x, y, z);
    if (id < 0) return null; // zone non chargée
    if (id > 0 && accept(id)) {
      return { x, y, z, id, nx, ny, nz, dist: t, px: o.x + d.x * t, py: o.y + d.y * t, pz: o.z + d.z * t };
    }
    if (tmx < tmy && tmx < tmz) { x += sx; t = tmx; tmx += tdx; nx = -sx; ny = 0; nz = 0; }
    else if (tmy < tmz) { y += sy; t = tmy; tmy += tdy; nx = 0; ny = -sy; nz = 0; }
    else { z += sz; t = tmz; tmz += tdz; nx = 0; ny = 0; nz = -sz; }
  }
  return null;
}
