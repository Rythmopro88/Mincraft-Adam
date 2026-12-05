// =============================================================================
//  Salles multijoueur (état autoritaire côté serveur).
//  Le serveur exécute le MÊME générateur que les clients (shared/worldgen.js) :
//  il connaît l'état canonique de chaque bloc = génération + éditions, ce qui
//  permet de valider chaque modification et de résoudre les conflits
//  (premier arrivé, premier servi ; le perdant reçoit une correction).
// =============================================================================
import { createGenerator } from '../shared/worldgen.js';
import { B, CHUNK_SIZE as CS, CHUNK_HEIGHT as CH, idx, isValidBlockId } from '../shared/blocks.js';
import { generateRoomCode, MAX_PLAYERS, DAY_LENGTH_SEC } from '../shared/protocol.js';

const CHUNK_CACHE = 192;          // chunks générés gardés en mémoire par salle
const MAX_EDITS = 500_000;
const EMPTY_TTL_MS = 10 * 60_000; // une salle vide est conservée 10 min
const COLORS = ['#e74c3c', '#3498db', '#2ecc71', '#f1c40f', '#9b59b6', '#e67e22', '#1abc9c', '#ff6b9d', '#95a5a6', '#34495e', '#c0392b', '#16a085'];

export class Room {
  constructor(code, seed) {
    this.code = code;
    this.seed = seed >>> 0;
    this.gen = createGenerator(this.seed);
    this.players = new Map();
    this.edits = new Map();          // "x,y,z" -> id
    this.chunkCache = new Map();
    this.chat = [];
    this.hostId = null;
    this.createdAt = Date.now();
    this.emptySince = Date.now();
    this.timeBase = 0.3;             // heure du jour au moment timeAt
    this.timeAt = Date.now();
    this.nextColor = 0;
    this.mode = 'survival';          // mode de jeu choisi par le créateur
  }

  timeNow() { return (this.timeBase + (Date.now() - this.timeAt) / 1000 / DAY_LENGTH_SEC) % 1; }
  setTime(v) { this.timeBase = ((v % 1) + 1) % 1; this.timeAt = Date.now(); }

  baseBlock(x, y, z) {
    const cx = Math.floor(x / CS), cz = Math.floor(z / CS);
    const k = `${cx},${cz}`;
    let c = this.chunkCache.get(k);
    if (c) { this.chunkCache.delete(k); this.chunkCache.set(k, c); } // LRU
    else {
      c = this.gen.generateChunk(cx, cz).blocks;
      this.chunkCache.set(k, c);
      if (this.chunkCache.size > CHUNK_CACHE) this.chunkCache.delete(this.chunkCache.keys().next().value);
    }
    return c[idx(x - cx * CS, y, z - cz * CS)];
  }

  getBlock(x, y, z) {
    const e = this.edits.get(`${x},${y},${z}`);
    return e !== undefined ? e : this.baseBlock(x, y, z);
  }

  /**
   * Valide et applique une édition.
   * @returns {{ok:boolean, current?:number, reason?:string}}
   */
  applyEdit(player, m) {
    const { x, y, z, id, prev } = m;
    if (![x, y, z, id, prev].every(Number.isInteger)) return { ok: false, reason: 'format' };
    if (y < 1 || y >= CH || !isValidBlockId(id) || id === B.BEDROCK) return { ok: false, reason: 'bounds', current: y >= 0 && y < CH ? this.getBlock(x, y, z) : 0 };
    if (player.p) {
      const dx = x + 0.5 - player.p[0], dy = y + 0.5 - (player.p[1] + 1.6), dz = z + 0.5 - player.p[2];
      if (dx * dx + dy * dy + dz * dz > 12 * 12) return { ok: false, reason: 'reach', current: this.getBlock(x, y, z) };
    }
    const current = this.getBlock(x, y, z);
    if (current === B.BEDROCK) return { ok: false, reason: 'bedrock', current };
    if (current !== prev) return { ok: false, reason: 'conflict', current };
    if (current === id) return { ok: true };
    if (this.edits.size >= MAX_EDITS) return { ok: false, reason: 'full', current };
    this.edits.set(`${x},${y},${z}`, id);
    return { ok: true };
  }

  editList() {
    const out = [];
    for (const [k, id] of this.edits) { const [x, y, z] = k.split(',').map(Number); out.push([x, y, z, id]); }
    return out;
  }

  uniqueName(name) {
    const names = new Set([...this.players.values()].map((p) => p.name));
    if (!names.has(name)) return name;
    for (let i = 2; ; i++) { const n = `${name.slice(0, 13)}#${i}`; if (!names.has(n)) return n; }
  }

  pickColor() { return COLORS[this.nextColor++ % COLORS.length]; }

  isFull() { return this.players.size >= MAX_PLAYERS; }

  send(player, obj) { if (player.ws.readyState === 1) player.ws.send(JSON.stringify(obj)); }

  broadcast(obj, exceptId = null) {
    const data = JSON.stringify(obj);
    for (const p of this.players.values()) if (p.id !== exceptId && p.ws.readyState === 1) p.ws.send(data);
  }

  pushChat(entry) {
    this.chat.push(entry);
    if (this.chat.length > 50) this.chat.shift();
    this.broadcast({ t: 'chat', ...entry });
  }

  publicPlayer(p) { return { id: p.id, name: p.name, color: p.color, p: p.p, r: p.r, f: p.f, h: p.h }; }
}

export class RoomManager {
  constructor() { this.rooms = new Map(); }

  create(seed, mode = 'survival') {
    let code;
    do { code = generateRoomCode(); } while (this.rooms.has(code));
    const room = new Room(code, Number.isInteger(seed) ? seed : Math.floor(Math.random() * 2 ** 31));
    room.mode = mode === 'creative' ? 'creative' : 'survival';
    this.rooms.set(code, room);
    return room;
  }

  get(code) { return this.rooms.get(code); }

  cleanup() {
    const now = Date.now();
    for (const [code, r] of this.rooms) {
      if (r.players.size === 0 && r.emptySince && now - r.emptySince > EMPTY_TTL_MS) {
        this.rooms.delete(code);
        console.log(`[salle] ${code} supprimée (vide)`);
      }
    }
  }

  stats() {
    let players = 0;
    for (const r of this.rooms.values()) players += r.players.size;
    return { rooms: this.rooms.size, players };
  }
}
