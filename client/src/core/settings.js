// =============================================================================
//  Paramètres persistants (localStorage).
// =============================================================================
const KEY = 'voxelcraft.settings.v1';

const DEFAULTS = {
  name: '',
  renderDistance: 8,
  shadows: 2048,      // 0 = désactivées, 1024 / 2048 / 4096
  bloom: true,
  fxaa: true,
  fov: 75,
  sensitivity: 1,
  volume: 0.8,
  renderScale: 1,     // 0.5 .. 1.5 (super-échantillonnage)
  clouds: true,
  viewBobbing: true
};

export const settings = { ...DEFAULTS };

export function loadSettings() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) Object.assign(settings, DEFAULTS, JSON.parse(raw));
  } catch { /* stockage indisponible */ }
  // Profil "économe" automatique sur petites configurations
  if (!localStorage.getItem(KEY) && (navigator.hardwareConcurrency || 4) <= 4) {
    settings.renderDistance = 6; settings.shadows = 1024;
  }
  return settings;
}

export function saveSettings() {
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* ignore */ }
}
