import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TokenBuilder, FLAG, isSentenceEnd, splitWords, markPhrases, finalizeChapters } from '../server/processing/tokenize.js';

const phrases = (tokens) => {
  const out = [];
  for (const [w, f] of tokens) {
    if (f & FLAG.PHRASE_START) out.push([]);
    out[out.length - 1].push(w);
  }
  return out.map((p) => p.join(' '));
};

test('sentences become phrases; paragraph ends are boundaries', () => {
  const b = new TokenBuilder();
  b.addText('It was cold. The clocks struck thirteen! Did he care? ');
  b.addText('“Yes,” she said.');
  b.endBlock();
  b.addText('A heading without punctuation');
  b.endBlock('h');
  b.addText('Next paragraph');
  const tokens = b.finish();
  assert.deepEqual(phrases(tokens), [
    'It was cold.',
    'The clocks struck thirteen!',
    'Did he care?',
    '“Yes,” she said.',
    'A heading without punctuation',
    'Next paragraph',
  ]);
  const heading = tokens.find(([w]) => w === 'heading');
  assert.ok(heading[1] & FLAG.HEADING);
  const said = tokens.find(([w]) => w === 'said.');
  assert.ok(said[1] & FLAG.PARA_END);
  const yes = tokens.find(([w]) => w === '“Yes,”');
  assert.ok(yes[1] & FLAG.CLAUSE);
});

test('abbreviations and initials do not end sentences', () => {
  assert.equal(isSentenceEnd('Mr.', 'Smith'), false);
  assert.equal(isSentenceEnd('J.', 'R.'), false);
  assert.equal(isSentenceEnd('e.g.', 'this'), false);
  assert.equal(isSentenceEnd('end.', 'Then'), true);
  assert.equal(isSentenceEnd('end."', 'Then'), true);
  assert.equal(isSentenceEnd('wait…', 'and'), false);
  assert.equal(isSentenceEnd('U.S.', 'army'), false);
});

test('long phrases are split at clause breaks, max 40 words', () => {
  const words = [];
  for (let i = 0; i < 100; i++) words.push(i % 15 === 14 ? `w${i},` : `w${i}`);
  const b = new TokenBuilder();
  b.addText(words.join(' ') + '.');
  const tokens = b.finish();
  const ps = phrases(tokens);
  assert.ok(ps.length >= 3);
  for (const p of ps) assert.ok(p.split(' ').length <= 40, p);
  // Splits happen right after a comma.
  for (let i = 0; i < ps.length - 1; i++) assert.match(ps[i], /,$/);
});

test('phrases with no clause break are force-split', () => {
  const tokens = Array.from({ length: 90 }, (_, i) => [`w${i}`, 0]);
  tokens[89][1] = FLAG.PARA_END | FLAG.SENT_END;
  markPhrases(tokens, 40);
  const starts = tokens.map((t, i) => (t[1] & FLAG.PHRASE_START ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(starts, [0, 40, 80]);
});

test('em dashes between words split the words', () => {
  assert.deepEqual(splitWords('yes—no and soft­hyphen'), ['yes—', 'no', 'and', 'softhyphen']);
});

test('mark() gives the index of the next word', () => {
  const b = new TokenBuilder();
  b.addText('one two ');
  assert.equal(b.mark(), 2);
  b.addText('thr');
  assert.equal(b.mark(), 2);
  b.endBlock();
  assert.equal(b.mark(), 3);
});

test('nested chapters end at the next chapter of the same or higher level', () => {
  const ch = finalizeChapters(
    [
      { title: 'Part 1', level: 0, start: 0 },
      { title: '1.1', level: 1, start: 10 },
      { title: '1.2', level: 1, start: 20 },
      { title: 'Part 2', level: 0, start: 30 },
    ],
    50,
  );
  assert.deepEqual(
    ch.map((c) => [c.title, c.start, c.end]),
    [
      ['Part 1', 0, 29],
      ['1.1', 10, 19],
      ['1.2', 20, 29],
      ['Part 2', 30, 49],
    ],
  );
});
