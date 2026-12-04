/* ==========================================================================
   Taskio — core/theme.js
   Light / dark / system theme handling and accent colour selection.
   The very first paint is handled by an inline snippet in app/index.html.
   ========================================================================== */

import { store } from './store.js';
import { icon } from './icons.js';

const media = window.matchMedia('(prefers-color-scheme: dark)');
export const ACCENTS = [
  { id: 'indigo', label: 'Indigo', color: '#5b5bd6' },
  { id: 'violet', label: 'Violet', color: '#8b5cf6' },
  { id: 'blue', label: 'Blue', color: '#3b82f6' },
  { id: 'teal', label: 'Teal', color: '#0f9d9d' },
  { id: 'emerald', label: 'Emerald', color: '#10a36b' },
  { id: 'rose', label: 'Rose', color: '#e14b76' },
  { id: 'amber', label: 'Amber', color: '#d98a09' },
];

export function resolvedTheme(pref = currentPref()) {
  if (pref === 'system') return media.matches ? 'dark' : 'light';
  return pref === 'dark' ? 'dark' : 'light';
}

export function currentPref() {
  return document.documentElement.dataset.themePref || localStorage.getItem('taskio:theme') || 'system';
}

export function applyTheme(pref, { persist = true } = {}) {
  const value = ['light', 'dark', 'system'].includes(pref) ? pref : 'system';
  const resolved = resolvedTheme(value);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themePref = value;
  if (persist) {
    try { localStorage.setItem('taskio:theme', value); } catch { /* ignore */ }
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#0b0c13' : '#f5f6fa');
  updateThemeButton();
  return resolved;
}

export function applyAccent(accentId, { persist = true } = {}) {
  const value = ACCENTS.some((accent) => accent.id === accentId) ? accentId : 'indigo';
  document.documentElement.dataset.accent = value;
  if (persist) {
    try { localStorage.setItem('taskio:accent', value); } catch { /* ignore */ }
  }
  return value;
}

export function toggleTheme() {
  const order = ['light', 'dark', 'system'];
  const next = order[(order.indexOf(currentPref()) + 1) % order.length];
  applyTheme(next);
  store.saveSettings({ theme: next }, { silent: true }).catch(console.error);
  const labels = { light: 'Light mode', dark: 'Dark mode', system: 'System theme' };
  return labels[next];
}

export function updateThemeButton() {
  const button = document.querySelector('[data-action="toggle-theme"]');
  if (!button) return;
  const pref = currentPref();
  const name = pref === 'dark' ? 'moon' : pref === 'light' ? 'sun' : 'monitor';
  button.innerHTML = icon(name, 19);
  button.setAttribute('aria-label', `Theme: ${pref}. Click to change.`);
  button.setAttribute('title', `Theme: ${pref === 'system' ? 'System' : pref} (Ctrl+J)`);
}

export function initTheme() {
  applyTheme(store.setting('theme') || currentPref(), { persist: false });
  applyAccent(store.setting('accent') || document.documentElement.dataset.accent || 'indigo', { persist: false });
  media.addEventListener('change', () => {
    if (currentPref() === 'system') applyTheme('system', { persist: false });
  });
  updateThemeButton();
}
