// =============================================================================
//  Interface d'inventaire : sac 27 + barre rapide 9, grille d'artisanat 2x2
//  (inventaire) ou 3x3 (établi), livre de recettes cliquable, palette créative.
//  Interaction : clic = prendre/poser/échanger, clic droit = une unité / moitié,
//  Maj+clic = transfert rapide.
// =============================================================================
import { findRecipe, RECIPES, recipeSize, recipeIngredients, tagMatches, itemLabel, maxStack, CREATIVE_LIST } from '../core/items.js';
import { renderSlot } from './hud.js';

const $ = (id) => document.getElementById(id);

export class InventoryUI {
  /**
   * @param {import('../core/inventory.js').Inventory} inv
   * @param {{iconURL:(id:number)=>string}} icons
   * @param {{onCraft?:Function, onClick?:Function}} hooks
   */
  constructor(inv, icons, hooks = {}) {
    this.inv = inv;
    this.icons = icons;
    this.hooks = hooks;
    this.root = $('inventory');
    this.isOpen = false;
    this.n = 2;                       // taille de la grille d'artisanat
    this.grid = new Array(9).fill(null);
    this.cursor = null;               // pile tenue par la souris
    this.creative = false;
    this.cursorEl = $('cursor-stack');
    this.tooltip = $('tooltip');

    // Emplacements d'inventaire (9..35 = sac, 0..8 = barre)
    this.mainEls = []; this.hotEls = [];
    for (let i = 9; i < 36; i++) this.mainEls.push(this.makeSlot($('inv-main'), 'inv', i));
    for (let i = 0; i < 9; i++) this.hotEls.push(this.makeSlot($('inv-hotbar'), 'inv', i));
    this.resultEl = $('craft-result');
    this.bindSlot(this.resultEl, 'result', 0);

    // Onglets recettes / créatif
    this.root.querySelectorAll('.inv-right .tab').forEach((b) => b.addEventListener('click', () => this.showTab(b.dataset.tab)));

    document.addEventListener('mousemove', (e) => {
      if (!this.isOpen) return;
      this.mouse = [e.clientX, e.clientY];
      this.cursorEl.style.left = `${e.clientX}px`; this.cursorEl.style.top = `${e.clientY}px`;
      this.tooltip.style.left = `${e.clientX + 14}px`; this.tooltip.style.top = `${e.clientY + 14}px`;
    });
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
    inv.onChange(() => { if (this.isOpen) this.render(); });
  }

  makeSlot(parent, kind, index) {
    const el = document.createElement('div');
    el.className = 'slot';
    parent.appendChild(el);
    this.bindSlot(el, kind, index);
    return el;
  }

  bindSlot(el, kind, index) {
    el.addEventListener('mousedown', (e) => { e.preventDefault(); this.click(kind, index, e.button, e.shiftKey); });
    el.addEventListener('mouseenter', () => this.hover(kind, index));
    el.addEventListener('mouseleave', () => this.tooltip.classList.add('hidden'));
  }

  // ------------------------------------------------------------ ouverture
  open(gridSize, creative) {
    this.n = gridSize;
    this.creative = creative;
    this.isOpen = true;
    const g = $('craft-grid');
    g.className = gridSize === 3 ? 'grid3' : 'grid2';
    g.innerHTML = '';
    this.gridEls = [];
    for (let i = 0; i < gridSize * gridSize; i++) this.gridEls.push(this.makeSlot(g, 'grid', i));
    $('craft-title').textContent = gridSize === 3 ? 'Établi (3×3)' : 'Artisanat (2×2)';
    $('tab-creative').classList.toggle('hidden', !creative);
    this.showTab(creative ? 'creative' : 'recipes');
    this.root.classList.remove('hidden');
    this.render();
  }

