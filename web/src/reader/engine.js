import { FLAG } from './flags.js';
import { graphemes } from './anchor.js';
import { wordDuration, DEFAULT_MULTIPLIERS } from './timing.js';

const MAX_GROUP_WORD_LEN = 4;
const MAX_GROUP_CHARS = 12;
const LATE_RESET_MS = 250;

/**
 * Playback scheduler (FR-RDR-10..14). Uses requestAnimationFrame against an
 * ideal timeline (`nextDue`), so frame jitter never accumulates into drift
 * (FR-RDR-13). A "frame" is one word, or a group of 2–3 short words.
 */
export class RsvpEngine {
  constructor({
    store,
    onFrame = () => {},
    onState = () => {},
    onEnd = () => {},
    onWaiting = () => {},
    now = () => performance.now(),
    raf = (f) => requestAnimationFrame(f),
    caf = (id) => cancelAnimationFrame(id),
  }) {
    this.store = store;
    this.onFrame = onFrame;
    this.onState = onState;
    this.onEnd = onEnd;
    this.onWaiting = onWaiting;
    this.now = now;
    this.raf = raf;
    this.caf = caf;
    this.settings = { wpm: 300, multipliers: DEFAULT_MULTIPLIERS, rampUp: true, rampUpWords: 8, wordGroup: 1 };
    this.playing = false;
    this.frame = null;
    this.rafId = null;
    this.nextDue = 0;
    this.rampStep = 0;
    this.playStartedAt = 0;
    this.stats = { timeMs: 0, words: 0 };
    this.ended = false;
    this.tick = this.tick.bind(this);
  }

  get index() {
    return this.frame ? this.frame.start : 0;
  }

  get total() {
    return this.store.total;
  }

  update(settings) {
    Object.assign(this.settings, settings);
    if (this.frame && 'wordGroup' in settings) this.frame = this.buildFrame(this.frame.start);
  }

  /** FR-RDR-16: new speed applies from the next word, without pausing. */
  setWpm(wpm) {
    this.settings.wpm = Math.max(100, Math.min(1000, Math.round(wpm / 5) * 5));
    return this.settings.wpm;
  }

  buildFrame(start) {
    const store = this.store;
    const first = store.token(start);
    if (!first) return null;
    let end = start;
    const n = this.settings.wordGroup || 1;
    if (n > 1) {
      let chars = graphemes(first[0]).length;
      const isShort = (tok) => tok && graphemes(tok[0]).length <= MAX_GROUP_WORD_LEN;
      if (isShort(first)) {
        while (end - start + 1 < n) {
          const cur = store.token(end);
          const next = store.token(end + 1);
          if (!isShort(next) || next[1] & FLAG.PHRASE_START) break;
          if (cur[1] & (FLAG.SENT_END | FLAG.PARA_END | FLAG.CLAUSE)) break;
          chars += 1 + graphemes(next[0]).length;
          if (chars > MAX_GROUP_CHARS) break;
          end++;
        }
      }
    }
    const words = [];
    for (let i = start; i <= end; i++) words.push(store.text(i));
    return { start, end, text: words.join(' '), flags: store.flags(end) };
  }

  frameDuration(frame, rampStep) {
    const s = this.settings;
    return wordDuration(frame.text, frame.flags, {
      wpm: s.wpm,
      multipliers: s.multipliers || DEFAULT_MULTIPLIERS,
      rampStep: s.rampUp ? rampStep : null,
      rampWords: s.rampUpWords || 8,
    });
  }

  /** Show word `i` (does not change play state). */
  show(i) {
    const idx = Math.max(0, Math.min(i, this.total - 1));
    const f = this.buildFrame(idx);
    if (!f) return false;
    this.frame = f;
    this.ended = false;
    this.onFrame(f);
    return true;
  }

  play() {
    if (this.playing || !this.frame || this.ended) return;
    this.playing = true;
    this.rampStep = 0;
    const now = this.now();
    this.playStartedAt = now;
    this.onFrame(this.frame); // re-show the current word: no word is skipped
    this.nextDue = now + this.frameDuration(this.frame, this.rampStep);
    this.onState(true);
    this.rafId = this.raf(this.tick);
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    if (this.rafId !== null) this.caf(this.rafId);
    this.rafId = null;
    this.stats.timeMs += Math.max(0, this.now() - this.playStartedAt);
    this.onState(false);
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  /** Jump to word `i`, keeping the play/pause state (FR-RDR-23). */
  seek(i) {
    const ok = this.show(i);
    if (ok && this.playing) {
      this.nextDue = this.now() + this.frameDuration(this.frame, this.settings.rampUp ? this.rampStep : null);
    }
    return ok;
  }

  /** Statistics since the last call (time spent playing, words advanced). */
  takeStats() {
    const now = this.now();
    if (this.playing) {
      this.stats.timeMs += Math.max(0, now - this.playStartedAt);
      this.playStartedAt = now;
    }
    const out = { timeMs: Math.round(this.stats.timeMs), words: this.stats.words };
    this.stats = { timeMs: 0, words: 0 };
    return out;
  }

  tick() {
    this.rafId = null;
    if (!this.playing) return;
    const now = this.now();
    if (now >= this.nextDue) {
      const next = this.frame.end + 1;
      if (next >= this.total) {
        this.stats.words += this.frame.end - this.frame.start + 1;
        this.pause();
        this.ended = true;
        this.onEnd();
        return;
      }
      if (!this.store.has(next)) {
        // Content not loaded yet (slow network): wait for it, then continue.
        this.onWaiting(true);
        this.store
          .ensure(next)
          .then(() => {
            this.onWaiting(false);
            if (this.playing && this.rafId === null) {
              this.nextDue = this.now();
              this.rafId = this.raf(this.tick);
            }
          })
          .catch(() => {
            this.onWaiting(false);
            this.pause();
          });
        return;
      }
      this.stats.words += this.frame.end - this.frame.start + 1;
      this.frame = this.buildFrame(next);
      this.rampStep++;
      this.onFrame(this.frame);
      this.store.prefetch(next);
      const late = now - this.nextDue;
      const base = late > LATE_RESET_MS ? now : this.nextDue;
      this.nextDue = base + this.frameDuration(this.frame, this.rampStep);
    }
    this.rafId = this.raf(this.tick);
  }

  destroy() {
    this.pause();
  }
}
