// End-to-end checks of the v1.1 UI (URL articles, Calibre) in headless Chromium.
// Usage: npm run build && node test-e2e/v11.js
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startServer, ENCRYPTION_KEY } from '../test/helpers.js';
import { makeEpub } from '../test/fixtures.js';
import { startCalibre } from '../test/calibre-mock.js';
import pages from '../test/corpus/pages.js';

const OUT = path.resolve(import.meta.dirname, '../scratch/e2e');
fs.mkdirSync(OUT, { recursive: true });

// A small website.
const news = pages.find((p) => p.name === 'news-ads').html;
const site = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  if (p === '/article') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(news);
  }
  if (p === '/login') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<html><body><h1>Sign in</h1><form><input type="password"></form><p>Members only.</p></body></html>');
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const sitePort = site.address().port;
const articleUrl = `http://news.test:${sitePort}/article`;

// A Calibre server.
const files = {};
for (let id = 1; id <= 140; id++) {
  files[id] = {
    EPUB: makeEpub({ title: `File ${id}`, chapters: [{ title: 'One', html: `<h1>One</h1><p>Calibre book ${id} text goes here, with a few words to read.</p>` }] }),
  };
}
const cal = await startCalibre({ count: 140, username: 'reader', password: 'calibre-pw', files, special: { 2: { formats: ['MOBI'] } } });

const srv = await startServer({
  serveStatic: true,
  staticDir: path.resolve(import.meta.dirname, '../dist'),
  encryptionKey: ENCRYPTION_KEY,
  articleFetchAllowlist: ['news.test'],
  dnsLookup: async (host) => {
    if (host === 'news.test') return [{ address: '127.0.0.1', family: 4 }];
    throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
  },
});
const browser = await chromium.launch();
const problems = [];
const log = (...a) => console.log('•', ...a);
const AXE = fs.readFileSync(path.resolve(import.meta.dirname, '../node_modules/axe-core/axe.min.js'), 'utf8');

