// =============================================================================
//  Web Worker : génération de terrain + maillage, hors du thread principal.
// =============================================================================
import { createGenerator } from '../../../shared/worldgen.js';
import { meshChunk } from './mesher.js';

let gen = null;

self.onmessage = (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'gen') {
      if (!gen || gen.seed !== msg.seed >>> 0) gen = createGenerator(msg.seed);
      const r = gen.generateChunk(msg.cx, msg.cz);
      self.postMessage({ id: msg.id, type: 'gen', cx: msg.cx, cz: msg.cz, ...r },
        [r.blocks.buffer, r.biomes.buffer, r.tints.buffer, r.heights.buffer]);
    } else if (msg.type === 'mesh') {
      const r = meshChunk(msg.chunks, msg.tints);
      const transfer = [r.emitters.buffer];
      for (const k of ['opaque', 'cutout', 'water']) {
        const g = r[k];
        if (g) transfer.push(g.pos.buffer, g.nrm.buffer, g.uv.buffer, g.data.buffer, g.tint.buffer, g.idx.buffer);
      }
      self.postMessage({ id: msg.id, type: 'mesh', cx: msg.cx, cz: msg.cz, version: msg.version, ...r }, transfer);
    }
  } catch (err) {
    self.postMessage({ id: msg.id, type: 'error', error: String(err && err.stack || err) });
  }
};
