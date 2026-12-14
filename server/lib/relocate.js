import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Carry reading positions over to a new version of a book (FR-CAL-17): the
 * words around each saved position are remembered before the book is
 * re-imported, then searched for in the new text. Fallback: same chapter
 * (by title, else by number) at the same relative position, else same %.
 */

const CONTEXT_BEFORE = 6;
const CONTEXT_AFTER = 14;

const norm = (w) => String(w).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

async function readTokens(storage, bookId, chunkSize, from, to) {
  const out = [];
  if (!chunkSize) return out;
  for (let c = Math.floor(from / chunkSize); c * chunkSize < to; c++) {
    let chunk;
    try {
      chunk = JSON.parse(await fs.readFile(path.join(storage.bookDir(bookId), 'content', `${c}.json`), 'utf8'));
    } catch {
      break;
    }
    for (let i = 0; i < chunk.length; i++) {
      const idx = c * chunkSize + i;
      if (idx >= from && idx < to) out.push(chunk[i][0]);
    }
  }
  return out;
}

export async function readAllWords(storage, bookId, chunkSize, total) {
  return readTokens(storage, bookId, chunkSize, 0, total);
}

/** Snapshot every reading position of `book` before it is replaced. Returns JSON text or null. */
export async function captureAnchors(db, storage, book) {
  if (book.status !== 'ready') return null;
  const rows = await db.all('SELECT * FROM reading_progress WHERE book_id = ?', [book.id]);
  if (!rows.length) return null;
  const chapters = await db.all('SELECT idx, title, start_word_index, end_word_index FROM book_chapters WHERE book_id = ? ORDER BY idx', [book.id]);
  const total = Number(book.word_count);
  const chunkSize = Number(book.chunk_size);
  const users = [];
  for (const r of rows) {
    const wi = Number(r.word_index);
    const from = Math.max(0, wi - CONTEXT_BEFORE);
    const context = await readTokens(storage, book.id, chunkSize, from, Math.min(total, wi + CONTEXT_AFTER));
    const ch = [...chapters].reverse().find((c) => Number(c.start_word_index) <= wi);
    users.push({
      userId: r.user_id,
      wordIndex: wi,
      offset: wi - from,
      context,
      fraction: total > 0 ? wi / total : 0,
      chapterIndex: ch ? Number(ch.idx) : null,
      chapterTitle: ch?.title ?? null,
      chapterFraction: ch
        ? (wi - Number(ch.start_word_index)) / Math.max(1, Number(ch.end_word_index) - Number(ch.start_word_index) + 1)
        : null,
    });
  }
  return JSON.stringify({ users });
}

/** Best new index for one saved position. */
export function locate(anchor, words, chapters) {
  const total = words.length;
  if (!total) return 0;
  const target = anchor.context.map(norm);
  const expected = Math.round(anchor.fraction * total);
  const n = words.map(norm);
  // Try the longest context first, then shorter windows around the position.
  const windows = [];
  for (let len = target.length; len >= 4; len = Math.floor(len * 0.66)) {
    const start = Math.max(0, Math.min(anchor.offset - Math.floor(len / 3), target.length - len));
    windows.push([start, len]);
  }
  for (const [ws, len] of windows) {
    const needle = target.slice(ws, ws + len);
    if (needle.filter(Boolean).length < 4) continue;
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i + len <= total; i++) {
      if (n[i] !== needle[0]) continue;
      let ok = true;
      for (let j = 1; j < len; j++) {
        if (n[i + j] !== needle[j]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      const pos = i + (anchor.offset - ws);
      const d = Math.abs(pos - expected);
      if (d < bestDist) {
        best = pos;
        bestDist = d;
      }
    }
    if (best >= 0) return Math.max(0, Math.min(total - 1, best));
  }
  // Fallback: same chapter, same relative position.
  if (anchor.chapterFraction != null && chapters?.length) {
    const ch =
      (anchor.chapterTitle && chapters.find((c) => c.title === anchor.chapterTitle)) ||
      (anchor.chapterIndex != null && chapters.length > anchor.chapterIndex ? chapters[anchor.chapterIndex] : null);
    if (ch) return Math.min(total - 1, ch.start + Math.round(anchor.chapterFraction * (ch.end - ch.start + 1)));
  }
  return Math.max(0, Math.min(total - 1, expected));
}

/** Apply saved anchors to the freshly processed book. */
export async function applyAnchors(db, storage, bookId, anchorJson) {
  let data;
  try {
    data = JSON.parse(anchorJson);
  } catch {
    return;
  }
  const book = await db.get('SELECT word_count, chunk_size FROM books WHERE id = ?', [bookId]);
  if (!book) return;
  const total = Number(book.word_count);
  const words = await readAllWords(storage, bookId, Number(book.chunk_size), total);
  const chapters = (await db.all('SELECT idx, title, start_word_index, end_word_index FROM book_chapters WHERE book_id = ? ORDER BY idx', [bookId])).map(
    (c) => ({ title: c.title, start: Number(c.start_word_index), end: Number(c.end_word_index) }),
  );
  for (const a of data.users || []) {
    const wi = locate(a, words, chapters);
    const percent = total > 0 ? Math.min(100, Math.round(((wi + 1) / total) * 10000) / 100) : 0;
    const ch = [...chapters].reverse().find((c) => c.start <= wi);
    await db.run(
      'UPDATE reading_progress SET word_index = ?, percent = ?, chapter_title = ?, updated_at = ? WHERE user_id = ? AND book_id = ?',
      [
      wi,
      percent,
      ch?.title ?? null,
      Date.now(),
      a.userId,
      bookId,
      ],
    );
  }
}
