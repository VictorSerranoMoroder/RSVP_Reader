// End-to-end check of the real UI in headless Chromium.
// Usage: npm run build && npm run test:e2e
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startServer } from '../test/helpers.js';
import { makeEpub } from '../test/fixtures.js';

const OUT = path.resolve(import.meta.dirname, '../scratch/e2e');
fs.mkdirSync(OUT, { recursive: true });

const para = (n) =>
  Array.from({ length: n }, (_, i) =>
    `<p>Sentence number ${i + 1} begins here and keeps going for a little while. Another short one follows, with a comma. Reading quickly is a skill!</p>`,
  ).join('\n');
const epub = makeEpub({
  title: 'Speed Reading Sample',
  author: 'E2E Author',
  chapters: [
    { title: 'Opening', html: `<h1>Opening</h1>${para(30)}` },
    { title: 'Middle Part', html: `<h1>Middle Part</h1>${para(30)}` },
  ],
});
const epubPath = path.join(OUT, 'sample.epub');
fs.writeFileSync(epubPath, epub);

const srv = await startServer({ serveStatic: true, staticDir: path.resolve(import.meta.dirname, '../dist') });
const browser = await chromium.launch();
const problems = [];
const log = (...a) => console.log('•', ...a);
const AXE = fs.readFileSync(path.resolve(import.meta.dirname, '../node_modules/axe-core/axe.min.js'), 'utf8');

/** WCAG 2.1 AA audit with axe-core (NFR-UX-03). */
async function audit(page, name) {
  // The app's CSP blocks inline <script> tags, so inject axe via evaluate.
  await page.evaluate(AXE);
  const res = await page.evaluate(async () =>
    window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } }),
  );
  const v = res.violations.map((x) => `${x.id} (${x.impact}): ${x.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`);
  if (v.length) problems.push(`axe ${name}:\n  ${v.join('\n  ')}`);
  log(`axe ${name}: ${res.violations.length} violations, ${res.passes.length} passed rules`);
}

