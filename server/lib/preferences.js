/**
 * User preferences (FR-PRG-06): schema, defaults and validation.
 * The client always receives the full, merged object.
 */
export const THEMES = ['system', 'day', 'night', 'oled', 'sepia', 'paper', 'dusk', 'contrast'];
const READER_THEMES = ['same', ...THEMES];
const FONTS = ['sans', 'serif', 'dyslexic', 'hyperlegible'];

const num = (min, max, def, step) => ({ type: 'number', min, max, def, step });
const bool = (def) => ({ type: 'boolean', def });
const oneOf = (values, def) => ({ type: 'enum', values, def });

export const PREF_SCHEMA = {
  theme: oneOf(THEMES, 'system'),
  readerTheme: oneOf(READER_THEMES, 'same'),
  accentOverride: { type: 'color', def: null },
  fontFamily: oneOf(FONTS, 'sans'),
  fontSize: num(20, 140, 52, 1),
  fontWeight: num(300, 800, 500, 100),
  wpm: num(100, 1000, 300, 5),
  multipliers: {
    type: 'object',
    fields: {
      clause: num(1, 5, 1.5, 0.05),
      sentence: num(1, 5, 2.0, 0.05),
      paragraph: num(1, 6, 2.5, 0.05),
      longWord: num(1, 3, 1.2, 0.05),
      longWordStep: num(0, 0.5, 0.04, 0.01),
      symbols: num(1, 3, 1.3, 0.05),
    },
  },
  rampUp: bool(true),
  rampUpWords: num(2, 30, 8, 1),
  holdThresholdMs: num(100, 1500, 200, 10),
  phraseRestartWords: num(1, 6, 2, 1),
  showGuides: bool(true),
  showTimeRemaining: bool(true),
  showContext: bool(true),
  anchorBold: bool(true),
  wordGroup: num(1, 3, 1, 1),
  hapticDial: bool(false),
  hapticJumps: bool(false),
  libraryView: oneOf(['grid', 'list'], 'grid'),
  librarySort: oneOf(['recent', 'added', 'title', 'author', 'progress'], 'recent'),
  // v1.1 articles (FR-ART-24, FR-ART-25, FR-ART-35)
  articleKeepCaptions: bool(false),
  articleRemoveEmoji: bool(false),
  autoArchiveArticles: bool(false),
};

function defaultsOf(schema) {
  const out = {};
  for (const [k, s] of Object.entries(schema)) out[k] = s.type === 'object' ? defaultsOf(s.fields) : s.def;
  return out;
}

export const DEFAULT_PREFS = Object.freeze(defaultsOf(PREF_SCHEMA));

function clean(schema, input, base) {
  const out = { ...base };
  if (!input || typeof input !== 'object') return out;
  for (const [k, s] of Object.entries(schema)) {
    if (!(k in input)) continue;
    const v = input[k];
    switch (s.type) {
      case 'number': {
        const n = Number(v);
        if (!Number.isFinite(n)) break;
        let c = Math.min(s.max, Math.max(s.min, n));
        if (s.step >= 1) c = Math.round(c / s.step) * s.step;
        else c = Math.round(c * 1000) / 1000;
        out[k] = Math.min(s.max, Math.max(s.min, c));
        break;
      }
      case 'boolean':
        if (typeof v === 'boolean') out[k] = v;
        break;
      case 'enum':
        if (s.values.includes(v)) out[k] = v;
        break;
      case 'color':
        if (v === null || v === '') out[k] = null;
        else if (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) out[k] = v.toLowerCase();
        break;
      case 'object':
        out[k] = clean(s.fields, v, base[k] ?? defaultsOf(s.fields));
        break;
    }
  }
  return out;
}

/** Merge `input` into `current` keeping only valid, known keys. */
export function mergePrefs(current, input) {
  return clean(PREF_SCHEMA, input, clean(PREF_SCHEMA, current, DEFAULT_PREFS));
}

export async function loadPrefs(db, userId) {
  const row = await db.get('SELECT data FROM user_preferences WHERE user_id = ?', [userId]);
  let stored = {};
  try {
    stored = row ? JSON.parse(row.data) : {};
  } catch {}
  return mergePrefs(stored, {});
}

export async function savePrefs(db, userId, prefs) {
  const now = Date.now();
  await db.run(
    `INSERT INTO user_preferences (user_id, data, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
    [userId, JSON.stringify(prefs), now],
  );
}
