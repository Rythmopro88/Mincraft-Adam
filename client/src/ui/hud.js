// =============================================================================
//  HUD : barre rapide, nom de l'objet, toasts, debug, badge de salle, joueurs.
// =============================================================================
import { itemLabel, ITEMS } from '../core/items.js';

const $ = (id) => document.getElementById(id);

/** Remplit un élément .slot avec l'icône + quantité + usure d'une pile. */
export function renderSlot(el, stack, icons, keyLabel) {
  el.innerHTML = '';
  if (keyLabel) { const k = document.createElement('span'); k.className = 'key'; k.textContent = keyLabel; el.appendChild(k); }
  if (!stack) return;
  const img = document.createElement('img');
  img.src = icons.iconURL(stack.id);
  img.alt = itemLabel(stack.id);
  img.draggable = false;
  el.appendChild(img);
  if (stack.count > 1) { const c = document.createElement('span'); c.className = 'count'; c.textContent = stack.count; el.appendChild(c); }
  const def = ITEMS[stack.id];
  if (def?.durability && stack.dmg > 0) {
    const r = 1 - stack.dmg / def.durability;
    const d = document.createElement('div'); d.className = 'dura';
    const i = document.createElement('i'); i.style.width = `${r * 100}%`; i.style.background = `hsl(${r * 120}, 80%, 50%)`;
    d.appendChild(i); el.appendChild(d);
  }
}

export class Hud {
  constructor(inventory, icons) {
    this.inv = inventory;
    this.icons = icons;
    this.hotbar = $('hotbar');
    this.slots = [];
    for (let i = 0; i < 9; i++) { const s = document.createElement('div'); s.className = 'slot'; this.hotbar.appendChild(s); this.slots.push(s); }
    this.itemName = $('item-name');
    this.nameTimer = 0;
    this.lastSelected = -1;
    inventory.onChange(() => this.renderHotbar());
  }

  renderHotbar() {
    for (let i = 0; i < 9; i++) {
      renderSlot(this.slots[i], this.inv.slots[i], this.icons, String(i + 1));
      this.slots[i].classList.toggle('sel', i === this.inv.selected);
    }
    if (this.inv.selected !== this.lastSelected) {
      this.lastSelected = this.inv.selected;
      const s = this.inv.held;
      this.itemName.textContent = s ? itemLabel(s.id) : '';
      this.itemName.classList.add('show');
      clearTimeout(this.nameTimer);
      this.nameTimer = setTimeout(() => this.itemName.classList.remove('show'), 1600);
    }
  }

  toast(msg, type = '', ms = 2600) {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    $('toasts').appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, ms);
    const all = $('toasts').children;
    if (all.length > 4) all[0].remove();
  }

  setDebug(html) { $('debug').innerHTML = html; }
  showDebug(on) { $('debug').classList.toggle('hidden', !on); }

  setRoom(code, players, ping, warn) {
    const badge = $('room-badge');
    if (!code) { badge.classList.add('hidden'); $('players-list').classList.add('hidden'); return; }
    badge.classList.remove('hidden');
    badge.classList.toggle('warn', !!warn);
    $('room-code').textContent = code;
    $('room-players').textContent = `${players} 👤`;
    $('room-ping').textContent = ping ? `${Math.round(ping)} ms` : '';
  }

  setPlayers(list) {
    const el = $('players-list');
    if (!list) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    el.innerHTML = list.map((p) => `<div class="p"><span class="sw" style="background:${p.color}"></span>${escapeHtml(p.name)}${p.host ? ' <span class="muted">(hôte)</span>' : ''}${p.me ? ' <span class="muted">(vous)</span>' : ''}</div>`).join('');
  }

  setMode(text) {
    const el = $('mode-pill');
    el.classList.toggle('hidden', !text);
    el.textContent = text || '';
  }

  connBanner(text) {
    const el = $('conn-banner');
    el.classList.toggle('hidden', !text);
    el.textContent = text || '';
  }
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
