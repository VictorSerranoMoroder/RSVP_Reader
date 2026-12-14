import { FLAG } from './flags.js';

/**
 * Loads a book's token stream in chunks (NFR-PERF-01) and answers phrase
 * navigation questions. `fetchChunk(from, count)` returns `{ tokens }`.
 */
export class ContentStore {
  constructor({ total, chunkSize = 2000, fetchChunk }) {
    this.total = total;
    this.chunkSize = chunkSize || 2000;
    this.fetchChunk = fetchChunk;
    this.chunks = new Map();
    this.loading = new Map();
  }

  chunkOf(i) {
    return Math.floor(i / this.chunkSize);
  }

  has(i) {
    const c = this.chunks.get(this.chunkOf(i));
    return !!c && c[i - this.chunkOf(i) * this.chunkSize] !== undefined;
  }

  token(i) {
    if (i < 0 || i >= this.total) return undefined;
    const c = this.chunks.get(this.chunkOf(i));
    return c ? c[i - this.chunkOf(i) * this.chunkSize] : undefined;
  }

  text(i) {
    return this.token(i)?.[0];
  }

  flags(i) {
    return this.token(i)?.[1] ?? 0;
  }

  loadChunk(n) {
    if (n < 0 || n * this.chunkSize >= this.total) return Promise.resolve();
    if (this.chunks.has(n)) return Promise.resolve();
    if (this.loading.has(n)) return this.loading.get(n);
    const p = this.fetchChunk(n * this.chunkSize, this.chunkSize)
      .then((res) => {
        this.chunks.set(n, res.tokens);
        this.loading.delete(n);
      })
      .catch((err) => {
        this.loading.delete(n);
        throw err;
      });
    this.loading.set(n, p);
    return p;
  }

  /** Make sure tokens around `i` are loaded (plus the neighbouring chunks when close to an edge). */
  async ensure(i, margin = 300) {
    const n = this.chunkOf(Math.max(0, Math.min(i, this.total - 1)));
    const jobs = [this.loadChunk(n)];
    const offset = i - n * this.chunkSize;
    if (offset < margin) jobs.push(this.loadChunk(n - 1));
    if (offset > this.chunkSize - margin) jobs.push(this.loadChunk(n + 1));
    await Promise.all(jobs);
  }

  /** Background prefetch of the next chunk while reading. */
  prefetch(i) {
    const n = this.chunkOf(i);
    const offset = i - n * this.chunkSize;
    if (offset > this.chunkSize * 0.6) this.loadChunk(n + 1).catch(() => {});
  }

  isPhraseStart(i) {
    return i <= 0 || !!(this.flags(i) & FLAG.PHRASE_START);
  }

  /** First word of the phrase holding word `i`. */
  phraseStart(i) {
    let j = Math.max(0, Math.min(i, this.total - 1));
    while (j > 0 && this.has(j) && !(this.flags(j) & FLAG.PHRASE_START)) j--;
    return j;
  }

  /** First word of the next phrase after `i`, or -1 if `i` is in the last phrase. */
  nextPhraseStart(i) {
    for (let j = i + 1; j < this.total; j++) {
      if (!this.has(j)) return j; // unknown territory: stop at the loaded edge
      if (this.flags(j) & FLAG.PHRASE_START) return j;
    }
    return -1;
  }

  /**
   * Target of a "tap left" (FR-RDR-21): the start of the current phrase, or of
   * the previous phrase when already within the first `restartWords` words.
   * Returns null at the very start of the book.
   */
  backTarget(i, restartWords = 2) {
    if (i <= 0) return null;
    const ps = this.phraseStart(i);
    if (i - ps >= restartWords) return ps;
    if (ps === 0) return 0;
    return this.phraseStart(ps - 1);
  }

  /** Target of a "tap right" (FR-RDR-22): next phrase start, or the end of the book. */
  forwardTarget(i) {
    const n = this.nextPhraseStart(i);
    return n < 0 ? this.total - 1 : n;
  }

  /** The paragraph around `i` for the paused context view (FR-RDR-06), capped in length. */
  contextRange(i, maxWords = 90) {
    let start = i;
    while (start > 0 && this.has(start - 1) && !(this.flags(start - 1) & FLAG.PARA_END) && i - start < maxWords) start--;
    let end = i;
    while (end < this.total - 1 && this.has(end + 1) && !(this.flags(end) & FLAG.PARA_END) && end - start < maxWords * 2) end++;
    // Too long: fall back to the phrase.
    if (end - start + 1 > maxWords * 2) {
      start = this.phraseStart(i);
      end = Math.max(i, this.nextPhraseStart(i) - 1);
    }
    return { start, end };
  }
}
