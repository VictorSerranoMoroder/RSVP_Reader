import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { contrastRatio } from '../web/src/lib/color.js';

const css = fs.readFileSync(new URL('../web/src/styles/themes.css', import.meta.url), 'utf8');

function parseThemes() {
  const themes = {};
  const re = /\[data-theme='([a-z]+)'\]\s*\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(css))) {
    const vars = {};
    for (const [, k, v] of m[2].matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) vars[k] = v.trim();
    themes[m[1]] = vars;
  }
  return themes;
}

const themes = parseThemes();
const REQUIRED = ['day', 'night', 'oled', 'sepia', 'paper', 'dusk', 'contrast'];

test('all required themes exist with the required tokens (FR-THM-03/04)', () => {
  for (const id of REQUIRED) {
    assert.ok(themes[id], `missing theme ${id}`);
    for (const k of ['background', 'surface', 'text', 'text-muted', 'accent', 'border']) {
      assert.match(themes[id][k] || '', /^#[0-9a-f]{6}$/i, `${id}: --${k}`);
    }
  }
  assert.equal(themes.oled.background, '#000000');
});

test('contrast: text ≥ 4.5:1, accent (anchor) ≥ 3:1, high contrast is AAA (FR-THM-05)', () => {
  for (const id of REQUIRED) {
    const t = themes[id];
    for (const bg of ['background', 'surface']) {
      const text = contrastRatio(t.text, t[bg]);
      const muted = contrastRatio(t['text-muted'], t[bg]);
      assert.ok(text >= 4.5, `${id} text on ${bg}: ${text.toFixed(2)}`);
      assert.ok(muted >= 4.5, `${id} muted on ${bg}: ${muted.toFixed(2)}`);
    }
    const accent = contrastRatio(t.accent, t.background);
    assert.ok(accent >= 3, `${id} accent: ${accent.toFixed(2)}`);
    const onAccent = contrastRatio(t['accent-text'], t.accent);
    assert.ok(onAccent >= 4.5, `${id} text on accent: ${onAccent.toFixed(2)}`);
  }
  const hc = themes.contrast;
  assert.ok(contrastRatio(hc.text, hc.background) >= 7);
  assert.ok(contrastRatio(hc['text-muted'], hc.background) >= 7);
  assert.ok(contrastRatio(hc.accent, hc.background) >= 7);
});
