// =============================================================================
//  Chat multijoueur (Entrée / T) + commandes locales (/aide, /time, /seed…).
// =============================================================================
import { escapeHtml } from './hud.js';

const $ = (id) => document.getElementById(id);

export class Chat {
  constructor({ onSend, onOpenChange }) {
    this.onSend = onSend;
    this.onOpenChange = onOpenChange;
    this.root = $('chat');
    this.log = $('chat-log');
    this.input = $('chat-input');
    this.isOpen = false;
    this.history = [];
    this.histIdx = -1;
    this.input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        const text = this.input.value.trim();
        if (text) { this.history.unshift(text); this.history = this.history.slice(0, 30); this.onSend(text); }
        this.close();
      } else if (e.key === 'Escape') { e.preventDefault(); this.close(); }
      else if (e.key === 'ArrowUp') { this.histIdx = Math.min(this.history.length - 1, this.histIdx + 1); if (this.history[this.histIdx]) this.input.value = this.history[this.histIdx]; e.preventDefault(); }
      else if (e.key === 'ArrowDown') { this.histIdx = Math.max(-1, this.histIdx - 1); this.input.value = this.history[this.histIdx] || ''; e.preventDefault(); }
    });
    this.input.addEventListener('keyup', (e) => e.stopPropagation());
  }

  open(prefix = '') {
    if (this.isOpen) return;
    this.isOpen = true;
    this.histIdx = -1;
    this.root.classList.add('open');
    this.input.classList.remove('hidden');
    this.input.value = prefix;
    setTimeout(() => this.input.focus(), 0);
    this.log.scrollTop = this.log.scrollHeight;
    this.onOpenChange?.(true);
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.root.classList.remove('open');
    this.input.classList.add('hidden');
    this.input.blur();
    this.onOpenChange?.(false);
  }

  add(name, text, { color = '#9ad0ff', sys = false } = {}) {
    const el = document.createElement('div');
    el.className = `msg${sys ? ' sys' : ''}`;
    el.innerHTML = sys ? escapeHtml(text) : `<span class="n" style="color:${color}">${escapeHtml(name)}</span> : ${escapeHtml(text)}`;
    this.log.appendChild(el);
    while (this.log.children.length > 80) this.log.firstChild.remove();
    this.log.scrollTop = this.log.scrollHeight;
    setTimeout(() => el.classList.add('faded'), 9000);
  }

  clear() { this.log.innerHTML = ''; }
}
