// =============================================================================
//  Modèle d'inventaire : 36 emplacements (0..8 = barre rapide, 9..35 = sac).
//  Une pile = { id, count, dmg } (dmg = usure pour les outils).
// =============================================================================
import { maxStack, ITEMS } from './items.js';

export class Inventory {
  constructor() {
    this.slots = new Array(36).fill(null);
    this.selected = 0;
    this.listeners = new Set();
  }
  onChange(fn) { this.listeners.add(fn); }
  changed() { for (const fn of this.listeners) fn(); }

  get held() { return this.slots[this.selected]; }
  get heldId() { return this.slots[this.selected]?.id ?? 0; }

  /** Ajoute des objets ; renvoie le reste qui n'a pas pu être stocké. */
  add(id, count = 1, silent = false) {
    const ms = maxStack(id);
    // compléter les piles existantes (barre rapide d'abord)
    for (let i = 0; i < 36 && count > 0; i++) {
      const s = this.slots[i];
      if (s && s.id === id && s.count < ms) { const k = Math.min(ms - s.count, count); s.count += k; count -= k; }
    }
    for (let i = 0; i < 36 && count > 0; i++) {
      if (!this.slots[i]) { const k = Math.min(ms, count); this.slots[i] = { id, count: k, dmg: 0 }; count -= k; }
    }
    if (!silent) this.changed();
    return count;
  }

  count(id) { let n = 0; for (const s of this.slots) if (s && s.id === id) n += s.count; return n; }

  consumeHeld(n = 1) {
    const s = this.slots[this.selected];
    if (!s) return false;
    s.count -= n;
    if (s.count <= 0) this.slots[this.selected] = null;
    this.changed();
    return true;
  }

  /** Use d'un outil ; renvoie true si l'outil se casse. */
  damageHeld(amount = 1) {
    const s = this.slots[this.selected];
    if (!s) return false;
    const def = ITEMS[s.id];
    if (!def || !def.durability) return false;
    s.dmg = (s.dmg || 0) + amount;
    if (s.dmg >= def.durability) { this.slots[this.selected] = null; this.changed(); return true; }
    this.changed();
    return false;
  }

  clear() { this.slots.fill(null); this.changed(); }
  serialize() { return this.slots.map((s) => (s ? [s.id, s.count, s.dmg || 0] : null)); }
  load(arr) {
    if (!Array.isArray(arr)) return;
    this.slots = arr.slice(0, 36).map((s) => (s ? { id: s[0], count: s[1], dmg: s[2] || 0 } : null));
    while (this.slots.length < 36) this.slots.push(null);
    this.changed();
  }
}
