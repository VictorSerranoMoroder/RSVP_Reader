import { test } from 'node:test';
import assert from 'node:assert/strict';
import pages, { CLUTTER_SNIPPETS } from './corpus/pages.js';
import { scorePage } from './corpus/score.js';
import { extractArticle, pastedArticle, blocksToHtml, cleanInlineText } from '../server/articles/extract.js';
import { processArticleHtml, CODE_MARKER, TABLE_MARKER } from '../server/processing/article.js';
import { normalizeUrl, parseUserUrl } from '../server/articles/url.js';
import { decodeHtml } from '../server/articles/fetch.js';
import { detectLanguage } from '../server/articles/lang.js';
import { FLAG } from '../server/processing/tokenize.js';

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('acceptance #7: corpus of 20 real-world style pages is cleaned', () => {
  assert.ok(pages.length >= 20);
  const failures = [];
  for (const page of pages) {
    const s = scorePage(page);
    const leaks = (CLUTTER_SNIPPETS[page.name] || []).filter((c) => new RegExp(`(^|[^\\p{L}])${escRe(c)}`, 'iu').test(s.text));
    if (s.recall < 0.95) failures.push(`${page.name}: recall ${(s.recall * 100).toFixed(1)}%`);
    if (s.extraRatio > 0.02) failures.push(`${page.name}: ${(s.extraRatio * 100).toFixed(1)}% extra words (${s.extras.slice(0, 10).join(' ')})`);
    if (s.markup) failures.push(`${page.name}: markup left: ${s.markup}`);
    if (leaks.length) failures.push(`${page.name}: clutter leaked: ${leaks.join(', ')}`);
    if (s.result.confidence !== 'high') failures.push(`${page.name}: low confidence (${s.result.lowReasons})`);
    // NFR-PERF-03: well under 5 s without network.
    if (s.ms > 5000) failures.push(`${page.name}: took ${s.ms} ms`);
  }
  assert.deepEqual(failures, []);
});

test('metadata comes from Open Graph, JSON-LD and meta tags (FR-ART-30)', () => {
  const html = `<html lang="de-DE"><head><title>Fallback | Site</title>
    <meta property="og:title" content="OG Title"><meta property="og:site_name" content="The Site">
    <meta property="og:image" content="/img/lead.jpg"><link rel="canonical" href="https://site.test/a">
    <script type="application/ld+json">{"@type":"BlogPosting","headline":"LD","author":[{"name":"A One"},{"name":"B Two"}],"datePublished":"2025-12-01T10:00:00Z"}</script>
    </head><body><article><p>${'Wort und Satz. '.repeat(100)}</p></article></body></html>`;
  const r = extractArticle(html, { url: 'https://site.test/a?utm_source=x' });
  assert.equal(r.meta.title, 'OG Title');
  assert.equal(r.meta.siteName, 'The Site');
  assert.equal(r.meta.byline, 'A One, B Two');
  assert.equal(r.meta.publishedAt, Date.parse('2025-12-01T10:00:00Z'));
  assert.equal(r.meta.canonicalUrl, 'https://site.test/a');
  assert.equal(r.meta.leadImage, 'https://site.test/img/lead.jpg');
  assert.equal(r.meta.language, 'de');
});

test('language is detected when not declared', () => {
  assert.equal(detectLanguage('El ayuntamiento anunció que los vecinos de la ciudad podrán usar el nuevo paseo por la tarde y con sus familias.'.repeat(3)), 'es');
  assert.equal(detectLanguage('The council said that the new path will be open in the evening and that it is for all of the families.'.repeat(3)), 'en');
});

test('inline clean-up: footnotes, bare URLs, emoji, spacing (FR-ART-25, FR-ART-26)', () => {
  assert.equal(cleanInlineText('Seals dive deep.[12] They rest[citation needed] often ↩︎'), 'Seals dive deep. They rest often');
  assert.equal(cleanInlineText('See https://www.example.org/a/b?c=1, then go.'), 'See example.org, then go.');
  assert.equal(cleanInlineText('Great 🎉 news', { removeEmoji: true }).replace(/\s+/g, ' '), 'Great news');
  assert.equal(cleanInlineText('Great 🎉 news'), 'Great 🎉 news');
  const r = extractArticle(
    `<article><p>${'Some text here. '.repeat(60)}</p><p>soft­hy​phen&nbsp;&amp;\tco <span>word</span><span>word</span> <b>Hel</b>lo café</p></article>`,
    { url: 'https://x.test/' },
  );
  const last = r.blocks[r.blocks.length - 1].text;
  assert.equal(last, 'softhyphen & co word word Hello café');
});

