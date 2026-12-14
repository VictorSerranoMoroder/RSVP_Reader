import { extractArticle, blocksToHtml } from '../../server/articles/extract.js';
import { processArticleHtml } from '../../server/processing/article.js';
import { referenceText } from './pages.js';

const words = (s) =>
  String(s)
    .toLowerCase()
    .normalize('NFC')
    .match(/[\p{L}\p{N}]+/gu) || [];

function multiset(list) {
  const m = new Map();
  for (const w of list) m.set(w, (m.get(w) || 0) + 1);
  return m;
}

/**
 * Score one page the way acceptance criterion #7 does: recall of the
 * reference words, extra words, and leftover markup in the RSVP tokens.
 */
export function scorePage(page) {
  const started = performance.now();
  const result = extractArticle(page.html, { url: `https://example.test/${page.name}` });
  const ms = performance.now() - started;
  // What the reader actually shows: tokens made from the stored HTML.
  const stored = blocksToHtml(result.blocks);
  const { tokens } = processArticleHtml(stored);
  const text = tokens.map((t) => t[0]).join(' ');
  const ref = words(referenceText(page));
  const got = words(text);
  const refSet = multiset(ref);
  const gotSet = multiset(got);
  let matched = 0;
  for (const [w, n] of refSet) matched += Math.min(n, gotSet.get(w) || 0);
  let extra = 0;
  const extras = [];
  for (const [w, n] of gotSet) {
    const over = n - (refSet.get(w) || 0);
    if (over > 0) {
      extra += over;
      extras.push(`${w}×${over}`);
    }
  }
  const markup = /<\/?[a-z][^>]*>|&[a-z]+;|&#x?[0-9a-f]+;|function\s*\(|=>|\{[^}]*:[^}]*\}|gtag|dataLayer|font-family/i.exec(text);
  return {
    name: page.name,
    recall: ref.length ? matched / ref.length : 1,
    extraRatio: ref.length ? extra / ref.length : 0,
    extras,
    markup: markup ? markup[0] : null,
    text,
    result,
    ms,
  };
}
