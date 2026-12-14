import en from './en.json';

// All UI text lives in resource files (NFR-UX-04). Add a language by adding a
// JSON file with the same keys and registering it here.
const resources = { en };
let current = resources.en;

export function setLanguage(lang) {
  current = resources[lang] || resources.en;
}

/** Look up `key` ("a.b.c") and fill in `{name}` placeholders. */
export function t(key, vars) {
  let v = key.split('.').reduce((o, k) => (o == null ? o : o[k]), current);
  if (typeof v !== 'string') return key;
  if (vars) v = v.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
  return v;
}

const nf = new Intl.NumberFormat('en');
export const formatNumber = (n) => nf.format(n);

export function formatDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const now = Date.now();
  const diff = now - ms;
  if (diff < 60_000) return t('time.justNow');
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (diff < 3600_000) return rtf.format(-Math.round(diff / 60_000), 'minute');
  if (diff < 86400_000) return rtf.format(-Math.round(diff / 3600_000), 'hour');
  if (diff < 7 * 86400_000) return rtf.format(-Math.round(diff / 86400_000), 'day');
  return d.toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatDateTime(ms) {
  return ms ? new Date(ms).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

export function formatDuration(ms) {
  const totalMin = Math.round(ms / 60000);
  if (ms < 60_000) return t('time.seconds', { n: Math.max(0, Math.round(ms / 1000)) });
  if (totalMin < 60) return t('time.minutes', { n: totalMin });
  return t('time.hoursMinutes', { h: Math.floor(totalMin / 60), m: totalMin % 60 });
}

export function formatBytes(n) {
  if (n == null) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** Translate an API error (by its code) into UI text. */
export function errorText(err) {
  const code = err?.code || 'unknown';
  const key = `errors.${code}`;
  const v = t(key, { min: err?.body?.minLength ?? 10, max: err?.body?.max ?? '' });
  if (v !== key) return v;
  // Server messages for errors without their own UI text (they are plain English).
  if (err?.body?.message && err.status >= 400 && err.status < 500) return err.body.message;
  return t('errors.unknown');
}
