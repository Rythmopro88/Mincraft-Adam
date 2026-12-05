// =============================================================================
//  Menu principal : onglets Solo / Multijoueur / Paramètres / Commandes.
//  - "Créer une partie" : code court lisible + copie + lien d'invitation.
//  - "Rejoindre avec un code" : formatage auto, validation, vérification
//    d'existence de la salle (API HTTP), états de connexion explicites.
// =============================================================================
import { normalizeRoomCode, isValidRoomCode, roomCodeProblem, MAX_PLAYERS } from '../../../shared/protocol.js';
import { checkRoom } from '../net/client.js';
import { escapeHtml } from './hud.js';

const $ = (id) => document.getElementById(id);

/** Graine : vide = aléatoire, nombre = tel quel, texte = hachage FNV-1a. */
export function parseSeed(str) {
  const s = String(str || '').trim();
  if (!s) return Math.floor(Math.random() * 2 ** 31);
  if (/^-?\d+$/.test(s)) return Number(BigInt.asUintN(32, BigInt(s)));
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

export function inviteLink(code) {
  return `${location.origin}${location.pathname}?join=${encodeURIComponent(code)}`;
}

/** Copie dans le presse-papiers (avec repli pour les contextes non sécurisés). */
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* repli */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

export class Menu {
  /**
   * @param {object} o
   * @param {object} o.settings
   * @param {(opts:{seed:number, creative:boolean})=>void} o.onSolo
   * @param {()=>void} o.onContinue
   * @param {(opts:{seed:number|undefined, mode:string})=>void} o.onCreate
   * @param {()=>void} o.onEnterCreated
   * @param {(code:string)=>void} o.onJoin
   * @param {(text:string, ok:boolean)=>void} o.onCopy
   */
  constructor(o) {
    this.o = o;
    this.root = $('menu');
    this.busy = false;
    this.createdCode = null;

    // Onglets
    this.root.querySelectorAll('.tabs .tab').forEach((b) => b.addEventListener('click', () => this.showTab(b.dataset.tab)));

    // Pseudo
    const name = $('name-input');
    name.value = o.settings.name || `Explorateur${Math.floor(Math.random() * 90 + 10)}`;
    o.settings.name = name.value;
    name.addEventListener('input', () => { o.settings.name = name.value.trim(); o.onNameChange?.(); });

    // Solo
    $('btn-new-world').addEventListener('click', () => {
      if (o.hasSave() && !confirm('Créer un nouveau monde remplacera votre sauvegarde actuelle. Continuer ?')) return;
      o.onSolo({ seed: parseSeed($('seed-input').value), creative: $('mode-select').value === 'creative' });
    });
    $('btn-continue').addEventListener('click', () => o.onContinue());
    this.refreshContinue();

    // Créer
    $('btn-create').addEventListener('click', () => {
      if (this.busy) return;
      const raw = $('mp-seed').value.trim();
      o.onCreate({ seed: raw ? parseSeed(raw) : undefined, mode: $('mp-mode').value });
    });
    $('btn-created-copy').addEventListener('click', async () => o.onCopy('Code copié !', await copyText(this.createdCode)));
    $('btn-created-link').addEventListener('click', async () => o.onCopy("Lien d'invitation copié !", await copyText(inviteLink(this.createdCode))));
    $('btn-created-enter').addEventListener('click', () => o.onEnterCreated());

    // Rejoindre
    const ji = $('join-input');
    ji.addEventListener('input', () => {
      const v = normalizeRoomCode(ji.value);
      if (ji.value !== v) ji.value = v;
      this.validateJoin();
    });
    ji.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !$('btn-join').disabled) $('btn-join').click(); });
    $('btn-join').addEventListener('click', () => {
      if (this.busy) return;
      const code = normalizeRoomCode(ji.value);
      if (!isValidRoomCode(code)) return this.validateJoin();
      o.onJoin(code);
    });

    // Lien d'invitation ?join=CODE
    const params = new URLSearchParams(location.search);
    const j = params.get('join');
    if (j) {
      this.showTab('multi');
      ji.value = normalizeRoomCode(j);
      this.validateJoin();
      setTimeout(() => ji.focus(), 50);
    }
  }

  refreshContinue() { $('btn-continue').classList.toggle('hidden', !this.o.hasSave()); }

  showTab(tab) {
    this.root.querySelectorAll('.tabs .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    for (const t of ['solo', 'multi', 'settings', 'controls']) $(`tab-${t}`).classList.toggle('hidden', t !== tab);
    // Le panneau de paramètres a pu être déplacé dans le menu pause
    if (tab === 'settings') $('tab-settings').appendChild($('settings-panel'));
  }

  show() { this.root.classList.remove('hidden'); this.refreshContinue(); this.setBusy(false); }
  hide() { this.root.classList.add('hidden'); }

  setBusy(b) {
    this.busy = b;
    $('btn-create').disabled = b;
    $('btn-created-enter').disabled = b;
    if (b) $('btn-join').disabled = true; else this.validateJoin();
  }

  /** Affiche l'état de connexion. type : info | ok | err */
  setStatus(type, text, spinner = false) {
    const el = $('mp-status');
    if (!type) { el.classList.add('hidden'); return; }
    el.className = `status ${type}`;
    el.innerHTML = `${spinner ? '<span class="spin"></span>' : ''}${escapeHtml(text)}`;
  }

  showCreated(code) {
    this.createdCode = code;
    $('created-code').textContent = code;
    $('created-box').classList.remove('hidden');
  }

  hideCreated() { this.createdCode = null; $('created-box').classList.add('hidden'); }

  validateJoin() {
    const ji = $('join-input'), hint = $('join-check'), btn = $('btn-join');
    const code = normalizeRoomCode(ji.value);
    clearTimeout(this.checkTimer);
    ji.classList.remove('ok', 'bad');
    hint.className = 'hint';
    if (!code) { hint.textContent = ''; btn.disabled = true; return; }
    const problem = roomCodeProblem(code);
    if (problem) {
      const incomplete = code.replace('-', '').length < 6;
      hint.textContent = problem;
      if (!incomplete) { hint.classList.add('bad'); ji.classList.add('bad'); }
      btn.disabled = true;
      return;
    }
    hint.textContent = 'Vérification de la salle…';
    btn.disabled = this.busy;
    this.checkTimer = setTimeout(async () => {
      const info = await checkRoom(code);
      if (normalizeRoomCode(ji.value) !== code) return; // saisie modifiée entre-temps
      if (!info) { hint.textContent = 'Serveur injoignable — vous pouvez tout de même essayer.'; hint.classList.add('bad'); return; }
      if (!info.exists) {
        hint.textContent = "Aucune salle active avec ce code (elle a peut-être expiré)."; hint.classList.add('bad'); ji.classList.add('bad');
        btn.disabled = true;
      } else if (info.players >= (info.max || MAX_PLAYERS)) {
        hint.textContent = `Salle pleine (${info.players}/${info.max}).`; hint.classList.add('bad'); btn.disabled = true;
      } else {
        hint.textContent = `✔ Salle trouvée · ${info.players}/${info.max} joueur(s) connecté(s)`; hint.classList.add('ok'); ji.classList.add('ok');
        btn.disabled = this.busy;
      }
    }, 250);
  }
}

