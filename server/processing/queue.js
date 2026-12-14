import { Worker } from 'node:worker_threads';
import path from 'node:path';
import fs from 'node:fs/promises';
import { applyAnchors } from '../lib/relocate.js';

const WORKER_URL = new URL('./worker.js', import.meta.url);
const JOB_TIMEOUT_MS = 10 * 60_000;

/**
 * Background book processing (FR-LIB-04). Jobs run in worker threads so that
 * parsing large books never blocks API requests.
 */
export class ProcessingQueue {
  constructor({ db, storage, log, concurrency = 1 }) {
    this.db = db;
    this.storage = storage;
    this.log = log;
    this.concurrency = Math.max(1, concurrency);
    this.pending = [];
    this.running = 0;
    this.idleWaiters = [];
    this.stopped = false;
  }

  /** Re-queue books that were still processing when the server stopped. */
  async resume() {
    const rows = await this.db.all("SELECT id FROM books WHERE status = 'processing' ORDER BY created_at");
    for (const r of rows) this.enqueue(r.id);
  }

  enqueue(bookId) {
    if (this.pending.includes(bookId)) return;
    this.pending.push(bookId);
    this.#pump();
  }

  /** Resolves when nothing is queued or running (used by tests). */
  idle() {
    if (!this.running && !this.pending.length) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  stop() {
    this.stopped = true;
    this.pending = [];
  }

  #pump() {
    while (!this.stopped && this.running < this.concurrency && this.pending.length) {
      const id = this.pending.shift();
      this.running++;
      this.#run(id)
        .catch((err) => this.log.error({ err, bookId: id }, 'processing crashed'))
        .finally(() => {
          this.running--;
          this.#pump();
          if (!this.running && !this.pending.length) {
            const w = this.idleWaiters;
            this.idleWaiters = [];
            w.forEach((r) => r());
          }
        });
    }
  }

  async #run(bookId) {
    const book = await this.db.get('SELECT * FROM books WHERE id = ?', [bookId]);
    if (!book) return;
    const started = Date.now();
    const outDir = this.storage.bookDir(bookId);
    const filePath = path.join(outDir, book.file_path);
    let msg;
    try {
      msg = await runWorker({ format: book.format, filePath, outDir });
    } catch (err) {
      msg = { ok: false, error: String(err?.message || err) };
    }
    // The book may have been deleted while it was processing.
    const still = await this.db.get('SELECT id, title, author, language, original_filename, source_type, progress_anchor FROM books WHERE id = ?', [bookId]);
    if (!still) {
      await this.storage.removeBook(bookId).catch(() => {});
      return;
    }
    const now = Date.now();
    if (!msg.ok) {
      this.log.warn({ bookId, error: msg.error }, 'book processing failed');
      await this.db.run("UPDATE books SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?", [
        msg.error || 'Processing failed',
        now,
        bookId,
      ]);
      return;
    }
    const r = msg.result;
    let title = still.title;
    let author = still.author;
    let language = r.language || still.language;
    if ((still.source_type || 'upload') === 'upload') {
      // Keep a title/author the user already edited during processing.
      const placeholder = titleFromFilename(still.original_filename);
      title = still.title === placeholder && r.title ? r.title : still.title;
      author = still.author ? still.author : r.author;
    } else {
      // Calibre and web items: their own metadata is more accurate than the file's (FR-CAL-13).
      language = still.language || r.language;
    }
    const status = r.noText ? 'no_text' : 'ready';
    const errorMessage = r.noText
      ? book.format === 'pdf'
        ? 'No text layer (scanned PDF)'
        : book.format === 'article'
          ? 'No readable text found in this article'
          : 'No readable text found in this book'
      : null;
    let coverPath = book.cover_path;
    if (r.coverFile && !book.cover_path) coverPath = r.coverFile;
    await this.db.tx(async (t) => {
      await t.run('DELETE FROM book_chapters WHERE book_id = ?', [bookId]);
      let i = 0;
      for (const c of r.chapters) {
        await t.run(
          'INSERT INTO book_chapters (book_id, idx, title, level, start_word_index, end_word_index) VALUES (?, ?, ?, ?, ?, ?)',
          [bookId, i++, c.title, c.level, c.start, c.end],
        );
      }
      await t.run(
        `UPDATE books SET status = ?, error_message = ?, title = ?, author = ?, language = ?, word_count = ?,
           chunk_size = ?, cover_path = ?, updated_at = ? WHERE id = ?`,
        [status, errorMessage, title, author, language, r.wordCount, r.chunkSize, coverPath, now, bookId],
      );
    });
    if (still.progress_anchor) {
      if (status === 'ready') {
        await applyAnchors(this.db, this.storage, bookId, still.progress_anchor).catch((err) =>
          this.log.warn({ err, bookId }, 'could not move reading positions'),
        );
      }
      await this.db.run('UPDATE books SET progress_anchor = NULL WHERE id = ?', [bookId]);
    }
    this.onProcessed?.(bookId, status);
    if (r.coverFile && coverPath !== r.coverFile) {
      // The user uploaded their own cover while the book was processing.
      await fs.rm(path.join(outDir, r.coverFile), { force: true }).catch(() => {});
    }
    this.log.info({ bookId, status, words: r.wordCount, ms: now - started }, 'book processed');
  }
}

export function titleFromFilename(name) {
  return (
    String(name || 'Untitled')
      .replace(/\.(pdf|epub)$/i, '')
      .replace(/[_]+/g, ' ')
      .trim()
      .slice(0, 300) || 'Untitled'
  );
}

function runWorker(data) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_URL, { workerData: data, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.terminate();
      reject(new Error('Processing timed out'));
    }, JOB_TIMEOUT_MS);
    worker.once('message', (m) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(m);
      worker.terminate();
    });
    worker.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    worker.once('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Processing stopped unexpectedly (exit ${code})`));
    });
  });
}
