import fs from 'node:fs/promises';
import path from 'node:path';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s) => typeof s === 'string' && UUID_RE.test(s);

export class Storage {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.booksDir = path.join(dataDir, 'books');
    this.tmpDir = path.join(dataDir, 'tmp');
  }

  async init() {
    await fs.mkdir(this.booksDir, { recursive: true });
    await fs.mkdir(this.tmpDir, { recursive: true });
    // Leftovers from interrupted uploads.
    for (const f of await fs.readdir(this.tmpDir).catch(() => [])) {
      await fs.rm(path.join(this.tmpDir, f), { force: true, recursive: true }).catch(() => {});
    }
  }

  /** Directory holding everything for one book: /data/books/{bookId}/ */
  bookDir(bookId) {
    if (!isUuid(bookId)) throw new Error('invalid book id');
    return path.join(this.booksDir, bookId);
  }

  bookFile(bookId, name) {
    if (!/^[a-z0-9._-]+$/i.test(name) || name.includes('..')) throw new Error('invalid file name');
    return path.join(this.bookDir(bookId), name);
  }

  async removeBook(bookId) {
    await fs.rm(this.bookDir(bookId), { recursive: true, force: true });
  }
}