  /** Ferme et rend au sac le contenu de la grille et du curseur. */
  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    for (let i = 0; i < 9; i++) if (this.grid[i]) { this.giveBack(this.grid[i]); this.grid[i] = null; }
    if (this.cursor) { this.giveBack(this.cursor); this.cursor = null; }
    this.root.classList.add('hidden');
    this.cursorEl.classList.add('hidden');
    this.tooltip.classList.add('hidden');
    this.inv.changed();
  }

  giveBack(stack) {
    if (stack.dmg) { // outil usé : chercher un emplacement vide
      const i = this.inv.slots.findIndex((s) => !s);
      if (i >= 0) this.inv.slots[i] = stack;
      return;
    }
    this.inv.add(stack.id, stack.count, true);
  }

  showTab(tab) {
    this.root.querySelectorAll('.inv-right .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $('recipe-book').classList.toggle('hidden', tab !== 'recipes');
    $('creative-palette').classList.toggle('hidden', tab !== 'creative');
    if (tab === 'creative') this.renderPalette();
    else this.renderRecipes();
  }

  // ------------------------------------------------------------ accès piles
  get(kind, i) { return kind === 'inv' ? this.inv.slots[i] : kind === 'grid' ? this.grid[i] : null; }
  set(kind, i, v) { if (kind === 'inv') this.inv.slots[i] = v; else if (kind === 'grid') this.grid[i] = v; }

  currentRecipe() {
    const ids = this.grid.slice(0, this.n * this.n).map((s) => (s ? s.id : 0));
    return findRecipe(ids, this.n);
  }

  // ------------------------------------------------------------ interactions
  click(kind, i, button, shift) {
    this.hooks.onClick?.();
    if (kind === 'result') return this.takeResult(shift);
    const s = this.get(kind, i);
    const c = this.cursor;

    if (shift && s) { this.quickMove(kind, i); return this.after(); }

    if (button === 2) {
      if (!c && s) { // prendre la moitié
        const half = Math.ceil(s.count / 2);
        this.cursor = { ...s, count: half };
        s.count -= half;
        if (s.count <= 0) this.set(kind, i, null);
      } else if (c && (!s || (s.id === c.id && s.count < maxStack(s.id) && !s.dmg && !c.dmg))) { // poser une unité
        if (!s) this.set(kind, i, { ...c, count: 1 }); else s.count++;
        c.count--;
        if (c.count <= 0) this.cursor = null;
      }
      return this.after();
    }

    if (!c) { if (s) { this.cursor = s; this.set(kind, i, null); } }
    else if (!s) { this.set(kind, i, c); this.cursor = null; }
    else if (s.id === c.id && !s.dmg && !c.dmg) {
      const k = Math.min(maxStack(s.id) - s.count, c.count);
      s.count += k; c.count -= k;
      if (c.count <= 0) this.cursor = null;
    } else { this.set(kind, i, c); this.cursor = s; }
    this.after();
  }

  /** Maj+clic : barre <-> sac, grille -> inventaire. */
  quickMove(kind, i) {
    const s = this.get(kind, i);
    let range;
    if (kind === 'grid') range = [...Array(36).keys()];
    else range = i < 9 ? [...Array(27).keys()].map((k) => k + 9) : [...Array(9).keys()];
    const ms = maxStack(s.id);
    if (!s.dmg) for (const j of range) {
      const t = this.inv.slots[j];
      if (t && t.id === s.id && t.count < ms && !t.dmg) { const k = Math.min(ms - t.count, s.count); t.count += k; s.count -= k; if (!s.count) break; }
    }
    if (s.count) for (const j of range) if (!this.inv.slots[j]) { this.inv.slots[j] = { ...s }; s.count = 0; break; }
    if (s.count <= 0) this.set(kind, i, null);
  }

  takeResult(shift) {
    let r = this.currentRecipe();
    if (!r) return;
    let crafted = 0;
    do {
      if (shift) {
        if (this.inv.add(r.out, r.count, true) > 0) break; // inventaire plein (le reste est perdu : rare)
      } else {
        const c = this.cursor;
        if (c && (c.id !== r.out || c.count + r.count > maxStack(r.out))) break;
        if (c) c.count += r.count; else this.cursor = { id: r.out, count: r.count, dmg: 0 };
      }
      for (let k = 0; k < this.n * this.n; k++) {
        const g = this.grid[k];
        if (g) { g.count--; if (g.count <= 0) this.grid[k] = null; }
      }
      crafted++;
      r = shift ? this.currentRecipe() : null;
    } while (r && crafted < 64);
    if (crafted) this.hooks.onCraft?.();
    this.after();
  }

  after() { this.inv.changed(); this.render(); }

  hover(kind, i) {
    let s = kind === 'result' ? (this.currentRecipe() ? { id: this.currentRecipe().out } : null) : this.get(kind, i);
    if (kind === 'palette') s = { id: i };
    if (!s) { this.tooltip.classList.add('hidden'); return; }
    this.tooltip.textContent = itemLabel(s.id);
    this.tooltip.classList.remove('hidden');
  }

  // ------------------------------------------------------------ rendu
  render() {
    if (!this.isOpen) return;
    for (let k = 0; k < 27; k++) renderSlot(this.mainEls[k], this.inv.slots[k + 9], this.icons);
    for (let k = 0; k < 9; k++) renderSlot(this.hotEls[k], this.inv.slots[k], this.icons);
    for (let k = 0; k < this.n * this.n; k++) renderSlot(this.gridEls[k], this.grid[k], this.icons);
    const r = this.currentRecipe();
    renderSlot(this.resultEl, r ? { id: r.out, count: r.count } : null, this.icons);
    if (this.cursor) {
      this.cursorEl.classList.remove('hidden');
      renderSlot(this.cursorEl, this.cursor, this.icons);
      if (this.mouse) { this.cursorEl.style.left = `${this.mouse[0]}px`; this.cursorEl.style.top = `${this.mouse[1]}px`; }
    } else this.cursorEl.classList.add('hidden');
    if (!$('recipe-book').classList.contains('hidden')) this.renderRecipes();
  }

  /** Nombre d'objets correspondant à une clé de recette (id ou tag) dans le sac + grille. */
  available(key) {
    let n = 0;
    for (const s of [...this.inv.slots, ...this.grid]) if (s && tagMatches(key, s.id)) n += s.count;
    return n;
  }

  renderRecipes() {
    const book = $('recipe-book');
    const list = RECIPES.filter((r) => recipeSize(r) <= this.n);
    // Les recettes réalisables d'abord
    const rows = list.map((r) => {
      const ing = recipeIngredients(r);
      const ok = this.creative || ing.every((g) => this.available(g.key) >= g.n);
      return { r, ing, ok };
    }).sort((a, b) => b.ok - a.ok);
    const sig = rows.map((x) => `${x.r.out}${x.ok}`).join('|') + this.n;
    if (sig === this.lastRecipeSig) return;
    this.lastRecipeSig = sig;
    book.innerHTML = '';
    for (const { r, ing, ok } of rows) {
      const el = document.createElement('div');
      el.className = `recipe${ok ? '' : ' na'}`;
      el.innerHTML = `<img class="ic" src="${this.icons.iconURL(r.out)}" alt="">
        <div><div class="nm">${itemLabel(r.out)}${r.count > 1 ? ` ×${r.count}` : ''}</div>
        <div class="ing">${ing.map((g) => `${g.n}× ${g.label}`).join(', ')}</div></div>
        ${recipeSize(r) === 3 ? '<span class="tag">Établi</span>' : ''}`;
      el.addEventListener('click', () => this.autofill(r));
      book.appendChild(el);
    }
  }

  /** Remplit automatiquement la grille avec les ingrédients du sac. */
  autofill(r) {
    this.hooks.onClick?.();
    for (let k = 0; k < 9; k++) if (this.grid[k]) { this.giveBack(this.grid[k]); this.grid[k] = null; }
    const cells = [];
    if (r.items) r.items.forEach((key, k) => cells.push({ pos: k, key }));
    else r.shape.forEach((row, y) => [...row].forEach((ch, x) => { if (ch !== ' ') cells.push({ pos: x + y * this.n, key: r.keys[ch] }); }));
    if (r.items && r.items.length > this.n * this.n) return;
    const takeOne = (key) => {
      for (let i = 0; i < 36; i++) {
        const s = this.inv.slots[i];
        if (s && !s.dmg && tagMatches(key, s.id)) { s.count--; const id = s.id; if (!s.count) this.inv.slots[i] = null; return id; }
      }
      return 0;
    };
    let complete = true;
    for (const c of cells) {
      let id = takeOne(c.key);
      if (!id && this.creative) id = typeof c.key === 'string' ? CREATIVE_LIST.find((x) => tagMatches(c.key, x)) : c.key;
      if (!id) { complete = false; continue; }
      this.grid[c.pos] = { id, count: 1, dmg: 0 };
    }
    if (!complete) this.hooks.onMissing?.();
    this.lastRecipeSig = null;
    this.after();
  }

  renderPalette() {
    const pal = $('creative-palette');
    if (pal.childElementCount) return;
    for (const id of CREATIVE_LIST) {
      const el = document.createElement('div');
      el.className = 'slot';
      renderSlot(el, { id, count: 1 }, this.icons);
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this.hooks.onClick?.();
        if (this.cursor) { this.cursor = null; } // déposer sur la palette = détruire
        else if (e.shiftKey) this.inv.add(id, maxStack(id), true);
        else this.cursor = { id, count: e.button === 2 ? 1 : maxStack(id), dmg: 0 };
        this.after();
      });
      el.addEventListener('mouseenter', () => this.hover('palette', id));
      el.addEventListener('mouseleave', () => this.tooltip.classList.add('hidden'));
      pal.appendChild(el);
    }
  }
}
