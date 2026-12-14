import { FLAG } from './flags.js';
import { graphemes } from './anchor.js';

export const DEFAULT_MULTIPLIERS = Object.freeze({
  clause: 1.5,
  sentence: 2.0,
  paragraph: 2.5,
  longWord: 1.2,
  longWordStep: 0.04,
  symbols: 1.3,
});

const LETTER_RE = /\p{L}/u;
const DIGIT_RE = /\p{N}/u;

/**
 * Multiplier for how long a word stays on screen (FR-RDR-11):
 * punctuation pause (the strongest of clause / sentence / paragraph),
 * times long-word factor, times numbers-or-symbols factor.
 */
export function wordFactor(text, flags, m = DEFAULT_MULTIPLIERS) {
  let f = 1;
  if (flags & FLAG.PARA_END) f = m.paragraph;
  else if (flags & FLAG.SENT_END) f = m.sentence;
  else if (flags & FLAG.CLAUSE) f = m.clause;

  const g = graphemes(text);
  let letters = 0;
  let other = 0;
  let digits = 0;
  for (const c of g) {
    if (LETTER_RE.test(c)) letters++;
    else if (DIGIT_RE.test(c)) digits++;
    else other++;
  }
  const n = letters + digits;
  if (n > 8) f *= m.longWord + m.longWordStep * (n - 9);
  // Numbers, or words where many characters are symbols (ignoring one trailing punctuation mark).
  const symbolish = Math.max(0, other - 1);
  if (digits > 0 || (g.length >= 3 && symbolish / g.length > 0.3)) f *= m.symbols;
  return f;
}

/** Display time in ms for a word at `wpm`, including the optional ramp-up. */
export function wordDuration(text, flags, { wpm, multipliers = DEFAULT_MULTIPLIERS, rampStep = null, rampWords = 8 }) {
  const base = 60000 / wpm;
  let d = base * wordFactor(text, flags, multipliers);
  if (rampStep !== null && rampStep < rampWords) {
    // FR-RDR-12: start at ~60% speed and reach the target over the first words.
    const speed = 0.6 + (0.4 * rampStep) / rampWords;
    d /= speed;
  }
  return d;
}
