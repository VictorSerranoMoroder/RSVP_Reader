/**
 * Turns extracted text into the token stream stored for each book.
 *
 * A token is `[text, flags]`. Flags:
 *   PHRASE_START  first word of a phrase (sentence, or split part of a long one)
 *   PARA_END      last word of a paragraph or heading
 *   SENT_END      word ends a sentence
 *   CLAUSE        word ends with a clause break (, ; : — –)
 *   HEADING       word belongs to a heading
 *
 * The server computes phrase boundaries once, so every device splits phrases
 * the same way (§5).
 */
export const FLAG = Object.freeze({
  PHRASE_START: 1,
  PARA_END: 2,
  SENT_END: 4,
  CLAUSE: 8,
  HEADING: 16,
});

export const MAX_PHRASE_WORDS = 40;
export const CHUNK_SIZE = 2000;

const CLOSERS = `"'”’»›)]}*_`;
const OPENERS = `"'“‘«‹([{¿¡*_`;
const closerRe = new RegExp(`[${escapeRe(CLOSERS)}]+$`, 'u');
const openerRe = new RegExp(`^[${escapeRe(OPENERS)}]+`, 'u');

function escapeRe(s) {
  return s.replace(/[\\\]^-]/g, '\\$&');
}

// Abbreviations that end with a period but usually don't end a sentence.
const ABBREVIATIONS = new Set(
  [
    'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'mt', 'vs', 'e.g', 'i.e', 'cf', 'fig', 'figs', 'no', 'nos',
    'vol', 'vols', 'ch', 'chap', 'p', 'pp', 'approx', 'inc', 'ltd', 'co', 'corp', 'gen', 'gov', 'sen', 'rep', 'rev',
    'col', 'capt', 'lt', 'sgt', 'messrs', 'mme', 'mlle', 'sra', 'sr', 'srta', 'ed', 'eds', 'al', 'ca', 'esp',
  ].map((s) => s.toLowerCase()),
);

export function stripClosers(word) {
  return word.replace(closerRe, '');
}

export function isClauseEnd(word) {
  const w = stripClosers(word);
  return /[,;:—–]$/u.test(w) || /[—–]$/u.test(word);
}

/** Whether `word` ends a sentence, looking at the next word in the paragraph. */
export function isSentenceEnd(word, next) {
  const w = stripClosers(word);
  if (!/[.!?…‽。！？]$/u.test(w)) return false;
  if (/[!?…‽。！？]$/u.test(w) || /\.\.\.$/.test(w)) {
    // "…" followed by a lowercase word continues the sentence.
    if (next && /^\p{Ll}/u.test(next.replace(openerRe, ''))) return false;
    return true;
  }
  // Ends with a single period.
  const core = w.slice(0, -1).replace(openerRe, '');
  if (ABBREVIATIONS.has(core.toLowerCase())) return false;
  if (/^\p{Lu}$/u.test(core)) return false; // initials: "J. R. R. Tolkien"
  if (/^(\p{L}\.)+\p{L}$/u.test(core)) return false; // "U.S" in "U.S."
  if (next) {
    const n = next.replace(openerRe, '');
    if (/^\p{Ll}/u.test(n)) return false; // "e.g. this", "approx. ten"
  }
  return true;
}

/** Split a block of text into display words. */
export function splitWords(text) {
  const out = [];
  const cleaned = text
    .replace(/­/g, '') // soft hyphen
    .replace(/[​⁠﻿]/g, ' ');
  for (const raw of cleaned.split(/\s+/u)) {
    if (!raw) continue;
    // Break "word—word" after the dash so each part can be shown on its own.
    const parts = raw.split(/(?<=\p{L}[—]+)(?=\p{L})/u);
    for (const p of parts) if (p) out.push(p);
  }
  return out;
}

export class TokenBuilder {
  constructor() {
    this.tokens = [];
    this.pending = '';
  }

  addText(text) {
    if (text) this.pending += text;
  }

  /** Word index at the current position (for TOC anchors and page starts). */
  mark() {
    const words = splitWords(this.pending);
    const partial = this.pending.length > 0 && !/\s$/u.test(this.pending) && words.length > 0 ? 1 : 0;
    return this.tokens.length + words.length - partial;
  }

  /** End the current paragraph (`kind` = 'p') or heading ('h'). */
  endBlock(kind = 'p') {
    const words = splitWords(this.pending);
    this.pending = '';
    if (!words.length) return;
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      let flags = 0;
      if (kind === 'h') flags |= FLAG.HEADING;
      if (i === words.length - 1) flags |= FLAG.PARA_END | FLAG.SENT_END;
      else if (isSentenceEnd(w, words[i + 1])) flags |= FLAG.SENT_END;
      if (isClauseEnd(w)) flags |= FLAG.CLAUSE;
      this.tokens.push([w, flags]);
    }
  }

  /** Compute phrase starts and return the final token array. */
  finish(maxPhrase = MAX_PHRASE_WORDS) {
    this.endBlock();
    markPhrases(this.tokens, maxPhrase);
    return this.tokens;
  }
}

/** Set PHRASE_START on every token that begins a phrase (sentence or split part). */
export function markPhrases(tokens, maxPhrase = MAX_PHRASE_WORDS) {
  let start = 0;
  const n = tokens.length;
  while (start < n) {
    let end = start;
    while (end < n - 1 && !(tokens[end][1] & (FLAG.SENT_END | FLAG.PARA_END))) end++;
    // Phrase is [start, end]. Split if longer than maxPhrase at clause breaks.
    let s = start;
    while (end - s + 1 > maxPhrase) {
      const limit = s + maxPhrase - 1;
      let cut = -1;
      const minCut = s + Math.max(2, Math.floor(maxPhrase / 4));
      for (let i = limit; i >= minCut; i--) {
        if (tokens[i][1] & FLAG.CLAUSE) {
          cut = i;
          break;
        }
      }
      if (cut < 0) cut = limit;
      tokens[s][1] |= FLAG.PHRASE_START;
      s = cut + 1;
    }
    tokens[s][1] |= FLAG.PHRASE_START;
    start = end + 1;
  }
  return tokens;
}

/** Chapter end indices from sorted starts. */
export function finalizeChapters(chapters, wordCount) {
  const list = chapters
    .filter((c) => c.title && Number.isFinite(c.start) && c.start >= 0 && c.start < Math.max(1, wordCount))
    .map((c, i) => ({ ...c, order: i }))
    .sort((a, b) => a.start - b.start || a.order - b.order);
  return list.map((c, i) => {
    let end = wordCount - 1;
    for (let j = i + 1; j < list.length; j++) {
      // A chapter runs until the next entry at the same or a higher outline level.
      if (list[j].start > c.start && (list[j].level ?? 0) <= (c.level ?? 0)) {
        end = list[j].start - 1;
        break;
      }
    }
    return { title: c.title.slice(0, 300), level: c.level ?? 0, start: c.start, end: Math.max(c.start, end) };
  });
}
