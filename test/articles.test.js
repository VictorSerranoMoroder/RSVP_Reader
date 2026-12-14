import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createCanvas } from '@napi-rs/canvas';
import { startServer, setupUsers, waitReady, bookText } from './helpers.js';
import { makeTextPdf } from './fixtures.js';
import pages from './corpus/pages.js';
import { FLAG } from '../server/processing/tokenize.js';

let srv;
let site;
let port;
let u;
const hits = [];
let changingVersion = 1;

const para = (s, n) => Array.from({ length: n }, (_, i) => `<p>${s} paragraph ${i + 1}, with enough words to read comfortably and slowly at any speed you like.</p>`).join('');
const page = (title, body, head = '') => `<!DOCTYPE html><html lang="en"><head><title>${title}</title>${head}</head><body><header><nav><a href="/">Home</a></nav></header><main><article><h1>${title}</h1>${body}</article></main><footer>© 2026 Test Site</footer></body></html>`;

before(async () => {
  const pdf = await makeTextPdf({ title: 'Linked PDF Book' });
  const c = createCanvas(400, 300);
  c.getContext('2d').fillRect(0, 0, 400, 300);
  const png = c.toBuffer('image/png');
  const news = pages.find((p) => p.name === 'news-ads').html.replace('<meta property="og:title"', '<meta property="og:image" content="/lead.png"><meta property="og:title"');
  site = http.createServer((req, res) => {
    hits.push({ url: req.url, headers: req.headers });
    const u = new URL(req.url, 'http://x');
    const html = (s, status = 200, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...headers });
      res.end(s);
    };
    switch (u.pathname.replace(/(.)\/$/, '$1')) {
      case '/article':
        return html(news);
      case '/lead.png':
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end(png);
      case '/login':
        return html('<html><body><h1>Sign in</h1><form><input name="user"><input type="password" name="pw"><button>Sign in</button></form><p>Subscribers only. Please sign in to read this story.</p></body></html>');
      case '/book.pdf':
        res.writeHead(200, { 'Content-Type': 'application/pdf' });
        return res.end(pdf);
      case '/image.png':
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end(png);
      case '/to-internal':
        res.writeHead(302, { Location: `http://127.0.0.1:${port}/article` });
        return res.end();
      case '/to-evil':
        res.writeHead(301, { Location: `http://evil.test:${port}/article` });
        return res.end();
      case '/to-metadata':
        res.writeHead(307, { Location: 'http://169.254.169.254/latest/meta-data/' });
        return res.end();
      case '/multi/1':
        return html(page('Two Page Story', para('First page', 5) + '<div class="pagination"><a rel="next" href="/multi/2">Next</a></div>'), 200, { 'Set-Cookie': 'session=abc; Path=/' });
      case '/multi/2':
        return html(page('Two Page Story', para('Second page', 5)));
      case '/changing': {
        const extra = changingVersion > 1 ? '<p>An editor added this new opening paragraph after the story was first published online.</p>' : '';
        return html(page('Changing Story', extra + para('Body', 12)));
      }
      case '/spa':
        return html('<html><head><script src="/app.js"></script></head><body><div id="root"></div><noscript>Enable JavaScript</noscript></body></html>');
      case '/headings':
        return html(page('Guide With Sections', `<h2>Start</h2>${para('Start', 4)}<h2>Middle</h2>${para('Middle', 4)}<h2>End</h2>${para('End', 4)}`));
      case '/gone':
        return html('Not here', 404);
      default:
        return html('Not found', 404);
    }
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  port = site.address().port;
  const names = { 'news.test': '127.0.0.1', 'evil.test': '127.0.0.1', localhost: '127.0.0.1' };
  srv = await startServer({
    articleFetchAllowlist: ['news.test'],
    dnsLookup: async (host) => {
      if (!names[host]) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
      return [{ address: names[host], family: 4 }];
    },
  });
  u = await setupUsers(srv);
});

after(async () => {
  await srv?.app.close();
  site?.close();
});