/** Relie les contrôles de paramètres (menu + pause) à l'objet settings. */
export function bindSettings(settings, onChange) {
  const ranges = [
    ['s-rd', 'renderDistance', 'v-rd', (v) => `${v} chunks`],
    ['s-fov', 'fov', 'v-fov', (v) => `${v}°`],
    ['s-sens', 'sensitivity', 'v-sens', (v) => `×${v.toFixed(2)}`],
    ['s-vol', 'volume', 'v-vol', (v) => `${Math.round(v * 100)} %`],
    ['s-scale', 'renderScale', 'v-scale', (v) => `${Math.round(v * 100)} %`]
  ];
  for (const [id, key, label, fmt] of ranges) {
    const el = $(id);
    el.value = settings[key];
    $(label).textContent = fmt(Number(settings[key]));
    el.addEventListener('input', () => {
      settings[key] = Number(el.value);
      $(label).textContent = fmt(settings[key]);
      onChange(key);
    });
  }
  const sh = $('s-shadows');
  sh.value = String(settings.shadows);
  sh.addEventListener('change', () => { settings.shadows = Number(sh.value); onChange('shadows'); });
  for (const [id, key] of [['s-bloom', 'bloom'], ['s-fxaa', 'fxaa'], ['s-clouds', 'clouds'], ['s-bob', 'viewBobbing']]) {
    const el = $(id);
    el.checked = !!settings[key];
    el.addEventListener('change', () => { settings[key] = el.checked; onChange(key); });
  }
}
