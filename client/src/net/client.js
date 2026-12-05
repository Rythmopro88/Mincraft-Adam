// =============================================================================
//  Client réseau WebSocket : connexion par code de salle, états, reconnexion
//  automatique, mesure de latence, file d'éditions en attente d'accusé.
// =============================================================================
import { PROTOCOL_VERSION, ERRORS } from '../../../shared/protocol.js';

export class NetClient {
  constructor() {
    this.ws = null;
    this.status = 'idle';     // idle | connecting | connected | reconnecting | closed
    this.handlers = new Map();
    this.id = null; this.code = null; this.name = ''; this.hostId = null;
    this.seq = 1;
    this.pending = new Map(); // seq -> édition
    this.rtt = 0;
    this.intentionalClose = false;
    this.retries = 0;
  }

  on(type, fn) { if (!this.handlers.has(type)) this.handlers.set(type, new Set()); this.handlers.get(type).add(fn); }
  emit(type, data) { this.handlers.get(type)?.forEach((fn) => fn(data)); }
  setStatus(s, detail) { this.status = s; this.emit('status', { status: s, detail }); }
  get connected() { return this.status === 'connected'; }
  get isHost() { return this.id && this.id === this.hostId; }

  url() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    return `${proto}://${location.host}/ws`; // même origine (proxy Vite en dev)
  }

  /** Ouvre la connexion et effectue le "hello". Résout avec le message welcome. */
  connect(action, { name, code, seed, mode } = {}, isRetry = false) {
    this.close(true);
    this.intentionalClose = false;
    if (!isRetry) { this.userClosed = false; this.retries = 0; }
    this.name = name;
    this.setStatus(this.retries ? 'reconnecting' : 'connecting');
    return new Promise((resolve, reject) => {
      let settled = false;
      let ws;
      try { ws = new WebSocket(this.url()); } catch (e) { reject({ code: 'NETWORK', message: 'Impossible d\'ouvrir la connexion.' }); return; }
      this.ws = ws;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.intentionalClose = true;
        ws.close();
        this.setStatus('closed');
        reject({ code: 'TIMEOUT', message: 'Le serveur ne répond pas (délai dépassé).' });
      }, 8000);
      ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, action, name, code, seed, mode }));
      ws.onmessage = (ev) => {
        if (this.ws !== ws) return;
        let m;
        try { m = JSON.parse(ev.data); } catch { return; }
        if (m.t === 'welcome') {
          clearTimeout(timeout);
          this.id = m.id; this.code = m.code; this.hostId = m.hostId; this.name = m.name;
          this.retries = 0;
          this.setStatus('connected');
          this.startPing();
          if (!settled) { settled = true; resolve(m); }
          this.emit('welcome', m);
          return;
        }
        if (m.t === 'error') {
          clearTimeout(timeout);
          this.intentionalClose = true;
          if (!settled) { settled = true; reject({ code: m.code, message: m.message || ERRORS[m.code] || m.code }); }
          else this.emit('error', m);
          return;
        }
        this.dispatch(m);
      };
      ws.onerror = () => {};
      ws.onclose = () => {
        clearTimeout(timeout);
        if (this.ws !== ws) return; // ancienne socket remplacée
        this.stopPing();
        if (!settled) {
          settled = true;
          this.setStatus('closed');
          reject({ code: 'NETWORK', message: 'Connexion au serveur impossible. Le serveur est-il lancé (npm start / npm run dev) ?' });
          return;
        }
        if (this.intentionalClose) { this.setStatus('closed'); return; }
        this.tryReconnect();
      };
    });
  }

  tryReconnect() {
    if (!this.code || this.retries >= 6) { this.setStatus('closed', 'lost'); this.emit('lost'); return; }
    this.retries++;
    const delay = Math.min(8000, 500 * 2 ** this.retries);
    this.setStatus('reconnecting', { attempt: this.retries, delay });
    setTimeout(() => {
      if (this.userClosed) return;
      this.connect('join', { name: this.name.replace(/#\d+$/, ''), code: this.code }, true)
        .then(() => this.emit('reconnected'))
        .catch(() => this.tryReconnect());
    }, delay);
  }

  dispatch(m) {
    switch (m.t) {
      case 'pong': this.rtt = performance.now() - m.ts; break;
      case 'host': this.hostId = m.id; this.emit('host', m); break;
      case 'blockAck': this.pending.delete(m.seq); break;
      case 'blockReject': {
        const p = this.pending.get(m.seq);
        this.pending.delete(m.seq);
        this.emit('blockReject', { ...m, pending: p });
        break;
      }
      default: this.emit(m.t, m);
    }
  }

  send(obj) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }

  sendBlock(x, y, z, id, prev, meta) {
    const seq = this.seq++;
    this.pending.set(seq, { x, y, z, id, prev, ...meta });
    this.send({ t: 'block', x, y, z, id, prev, seq });
  }

  startPing() {
    this.stopPing();
    this.pingTimer = setInterval(() => this.send({ t: 'ping', ts: performance.now() }), 3000);
    this.send({ t: 'ping', ts: performance.now() });
  }
  stopPing() { clearInterval(this.pingTimer); }

  close(silent = false) {
    this.intentionalClose = true;
    this.stopPing();
    if (this.ws) { const old = this.ws; this.ws = null; try { old.close(); } catch { /* ignore */ } }
    this.pending.clear();
    if (!silent) { this.userClosed = true; this.setStatus('idle'); this.code = null; this.id = null; }
  }
}

/** Vérifie l'existence d'une salle (API HTTP légère). */
export async function checkRoom(code) {
  try {
    const r = await fetch(`/api/room/${encodeURIComponent(code)}`);
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}