const url = (p) => `http://news.test:${port}${p}`;

let articleId;

test('preview shows title, byline, site, reading time data and the cleaned text (FR-ART-01, FR-ART-04, FR-ART-30)', async () => {
  const r = await u.alice.post('/api/articles/preview', { url: url('/article?utm_source=newsletter&fbclid=1') });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.kind, 'article');
  assert.equal(r.data.title, 'City Council Approves New Harbour Plan');
  assert.equal(r.data.byline, 'Maria Lopez');
  assert.equal(r.data.siteName, 'Coastal Daily');
  assert.equal(r.data.confidence, 'high');
  assert.equal(r.data.language, 'en');
  assert.ok(r.data.wordCount > 300);
  assert.equal(r.data.existing, null);
  const text = r.data.blocks.map((b) => b.text).join(' ');
  assert.doesNotMatch(text, /mattresses|insurance|cookies|Share on|Ten surprising|newsletter/i);
  // Nothing saved yet.
  assert.equal((await u.alice.get('/api/books')).data.length, 0);

  // Save, removing one block (FR-ART-05).
  const removed = r.data.blocks.findIndex((b) => b.type === 'li');
  const removedText = r.data.blocks[removed].text;
  const s = await u.alice.post('/api/articles', { previewId: r.data.previewId, removedBlocks: [removed] });
  assert.equal(s.status, 201, JSON.stringify(s.data));
  articleId = s.data.id;
  const book = await waitReady(u.alice, articleId);
  assert.equal(book.status, 'ready', book.errorMessage);
  assert.equal(book.itemType, 'article');
  assert.equal(book.sourceType, 'url');
  assert.equal(book.format, 'article');
  assert.equal(book.author, 'Maria Lopez');
  assert.equal(book.publishedAt, Date.parse('2026-03-02T09:00:00Z'));
  assert.equal(book.source.siteName, 'Coastal Daily');
  assert.equal(book.source.normalizedUrl, `https://news.test:${port}/article`);
  assert.equal(book.source.extractionConfidence, 'high');
  assert.equal(book.hasCover, true, 'lead image used as the cover');
  const tokens = await bookText(u.alice, articleId);
  assert.ok(!tokens.includes(removedText.split(' ').slice(0, 4).join(' ')));
  assert.doesNotMatch(tokens, /<|&[a-z]+;|Advertisement/);
  // Full article view (FR-ART-32).
  const view = await u.alice.get(`/api/books/${articleId}/article`);
  assert.equal(view.status, 200);
  assert.match(view.data.html, /^<(p|h\d|ul)>/);
  assert.doesNotMatch(view.data.html, /script|href|style|class=/);
  // Other users can't see it (FR-ART-34).
  assert.equal((await u.bob.get(`/api/books/${articleId}/article`)).status, 404);
  // Preview ids are single use and per user.
  assert.equal((await u.alice.post('/api/articles', { previewId: r.data.previewId })).status, 410);
});

test('adding the same URL again offers the existing item (FR-ART-07)', async () => {
  const r = await u.alice.post('/api/articles/preview', { url: url('/article/?utm_campaign=x#top') });
  assert.equal(r.data.existing?.id, articleId);
  const dup = await u.alice.post('/api/articles', { previewId: r.data.previewId });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.error, 'duplicate');
  assert.equal(dup.data.existing.id, articleId);
  const again = await u.alice.post('/api/articles', { previewId: r.data.previewId, replaceExisting: true });
  assert.equal(again.status, 201);
  assert.equal(again.data.id, articleId);
  await waitReady(u.alice, articleId);
  assert.equal((await u.alice.get('/api/books')).data.length, 1);
});

