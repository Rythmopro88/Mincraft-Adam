// =============================================================================
//  Serveur VoxelCraft : HTTP (fichiers statiques du build) + relais WebSocket
//  autoritaire par code de salle, sur UN SEUL port.
//    npm run build && npm start      -> http://localhost:3000
//  Variables : PORT (3000), HOST (0.0.0.0)
// =============================================================================
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { RoomManager } from './rooms.js';
import {
  PROTOCOL_VERSION, TICK_HZ, ERRORS, isValidRoomCode, normalizeRoomCode, sanitizeName, sanitizeChat, MAX_PLAYERS
} from '../shared/protocol.js';
import { isValidBlockId } from '../shared/blocks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(__dirname, '../dist');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm'
};

const rooms = new RoomManager();

// ----------------------------------------------------------------------------- HTTP
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/health') return json(res, 200, { ok: true, ...rooms.stats() });
  const m = url.pathname.match(/^\/api\/room\/([A-Za-z0-9-]+)$/);
  if (m) {
    const code = normalizeRoomCode(m[1]);
    const room = isValidRoomCode(code) ? rooms.get(code) : null;
    return json(res, 200, { code, exists: !!room, players: room ? room.players.size : 0, max: MAX_PLAYERS });
  }
  serveStatic(url.pathname, res);
});

function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function serveStatic(pathname, res) {
  if (!fs.existsSync(DIST)) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(`<h1>VoxelCraft</h1><p>Le client n'est pas compilé. Lancez <code>npm run build</code> puis <code>npm start</code>,
      ou <code>npm run dev</code> pour le mode développement (http://localhost:5173).</p>`);
  }
  let file = path.normalize(path.join(DIST, decodeURIComponent(pathname)));
  if (!file.startsWith(DIST)) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  const ext = path.extname(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache'
  });
  fs.createReadStream(file).pipe(res);
}

// ----------------------------------------------------------------------------- WebSocket
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
let nextId = 1;

class Bucket {
  constructor(rate, burst) { this.rate = rate; this.burst = burst; this.tokens = burst; this.t = Date.now(); }
  take(n = 1) {
    const now = Date.now();
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.t) / 1000) * this.rate);
    this.t = now;
    if (this.tokens < n) return false;
    this.tokens -= n;
    return true;
  }
}

