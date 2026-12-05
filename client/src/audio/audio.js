// =============================================================================
//  Audio procédural (Web Audio API) — aucun fichier son.
//  Chaque son est synthétisé à la volée avec des variations aléatoires
//  (hauteur, filtre, durée, micro-grains) pour éviter la répétition.
//  Ambiance : vent, oiseaux (jour), grillons (nuit), grotte (bourdon + gouttes),
//  filtre passe-bas sous l'eau.
// =============================================================================
const rand = (a, b) => a + Math.random() * (b - a);

// Profils par famille de matériau
const PROFILES = {
  grass: { type: 'bandpass', f: 2600, q: 0.6, dur: 0.11, grains: 3, gain: 0.5, hp: 900 },
  gravel: { type: 'bandpass', f: 1300, q: 0.8, dur: 0.1, grains: 4, gain: 0.55, hp: 300 },
  sand: { type: 'highpass', f: 2600, q: 0.5, dur: 0.14, grains: 3, gain: 0.4, hp: 1500 },
  snow: { type: 'lowpass', f: 1800, q: 0.7, dur: 0.17, grains: 2, gain: 0.45, hp: 200 },
  stone: { type: 'bandpass', f: 750, q: 1.3, dur: 0.07, grains: 1, gain: 0.7, thump: 140, hp: 150 },
  wood: { type: 'bandpass', f: 420, q: 2.5, dur: 0.08, grains: 1, gain: 0.7, thump: 190, hp: 100 },
  glass: { type: 'highpass', f: 3500, q: 0.8, dur: 0.06, grains: 1, gain: 0.35, ping: 2800, hp: 2000 },
  metal: { type: 'bandpass', f: 1600, q: 3, dur: 0.06, grains: 1, gain: 0.45, ping: 900, hp: 400 },
  wool: { type: 'lowpass', f: 900, q: 0.5, dur: 0.12, grains: 1, gain: 0.5, hp: 80 },
  water: { type: 'lowpass', f: 900, q: 0.8, dur: 0.22, grains: 2, gain: 0.45, bubble: true, hp: 100 }
};

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.volume = 0.8;
    this.underwater = false;
  }

  /** Doit être appelé après une interaction utilisateur (politique autoplay). */
  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    this.uwFilter = ctx.createBiquadFilter();
    this.uwFilter.type = 'lowpass';
    this.uwFilter.frequency.value = 20000;
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -14; this.comp.ratio.value = 4;
    this.master.connect(this.uwFilter).connect(this.comp).connect(ctx.destination);
    this.sfx = ctx.createGain(); this.sfx.connect(this.master);
    this.amb = ctx.createGain(); this.amb.gain.value = 0.9; this.amb.connect(this.master);

    // Tampons de bruit (blanc + rose)
    const len = ctx.sampleRate * 2;
    this.white = ctx.createBuffer(1, len, ctx.sampleRate);
    const w = this.white.getChannelData(0);
    for (let i = 0; i < len; i++) w[i] = Math.random() * 2 - 1;
    this.pink = ctx.createBuffer(1, len, ctx.sampleRate);
    const p = this.pink.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const x = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + x * 0.099046; b1 = 0.963 * b1 + x * 0.2965164; b2 = 0.57 * b2 + x * 1.0526913;
      p[i] = (b0 + b1 + b2 + x * 0.1848) * 0.18;
    }
    this.startAmbience();
  }

  setVolume(v) { this.volume = v; if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05); }

  setUnderwater(on) {
    if (!this.ctx || on === this.underwater) return;
    this.underwater = on;
    this.uwFilter.frequency.setTargetAtTime(on ? 550 : 20000, this.ctx.currentTime, 0.08);
  }

  // ------------------------------------------------------------ primitives
  noiseBurst({ type, f, q, dur, gain, delay = 0, hp = 0, fEnd, buffer, out }) {
    const ctx = this.ctx, t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = buffer || this.white;
    src.playbackRate.value = rand(0.85, 1.15);
    const filt = ctx.createBiquadFilter();
    filt.type = type; filt.frequency.setValueAtTime(f, t); filt.Q.value = q;
    if (fEnd) filt.frequency.exponentialRampToValueAtTime(fEnd, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + Math.min(0.008, dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = src.connect(filt);
    if (hp) { const h = ctx.createBiquadFilter(); h.type = 'highpass'; h.frequency.value = hp; node = node.connect(h); }
    node.connect(g).connect(out || this.sfx);
    src.start(t, Math.random() * 1.5, dur + 0.05);
  }

  tone({ f, fEnd, dur, gain, type = 'sine', delay = 0, out }) {
    const ctx = this.ctx, t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (fEnd) o.frequency.exponentialRampToValueAtTime(fEnd, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out || this.sfx);
    o.start(t); o.stop(t + dur + 0.05);
  }

  material(kind, intensity, lengthMul = 1) {
    if (!this.ctx) return;
    const p = PROFILES[kind] || PROFILES.stone;
    const grains = Math.max(1, Math.round(p.grains * lengthMul * rand(0.7, 1.3)));
    for (let i = 0; i < grains; i++) {
      this.noiseBurst({
        type: p.type, f: p.f * rand(0.75, 1.3), q: p.q, dur: p.dur * rand(0.7, 1.3) * (lengthMul > 1 ? 1.4 : 1),
        gain: p.gain * intensity * rand(0.6, 1), delay: i * rand(0.018, 0.045), hp: p.hp,
        buffer: kind === 'snow' || kind === 'wool' ? this.pink : this.white
      });
    }
    if (p.thump) this.tone({ f: p.thump * rand(0.85, 1.15), fEnd: p.thump * 0.55, dur: 0.09 * lengthMul, gain: 0.35 * intensity });
    if (p.ping) {
      const n = lengthMul > 1 ? 5 : 1;
      for (let i = 0; i < n; i++) this.tone({ f: p.ping * rand(0.8, 1.6), dur: rand(0.08, 0.3), gain: 0.07 * intensity, delay: i * rand(0.01, 0.05), type: 'triangle' });
    }
    if (p.bubble) for (let i = 0; i < 2 * lengthMul; i++) this.tone({ f: rand(250, 450), fEnd: rand(600, 1100), dur: rand(0.05, 0.12), gain: 0.06 * intensity, delay: rand(0, 0.15) });
  }

  // ------------------------------------------------------------ événements de jeu
  step(kind) { this.material(kind, 0.32); }
  dig(kind) { this.material(kind, 0.45); }
  breakBlock(kind) { this.material(kind, 0.9, 2.2); }
  place(kind) { this.material(kind, 0.75, 1.2); this.tone({ f: rand(90, 120), fEnd: 60, dur: 0.08, gain: 0.25 }); }
  jump() { if (this.ctx) this.noiseBurst({ type: 'lowpass', f: 500, q: 0.7, dur: 0.08, gain: 0.12 }); }
  land(force, kind) { if (!this.ctx) return; this.material(kind, Math.min(1, 0.3 + force * 0.04), 1.4); this.tone({ f: 80, fEnd: 45, dur: 0.15, gain: Math.min(0.5, force * 0.03) }); }
  splash(force = 1) {
    if (!this.ctx) return;
    this.noiseBurst({ type: 'lowpass', f: 2400, fEnd: 300, q: 0.6, dur: 0.6, gain: 0.5 * force, buffer: this.pink });
    for (let i = 0; i < 6; i++) this.tone({ f: rand(200, 500), fEnd: rand(700, 1400), dur: rand(0.04, 0.12), gain: 0.06, delay: rand(0.05, 0.4) });
  }
  pop() { if (this.ctx) this.tone({ f: rand(500, 700), fEnd: rand(1100, 1500), dur: 0.08, gain: 0.12 }); }
  click() { if (this.ctx) this.tone({ f: 900, fEnd: 600, dur: 0.05, gain: 0.08, type: 'square' }); }
  craft() { if (!this.ctx) return; this.material('wood', 0.5); this.tone({ f: 660, dur: 0.1, gain: 0.08, type: 'triangle', delay: 0.05 }); this.tone({ f: 990, dur: 0.14, gain: 0.08, type: 'triangle', delay: 0.13 }); }
  toolBreak() { if (this.ctx) { this.material('wood', 0.9, 2); this.tone({ f: 400, fEnd: 120, dur: 0.3, gain: 0.15, type: 'sawtooth' }); } }
  chat() { if (this.ctx) { this.tone({ f: 880, dur: 0.07, gain: 0.05 }); this.tone({ f: 1320, dur: 0.09, gain: 0.05, delay: 0.06 }); } }
  join() { if (this.ctx) [523, 659, 784].forEach((f, i) => this.tone({ f, dur: 0.15, gain: 0.06, type: 'triangle', delay: i * 0.08 })); }
  leave() { if (this.ctx) [659, 523, 392].forEach((f, i) => this.tone({ f, dur: 0.15, gain: 0.05, type: 'triangle', delay: i * 0.08 })); }

  // ------------------------------------------------------------ ambiance
  startAmbience() {
    const ctx = this.ctx;
    // Vent : bruit rose filtré, fréquence et gain modulés lentement
    const src = ctx.createBufferSource();
    src.buffer = this.pink; src.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass'; this.windFilter.frequency.value = 400; this.windFilter.Q.value = 0.5;
    this.windGain = ctx.createGain(); this.windGain.gain.value = 0;
    src.connect(this.windFilter).connect(this.windGain).connect(this.amb);
    src.start();
    // Bourdon de grotte
    const cave = ctx.createBufferSource();
    cave.buffer = this.pink; cave.loop = true; cave.playbackRate.value = 0.5;
    const cf = ctx.createBiquadFilter(); cf.type = 'lowpass'; cf.frequency.value = 140;
    this.caveGain = ctx.createGain(); this.caveGain.gain.value = 0;
    cave.connect(cf).connect(this.caveGain).connect(this.amb);
    cave.start();
    this.ambTimer = 0;
  }

  /** @param {{daylight:number, underground:number, altitude:number, dt:number}} s */
  updateAmbience(s) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const wind = (0.05 + Math.min(0.12, Math.max(0, s.altitude - 70) * 0.004)) * (1 - s.underground);
    this.windGain.gain.setTargetAtTime(wind * (0.7 + 0.3 * Math.sin(t * 0.21) * Math.sin(t * 0.13)), t, 0.5);
    this.windFilter.frequency.setTargetAtTime(300 + 250 * (0.5 + 0.5 * Math.sin(t * 0.17)), t, 0.8);
    this.caveGain.gain.setTargetAtTime(0.22 * s.underground, t, 0.8);
    this.ambTimer -= s.dt;
    if (this.ambTimer > 0) return;
    this.ambTimer = rand(1.2, 4);
    if (s.underground > 0.6) {
      if (Math.random() < 0.5) this.tone({ f: rand(1200, 1900), fEnd: rand(500, 700), dur: 0.12, gain: 0.05, out: this.amb });
    } else if (s.daylight > 0.6 && !this.underwater) {
      // oiseaux : petites phrases modulées
      const base = rand(2200, 3600), n = 2 + Math.floor(Math.random() * 4);
      for (let i = 0; i < n; i++) this.tone({ f: base * rand(0.9, 1.15), fEnd: base * rand(1.2, 1.6), dur: rand(0.05, 0.11), gain: 0.025, delay: i * rand(0.08, 0.14), out: this.amb });
    } else if (s.daylight < 0.3 && !this.underwater) {
      // grillons : trains d'impulsions aiguës
      const f = rand(4200, 4800);
      for (let i = 0; i < 6; i++) this.tone({ f, dur: 0.025, gain: 0.018, delay: i * 0.045, type: 'triangle', out: this.amb });
    }
  }
}
