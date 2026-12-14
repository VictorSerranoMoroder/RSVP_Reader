import { textOn, toHex } from './color.js';

export const THEME_IDS = ['day', 'night', 'oled', 'sepia', 'paper', 'dusk', 'contrast'];

const dark = () => window.matchMedia?.('(prefers-color-scheme: dark)').matches;

export function resolveTheme(name) {
  if (!name || name === 'system') return dark() ? 'night' : 'day';
  return THEME_IDS.includes(name) ? name : 'day';
}

/** Apply accent override as inline custom properties on `el` (or remove it). */
export function applyAccent(el, accent) {
  if (accent) {
    el.style.setProperty('--accent', accent);
    el.style.setProperty('--accent-text', textOn(accent));
  } else {
    el.style.removeProperty('--accent');
    el.style.removeProperty('--accent-text');
  }
}

let mediaListener = null;

/** Apply the app theme to <html> and cache it for the pre-paint script (FR-THM-07). */
export function applyAppTheme(prefs) {
  const root = document.documentElement;
  const apply = () => {
    root.setAttribute('data-theme', resolveTheme(prefs.theme));
    applyAccent(root, prefs.accentOverride);
    const bg = getComputedStyle(root).getPropertyValue('--background');
    let meta = document.querySelector('meta[name="theme-color"]');
    if (meta && bg) meta.setAttribute('content', toHex(bg));
  };
  apply();
  try {
    localStorage.setItem('rsvp.theme', prefs.theme || 'system');
    if (prefs.accentOverride) localStorage.setItem('rsvp.accent', prefs.accentOverride);
    else localStorage.removeItem('rsvp.accent');
  } catch {}
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  if (mq) {
    if (mediaListener) mq.removeEventListener('change', mediaListener);
    mediaListener = prefs.theme === 'system' ? apply : null;
    if (mediaListener) mq.addEventListener('change', mediaListener);
  }
}

/** Read a theme's token values by rendering a probe element with that theme. */
export function readThemeTokens(themeId) {
  const probe = document.createElement('div');
  probe.setAttribute('data-theme', themeId);
  probe.hidden = true;
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const out = {};
  for (const k of ['background', 'surface', 'text', 'text-muted', 'accent', 'border']) {
    out[k] = toHex(cs.getPropertyValue(`--${k}`));
  }
  probe.remove();
  return out;
}
