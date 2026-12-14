import { api, ApiError } from '../lib/api.js';

const KEY = (bookId) => `rsvp.pending.${bookId}`;
const LAST_KEY = (bookId) => `rsvp.last.${bookId}`;

function readJson(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
}

function writeJson(key, v) {
  try {
    if (v == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(v));
  } catch {}
}

/**
 * Saves reading progress to the server (FR-PRG-02), keeping a copy on the
 * device while offline and replaying it later (FR-PRG-05). Replays carry the
 * server timestamp they were based on; the server rejects them if another
 * device saved a newer position in the meantime (FR-PRG-04).
 */
export class ProgressSync {
  constructor(bookId) {
    this.bookId = bookId;
    this.url = `/api/books/${bookId}/progress`;
    this.serverUpdatedAt = 0;
    this.lastSent = null;
    this.inflight = null;
  }

  /** Load the position to start from, flushing anything saved offline first. */
  async load() {
    await ProgressSync.flushPending(this.bookId).catch(() => {});
    try {
      const p = await api(this.url);
      if (p) {
        this.serverUpdatedAt = p.updatedAt;
        writeJson(LAST_KEY(this.bookId), p);
      }
      return p;
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) {
        // Offline: use the newest copy kept on this device.
        const pending = readJson(KEY(this.bookId));
        const last = readJson(LAST_KEY(this.bookId));
        return pending ? { ...pending, offline: true } : last;
      }
      throw err;
    }
  }

  /** Save the position now. `stats` holds time/words read since the last save. */
  async save({ wordIndex, chapterTitle, finished, stats }, { keepalive = false } = {}) {
    const body = { wordIndex, chapterTitle };
    if (typeof finished === 'boolean') body.finished = finished;
    if (stats) {
      body.timeReadMs = stats.timeMs;
      body.wordsRead = stats.words;
    }
    const same =
      this.lastSent &&
      this.lastSent.wordIndex === wordIndex &&
      this.lastSent.finished === body.finished &&
      !body.timeReadMs &&
      !body.wordsRead;
    if (same) return;
    // Keep a local copy until the server confirms it.
    writeJson(KEY(this.bookId), { ...body, baseUpdatedAt: this.serverUpdatedAt, savedAt: Date.now() });
    this.lastSent = { wordIndex, finished: body.finished };
    try {
      const p = await api(this.url, { method: 'PUT', body, keepalive });
      this.serverUpdatedAt = p.updatedAt;
      writeJson(KEY(this.bookId), null);
      writeJson(LAST_KEY(this.bookId), p);
      return p;
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) {
        ProgressSync.watchOnline();
        return null; // stays pending
      }
      writeJson(KEY(this.bookId), null);
      throw err;
    }
  }

  /** Check whether another device has saved a newer position. */
  async fetchNewer() {
    try {
      const p = await api(this.url);
      if (p && p.updatedAt > this.serverUpdatedAt) {
        this.serverUpdatedAt = p.updatedAt;
        return p;
      }
    } catch {}
    return null;
  }

  static async flushPending(onlyBookId) {
    let keys = [];
    try {
      keys = Object.keys(localStorage).filter((k) => k.startsWith('rsvp.pending.'));
    } catch {}
    for (const key of keys) {
      const bookId = key.slice('rsvp.pending.'.length);
      if (onlyBookId && bookId !== onlyBookId) continue;
      const pending = readJson(key);
      if (!pending) continue;
      try {
        await api(`/api/books/${bookId}/progress`, {
          method: 'PUT',
          body: { ...pending, replay: true, baseUpdatedAt: pending.baseUpdatedAt || 0 },
        });
        writeJson(key, null);
      } catch (err) {
        if (err instanceof ApiError && err.status === 0) throw err; // still offline
        writeJson(key, null); // 409 (newer elsewhere), 404 (deleted): drop it
      }
    }
  }

  static watchOnline() {
    if (ProgressSync.watching) return;
    ProgressSync.watching = true;
    window.addEventListener('online', () => ProgressSync.flushPending().catch(() => {}));
  }
}