wss.on('connection', (ws, req) => {
  const player = {
    id: `p${nextId++}`, ws, name: 'Joueur', color: '#fff', room: null,
    p: null, r: [0, 0], f: 0, h: 0, dirty: false,
    msgBucket: new Bucket(60, 120), editBucket: new Bucket(25, 40), chatBucket: new Bucket(2, 5)
  };
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;

  const fail = (code) => { ws.send(JSON.stringify({ t: 'error', code, message: ERRORS[code] || code })); };

  ws.on('message', (raw) => {
    if (!player.msgBucket.take()) return;
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    const room = player.room;

    switch (m.t) {
      case 'hello': {
        if (room) return;
        if (m.v !== PROTOCOL_VERSION) { fail('BAD_VERSION'); return ws.close(4000, 'version'); }
        let target;
        if (m.action === 'create') {
          target = rooms.create(Number.isInteger(m.seed) ? m.seed >>> 0 : undefined, m.mode);
          console.log(`[salle] ${target.code} créée (seed ${target.seed}) par ${ip}`);
        } else if (m.action === 'join') {
          const code = normalizeRoomCode(m.code);
          if (!isValidRoomCode(code)) { fail('BAD_CODE'); return ws.close(4001, 'code'); }
          target = rooms.get(code);
          if (!target) { fail('ROOM_NOT_FOUND'); return ws.close(4004, 'notfound'); }
          if (target.isFull()) { fail('ROOM_FULL'); return ws.close(4003, 'full'); }
        } else { fail('BAD_REQUEST'); return ws.close(4002, 'bad'); }

        player.room = target;
        player.name = target.uniqueName(sanitizeName(m.name));
        player.color = target.pickColor();
        target.players.set(player.id, player);
        target.emptySince = null;
        if (!target.hostId) target.hostId = player.id;
        target.send(player, {
          t: 'welcome', v: PROTOCOL_VERSION, id: player.id, name: player.name, color: player.color,
          code: target.code, seed: target.seed, mode: target.mode, hostId: target.hostId,
          players: [...target.players.values()].filter((p) => p.id !== player.id).map((p) => target.publicPlayer(p)),
          edits: target.editList(), chat: target.chat.slice(-20), time: target.timeNow(), serverNow: Date.now()
        });
        target.broadcast({ t: 'join', player: target.publicPlayer(player) }, player.id);
        target.pushChat({ name: 'Serveur', text: `${player.name} a rejoint la partie`, ts: Date.now(), sys: true });
        console.log(`[salle] ${target.code} <- ${player.name} (${target.players.size} joueur(s))`);
        break;
      }
      case 'state': {
        if (!room || !Array.isArray(m.p) || m.p.length !== 3 || !m.p.every(Number.isFinite)) return;
        player.p = m.p.map((v) => Math.round(v * 100) / 100);
        if (Array.isArray(m.r) && m.r.length === 2 && m.r.every(Number.isFinite)) player.r = m.r.map((v) => Math.round(v * 1000) / 1000);
        player.f = Number.isInteger(m.f) ? m.f & 0xff : 0;
        player.h = Number.isInteger(m.h) && m.h >= 0 && m.h < 512 ? m.h : 0;
        player.dirty = true;
        break;
      }
      case 'block': {
        if (!room) return;
        if (!player.editBucket.take()) { room.send(player, { t: 'blockReject', seq: m.seq, x: m.x, y: m.y, z: m.z, id: room.getBlock(m.x | 0, m.y | 0, m.z | 0) }); return; }
        const r = room.applyEdit(player, m);
        if (r.ok) {
          room.send(player, { t: 'blockAck', seq: m.seq });
          room.broadcast({ t: 'block', x: m.x, y: m.y, z: m.z, id: m.id, by: player.id }, player.id);
        } else if (r.current !== undefined) {
          room.send(player, { t: 'blockReject', seq: m.seq, x: m.x, y: m.y, z: m.z, id: r.current, reason: r.reason });
        }
        break;
      }
      case 'chat': {
        if (!room || !player.chatBucket.take()) return;
        const text = sanitizeChat(m.text);
        if (text) room.pushChat({ id: player.id, name: player.name, color: player.color, text, ts: Date.now() });
        break;
      }
      case 'action': {
        if (!room || m.a !== 'swing') return;
        room.broadcast({ t: 'action', id: player.id, a: 'swing' }, player.id);
        break;
      }
      case 'time': {
        if (!room || room.hostId !== player.id || !Number.isFinite(m.value)) return;
        room.setTime(m.value);
        room.broadcast({ t: 'time', value: room.timeNow(), at: Date.now() });
        room.pushChat({ name: 'Serveur', text: `${player.name} a changé l'heure`, ts: Date.now(), sys: true });
        break;
      }
      case 'ping': ws.send(JSON.stringify({ t: 'pong', ts: m.ts })); break;
      default: break;
    }
  });

  ws.on('close', () => {
    const room = player.room;
    if (!room) return;
    room.players.delete(player.id);
    room.broadcast({ t: 'leave', id: player.id, name: player.name });
    room.pushChat({ name: 'Serveur', text: `${player.name} a quitté la partie`, ts: Date.now(), sys: true });
    if (room.hostId === player.id) {
      const next = room.players.values().next().value;
      room.hostId = next ? next.id : null;
      if (next) room.broadcast({ t: 'host', id: next.id });
    }
    if (room.players.size === 0) room.emptySince = Date.now();
    console.log(`[salle] ${room.code} -> ${player.name} parti (${room.players.size} restant(s))`);
  });
  ws.on('error', () => {});
});

// Tick : diffusion groupée des positions modifiées
setInterval(() => {
  for (const room of rooms.rooms.values()) {
    const list = [];
    for (const p of room.players.values()) {
      if (!p.dirty || !p.p) continue;
      p.dirty = false;
      list.push([p.id, p.p[0], p.p[1], p.p[2], p.r[0], p.r[1], p.f, p.h]);
    }
    if (list.length) room.broadcast({ t: 'states', list });
  }
}, 1000 / TICK_HZ);

// Heartbeat + nettoyage
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
  rooms.cleanup();
}, 15_000);

server.listen(PORT, HOST, () => {
  console.log(`\n  VoxelCraft prêt :  http://localhost:${PORT}   (WebSocket : /ws)\n`);
  if (!fs.existsSync(DIST)) console.log('  ⚠  dist/ absent — lancez "npm run build" (ou "npm run dev" pour le mode dev).\n');
});

export { server, rooms, isValidBlockId };
