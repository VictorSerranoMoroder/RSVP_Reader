/**
 * Anchor letter (Optimal Recognition Point) selection, §3.4.5.
 * This is the single function to change for other methods (e.g. RTL scripts).
 */
const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

export function graphemes(s) {
  if (segmenter) return Array.from(segmenter.segment(s), (x) => x.segment);
  return Array.from(s);
}

// Leading/trailing punctuation that is skipped when choosing the anchor
// (quotes, brackets, , . ; : ! ? … — and all other Unicode punctuation).
const PUNCT_RE = /^[\p{P}]+$/u;
// Characters that are not letters/numbers at all (punctuation or symbols).
const NON_WORD_RE = /^[\p{P}\p{S}\p{Z}]+$/u;

export function anchorIndexForLength(n) {
  if (n <= 1) return 0;
  if (n <= 5) return 1;
  if (n <= 9) return 2;
  if (n <= 13) return 3;
  return 4;
}

/**
 * Returns the grapheme index of the anchor letter in `word`.
 * Examples: a→0 ("a"), read→1 ("e"), reading→2 ("a"), comprehension→3 ("p"),
 * "Hello," → 2 ("e", after the opening quote).
 */
export function anchorIndex(word, g = graphemes(word)) {
  const len = g.length;
  if (len === 0) return 0;
  let start = 0;
  let end = len;
  while (start < end && PUNCT_RE.test(g[start])) start++;
  while (end > start && PUNCT_RE.test(g[end - 1])) end--;
  const core = g.slice(start, end);
  if (core.length === 0 || core.every((c) => NON_WORD_RE.test(c))) {
    return Math.floor((len - 1) / 2); // only punctuation or symbols: middle character
  }
  return start + anchorIndexForLength(core.length);
}

/** Split a word into the text before the anchor, the anchor, and the text after it. */
export function splitAnchor(word) {
  const g = graphemes(word);
  const i = anchorIndex(word, g);
  return { pre: g.slice(0, i).join(''), anchor: g[i] ?? '', post: g.slice(i + 1).join(''), index: i, length: g.length };
}
