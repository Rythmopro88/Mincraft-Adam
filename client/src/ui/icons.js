// =============================================================================
//  Fabrique d'icônes (blocs isométriques + objets pixel-art), mises en cache.
// =============================================================================
import { createBlockIcon, createItemIcon } from '../render/textures.js';
import { ITEMS } from '../core/items.js';

export function createIconFactory(tiles) {
  const canvases = new Map();
  const urls = new Map();
  function iconCanvas(id, size = 64) {
    const k = `${id}|${size}`;
    if (canvases.has(k)) return canvases.get(k);
    let c;
    if (id < 256) c = createBlockIcon(id, tiles, size);
    else { const def = ITEMS[id]; c = createItemIcon(def.icon.pattern, def.icon.color, size); }
    canvases.set(k, c);
    return c;
  }
  function iconURL(id) {
    if (!urls.has(id)) urls.set(id, iconCanvas(id, 64).toDataURL());
    return urls.get(id);
  }
  return { iconCanvas, iconURL };
}
