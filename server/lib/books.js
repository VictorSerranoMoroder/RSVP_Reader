import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { HttpError, badRequest, notFound } from './errors.js';
import { isUuid } from './storage.js';
import { storageUsed } from './users.js';
import { audit } from './audit.js';
import { titleFromFilename } from '../processing/queue.js';
import { captureAnchors } from './relocate.js';

export function serializeBook(b, p) {
  return {
    id: b.id,
    ownerId: b.owner_id,
    title: b.title,
    author: b.author,
    language: b.language,
    format: b.format,
    originalFilename: b.original_filename,
    fileSize: Number(b.file_size),
    hasCover: !!b.cover_path,
    status: b.status,
    errorMessage: b.error_message,
    wordCount: Number(b.word_count),
    tags: safeJson(b.tags, []),
    createdAt: Number(b.created_at),
    updatedAt: Number(b.updated_at),
    itemType: b.item_type || 'book',
    sourceType: b.source_type || 'upload',
    source: serializeSource(b),
    publishedAt: b.published_at != null ? Number(b.published_at) : null,
    archived: !!Number(b.archived || 0),
    series: b.series ?? null,
    seriesIndex: b.series_index != null ? Number(b.series_index) : null,
    description: b.description ?? null,
    progress: p && p.p_updated_at != null ? serializeProgress(p) : null,
  };
}

function serializeSource(b) {
  const ref = safeJson(b.source_ref, null);
  if (!ref) return null;
  if (b.source_type === 'calibre') {
    return {
      connectionId: ref.connection_id,
      libraryId: ref.library_id,
      calibreBookId: ref.calibre_book_id,
      format: ref.format,
      calibreLastModified: ref.calibre_last_modified ?? null,
    };
  }
  if (b.source_type === 'url' || b.source_type === 'paste') {
    return {
      originalUrl: ref.original_url ?? null,
      normalizedUrl: ref.normalized_url ?? null,
      canonicalUrl: ref.canonical_url ?? null,
      siteName: ref.site_name ?? null,
      fetchedAt: ref.fetched_at ?? null,
      extractionConfidence: ref.extraction_confidence ?? null,
    };
  }
  return null;
}

export function serializeProgress(p) {
  const timeMs = Number(p.time_read_ms ?? p.p_time_read_ms ?? 0);
  const words = Number(p.words_read ?? p.p_words_read ?? 0);
  return {
    wordIndex: Number(p.word_index ?? p.p_word_index),
    percent: Number(p.percent ?? p.p_percent),
    chapterTitle: p.chapter_title ?? p.p_chapter_title ?? null,
    finished: !!(p.finished ?? p.p_finished),
    updatedAt: Number(p.updated_at ?? p.p_updated_at),
    timeReadMs: timeMs,
    wordsRead: words,
    averageWpm: timeMs > 0 ? Math.round(words / (timeMs / 60000)) : 0,
  };
}

export function safeJson(s, fallback) {
  try {
    return s ? JSON.parse(s) : fallback;
  } catch {
    return fallback;
  }
}

export const BOOK_WITH_PROGRESS_SQL = `
  SELECT b.*, p.word_index AS p_word_index, p.percent AS p_percent, p.chapter_title AS p_chapter_title,
         p.finished AS p_finished, p.updated_at AS p_updated_at, p.time_read_ms AS p_time_read_ms,
         p.words_read AS p_words_read
  FROM books b LEFT JOIN reading_progress p ON p.book_id = b.id AND p.user_id = ?`;

export async function listBooks(db, ownerId, progressUserId = ownerId) {
  const rows = await db.all(`${BOOK_WITH_PROGRESS_SQL} WHERE b.owner_id = ? ORDER BY b.created_at DESC`, [
    progressUserId,
    ownerId,
  ]);
  return rows.map((r) => serializeBook(r, r));
}

/**
 * Load a book the current user may access: their own, or any book for admins
 * (NFR-SEC-02). Returns 404 for other users' books so IDs are not confirmed.
 */
export async function getAccessibleBook(app, req, id) {
  if (!isUuid(id)) throw notFound('Book not found');
  const book = await app.db.get('SELECT * FROM books WHERE id = ?', [id]);
  if (!book || (book.owner_id !== req.user.id && req.user.role !== 'admin')) throw notFound('Book not found');
  return book;
}

/** Audit admin changes to another user's library (FR-ADM-09). */
export async function auditForeign(app, req, book, action, details) {
  if (book.owner_id === req.user.id) return;
  const owner = await app.db.get('SELECT username FROM users WHERE id = ?', [book.owner_id]);
  await audit(app.db, req.user, action, {
    targetType: 'book',
    targetId: book.id,
    targetLabel: `${book.title} (${owner?.username ?? 'unknown user'})`,
    details: { ownerId: book.owner_id, ...details },
  });
}