async function newPage(opts) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on('console', (m) => {
    // The first /api/me before signing in is expected to return 401.
    if (m.type() === 'error' && !m.text().includes('401')) problems.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  return { ctx, page };
}

try {
  // ---------- Desktop: first start, forced password change ----------
  const { page } = await newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(srv.base);
  await page.getByLabel('Username').waitFor();
  await audit(page, 'login (day)');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('initial-admin-pass');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Choose a new password' }).waitFor();
  await page.screenshot({ path: `${OUT}/01-forced-password.png` });
  await page.getByLabel('Current password').fill('initial-admin-pass');
  await page.getByLabel('New password', { exact: true }).fill('admin-password-new');
  await page.getByLabel('Confirm new password').fill('admin-password-new');
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.getByRole('heading', { name: 'Library', exact: true }).waitFor();
  log('signed in and changed password');

  // ---------- Upload ----------
  await page.locator('input[type=file]').first().setInputFiles(epubPath);
  await page.getByText('Speed Reading Sample').first().waitFor({ timeout: 20000 });
  await page.waitForFunction(() => !document.body.textContent.includes('Processing…'), null, { timeout: 30000 });
  await page.screenshot({ path: `${OUT}/02-library.png` });
  await audit(page, 'library');
  log('uploaded EPUB and it is ready');

  // ---------- Reader ----------
  await page.getByRole('link', { name: 'Speed Reading Sample' }).first().click();
  await page.locator('.rsvp-word').waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/03-reader-paused.png` });

  const measure = () =>
    page.evaluate(() => {
      const a = document.querySelector('.rsvp-anchor').getBoundingClientRect();
      const g = document.querySelector('.guide-top')?.getBoundingClientRect();
      const color = getComputedStyle(document.querySelector('.rsvp-anchor')).color;
      const accent = getComputedStyle(document.querySelector('.reader')).getPropertyValue('--accent').trim();
      const word = document.querySelector('.rsvp-word').textContent;
      return { center: a.left + a.width / 2, guide: g ? g.left + g.width / 2 : null, color, accent, word, anchor: document.querySelector('.rsvp-anchor').textContent };
    });

  const first = await measure();
  log('first word', first.word, 'anchor', first.anchor);
  assert.equal(first.word, 'Opening');

  // ↑ raises the speed by 25 WPM per press.
  for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowUp');
  assert.equal(await page.getByRole('slider', { name: 'Reading speed' }).getAttribute('aria-valuenow'), '500');
  // Play with the keyboard and record every word change inside the page.
  const recording = page.evaluate(
    () =>
      new Promise((resolve) => {
        const el = document.querySelector('.rsvp-word');
        const out = [];
        const mo = new MutationObserver(() => {
          const a = el.querySelector('.rsvp-anchor').getBoundingClientRect();
          const g = document.querySelector('.guide-top').getBoundingClientRect();
          const text = el.textContent;
          if (out.length && out[out.length - 1].text === text) return;
          out.push({ t: performance.now(), text, center: a.left + a.width / 2, guide: g.left + g.width / 2 });
        });
        mo.observe(el, { subtree: true, characterData: true, childList: true, attributes: true });
        setTimeout(() => {
          mo.disconnect();
          resolve(out);
        }, 5000);
      }),
  );
  await page.keyboard.press('Space');
  const rec = await recording;
  const words = rec.map((r) => r.text);
  console.log('  first words:', words.slice(0, 12).join(' '));
  assert.ok(new Set(words).size > 20, 'words change while playing');
  const centres = rec.map((r) => r.center);
  const spread = Math.max(...centres) - Math.min(...centres);
  log(`${rec.length} words in 5 s; anchor x spread ${spread.toFixed(3)} px; guide at ${rec[0].guide}`);
  assert.ok(spread < 0.5, 'anchor stays at the same x');
  for (const r of rec) assert.ok(Math.abs(r.center - r.guide) < 0.51, `anchor ${r.center} vs guide ${r.guide}`);
  // Timing: plain words (no punctuation/digits, ≤ 8 letters) after the ramp-up last 60000/500 = 120 ms.
  const gaps = [];
  for (let i = 12; i < rec.length - 1; i++) {
    if (/^[A-Za-z]{1,8}$/.test(rec[i].text)) gaps.push(rec[i + 1].t - rec[i].t);
  }
  const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  log(`plain-word display time: avg ${avg.toFixed(1)} ms over ${gaps.length} words (target 120 ms)`);
  assert.ok(Math.abs(avg - 120) / 120 < 0.05, 'real-browser timing close to target');

  // Hold space = hold to pause.
  await page.keyboard.down('Space');
  await page.waitForTimeout(400);
  const held1 = await measure();
  await page.waitForTimeout(400);
  const held2 = await measure();
  assert.equal(held1.word, held2.word, 'paused while holding');
  await page.keyboard.up('Space');
  await page.waitForTimeout(500);
  const resumed = await measure();
  assert.notEqual(resumed.word, held2.word, 'resumed after release');
  log('space hold pauses and resumes');

  // Speed dial with mouse wheel while playing.
  const dial = page.getByRole('slider', { name: 'Reading speed' });
  const before = Number(await dial.getAttribute('aria-valuenow'));
  await dial.hover();
  await page.mouse.wheel(0, -200);
  await page.waitForTimeout(200);
  const after = Number(await dial.getAttribute('aria-valuenow'));
  assert.ok(after > before, `wheel raised WPM ${before} → ${after}`);
  const stillPlaying = await page.evaluate(() => document.querySelector('.reader').classList.contains('is-playing'));
  assert.ok(stillPlaying, 'dial does not pause reading');
  log(`dial wheel: ${before} → ${after} WPM, still playing`);

  // Pause, check context view.
  await page.mouse.move(640, 300);
  await page.keyboard.press('Space');
  await page.waitForTimeout(300);
  const ctxText = await page.locator('.context').textContent();
  assert.ok(ctxText.length > 10, 'context visible when paused');
  await page.screenshot({ path: `${OUT}/04-reader-context.png` });

  // Keyboard: ← goes to phrase start, again to previous phrase.
  const idx = () => page.evaluate(() => document.querySelector('.context .current')?.textContent.trim());
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await page.waitForTimeout(100);
  const w0 = await idx();
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(150);
  const w1 = await idx();
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(150);
  const w2 = await idx();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(150);
  const w3 = await idx();
  log(`phrase nav: ${w0} → ← ${w1} → ← ${w2} → → ${w3}`);
  assert.ok(/^[A-Z]/.test(w1) && /^[A-Z]/.test(w2) && /^[A-Z]/.test(w3), 'phrase starts are sentence starts');

  // Theme switch in reader settings changes the accent at once.
  await page.getByRole('button', { name: 'Reader settings' }).click();
  await page.getByRole('dialog').getByText('Sepia', { exact: true }).click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const sepia = await measure();
  log('sepia accent', sepia.accent, 'anchor colour', sepia.color);
  assert.equal(sepia.accent, '#b23c17');
  assert.equal(sepia.color, 'rgb(178, 60, 23)');
  await page.screenshot({ path: `${OUT}/05-reader-sepia.png` });

  // Chapters.
  await page.getByRole('button', { name: 'Chapters' }).click();
  await page.getByRole('button', { name: /Middle Part/ }).click();
  await page.waitForTimeout(200);
  assert.equal((await measure()).word, 'Middle');
  log('chapter jump works');

  // Close and check progress was saved.
  await page.getByRole('button', { name: 'Back to library' }).first().click();
  await page.getByRole('heading', { name: 'Library', exact: true }).waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/06-library-progress.png` });

  // ---------- Phone: same account, continues from the phrase ----------
  const phone = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const p = phone.page;
  await p.goto(srv.base);
  await p.getByLabel('Username').fill('admin');
  await p.getByLabel('Password').fill('admin-password-new');
  await p.getByRole('button', { name: 'Sign in' }).click();
  await p.getByRole('heading', { name: 'Library', exact: true }).waitFor();
  await p.screenshot({ path: `${OUT}/07-phone-library.png` });
  await p.getByRole('link', { name: 'Speed Reading Sample' }).first().click();
  await p.locator('.rsvp-word').waitFor();
  await p.waitForTimeout(300);
  const pm = await p.evaluate(() => document.querySelector('.rsvp-word').textContent);
  log('phone opens at', pm);
  assert.equal(pm, 'Middle', 'continues where desktop stopped');
  // Theme chosen on desktop applies here too (acceptance #10).
  assert.equal(await p.evaluate(() => document.querySelector('.reader').dataset.theme), 'sepia');

  // Touch: tap centre plays, hold pauses, taps navigate.
  const box = await p.locator('.reading-area').boundingBox();
  const touch = async (x, y, holdMs = 0) => {
    const cdp = await phone.ctx.newCDPSession(p);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    if (holdMs) await p.waitForTimeout(holdMs);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await touch(box.width / 2, box.height / 2);
  await p.waitForTimeout(600);
  assert.ok(await p.evaluate(() => document.querySelector('.reader').classList.contains('is-playing')), 'tap centre plays');
  // Hold: pauses while held, resumes on release.
  const cdp = await phone.ctx.newCDPSession(p);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.width / 2, y: box.height / 2 }] });
  await p.waitForTimeout(350);
  const h1 = await p.evaluate(() => [document.querySelector('.reader').className, document.querySelector('.rsvp-word').textContent]);
  await p.waitForTimeout(300);
  const h2 = await p.evaluate(() => document.querySelector('.rsvp-word').textContent);
  assert.ok(h1[0].includes('is-paused'), 'hold pauses');
  assert.equal(h1[1], h2);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await p.waitForTimeout(100);
  assert.ok(await p.evaluate(() => document.querySelector('.reader').classList.contains('is-playing')), 'release resumes');
  log('touch: tap plays, hold pauses, release resumes');

  // Dial drag on touch: clockwise raises WPM and never pauses.
  const dialBox = await p.locator('.speed-dial').boundingBox();
  const cx = dialBox.x + dialBox.width / 2;
  const cy = dialBox.y + dialBox.height / 2;
  const r = 30;
  const wpmBefore = Number(await p.locator('.speed-dial').getAttribute('aria-valuenow'));
  const pts = [];
  for (let a = -90; a <= 60; a += 10) pts.push([cx + r * Math.cos((a * Math.PI) / 180), cy + r * Math.sin((a * Math.PI) / 180)]);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pts[0][0], y: pts[0][1] }] });
  for (const [x, y] of pts.slice(1)) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    await p.waitForTimeout(30);
  }
  await p.waitForTimeout(300);
  const midDrag = await p.evaluate(() => document.querySelector('.reader').classList.contains('is-playing'));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const wpmAfter = Number(await p.locator('.speed-dial').getAttribute('aria-valuenow'));
  log(`touch dial: ${wpmBefore} → ${wpmAfter}`);
  assert.equal(wpmAfter - wpmBefore, 100, '150° clockwise ≈ +100 WPM');
  assert.ok(midDrag, 'holding the dial does not pause');
  assert.ok(await p.evaluate(() => document.querySelector('.reader').classList.contains('is-playing')), 'dial never pauses');
  await p.screenshot({ path: `${OUT}/08-phone-playing.png` });

  // Pause and look at the overlay on the phone.
  await touch(box.width / 2, box.height / 2);
  await p.waitForTimeout(300);
  await p.screenshot({ path: `${OUT}/09-phone-paused.png` });

  // Reload → new speed persists (acceptance #9).
  await p.waitForTimeout(800);
  await p.reload();
  await p.locator('.speed-dial').waitFor();
  const wpmReload = Number(await p.locator('.speed-dial').getAttribute('aria-valuenow'));
  assert.equal(wpmReload, wpmAfter, 'speed kept after reload');
  log('speed persisted after reload:', wpmReload);

  // Settings + admin pages render without errors.
  await page.goto(`${srv.base}/settings`);
  await page.getByRole('heading', { name: 'Settings' }).waitFor();
  await page.screenshot({ path: `${OUT}/10-settings.png`, fullPage: true });
  await audit(page, 'settings');
  await page.goto(`${srv.base}/admin`);
  await page.getByRole('heading', { name: 'Administration' }).waitFor();
  await page.screenshot({ path: `${OUT}/11-admin.png` });
  await audit(page, 'admin users');
  await page.goto(`${srv.base}/admin/audit`);
  await page.getByText('No admin actions recorded yet.').waitFor();
  await page.screenshot({ path: `${OUT}/12-audit.png` });
  await audit(page, 'audit log');
  // Every theme: library page passes contrast checks.
  for (const theme of ['night', 'oled', 'sepia', 'paper', 'dusk', 'contrast']) {
    await page.evaluate((th) => fetch('/api/me/preferences', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme: th }) }), theme);
    await page.goto(`${srv.base}/`);
    await page.getByRole('heading', { name: 'Library', exact: true }).waitFor();
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
    await audit(page, `library (${theme})`);
  }
  await page.screenshot({ path: `${OUT}/13-library-contrast.png` });

  // FR-RDR-08: a very long word on a narrow screen is shrunk to fit, anchor still aligned.
  const narrow = await newPage({ viewport: { width: 320, height: 640 } });
  await narrow.page.goto(srv.base);
  await narrow.page.getByLabel('Username').fill('admin');
  await narrow.page.getByLabel('Password').fill('admin-password-new');
  await narrow.page.getByRole('button', { name: 'Sign in' }).click();
  await narrow.page.getByRole('heading', { name: 'Library', exact: true }).waitFor();
  const longBook = makeEpub({
    title: 'Long words',
    chapters: [{ title: 'One', html: '<p>Supercalifragilisticexpialidociousnessesqueeze pneumonoultramicroscopicsilicovolcanoconiosis tiny.</p>' }],
  });
  const lb = path.join(OUT, 'long.epub');
  fs.writeFileSync(lb, longBook);
  await narrow.page.locator('input[type=file]').first().setInputFiles(lb);
  await narrow.page.getByRole('link', { name: 'Long words' }).first().waitFor({ timeout: 20000 });
  await narrow.page.waitForFunction(() => !document.body.textContent.includes('Processing…'), null, { timeout: 30000 });
  await narrow.page.getByRole('link', { name: 'Long words' }).first().click();
  await narrow.page.locator('.rsvp-word').waitFor();
  await narrow.page.waitForTimeout(300);
  for (let i = 0; i < 2; i++) {
    const m = await narrow.page.evaluate(() => {
      const w = document.querySelector('.rsvp-word').getBoundingClientRect();
      const s = document.querySelector('.stage').getBoundingClientRect();
      const a = document.querySelector('.rsvp-anchor').getBoundingClientRect();
      const g = document.querySelector('.guide-top').getBoundingClientRect();
      return { left: w.left, right: w.right, sl: s.left, sr: s.right, ac: a.left + a.width / 2, gc: g.left + g.width / 2, text: document.querySelector('.rsvp-word').textContent };
    });
    log(`long word "${m.text}": ${m.left.toFixed(1)}–${m.right.toFixed(1)} within ${m.sl}–${m.sr}, anchor ${m.ac.toFixed(2)} vs guide ${m.gc}`);
    assert.ok(m.left >= m.sl && m.right <= m.sr, 'long word fits');
    assert.ok(Math.abs(m.ac - m.gc) < 0.51, 'anchor aligned when shrunk');
    await narrow.page.keyboard.press('Shift+ArrowRight');
    await narrow.page.waitForTimeout(150);
  }
  await narrow.page.screenshot({ path: `${OUT}/14-narrow-long-word.png` });

  if (problems.length) {
    console.log('Browser problems:\n' + problems.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('E2E OK');
  }
} catch (err) {
  console.error('E2E FAILED:', err);
  if (problems.length) console.log('Browser problems:\n' + problems.join('\n'));
  process.exitCode = 1;
} finally {
  await browser.close();
  await srv.app.close();
}
