// Test d'intégration du serveur de salles : lance un serveur sur un port libre
// et simule plusieurs clients WebSocket (création, jonction, synchro, conflits, erreurs).
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { createGenerator } from '../shared/worldgen.js';
import { B } from '../shared/blocks.js';
import { PROTOCOL_VERSION } from '../shared/protocol.js';

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? '  ✔' : '  ✘'} ${msg}`); if (!cond) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve, reject) => {
  srv.stdout.on('data', (d) => { if (d.toString().includes('prêt')) resolve(); });
  srv.on('exit', () => reject(new Error('le serveur s\'est arrêté')));
  setTimeout(() => reject(new Error('délai de démarrage dépassé')), 8000);
});

/** Client de test : file de messages + attente par type. */
function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  const queue = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    const i = waiters.findIndex((w) => w.pred(m));
    if (i >= 0) { const [w] = waiters.splice(i, 1); clearTimeout(w.timer); w.resolve(m); } else queue.push(m);
  });
  const c = {
    ws, queue, closed: new Promise((r) => ws.on('close', (code) => r(code))),
    open: new Promise((r) => ws.on('open', r)),
    send: (o) => ws.send(JSON.stringify(o)),
    wait(t, pred = () => true, ms = 3000) {
      const match = (m) => m.t === t && pred(m);
      const i = queue.findIndex(match);
      if (i >= 0) return Promise.resolve(queue.splice(i, 1)[0]);
      return new Promise((resolve, reject) => {
        const w = { pred: match, resolve, timer: setTimeout(() => reject(new Error(`attente « ${t} » expirée`)), ms) };
        waiters.push(w);
      });
    }
  };
  return c;
}

try {
  console.log(`Serveur de test sur ${BASE}`);
  const h = await (await fetch(`${BASE}/health`)).json();
  ok(h.ok === true, '/health répond');

  // --- création
  const A = client(); await A.open;
  A.send({ t: 'hello', v: PROTOCOL_VERSION, action: 'create', name: 'Alice', seed: 12345, mode: 'creative' });
  const wa = await A.wait('welcome');
  ok(/^[A-HJKMNP-Z2-9]{3}-[A-HJKMNP-Z2-9]{3}$/.test(wa.code), `code de salle lisible : ${wa.code}`);
  ok(wa.seed === 12345 && wa.mode === 'creative', 'graine et mode transmis');
  ok(wa.hostId === wa.id, 'le créateur est hôte');

  const info = await (await fetch(`${BASE}/api/room/${wa.code.toLowerCase().replace('-', '')}`)).json();
  ok(info.exists && info.players === 1, '/api/room trouve la salle (saisie normalisée)');

  // --- jonction
  const Bc = client(); await Bc.open;
  Bc.send({ t: 'hello', v: PROTOCOL_VERSION, action: 'join', name: 'Alice', code: wa.code });
  const wb = await Bc.wait('welcome');
  ok(wb.seed === 12345 && wb.code === wa.code, 'le joueur B reçoit la même graine');
  ok(wb.name !== 'Alice', `pseudo dédoublonné : ${wb.name}`);
  ok(wb.players.length === 1 && wb.players[0].name === 'Alice', 'B voit A dans la liste');
  const join = await A.wait('join');
  ok(join.player.id === wb.id, 'A est notifié de l\'arrivée de B');

  // --- états
  A.send({ t: 'state', p: [1, 70, 2], r: [0.5, -0.1], f: 8, h: 3 });
  const st = await Bc.wait('states', (m) => m.list.some((e) => e[0] === wa.id));
  const e = st.list.find((x) => x[0] === wa.id);
  ok(e[1] === 1 && e[2] === 70 && e[7] === 3, 'positions relayées (tick 20 Hz)');

  // --- éditions
  const gen = createGenerator(12345);
  const sp = gen.findSpawn();
  const gx = Math.floor(sp.x), gz = Math.floor(sp.z), gy = Math.floor(sp.y) - 1;
  const ground = gen.generateChunk(Math.floor(gx / 16), Math.floor(gz / 16)).blocks[(gx & 15) + ((gz & 15) << 4) + (gy << 8)];
  A.send({ t: 'state', p: [sp.x, sp.y, sp.z], r: [0, 0], f: 8, h: 0 });
  Bc.send({ t: 'state', p: [sp.x, sp.y, sp.z], r: [0, 0], f: 8, h: 0 });
  await sleep(100);
  A.send({ t: 'block', x: gx, y: gy, z: gz, id: B.AIR, prev: ground, seq: 1 });
  ok((await A.wait('blockAck')).seq === 1, 'édition valide acceptée');
  const bb = await Bc.wait('block');
  ok(bb.x === gx && bb.id === B.AIR && bb.by === wa.id, 'édition diffusée aux autres joueurs');

  // conflit : B croit encore voir le bloc d'origine
  Bc.send({ t: 'block', x: gx, y: gy, z: gz, id: B.STONE, prev: ground, seq: 7 });
  const rej = await Bc.wait('blockReject');
  ok(rej.seq === 7 && rej.id === B.AIR && rej.reason === 'conflict', 'conflit détecté → correction envoyée');

  A.send({ t: 'block', x: gx, y: 0, z: gz, id: B.AIR, prev: B.BEDROCK, seq: 2 });
  ok((await A.wait('blockReject')).seq === 2, 'bedrock / hors limites refusé');
  A.send({ t: 'block', x: gx + 200, y: gy, z: gz, id: B.AIR, prev: 0, seq: 3 });
  ok((await A.wait('blockReject')).reason === 'reach', 'édition trop lointaine refusée');

  // --- chat & heure
  Bc.send({ t: 'chat', text: '  Salut <b>!  ' });
  const ch = await A.wait('chat', (m) => !m.sys);
  ok(ch.text === 'Salut <b>!' && ch.name === wb.name, 'chat relayé et nettoyé');
  Bc.send({ t: 'time', value: 0.9 });
  A.send({ t: 'time', value: 0.5 });
  const tm = await Bc.wait('time');
  ok(Math.abs(tm.value - 0.5) < 0.01, 'seul l\'hôte change l\'heure');

  // --- un 3e joueur voit les éditions existantes
  const C = client(); await C.open;
  C.send({ t: 'hello', v: PROTOCOL_VERSION, action: 'join', name: 'Chloé', code: wa.code.replace('-', '').toLowerCase() });
  const wc = await C.wait('welcome');
  ok(wc.edits.some(([x, y, z, id]) => x === gx && y === gy && z === gz && id === B.AIR), 'nouvel arrivant : éditions synchronisées');
  C.ws.close();
  await A.wait('leave', (m) => m.id === wc.id);
  ok(true, 'départ notifié');

  // --- migration d'hôte
  A.ws.close();
  const host = await Bc.wait('host');
  ok(host.id === wb.id, 'hôte transféré quand l\'hôte part');

  // --- erreurs explicites
  const D = client(); await D.open;
  D.send({ t: 'hello', v: PROTOCOL_VERSION, action: 'join', name: 'X', code: 'ZZZ-ZZZ' });
  const err = await D.wait('error');
  ok(err.code === 'ROOM_NOT_FOUND' && /n'existe pas/.test(err.message), 'salle inexistante : erreur claire');
  ok((await D.closed) === 4004, 'socket fermée (4004)');
  const E = client(); await E.open;
  E.send({ t: 'hello', v: PROTOCOL_VERSION, action: 'join', name: 'X', code: 'AB1-0OL' });
  ok((await E.wait('error')).code === 'BAD_CODE', 'code mal formé refusé');
  const F = client(); await F.open;
  F.send({ t: 'hello', v: 999, action: 'create', name: 'X' });
  ok((await F.wait('error')).code === 'BAD_VERSION', 'version incompatible refusée');

  // --- salle pleine
  const many = [];
  for (let i = 0; i < 11; i++) { const c = client(); await c.open; c.send({ t: 'hello', v: PROTOCOL_VERSION, action: 'join', name: `P${i}`, code: wa.code }); many.push(c); }
  await Promise.all(many.map((c) => c.wait('welcome')));
  const G = client(); await G.open;
  G.send({ t: 'hello', v: PROTOCOL_VERSION, action: 'join', name: 'Trop', code: wa.code });
  ok((await G.wait('error')).code === 'ROOM_FULL', 'salle pleine (12 joueurs max)');
  for (const c of many) c.ws.close();
  Bc.ws.close();
} catch (e) {
  failures++;
  console.error('  ✘ Exception :', e.message);
} finally {
  srv.kill();
}
console.log(failures ? `\n${failures} échec(s)` : '\nServeur : tous les tests passent ✔');
process.exit(failures ? 1 : 0);