test('acceptance #9: login pages are low confidence and are not saved silently (FR-ART-28)', async () => {
  const r = await u.alice.post('/api/articles/preview', { url: url('/login') });
  assert.equal(r.data.confidence, 'low');
  assert.ok(r.data.lowReasons.includes('short'));
  const direct = await u.alice.post('/api/articles', { url: url('/login') });
  assert.equal(direct.status, 422);
  assert.equal(direct.data.error, 'low_confidence');
  // JavaScript-only pages without a renderer: low confidence + needsJs (FR-ART-15).
  const spa = await u.alice.post('/api/articles/preview', { url: url('/spa') });
  assert.equal(spa.data.needsJs, true);
  assert.equal(spa.data.confidence, 'low');
});

test('paste text fallback (FR-ART-06)', async () => {
  const r = await u.alice.post('/api/articles/preview', { title: 'Pasted Piece', text: 'First paragraph of the pasted article.\n\nSecond paragraph, which ends here.' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.sourceType, 'paste');
  const s = await u.alice.post('/api/articles', { previewId: r.data.previewId });
  assert.equal(s.status, 201);
  const b = await waitReady(u.alice, s.data.id);
  assert.equal(b.status, 'ready');
  assert.equal(b.sourceType, 'paste');
  assert.equal(b.title, 'Pasted Piece');
  assert.match(await bookText(u.alice, s.data.id), /Second paragraph, which ends here\./);
});

test('a URL to a PDF is imported as a book; other types are refused (FR-ART-13)', async () => {
  const r = await u.alice.post('/api/articles/preview', { url: url('/book.pdf') });
  assert.equal(r.data.kind, 'book');
  assert.equal(r.data.format, 'pdf');
  const s = await u.alice.post('/api/articles', { previewId: r.data.previewId });
  assert.equal(s.status, 201, JSON.stringify(s.data));
  const b = await waitReady(u.alice, s.data.id);
  assert.equal(b.status, 'ready');
  assert.equal(b.format, 'pdf');
  assert.equal(b.itemType, 'book');
  assert.equal(b.sourceType, 'url');
  const img = await u.alice.post('/api/articles/preview', { url: url('/image.png') });
  assert.equal(img.status, 415);
  const missing = await u.alice.post('/api/articles/preview', { url: url('/gone') });
  assert.equal(missing.status, 502);
  assert.equal(missing.data.httpStatus, 404);
  const ftp = await u.alice.post('/api/articles/preview', { url: 'ftp://news.test/file' });
  assert.equal(ftp.status, 400);
  assert.equal(ftp.data.error, 'invalid_url');
});

test('acceptance #8: internal addresses are refused, also through redirects and DNS names (FR-ART-12)', async () => {
  const blocked = [
    'http://127.0.0.1/',
    'http://localhost:8080/',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.5/',
    'http://[::1]/',
    `http://evil.test:${port}/article`,
    url('/to-internal'),
    url('/to-evil'),
    url('/to-metadata'),
    `${srv.base}/healthz`,
  ];
  for (const target of blocked) {
    const r = await u.alice.post('/api/articles/preview', { url: target });
    assert.equal(r.status, 400, `${target}: ${JSON.stringify(r.data)}`);
    assert.equal(r.data.error, 'address_not_allowed', target);
    assert.equal(r.data.message, 'Address not allowed', target);
  }
});

test('multi-page articles are joined; no cookies are kept between fetches (FR-ART-14, FR-ART-16)', async () => {
  hits.length = 0;
  const r = await u.alice.post('/api/articles/preview', { url: url('/multi/1') });
  assert.equal(r.data.pages, 2);
  const text = r.data.blocks.map((b) => b.text).join(' ');
  assert.match(text, /First page paragraph 5/);
  assert.match(text, /Second page paragraph 1/);
  const second = hits.find((h) => h.url === '/multi/2');
  assert.ok(second);
  assert.equal(second.headers.cookie, undefined);
  assert.match(second.headers['user-agent'], /^RSVPReader\/1\.1 \(\+self-hosted\)/);
});

test('articles with 3+ headings get chapters; reading works like books (FR-ART-33, FR-ART-34)', async () => {
  const s = await u.alice.post('/api/articles', { url: url('/headings') });
  assert.equal(s.status, 201, JSON.stringify(s.data));
  await waitReady(u.alice, s.data.id);
  const toc = await u.alice.get(`/api/books/${s.data.id}/toc`);
  assert.deepEqual(toc.data.chapters.map((c) => c.title), ['Start', 'Middle', 'End']);
  const c = await u.alice.get(`/api/books/${s.data.id}/content?from=0&count=50`);
  assert.ok(c.data.tokens[0][1] & FLAG.PHRASE_START);
  assert.ok(c.data.tokens.some((t) => t[1] & FLAG.HEADING));
  const p = await u.alice.put(`/api/books/${s.data.id}/progress`, { wordIndex: 10 });
  assert.equal(p.data.wordIndex, 10);
  const bm = await u.alice.post(`/api/books/${s.data.id}/bookmarks`, { wordIndex: 12 });
  assert.equal(bm.status, 201);
});

test('fetch again moves reading progress to the new version (FR-CAL-17 for web items)', async () => {
  changingVersion = 1;
  const s = await u.alice.post('/api/articles', { url: url('/changing') });
  const id = s.data.id;
  await waitReady(u.alice, id);
  const words = (await bookText(u.alice, id)).split(' ');
  const idx = words.indexOf('6,');
  assert.ok(idx > 0);
  await u.alice.put(`/api/books/${id}/progress`, { wordIndex: idx });
  const same = await u.alice.post(`/api/books/${id}/refresh`, {});
  assert.equal(same.data.updated, false);
  changingVersion = 2;
  const r = await u.alice.post(`/api/books/${id}/refresh`, {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.updated, true);
  await waitReady(u.alice, id);
  const after = (await bookText(u.alice, id)).split(' ');
  const p = (await u.alice.get(`/api/books/${id}/progress`)).data;
  assert.equal(after[p.wordIndex], '6,');
  assert.equal(after[p.wordIndex - 1], 'paragraph');
  assert.ok(p.wordIndex > idx);
});

test('archive, and automatic archiving of finished articles (FR-ART-35)', async () => {
  const a = await u.alice.patch(`/api/books/${articleId}`, { archived: true });
  assert.equal(a.data.archived, true);
  await u.alice.patch(`/api/books/${articleId}`, { archived: false });
  await u.alice.put('/api/me/preferences', { autoArchiveArticles: true });
  await u.alice.put(`/api/books/${articleId}/progress`, { finished: true });
  assert.equal((await u.alice.get(`/api/books/${articleId}`)).data.archived, true);
  await u.alice.put('/api/me/preferences', { autoArchiveArticles: false });
});

test('admins add articles to another user’s library, audited (FR-ADM-06, FR-ADM-09)', async () => {
  const s = await u.admin.post('/api/articles', { url: url('/headings'), targetUserId: u.bobId });
  assert.equal(s.status, 201, JSON.stringify(s.data));
  assert.equal(s.data.ownerId, u.bobId);
  assert.ok((await u.bob.get('/api/books')).data.some((b) => b.id === s.data.id));
  assert.ok((await u.admin.get('/api/admin/audit')).data.some((e) => e.action === 'book.add_article' && e.targetId === s.data.id));
  assert.equal((await u.alice.post('/api/articles', { url: url('/headings'), targetUserId: u.bobId })).status, 403);
});

test('share target and bookmarklet open the preview (FR-ART-02, FR-ART-03)', async () => {
  const r = await fetch(`${srv.base}/share-target?title=Hi&text=${encodeURIComponent('Look at this https://news.test/article?x=1 wow')}`, { redirect: 'manual' });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), `/add?url=${encodeURIComponent('https://news.test/article?x=1')}`);
  const r2 = await fetch(`${srv.base}/share-target?url=${encodeURIComponent('https://a.test/b')}`, { redirect: 'manual' });
  assert.equal(r2.headers.get('location'), `/add?url=${encodeURIComponent('https://a.test/b')}`);
});