async function audit(page, name) {
  await page.evaluate(AXE);
  const res = await page.evaluate(async () => window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } }));
  const v = res.violations.map((x) => `${x.id} (${x.impact}): ${x.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`);
  if (v.length) problems.push(`axe ${name}:\n  ${v.join('\n  ')}`);
  log(`axe ${name}: ${res.violations.length} violations`);
}

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' && !/401|4\d\d \(|502|Failed to load resource/.test(m.text())) problems.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));

  await page.goto(srv.base);
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('initial-admin-pass');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Current password').fill('initial-admin-pass');
  await page.getByLabel('New password', { exact: true }).fill('admin-password-new');
  await page.getByLabel('Confirm new password').fill('admin-password-new');
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.getByRole('heading', { name: 'Library', exact: true }).waitFor();

  // ---------- Add from URL → preview → Save & read now ----------
  await page.getByLabel('Add from URL').fill(articleUrl);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Title').waitFor({ timeout: 20000 });
  assert.equal(await dialog.getByLabel('Title').inputValue(), 'City Council Approves New Harbour Plan');
  const meta = await dialog.locator('.preview-meta').textContent();
  assert.match(meta, /By Maria Lopez · Coastal Daily/);
  assert.match(meta, /at 300 WPM/);
  assert.equal(await dialog.locator('.alert-warning').count(), 0);
  const previewText = await dialog.locator('.preview-blocks').textContent();
  assert.doesNotMatch(previewText, /mattress|cookies|Share on/i);
  await page.screenshot({ path: `${OUT}/v11-01-article-preview.png` });
  await audit(page, 'article preview');
  // Remove the first list item (FR-ART-05).
  await dialog.locator('.pb-li input[type=checkbox]').first().uncheck();
  await dialog.getByRole('button', { name: 'Save & read now' }).click();
  await page.waitForURL(/\/read\//, { timeout: 30000 });
  await page.locator('.rsvp-word').waitFor();
  const firstWord = await page.locator('.rsvp-word').textContent();
  log('article opened in reader, first word:', firstWord);
  assert.equal(firstWord, 'The');
  // Parity: play, pause with the keyboard, progress is saved (FR-ART-34).
  await page.keyboard.press('Space');
  await page.waitForTimeout(1500);
  await page.keyboard.press('Space');
  await page.waitForTimeout(300);
  const word2 = await page.locator('.rsvp-word').textContent();
  assert.notEqual(word2, firstWord);
  await page.screenshot({ path: `${OUT}/v11-02-article-reader.png` });
  const bookId = page.url().split('/read/')[1];
  await page.goto(`${srv.base}/`);
  const progress = await page.evaluate((id) => fetch(`/api/books/${id}/progress`).then((r) => r.json()), bookId);
  assert.ok(progress.wordIndex > 0, 'progress saved');
  log('progress saved at word', progress.wordIndex);

  // ---------- Library labels and full article view ----------
  await page.getByText('Article', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: /Actions for City Council/ }).click();
  await page.getByRole('menuitem', { name: 'Full article view' }).click();
  await page.getByRole('heading', { name: 'City Council Approves New Harbour Plan' }).waitFor();
  assert.ok(await page.getByRole('link', { name: 'Open original' }).isVisible());
  const body = await page.locator('.article-body').textContent();
  assert.doesNotMatch(body, /mattress|Advertisement/);
  await page.screenshot({ path: `${OUT}/v11-03-article-view.png`, fullPage: true });
  await audit(page, 'article view');

  // ---------- Duplicate URL offers Open existing ----------
  await page.goto(`${srv.base}/`);
  await page.getByLabel('Add from URL').fill(`${articleUrl}?utm_source=mail`);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('heading', { name: 'Already in your library' }).waitFor({ timeout: 20000 });
  await page.getByRole('button', { name: 'Open existing' }).click();
  await page.waitForURL(new RegExp(`/read/${bookId}`));
  log('duplicate URL → open existing');

  // ---------- Low confidence + paste fallback ----------
  await page.goto(`${srv.base}/`);
  await page.getByLabel('Add from URL').fill(`http://news.test:${sitePort}/login`);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.locator('.alert-warning').waitFor({ timeout: 20000 });
  assert.match(await page.locator('.alert-warning').textContent(), /Low confidence/);
  await page.screenshot({ path: `${OUT}/v11-04-low-confidence.png` });
  await page.getByRole('dialog').getByRole('button', { name: 'Paste the text instead' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Members Story');
  await page.getByRole('textbox', { name: 'Article text' }).fill('This is the article text that I copied by hand.\n\nIt has two paragraphs, and this is the second one.');
  await page.getByRole('button', { name: 'Preview' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Members Story').first().waitFor();
  log('paste fallback saved');

  // ---------- SSRF error in the UI ----------
  await page.getByLabel('Add from URL').fill('http://169.254.169.254/latest/meta-data/');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByText('Address not allowed.').waitFor({ timeout: 10000 });
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  log('internal address refused');

  // ---------- Share target opens the preview ----------
  await page.goto(`${srv.base}/share-target?title=x&text=${encodeURIComponent(`Look ${articleUrl}`)}`);
  await page.waitForURL(/\/add\?url=/);
  await page.getByRole('heading', { name: 'Already in your library' }).waitFor({ timeout: 20000 });
  log('share target → preview');
  await page.keyboard.press('Escape');

  // ---------- Calibre: add connection, test, browse, search, import ----------
  await page.goto(`${srv.base}/calibre`);
  await page.getByRole('heading', { name: 'Calibre' }).waitFor();
  await page.getByRole('button', { name: 'Add connection' }).click();
  const cd = page.getByRole('dialog');
  await cd.getByLabel('Name', { exact: true }).fill('Home library');
  await cd.getByLabel('Server address').fill(cal.url);
  await cd.getByLabel('Username', { exact: true }).fill('reader');
  await cd.getByLabel('Password', { exact: true }).fill('wrong');
  await cd.getByRole('button', { name: 'Test connection' }).click();
  await cd.getByText('Invalid credentials.').waitFor();
  await cd.getByLabel('Password', { exact: true }).fill('calibre-pw');
  await cd.getByRole('button', { name: 'Test connection' }).click();
  await cd.getByText(/Connected\. 140 books/).waitFor();
  await page.screenshot({ path: `${OUT}/v11-05-calibre-connection.png` });
  await audit(page, 'calibre connection dialog');
  await cd.getByRole('button', { name: 'Save' }).click();
  await page.getByText('140 books', { exact: true }).waitFor({ timeout: 10000 });
  await page.waitForFunction(() => document.querySelectorAll('.calibre-book').length >= 48, null, { timeout: 10000 });
  // Infinite scroll loads the next page.
  await page.locator('.sentinel').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelectorAll('.calibre-book').length > 48, null, { timeout: 10000 });
  await page.getByLabel(/Search Calibre/).fill('title:"Book number 2"');
  await page.keyboard.press('Enter');
  await page.getByText('Unsupported formats: MOBI').waitFor();
  assert.ok(await page.locator('.calibre-book').filter({ hasText: 'Unsupported formats: MOBI' }).getByRole('button', { name: 'Import' }).isDisabled());
  await page.screenshot({ path: `${OUT}/v11-06-calibre-browse.png` });
  await audit(page, 'calibre browse');
  await page.getByLabel(/Search Calibre/).fill('author:"Le Guin"');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => [...document.querySelectorAll('.calibre-book .book-author')].every((e) => e.textContent.includes('Le Guin')), null, { timeout: 10000 });
  const firstTwo = page.locator('.calibre-actions input[type=checkbox]');
  await firstTwo.nth(0).check();
  await firstTwo.nth(1).check();
  await page.getByRole('button', { name: /Import selected/ }).click();
  await page.getByText('2 of 2 imported').waitFor({ timeout: 20000 });
  await page.locator('.calibre-book .badge-ok').first().waitFor();
  assert.equal(await page.locator('.calibre-book .badge-ok').count(), 2);
  await page.screenshot({ path: `${OUT}/v11-07-calibre-imported.png` });
  // Importing again offers Open existing / Re-import.
  await page.locator('.calibre-book.in-library').first().getByRole('button', { name: 'In library' }).click();
  await page.getByRole('heading', { name: 'Already in the library' }).waitFor();
  await page.getByRole('button', { name: 'Cancel' }).click();
  log('calibre browse, search and import work');

  // Library shows the source and can filter by it.
  await page.goto(`${srv.base}/`);
  await page.getByLabel('Source').selectOption('calibre');
  await page.waitForTimeout(200);
  const titles = await page.locator('.book-title').allTextContents();
  assert.equal(titles.length, 2, titles.join('|'));
  await page.getByLabel('Type').selectOption('article');
  assert.equal(await page.locator('.book-title').count(), 0);
  await page.getByLabel('Source').selectOption('all');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.book-title').count(), 2);
  await page.screenshot({ path: `${OUT}/v11-08-library-filters.png` });
  await audit(page, 'library with articles');

  // Settings: article options and bookmarklet.
  await page.goto(`${srv.base}/settings`);
  await page.getByRole('heading', { name: 'Articles' }).waitFor();
  const href = await page.getByRole('link', { name: 'Send to RSVP Reader' }).getAttribute('href');
  assert.match(href, /^javascript:/);
  await page.getByRole('switch', { name: 'Archive articles when finished' }).check();
  await audit(page, 'settings v1.1');

  // Mobile layout.
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() });
  const m = await mctx.newPage();
  await m.goto(`${srv.base}/`);
  await m.getByRole('heading', { name: 'Library', exact: true }).waitFor();
  await m.screenshot({ path: `${OUT}/v11-09-mobile-library.png`, fullPage: true });
  await m.goto(`${srv.base}/calibre`);
  await m.locator('.calibre-book').first().waitFor();
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(overflow, false, 'no horizontal scrolling on mobile');
  await m.screenshot({ path: `${OUT}/v11-10-mobile-calibre.png` });

  if (problems.length) {
    console.log('Browser problems:\n' + problems.join('\n'));
    process.exitCode = 1;
  } else console.log('E2E v1.1 OK');
} catch (err) {
  console.error('E2E v1.1 FAILED:', err);
  if (problems.length) console.log('Browser problems:\n' + problems.join('\n'));
  process.exitCode = 1;
} finally {
  await browser.close();
  await srv.app.close();
  await cal.close();
  site.close();
}