test('structure: lists, quotes, verse, code and tables (FR-ART-23, FR-ART-24, FR-ART-29)', () => {
  const html = `<article><h2>Intro</h2><p>${'Plain words in a row. '.repeat(40)}</p>
    <ul><li>One item</li><li>Two <em>item</em></li></ul><blockquote><p>Quoted line.</p></blockquote>
    <p>Roses are red,<br>violets are blue</p><pre><code>let x = 1;</code></pre>
    <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>
    <h2>Second</h2><p>More text here.</p><h2>Third</h2><p>End text.</p>
    <script>evil()</script><p onclick="x()" style="color:red">Styled <a href="javascript:alert(1)">link</a> text.</p></article>`;
  const r = extractArticle(html, { url: 'https://x.test/' });
  const stored = blocksToHtml(r.blocks);
  const tags = new Set([...stored.matchAll(/<\/?([a-z0-9]+)/g)].map((m) => m[1]));
  for (const t of tags) assert.ok(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'ul', 'ol', 'li', 'blockquote', 'br', 'em', 'strong', 'pre', 'code', 'table', 'tbody', 'tr', 'th', 'td'].includes(t), t);
  assert.doesNotMatch(stored, /onclick|style=|javascript:|evil|href/);
  const { tokens, chapters } = processArticleHtml(stored);
  const words = tokens.map((t) => t[0]);
  const text = words.join(' ');
  assert.match(text, new RegExp(escRe(CODE_MARKER)));
  assert.match(text, new RegExp(escRe(TABLE_MARKER)));
  assert.doesNotMatch(text, /let x/);
  // Each list item and each verse line is its own phrase.
  const starts = (w) => tokens[words.indexOf(w)][1] & FLAG.PHRASE_START;
  assert.ok(starts('One'));
  assert.ok(starts('Two'));
  assert.ok(starts('violets'));
  // Three headings → chapters (FR-ART-33).
  assert.deepEqual(chapters.map((c) => c.title), ['Intro', 'Second', 'Third']);
});

test('captions are dropped by default and kept when asked (FR-ART-24)', () => {
  const html = `<article><p>${'Body text sentence. '.repeat(60)}</p><figure><img src="a.jpg"><figcaption>A small boat at dawn</figcaption></figure><p>${'More body text. '.repeat(20)}</p></article>`;
  const off = extractArticle(html, { url: 'https://x.test/' });
  assert.ok(!off.blocks.some((b) => /small boat/.test(b.text)));
  const on = extractArticle(html, { url: 'https://x.test/', keepCaptions: true });
  assert.ok(on.blocks.some((b) => /small boat/.test(b.text)));
});

test('low confidence: short pages, link farms and login pages (FR-ART-28)', () => {
  const login = extractArticle('<html><body><h1>Sign in</h1><form><input name="u"><input type="password"></form><p>Welcome back. Please sign in to continue reading.</p></body></html>', { url: 'https://x.test/' });
  assert.equal(login.confidence, 'low');
  const links = extractArticle(`<html><body><div>${Array.from({ length: 80 }, (_, i) => `<p><a href="/${i}">Link number ${i} to another page here</a> new</p>`).join('')}</div></body></html>`, { url: 'https://x.test/' });
  assert.equal(links.confidence, 'low');
  const spa = extractArticle('<html><head><script src="/app.js"></script></head><body><div id="root"></div><noscript>You need to enable JavaScript to run this app.</noscript></body></html>', { url: 'https://x.test/' });
  assert.equal(spa.confidence, 'low');
  assert.equal(spa.needsJs, true);
});

test('pasted text becomes paragraphs (FR-ART-06)', () => {
  const r = pastedArticle({ title: ' My  title ', text: 'First paragraph line one\nline two.\n\nSecond paragraph.\n\n- a point\n- another point' });
  assert.equal(r.meta.title, 'My title');
  assert.deepEqual(r.blocks.map((b) => b.type), ['p', 'p', 'li', 'li']);
  assert.equal(r.confidence, 'high');
});

test('URL normalisation removes tracking parameters (FR-ART-07, FR-ART-10)', () => {
  assert.equal(
    normalizeUrl('http://WWW.Example.com:80/a/b/?utm_source=x&b=2&fbclid=1&a=1&gclid=z#frag'),
    'https://example.com/a/b?a=1&b=2',
  );
  assert.equal(normalizeUrl('https://example.com/a/'), normalizeUrl('https://example.com/a?utm_medium=email'));
  assert.equal(parseUserUrl('ftp://example.com/x').error, 'scheme');
  assert.equal(parseUserUrl('javascript:alert(1)').error, 'scheme');
  assert.equal(parseUserUrl('example.com/page').url.toString(), 'https://example.com/page');
});

test('character encodings: header, meta charset and sniffing (FR-ART-11)', () => {
  const latin1 = Buffer.from('<html><head><meta charset="iso-8859-1"></head><body>Caf\xe9</body></html>', 'latin1');
  assert.match(decodeHtml(latin1, {}), /Café/);
  const sjis = new Uint8Array([0x82, 0xa0]); // "あ" in Shift_JIS
  assert.equal(decodeHtml(Buffer.from(sjis), { 'content-type': 'text/html; charset=shift_jis' }), 'あ');
  assert.match(decodeHtml(Buffer.from('<p>naïve</p>'), {}), /naïve/);
  assert.match(decodeHtml(Buffer.from('<p>na\xefve</p>', 'latin1'), {}), /naïve/);
});
