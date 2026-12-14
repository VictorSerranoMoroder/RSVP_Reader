import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anchorIndex, splitAnchor, anchorIndexForLength } from '../web/src/reader/anchor.js';

test('acceptance #6: anchors for a, read, reading, comprehension, "Hello,"', () => {
  const cases = { a: 'a', read: 'e', reading: 'a', comprehension: 'p', '"Hello,"': 'e' };
  for (const [word, letter] of Object.entries(cases)) {
    assert.equal(splitAnchor(word).anchor, letter, word);
  }
});

test('anchor index table (§3.4.5)', () => {
  assert.equal(anchorIndexForLength(1), 0);
  for (const n of [2, 3, 4, 5]) assert.equal(anchorIndexForLength(n), 1);
  for (const n of [6, 7, 8, 9]) assert.equal(anchorIndexForLength(n), 2);
  for (const n of [10, 11, 12, 13]) assert.equal(anchorIndexForLength(n), 3);
  for (const n of [14, 20, 40]) assert.equal(anchorIndexForLength(n), 4);
});

test('punctuation is skipped for the anchor but still displayed', () => {
  const s = splitAnchor('(word)…');
  assert.equal(s.pre + s.anchor + s.post, '(word)…');
  assert.equal(s.anchor, 'o');
  assert.equal(splitAnchor('—hello—').anchor, 'e');
  assert.equal(splitAnchor('“Wow!”').anchor, 'o');
});

test('punctuation-only words use the middle character', () => {
  assert.equal(anchorIndex('—'), 0);
  assert.equal(anchorIndex('...'), 1);
  assert.equal(anchorIndex('***'), 1);
});

test('grapheme clusters count as one character', () => {
  // "café" with a combining accent: 4 graphemes → index 1
  const word = 'cafés'; // c a f é s = 5 graphemes
  const s = splitAnchor(word);
  assert.equal(s.length, 5);
  assert.equal(s.anchor, 'a');
  const emoji = splitAnchor('👍🏽ok');
  assert.equal(emoji.length, 3);
  assert.equal(emoji.anchor, 'o');
  const accented = splitAnchor('naïveté'); // 7 letters → index 2
  assert.equal(accented.anchor, 'ï');
});
