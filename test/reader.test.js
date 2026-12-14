import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ContentStore } from '../web/src/reader/content.js';
import { RsvpEngine } from '../web/src/reader/engine.js';
import { wordFactor, wordDuration, DEFAULT_MULTIPLIERS } from '../web/src/reader/timing.js';
import { TokenBuilder } from '../server/processing/tokenize.js';

function makeStore(text, chunkSize = 2000) {
  const b = new TokenBuilder();
  for (const para of text.split('\n')) {
    b.addText(para);
    b.endBlock();
  }
  const tokens = b.finish();
  const store = new ContentStore({
    total: tokens.length,
    chunkSize,
    fetchChunk: async (from, count) => ({ tokens: tokens.slice(from, from + count) }),
  });
  return { store, tokens };
}

const TEXT =
  'First sentence is here. Second sentence goes on for a while longer. Third one.\nNew paragraph starts. It ends.';

test('acceptance #8: tap left goes to phrase start, then previous phrase; tap right to next phrase', async () => {
  const { store, tokens } = makeStore(TEXT);
  await store.ensure(0);
  const idx = (w) => tokens.findIndex(([x]) => x === w);
  // Halfway through the second sentence ("on").
  const mid = idx('on');
  const first = store.backTarget(mid, 2);
  assert.equal(tokens[first][0], 'Second');
  const second = store.backTarget(first, 2);
  assert.equal(tokens[second][0], 'First');
  // Already within the first 2 words of a phrase → previous phrase.
  assert.equal(tokens[store.backTarget(idx('Second') + 1, 2)][0], 'First');
  // Very start of the book: nothing happens.
  assert.equal(store.backTarget(0, 2), null);
  // Tap right from the middle of a sentence → next phrase.
  assert.equal(tokens[store.forwardTarget(mid)][0], 'Third');
  // Across a paragraph.
  assert.equal(tokens[store.forwardTarget(idx('one.'))][0], 'New');
  // In the last phrase → end of the book.
  assert.equal(store.forwardTarget(idx('It')), tokens.length - 1);
});

test('phrase navigation works across chunk boundaries', async () => {
  const { store, tokens } = makeStore(TEXT, 5);
  await store.ensure(12);
  await store.ensure(0);
  const i = tokens.findIndex(([x]) => x === 'while');
  await store.ensure(i);
  assert.equal(tokens[store.phraseStart(i)][0], 'Second');
});

test('timing multipliers (FR-RDR-11)', () => {
  const m = DEFAULT_MULTIPLIERS;
  assert.equal(wordFactor('word', 0, m), 1);
  assert.equal(wordFactor('word,', 8, m), 1.5);
  assert.equal(wordFactor('word.', 4, m), 2.0);
  assert.equal(wordFactor('word.', 4 | 2, m), 2.5);
  assert.ok(wordFactor('extraordinary', 0, m) >= 1.2);
  assert.ok(wordFactor('incomprehensibilities', 0, m) > wordFactor('extraordinary', 0, m));
  assert.equal(wordFactor('1984', 0, m), 1.3);
  assert.equal(wordDuration('word', 0, { wpm: 300 }), 200);
  // Ramp-up starts at 60 % speed.
  assert.ok(Math.abs(wordDuration('word', 0, { wpm: 300, rampStep: 0, rampWords: 8 }) - 200 / 0.6) < 1e-9);
});

function fakeClock() {
  let now = 0;
  const frames = [];
  return {
    now: () => now,
    raf: (f) => {
      frames.push(f);
      return frames.length;
    },
    caf: () => {},
    // Advance in display frames of `dt` ms.
    run(ms, dt = 1000 / 60) {
      const end = now + ms;
      while (now < end) {
        now += dt;
        const fs = frames.splice(0);
        for (const f of fs) f(now);
      }
    },
  };
}

test('average speed stays within ±2 % of target over a minute (FR-RDR-13)', async () => {
  const words = Array.from({ length: 3000 }, (_, i) => `word${i % 7 === 0 ? 's' : ''}`).join(' ');
  const { store } = makeStore(words);
  await store.ensure(0);
  for (const wpm of [300, 1000]) {
    const clock = fakeClock();
    let shown = 0;
    const engine = new RsvpEngine({ store, now: clock.now, raf: clock.raf, caf: clock.caf, onFrame: () => shown++ });
    engine.update({ wpm, rampUp: false, multipliers: { ...DEFAULT_MULTIPLIERS } });
    engine.show(0);
    shown = 0;
    engine.play();
    clock.run(60_000);
    engine.pause();
    // All words in this text have factor 1 except the final one.
    const expected = wpm;
    const actual = shown - 1; // the first frame re-shows the current word
    assert.ok(Math.abs(actual - expected) / expected <= 0.02, `wpm ${wpm}: showed ${actual}`);
  }
});

test('pause and resume never skip a word (FR-RDR-20)', async () => {
  const { store } = makeStore('one two three four five six seven eight nine ten');
  await store.ensure(0);
  const clock = fakeClock();
  const seen = [];
  const engine = new RsvpEngine({ store, now: clock.now, raf: clock.raf, caf: clock.caf, onFrame: (f) => seen.push(f.start) });
  engine.update({ wpm: 600, rampUp: true, multipliers: { ...DEFAULT_MULTIPLIERS } });
  engine.show(0);
  engine.play();
  clock.run(450);
  engine.pause(); // hold detected
  const pausedAt = engine.index;
  clock.run(2000);
  assert.equal(engine.index, pausedAt);
  engine.play(); // release
  clock.run(5000);
  const unique = [...new Set(seen)];
  assert.deepEqual(unique, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(seen.filter((i) => i === pausedAt).length >= 2, true, 'paused word is shown again on resume');
});

test('speed changes apply from the next word without pausing (FR-RDR-16)', async () => {
  const { store } = makeStore(Array.from({ length: 100 }, () => 'word').join(' '));
  await store.ensure(0);
  const clock = fakeClock();
  const times = [];
  const engine = new RsvpEngine({ store, now: clock.now, raf: clock.raf, caf: clock.caf, onFrame: () => times.push(clock.now()) });
  engine.update({ wpm: 300, rampUp: false, multipliers: { ...DEFAULT_MULTIPLIERS } });
  engine.show(0);
  engine.play();
  clock.run(1000, 1);
  engine.setWpm(600);
  assert.equal(engine.playing, true);
  const n = times.length;
  clock.run(1000, 1);
  // After the switch: one more 200 ms word, then 100 ms words.
  const later = times.slice(n + 1);
  const gaps = later.slice(1).map((t, i) => t - later[i]);
  assert.ok(gaps.length > 5);
  for (const g of gaps) assert.ok(Math.abs(g - 100) <= 1, `gap ${g}`);
});

test('seek keeps play state; word groups combine short words', async () => {
  const { store } = makeStore('I am at the big red house. Then we go.');
  await store.ensure(0);
  const clock = fakeClock();
  const frames = [];
  const engine = new RsvpEngine({ store, now: clock.now, raf: clock.raf, caf: clock.caf, onFrame: (f) => frames.push(f.text) });
  engine.update({ wpm: 300, wordGroup: 3, rampUp: false });
  engine.show(0);
  assert.equal(frames.at(-1), 'I am at');
  engine.play();
  engine.seek(7);
  assert.equal(engine.playing, true);
  assert.equal(frames.at(-1), 'Then we go.');
});
