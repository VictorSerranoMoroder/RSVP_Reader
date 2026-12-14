import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { badRequest, notFound, conflict, HttpError } from '../lib/errors.js';
import {
  BOOK_WITH_PROGRESS_SQL,
  serializeBook,
  serializeProgress,
  listBooks,
  getAccessibleBook,
  auditForeign,
  handleUpload,
  deleteBook,
  readChunk,
  imageTypeOf,
  MIME,
  contentDisposition,
} from '../lib/books.js';
import { loadPrefs } from '../lib/preferences.js';
import { scheduleProgressSync } from '../calibre/service.js';

const MAX_CONTENT_COUNT = 5000;
const MAX_COVER_BYTES = 10 * 1024 * 1024;

function cleanText(v, max) {
  if (v === null) return null;
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.slice(0, max);
}

export default async function bookRoutes(app) {
  const { db, storage } = app;

  app.get('/api/books', async (req) => listBooks(db, req.user.id));

  app.post('/api/books', async (req, reply) => {
    const result = await handleUpload(app, req, req.user.id);
    return reply.status(result.books.length ? 201 : result.errors[0]?.status || 400).send(result);
  });

  app.get('/api/books/:id', async (req) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    const row = await db.get(`${BOOK_WITH_PROGRESS_SQL} WHERE b.id = ?`, [req.user.id, book.id]);
    return serializeBook(row, row);
  });

  // Edit title, author, tags (FR-LIB-10, FR-LIB-14, FR-ADM-06).
  app.patch('/api/books/:id', async (req) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    const body = req.body || {};
    const changes = {};
    if ('title' in body) {
      const t = cleanText(body.title, 300);
      if (!t) throw badRequest('invalid_title', 'Title cannot be empty');
      changes.title = t;
    }
    if ('author' in body) {
      const a = cleanText(body.author, 300);
      if (a === undefined) throw badRequest('invalid_author', 'Invalid author');
      changes.author = a || null;
    }
    if ('archived' in body) {
      if (typeof body.archived !== 'boolean') throw badRequest('invalid_archived', 'archived must be true or false');
      changes.archived = body.archived ? 1 : 0;
    }
    if ('tags' in body) {
      if (!Array.isArray(body.tags)) throw badRequest('invalid_tags', 'Tags must be a list');
      const tags = [...new Set(body.tags.map((t) => cleanText(String(t), 40)).filter(Boolean))].slice(0, 20);
      changes.tags = JSON.stringify(tags);
    }
    const keys = Object.keys(changes);
    if (keys.length) {
      await db.run(`UPDATE books SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [
        ...keys.map((k) => changes[k]),
        Date.now(),
        book.id,
      ]);
      await auditForeign(app, req, book, 'book.update', { fields: keys });
    }
    const row = await db.get(`${BOOK_WITH_PROGRESS_SQL} WHERE b.id = ?`, [req.user.id, book.id]);
    return serializeBook(row, row);
  });

  app.delete('/api/books/:id', async (req) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    await deleteBook(app, book.id);
    await auditForeign(app, req, book, 'book.delete', {});
    return { ok: true };
  });

  // Retry processing of a failed book.
  app.post('/api/books/:id/reprocess', async (req) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    if (book.status === 'processing') throw conflict('already_processing', 'The book is already being processed');
    await db.run("UPDATE books SET status = 'processing', error_message = NULL, updated_at = ? WHERE id = ?", [
      Date.now(),
      book.id,
    ]);
    app.queue.enqueue(book.id);
    return { ok: true };
  });

  // Download the original file (FR-LIB-12).
  app.get('/api/books/:id/file', async (req, reply) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    const file = path.join(storage.bookDir(book.id), book.file_path);
    const stat = await fsp.stat(file).catch(() => null);
    if (!stat) throw notFound('File not found');
    reply.header('Content-Type', book.format === 'article' ? 'text/html; charset=utf-8' : MIME[book.format]);
    reply.header('Content-Length', String(stat.size));
    reply.header('Content-Disposition', contentDisposition(book.original_filename));
    reply.header('Cache-Control', 'private, no-store');
    return reply.send(fs.createReadStream(file));
  });

  app.get('/api/books/:id/cover', async (req, reply) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    if (!book.cover_path) throw notFound('No cover');
    const file = storage.bookFile(book.id, book.cover_path);
    const stat = await fsp.stat(file).catch(() => null);
    if (!stat) throw notFound('No cover');
    const ext = path.extname(book.cover_path).slice(1);
    reply.header('Content-Type', MIME[ext] || 'application/octet-stream');
    reply.header('Content-Length', String(stat.size));
    reply.header('Cache-Control', 'private, max-age=604800');
    return reply.send(fs.createReadStream(file));
  });

  // Replace the cover (FR-LIB-10).
  app.put('/api/books/:id/cover', async (req) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    if (!req.isMultipart()) throw badRequest('not_multipart', 'Expected an image upload');
    const part = await req.file({ limits: { fileSize: MAX_COVER_BYTES } });
    if (!part) throw badRequest('no_file', 'No image was uploaded');
    const buf = await part.toBuffer().catch((err) => {
      if (err.code === 'FST_REQ_FILE_TOO_LARGE') throw new HttpError(413, 'file_too_large', 'Cover image is too large (max 10 MB)');
      throw err;
    });
    const type = imageTypeOf(buf);
    if (!type) throw new HttpError(415, 'unsupported_type', 'Covers must be JPEG, PNG, WebP or GIF images');
    const name = `cover-${crypto.randomBytes(4).toString('hex')}.${type.ext}`;
    await fsp.mkdir(storage.bookDir(book.id), { recursive: true });
    await fsp.writeFile(storage.bookFile(book.id, name), buf);
    await db.run('UPDATE books SET cover_path = ?, updated_at = ? WHERE id = ?', [name, Date.now(), book.id]);
    if (book.cover_path) await fsp.rm(storage.bookFile(book.id, book.cover_path), { force: true }).catch(() => {});
    await auditForeign(app, req, book, 'book.cover', {});
    const row = await db.get(`${BOOK_WITH_PROGRESS_SQL} WHERE b.id = ?`, [req.user.id, book.id]);
    return serializeBook(row, row);
  });

  app.get('/api/books/:id/toc', async (req) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    const chapters = await db.all(
      'SELECT idx, title, level, start_word_index, end_word_index FROM book_chapters WHERE book_id = ? ORDER BY idx',
      [book.id],
    );
    return {
      wordCount: Number(book.word_count),
      chunkSize: Number(book.chunk_size),
      chapters: chapters.map((c) => ({
        index: Number(c.idx),
        title: c.title,
        level: Number(c.level),
        start: Number(c.start_word_index),
        end: Number(c.end_word_index),
      })),
    };
  });

  // A range of tokens: [text, flags] (NFR-PERF-01: loaded in chunks).
  app.get('/api/books/:id/content', async (req, reply) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    if (book.status !== 'ready') throw conflict('not_ready', 'This book is not ready to read');
    const total = Number(book.word_count);
    const from = Math.max(0, Math.floor(Number(req.query.from) || 0));
    const count = Math.min(MAX_CONTENT_COUNT, Math.max(1, Math.floor(Number(req.query.count) || 1000)));
    const end = Math.min(total, from + count);
    const size = Number(book.chunk_size);
    const tokens = [];
    for (let c = Math.floor(from / size); c * size < end; c++) {
      const chunk = await readChunk(app, book, c);
      const s = Math.max(from, c * size) - c * size;
      const e = Math.min(end, (c + 1) * size) - c * size;
      for (let i = s; i < e; i++) tokens.push(chunk[i]);
    }
    return { from, total, tokens };
  });

  app.get('/api/books/:id/progress', async (req) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    const p = await db.get('SELECT * FROM reading_progress WHERE user_id = ? AND book_id = ?', [req.user.id, book.id]);
    return p ? serializeProgress(p) : null;
  });

  /**
   * Save progress (FR-PRG-01..05). Live updates always win (stamped with server
   * time). Offline replays carry `baseUpdatedAt`; if another device saved
   * since then, the replay is rejected with 409 and the newer position.
   */
  app.put('/api/books/:id/progress', async (req, reply) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    const body = req.body || {};
    const total = Number(book.word_count);
    const existing = await db.get('SELECT * FROM reading_progress WHERE user_id = ? AND book_id = ?', [
      req.user.id,
      book.id,
    ]);
    if (body.replay && existing && Number(existing.updated_at) > Number(body.baseUpdatedAt || 0)) {
      return reply.status(409).send({ error: 'stale', message: 'A newer position exists', progress: serializeProgress(existing) });
    }
    let wordIndex = existing ? Number(existing.word_index) : 0;
    if (body.wordIndex !== undefined) {
      const n = Math.floor(Number(body.wordIndex));
      if (!Number.isFinite(n) || n < 0) throw badRequest('invalid_position', 'Invalid word index');
      wordIndex = Math.min(n, Math.max(0, total - 1));
    }
    const percent = total > 0 ? Math.min(100, Math.round(((wordIndex + 1) / total) * 10000) / 100) : 0;
    const finished = typeof body.finished === 'boolean' ? (body.finished ? 1 : 0) : existing ? Number(existing.finished) : 0;
    const chapterTitle = body.chapterTitle !== undefined ? cleanText(String(body.chapterTitle ?? ''), 300) || null : existing?.chapter_title ?? null;
    const addTime = Math.min(3600_000, Math.max(0, Math.floor(Number(body.timeReadMs) || 0)));
    const addWords = Math.min(100_000, Math.max(0, Math.floor(Number(body.wordsRead) || 0)));
    const now = Math.max(Date.now(), existing ? Number(existing.updated_at) + 1 : 0);
    await db.run(
      `INSERT INTO reading_progress (user_id, book_id, word_index, percent, chapter_title, finished, time_read_ms, words_read, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, book_id) DO UPDATE SET word_index = excluded.word_index, percent = excluded.percent,
         chapter_title = excluded.chapter_title, finished = excluded.finished,
         time_read_ms = reading_progress.time_read_ms + excluded.time_read_ms,
         words_read = reading_progress.words_read + excluded.words_read, updated_at = excluded.updated_at`,
      [req.user.id, book.id, wordIndex, percent, chapterTitle, finished, addTime, addWords, now],
    );
    const p = await db.get('SELECT * FROM reading_progress WHERE user_id = ? AND book_id = ?', [req.user.id, book.id]);
    // Archive finished articles automatically when the owner asked for it (FR-ART-35).
    if (finished && !(existing && Number(existing.finished)) && book.item_type === 'article' && book.owner_id === req.user.id) {
      const prefs = await loadPrefs(db, req.user.id);
      if (prefs.autoArchiveArticles) await db.run('UPDATE books SET archived = 1 WHERE id = ?', [book.id]);
    }
    // Optional reading % sync back to Calibre (FR-CAL-14).
    if (book.source_type === 'calibre' && book.owner_id === req.user.id) scheduleProgressSync(app, book, percent, !!finished);
    return serializeProgress(p);
  });

  // Mark as unread: clear own progress.
  app.delete('/api/books/:id/progress', async (req) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    await db.run('DELETE FROM reading_progress WHERE user_id = ? AND book_id = ?', [req.user.id, book.id]);
    return { ok: true };
  });

  // Bookmarks (FR-PRG-07).
  app.get('/api/books/:id/bookmarks', async (req) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    const rows = await db.all(
      'SELECT id, word_index, note, created_at FROM bookmarks WHERE user_id = ? AND book_id = ? ORDER BY word_index',
      [req.user.id, book.id],
    );
    return rows.map((r) => ({ id: r.id, wordIndex: Number(r.word_index), note: r.note, createdAt: Number(r.created_at) }));
  });

  app.post('/api/books/:id/bookmarks', async (req, reply) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    const n = Math.floor(Number(req.body?.wordIndex));
    if (!Number.isFinite(n) || n < 0 || n >= Number(book.word_count)) throw badRequest('invalid_position', 'Invalid word index');
    const note = cleanText(String(req.body?.note ?? ''), 500) || null;
    const id = crypto.randomUUID();
    const now = Date.now();
    await db.run('INSERT INTO bookmarks (id, user_id, book_id, word_index, note, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
      id,
      req.user.id,
      book.id,
      n,
      note,
      now,
    ]);
    return reply.status(201).send({ id, wordIndex: n, note, createdAt: now });
  });

  app.delete('/api/books/:id/bookmarks/:bookmarkId', async (req) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    const r = await db.run('DELETE FROM bookmarks WHERE id = ? AND user_id = ? AND book_id = ?', [
      req.params.bookmarkId,
      req.user.id,
      book.id,
    ]);
    if (!r.changes) throw notFound('Bookmark not found');
    return { ok: true };
  });
}