async function readHead(file, n) {
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

async function readTail(file, n, size) {
  const fh = await fsp.open(file, 'r');
  try {
    const len = Math.min(n, size);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    return buf;
  } finally {
    await fh.close();
  }
}

/** Detect the real file type from magic bytes (FR-LIB-03). Returns 'pdf', 'epub' or null. */
export async function detectBookType(file, size) {
  const head = await readHead(file, 1024);
  // PDF header must appear within the first 1024 bytes.
  if (head.indexOf('%PDF-') !== -1) return 'pdf';
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
    if (head.subarray(0, 120).includes('application/epub+zip')) return 'epub';
    // Not strictly conformant (mimetype not first): look in the zip's central directory.
    const tail = await readTail(file, 256 * 1024, size);
    if (tail.includes('META-INF/container.xml')) return 'epub';
  }
  return null;
}

export function imageTypeOf(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return { ext: 'png', mime: 'image/png' };
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP')
    return { ext: 'webp', mime: 'image/webp' };
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString('ascii', 0, 6))) return { ext: 'gif', mime: 'image/gif' };
  return null;
}

export const MIME = {
  pdf: 'application/pdf',
  epub: 'application/epub+zip',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

/**
 * Store uploaded files for `ownerId` and queue them for processing.
 * Each file is validated on its own; returns { books, errors }.
 */
export async function handleUpload(app, req, ownerId) {
  const { db, storage, queue, config } = app;
  if (!req.isMultipart()) throw badRequest('not_multipart', 'Expected a multipart/form-data upload');
  const owner = await db.get('SELECT * FROM users WHERE id = ?', [ownerId]);
  if (!owner) throw notFound('User not found');
  const books = [];
  const errors = [];
  let any = false;
  let lastName = null;
  try {
    for await (const part of req.parts()) {
      if (part.type !== 'file') continue;
      any = true;
      const filename = path.basename(String(part.filename || 'upload')).slice(0, 255) || 'upload';
      lastName = filename;
      const tmp = path.join(storage.tmpDir, `${crypto.randomUUID()}.part`);
      try {
        try {
          await pipeline(part.file, fs.createWriteStream(tmp, { mode: 0o640 }));
        } catch (err) {
          if (err.code === 'FST_REQ_FILE_TOO_LARGE' || part.file.truncated) {
            throw new HttpError(413, 'file_too_large', `File is larger than the ${config.maxUploadMb} MB limit`);
          }
          throw err;
        }
        if (part.file.truncated) {
          throw new HttpError(413, 'file_too_large', `File is larger than the ${config.maxUploadMb} MB limit`);
        }
        const row = await storeBookFile(app, { owner, tmpPath: tmp, filename });
        books.push(serializeBook(row, null));
        req.log.info({ bookId: row.id, ownerId, format: row.format, size: Number(row.file_size) }, 'book uploaded');
      } catch (err) {
        await fsp.rm(tmp, { force: true }).catch(() => {});
        if (err instanceof HttpError) {
          errors.push({ filename, error: err.code, message: err.message, status: err.statusCode, ...(err.extra || {}) });
          // Drain the rest of this part, if any.
          part.file.resume?.();
        } else {
          throw err;
        }
      }
    }
  } catch (err) {
    // The multipart stream itself fails once a file goes over the size limit.
    if (err.code !== 'FST_REQ_FILE_TOO_LARGE') throw err;
    if (!errors.some((e) => e.filename === lastName && e.error === 'file_too_large')) {
      errors.push({
        filename: lastName,
        error: 'file_too_large',
        message: `File is larger than the ${config.maxUploadMb} MB limit`,
        status: 413,
      });
    }
  }
  if (!any) throw badRequest('no_file', 'No file was uploaded');
  return { books, errors };
}

async function checkQuota(db, owner, size, replacing = 0) {
  if (owner.storage_quota_bytes == null) return;
  const used = (await storageUsed(db, owner.id)) - replacing;
  if (used + size > Number(owner.storage_quota_bytes)) {
    throw new HttpError(413, 'quota_exceeded', 'This would go over the storage quota', {
      quotaBytes: Number(owner.storage_quota_bytes),
      usedBytes: used,
    });
  }
}

const ITEM_FIELDS = ['item_type', 'source_type', 'source_ref', 'source_key', 'published_at', 'series', 'series_index', 'description', 'language'];

/**
 * Store a downloaded/uploaded PDF or EPUB as a library item and queue it for
 * processing (FR-LIB-03…07). The file at `tmpPath` is moved, or removed on error.
 * With `replace` (a books row), the existing item gets the new file and keeps
 * its id, progress (moved by text matching, FR-CAL-17) and bookmarks.
 * `info` may hold title, author, tags[], cover (Buffer) and ITEM_FIELDS.
 */
export async function storeBookFile(app, { owner, tmpPath, filename, info = {}, replace = null }) {
  const { db, storage, queue, config } = app;
  try {
    const { size } = await fsp.stat(tmpPath);
    if (size === 0) throw badRequest('empty_file', 'The file is empty');
    if (size > config.maxUploadMb * 1024 * 1024) {
      throw new HttpError(413, 'file_too_large', `File is larger than the ${config.maxUploadMb} MB limit`);
    }
    const format = await detectBookType(tmpPath, size);
    if (!format) throw new HttpError(415, 'unsupported_type', 'Only PDF and EPUB files are supported');
    await checkQuota(db, owner, size, replace ? Number(replace.file_size) : 0);
    const id = replace ? replace.id : crypto.randomUUID();
    const dir = storage.bookDir(id);
    await fsp.mkdir(dir, { recursive: true });
    const fileName = `original.${format}`;
    if (replace?.file_path && replace.file_path !== fileName) await fsp.rm(path.join(dir, replace.file_path), { force: true });
    await fsp.rename(tmpPath, path.join(dir, fileName));
    let coverName = null;
    if (info.cover) coverName = await saveCover(storage, id, info.cover);
    const now = Date.now();
    const title = info.title || titleFromFilename(filename);
    const extra = Object.fromEntries(ITEM_FIELDS.filter((k) => info[k] !== undefined).map((k) => [k, info[k]]));
    if (replace) {
      const anchor = await captureAnchors(db, storage, replace);
      const sets = {
        title,
        author: info.author ?? replace.author,
        format,
        original_filename: filename,
        file_path: fileName,
        file_size: size,
        status: 'processing',
        error_message: null,
        progress_anchor: anchor,
        updated_at: now,
        ...(info.tags ? { tags: JSON.stringify(info.tags) } : {}),
        ...(coverName ? { cover_path: coverName } : {}),
        ...extra,
      };
      const keys = Object.keys(sets);
      await db.run(`UPDATE books SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => sets[k]), id]);
      if (coverName && replace.cover_path && replace.cover_path !== coverName) {
        await fsp.rm(storage.bookFile(id, replace.cover_path), { force: true }).catch(() => {});
      }
    } else {
      const cols = {
        id,
        owner_id: owner.id,
        title,
        author: info.author ?? null,
        language: null,
        format,
        original_filename: filename,
        file_path: fileName,
        file_size: size,
        cover_path: coverName,
        status: 'processing',
        error_message: null,
        word_count: 0,
        chunk_size: 0,
        tags: JSON.stringify(info.tags || []),
        created_at: now,
        updated_at: now,
        ...extra,
      };
      const keys = Object.keys(cols);
      await db.run(`INSERT INTO books (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, keys.map((k) => cols[k]));
    }
    queue.enqueue(id);
    return db.get('SELECT * FROM books WHERE id = ?', [id]);
  } finally {
    await fsp.rm(tmpPath, { force: true }).catch(() => {});
  }
}

/** Save cover image bytes for a book (shrunk to a 600px JPEG when possible). Returns the file name or null. */
export async function saveCover(storage, bookId, buf) {
  if (!buf || !imageTypeOf(buf)) return null;
  let data = buf;
  let ext = imageTypeOf(buf).ext;
  try {
    const { loadImage, createCanvas } = await import('@napi-rs/canvas');
    const img = await loadImage(buf);
    if (img.width > 600 || ext !== 'jpg') {
      const width = Math.min(600, img.width);
      const height = Math.round((img.height * width) / img.width);
      if (width && height) {
        const canvas = createCanvas(width, height);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        data = Buffer.from(await canvas.encode('jpeg', 82));
        ext = 'jpg';
      }
    }
  } catch {
    // Keep the original bytes.
  }
  const name = `cover-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  await fsp.mkdir(storage.bookDir(bookId), { recursive: true });
  await fsp.writeFile(storage.bookFile(bookId, name), data);
  return name;
}

/** The user's item that came from `sourceKey`, if any (FR-CAL-15, FR-ART-07). */
export async function findBySourceKey(db, ownerId, sourceKey) {
  return db.get('SELECT * FROM books WHERE owner_id = ? AND source_key = ? ORDER BY created_at LIMIT 1', [ownerId, sourceKey]);
}

export async function deleteBook(app, bookId) {
  await app.db.run('DELETE FROM books WHERE id = ?', [bookId]);
  await app.storage.removeBook(bookId).catch(() => {});
}

// Small LRU cache for parsed content chunks.
const chunkCache = new Map();
const CHUNK_CACHE_MAX = 64;

export async function readChunk(app, book, n) {
  const key = `${book.id}:${book.updated_at}:${n}`;
  if (chunkCache.has(key)) {
    const v = chunkCache.get(key);
    chunkCache.delete(key);
    chunkCache.set(key, v);
    return v;
  }
  const file = path.join(app.storage.bookDir(book.id), 'content', `${n}.json`);
  const data = JSON.parse(await fsp.readFile(file, 'utf8'));
  chunkCache.set(key, data);
  if (chunkCache.size > CHUNK_CACHE_MAX) chunkCache.delete(chunkCache.keys().next().value);
  return data;
}

export function contentDisposition(filename) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
