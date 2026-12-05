// =============================================================================
//  Protocole réseau partagé client / serveur (messages JSON sur WebSocket).
//
//  Client -> Serveur
//    hello   { v, name, action:'create'|'join', code?, seed?, mode? }
//    state   { p:[x,y,z], r:[yaw,pitch], f:flags, h:heldId }        (~15 Hz)
//    block   { x, y, z, id, prev, seq }                             (édition)
//    chat    { text }
//    action  { a:'swing' }
//    time    { value }                                              (hôte : /time)
//    ping    { ts }
//
//  Serveur -> Client
//    welcome { id, name, color, code, seed, mode, hostId, players[], edits[[x,y,z,id]...], chat[], time, serverNow }
//    error   { code, message }
//    join    { player }            leave { id, name }       host { id }
//    states  { list:[[id,x,y,z,yaw,pitch,flags,held]...] }   (tick 20 Hz)
//    block   { x, y, z, id, by }   blockAck { seq }   blockReject { seq, x, y, z, id }
//    chat    { id?, name, text, ts, sys? }
//    action  { id, a }             time { value, at }        pong { ts }
// =============================================================================
export const PROTOCOL_VERSION = 1;
export const MAX_NAME = 16;
export const MAX_CHAT = 200;
export const MAX_PLAYERS = 12;
export const STATE_HZ = 15;
export const TICK_HZ = 20;
export const DAY_LENGTH_SEC = 20 * 60;

// Alphabet sans caractères ambigus (pas de I, L, O, 0, 1)
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{3}-[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{3}$/;

export function generateRoomCode(rnd = Math.random) {
  let s = '';
  for (let i = 0; i < 6; i++) s += CODE_ALPHABET[Math.floor(rnd() * CODE_ALPHABET.length)];
  return `${s.slice(0, 3)}-${s.slice(3)}`;
}

/** Normalise une saisie libre ("a7k 9m2", "a7k9m2") -> "A7K-9M2". */
export function normalizeRoomCode(raw) {
  const s = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  return s.length > 3 ? `${s.slice(0, 3)}-${s.slice(3)}` : s;
}

export const isValidRoomCode = (code) => CODE_RE.test(code);

/** Explique pourquoi un code est invalide (message utilisateur). */
export function roomCodeProblem(code) {
  const raw = code.replace('-', '');
  if (raw.length < 6) return `Le code doit contenir 6 caractères (ex. A7K-9M2) — ${raw.length}/6.`;
  const bad = [...raw].filter((c) => !CODE_ALPHABET.includes(c));
  if (bad.length) return `Caractère(s) non valide(s) : ${[...new Set(bad)].join(' ')} (les lettres I, L, O et les chiffres 0, 1 ne sont jamais utilisés).`;
  return null;
}

export function sanitizeName(name) {
  const s = String(name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, MAX_NAME);
  return s || 'Joueur';
}

export function sanitizeChat(text) {
  return String(text || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, MAX_CHAT);
}

export const FLAG = { SNEAK: 1, FLY: 2, SWIM: 4, GROUND: 8, SPRINT: 16 };

export const ERRORS = {
  ROOM_NOT_FOUND: "Cette salle n'existe pas (ou a expiré). Vérifiez le code.",
  ROOM_FULL: 'La salle est pleine.',
  BAD_CODE: 'Code de salle invalide.',
  BAD_VERSION: 'Version du jeu incompatible avec le serveur. Rechargez la page.',
  BAD_REQUEST: 'Requête invalide.',
  RATE_LIMIT: 'Trop de messages envoyés, ralentissez.'
};
