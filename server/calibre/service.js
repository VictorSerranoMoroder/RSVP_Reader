import crypto from 'node:crypto';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { HttpError, badRequest, notFound, forbidden } from '../lib/errors.js';
import { isUuid } from '../lib/storage.js';
import { encryptSecret } from '../lib/secrets.js';
import { resolveChecked, calibrePolicy, NetError } from '../lib/net.js';
import { audit } from '../lib/audit.js';
import { storeBookFile, findBySourceKey, safeJson } from '../lib/books.js';
import { CalibreClient, CalibreError, CALIBRE_MESSAGES, summarizeBook, stripHtml } from './client.js';

// ---------------------------------------------------------------------------
// Connections (FR-CAL-01..07, NFR-SEC-02)

export function calibreToHttp(err) {
  if (err instanceof CalibreError) {
    const status = err.code === 'address_not_allowed' || err.code === 'bad_url' ? 400 : err.code === 'timeout' ? 504 : 502;
    return new HttpError(status, err.code, err.message);
  }
  if (err instanceof NetError) return new HttpError(502, err.code, CALIBRE_MESSAGES[err.code] || err.message);
  return err;
}

const userEnabled = (app, conn) => conn.scope === 'shared' || app.config.allowUserCalibreConnections || conn.owner_is_admin;

/** Whether `user` may see and use `conn`. */
export function canUse(app, user, conn) {
  if (user.role === 'admin') return true;
  if (conn.scope === 'shared') {
    const allowed = safeJson(conn.allowed_user_ids, []);
    return !allowed.length || allowed.includes(user.id);
  }
  return conn.owner_id === user.id && app.config.allowUserCalibreConnections;
}

export function canManage(user, conn) {
  return user.role === 'admin' || (conn.scope === 'personal' && conn.owner_id === user.id);
}

export function serializeConnection(c, viewer) {
  const manage = canManage(viewer, c);
  const admin = viewer.role === 'admin';
  return {
    id: c.id,
    name: c.name,
    scope: c.scope,
    ownerId: c.scope === 'personal' && (admin || c.owner_id === viewer.id) ? c.owner_id : null,
    ownerUsername: admin && c.scope === 'personal' ? c.owner_username ?? null : null,
    canEdit: manage,
    // Users see a shared connection, never its address or credentials (FR-CAL-02).
    baseUrl: manage ? c.base_url : null,
    libraryId: c.library_id ?? null,
    username: manage ? c.username ?? null : null,
    hasPassword: manage ? !!c.password_encrypted : null,
    authType: manage ? c.auth_type : null,
    verifyTls: manage ? !!Number(c.verify_tls) : null,
    allowedUserIds: admin && c.scope === 'shared' ? safeJson(c.allowed_user_ids, []) : null,
    progressSyncColumn: admin ? c.progress_sync_column ?? null : null,
    progressSync: !!c.progress_sync_column,
    lastOkAt: c.last_ok_at != null ? Number(c.last_ok_at) : null,
    lastError: manage ? c.last_error ?? null : null,
    createdAt: Number(c.created_at),
    updatedAt: Number(c.updated_at),
  };
}

const CONN_SQL = `SELECT c.*, u.username AS owner_username, CASE WHEN u.role = 'admin' THEN 1 ELSE 0 END AS owner_is_admin
  FROM calibre_connections c LEFT JOIN users u ON u.id = c.owner_id`;

export async function listConnections(app, user) {
  const rows = await app.db.all(`${CONN_SQL} ORDER BY lower(c.name)`);
  return rows.filter((c) => canUse(app, user, c) && (user.role === 'admin' || userEnabled(app, c))).map((c) => serializeConnection(c, user));
}

export async function loadConnection(app, user, id, { manage = false } = {}) {
  if (!isUuid(id)) throw notFound('Connection not found');
  const c = await app.db.get(`${CONN_SQL} WHERE c.id = ?`, [id]);
  if (!c || !canUse(app, user, c) || (user.role !== 'admin' && !userEnabled(app, c))) throw notFound('Connection not found');
  if (manage && !canManage(user, c)) throw forbidden('admin_only', 'Only an admin can change shared connections');
  return c;
}

function str(v, max, name) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string') throw badRequest('invalid_field', `${name} must be text`);
  const s = v.trim();
  if (s.length > max) throw badRequest('invalid_field', `${name} is too long`);
  return s || null;
}

function cleanBaseUrl(v) {
  let u;
  try {
    u = new URL(String(v || '').trim());
  } catch {
    throw badRequest('invalid_url', 'Enter the server address, e.g. http://calibre:8080');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw badRequest('invalid_url', 'Only http and https addresses are supported');
  if (u.username || u.password) throw badRequest('invalid_url', 'Put the username and password in their own fields, not in the address');
  u.hash = '';
  u.search = '';
  return u.toString().replace(/\/+$/, '');
}

/** Check that a user (not admin) isn't pointing a connection at the app's own host (FR-CAL-07). */
async function checkAddress(app, baseUrl, isAdmin) {
  if (isAdmin) return;
  try {
    await resolveChecked(new URL(baseUrl).hostname, calibrePolicy({ allowLoopback: false }), app.config.dnsLookup);
  } catch (err) {
    if (err instanceof NetError && err.code === 'address_not_allowed') {
      throw badRequest('address_not_allowed', 'Address not allowed: only admins can connect to this host');
    }
    // DNS errors: the server may simply be offline right now; allow saving.
  }
}

/** Validate create/update input into column values. */
export async function connectionInput(app, user, body, existing = null) {
  const isAdmin = user.role === 'admin';
  const out = {};
  if (!existing || 'name' in body) {
    const name = str(body.name, 100, 'Name');
    if (!name) throw badRequest('invalid_name', 'Give the connection a name');
    out.name = name;
  }
  if (!existing || 'base_url' in body) {
    out.base_url = cleanBaseUrl(body.base_url);
    await checkAddress(app, out.base_url, isAdmin);
    out.created_by_admin = isAdmin ? 1 : 0;
  }
  if ('library_id' in body) out.library_id = str(body.library_id, 200, 'Library ID');
  if ('username' in body) out.username = str(body.username, 200, 'Username');
  if ('password' in body) {
    if (body.password === null || body.password === '') out.password_encrypted = null;
    else if (typeof body.password !== 'string' || body.password.length > 1024) throw badRequest('invalid_field', 'Invalid password');
    else out.password_encrypted = encryptSecret(app.config, body.password);
  }
  if ('auth_type' in body) {
    if (!['auto', 'basic', 'digest'].includes(body.auth_type)) throw badRequest('invalid_field', 'Authentication must be auto, basic or digest');
    out.auth_type = body.auth_type;
  }
  if ('verify_tls' in body) out.verify_tls = body.verify_tls === false ? 0 : 1;
  if (!existing) {
    const scope = body.scope === 'shared' ? 'shared' : 'personal';
    if (scope === 'shared' && !isAdmin) throw forbidden('admin_only', 'Only admins can create shared connections');
    if (scope === 'personal' && !isAdmin && !app.config.allowUserCalibreConnections) {
      throw forbidden('calibre_connections_disabled', 'Personal Calibre connections are turned off on this server');
    }
    out.scope = scope;
  }
  const scope = out.scope || existing?.scope;
  if ('allowed_user_ids' in body) {
    if (!isAdmin) throw forbidden('admin_only', 'Only admins choose who can use a connection');
    if (scope !== 'shared') throw badRequest('invalid_field', 'Only shared connections have a user list');
    if (!Array.isArray(body.allowed_user_ids) || !body.allowed_user_ids.every(isUuid)) throw badRequest('invalid_field', 'Invalid user list');
    out.allowed_user_ids = JSON.stringify([...new Set(body.allowed_user_ids)]);
  }
  if ('progress_sync_column' in body) {
    if (!isAdmin) throw forbidden('admin_only', 'Only admins can turn on progress sync');
    const col = str(body.progress_sync_column, 100, 'Column');
    if (col && !/^#[a-z0-9_]+$/.test(col)) throw badRequest('invalid_field', 'The column must be a Calibre custom column such as #read_progress');
    out.progress_sync_column = col;
  }
  return out;
}

export async function createConnection(app, user, body) {
  const cols = await connectionInput(app, user, body);
  const now = Date.now();
  Object.assign(cols, {
    id: crypto.randomUUID(),
    owner_id: cols.scope === 'personal' ? (user.role === 'admin' && isUuid(body.owner_id) ? body.owner_id : user.id) : null,
    created_by: user.id,
    created_at: now,
    updated_at: now,
  });
  cols.auth_type ??= 'auto';
  cols.verify_tls ??= 1;
  cols.allowed_user_ids ??= '[]';
  const keys = Object.keys(cols);
  await app.db.run(`INSERT INTO calibre_connections (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, keys.map((k) => cols[k]));
  await audit(app.db, user, 'calibre.connection.create', {
    targetType: 'calibre_connection',
    targetId: cols.id,
    targetLabel: cols.name,
    details: { scope: cols.scope, baseUrl: cols.base_url },
  });
  return loadConnection(app, user, cols.id);
}

export async function updateConnection(app, user, conn, body) {
  const cols = await connectionInput(app, user, body, conn);
  const keys = Object.keys(cols);
  if (keys.length) {
    cols.updated_at = Date.now();
    keys.push('updated_at');
    await app.db.run(`UPDATE calibre_connections SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => cols[k]), conn.id]);
    await audit(app.db, user, 'calibre.connection.update', {
      targetType: 'calibre_connection',
      targetId: conn.id,
      targetLabel: cols.name || conn.name,
      // Never the password itself (FR-CAL-05).
      details: { fields: keys.filter((k) => k !== 'updated_at').map((k) => (k === 'password_encrypted' ? 'password' : k)) },
    });
  }
  return loadConnection(app, user, conn.id);
}

export async function deleteConnection(app, user, conn) {
  await app.db.run('DELETE FROM calibre_connections WHERE id = ?', [conn.id]);
  await audit(app.db, user, 'calibre.connection.delete', { targetType: 'calibre_connection', targetId: conn.id, targetLabel: conn.name });
}

export async function testConnection(app, conn, password) {
  const client = new CalibreClient(conn, app.config, password !== undefined ? { password } : {});
  try {
    const r = await client.test();
    if (conn.id) await app.db.run('UPDATE calibre_connections SET last_ok_at = ?, last_error = NULL WHERE id = ?', [Date.now(), conn.id]);
    return { ok: true, ...r };
  } catch (err) {
    if (conn.id && (err instanceof CalibreError || err instanceof NetError)) {
      await app.db.run('UPDATE calibre_connections SET last_error = ? WHERE id = ?', [err.message.slice(0, 300), conn.id]);
    }
    throw calibreToHttp(err);
  }
}

// ---------------------------------------------------------------------------
// Browsing (FR-CAL-10, FR-CAL-11, FR-CAL-16)

const SORTS = { title: 'title', author: 'author_sort', series: 'series', tags: 'tags', added: 'timestamp', modified: 'last_modified' };
export const sourceKeyFor = (connId, lib, calibreId) => `calibre:${connId}:${lib}:${calibreId}`;

export async function browse(app, conn, { q = '', sort = 'added', order, page = 1, pageSize = 50, libraryUserId }) {
  const client = new CalibreClient(conn, app.config);
  const num = Math.min(100, Math.max(1, Number(pageSize) || 50));
  const p = Math.max(1, Math.floor(Number(page) || 1));
  const sortField = SORTS[sort] || 'timestamp';
  const dir = order === 'asc' || order === 'desc' ? order : sortField === 'timestamp' || sortField === 'last_modified' ? 'desc' : 'asc';
  try {
    const res = await client.search({ query: String(q).slice(0, 500), sort: sortField, order: dir, offset: (p - 1) * num, num });
    const meta = await client.books(res.ids);
    const books = res.ids.filter((id) => meta[String(id)]).map((id) => summarizeBook(id, meta[String(id)]));
    // Mark books already in the library (FR-CAL-16).
    const keys = books.map((b) => sourceKeyFor(conn.id, res.libraryId, b.calibreId));
    const have = new Map();
    if (keys.length) {
      const rows = await app.db.all(
        `SELECT id, source_key FROM books WHERE owner_id = ? AND source_key IN (${keys.map(() => '?').join(', ')})`,
        [libraryUserId, ...keys],
      );
      for (const r of rows) have.set(r.source_key, r.id);
    }
    for (const b of books) b.inLibrary = have.get(sourceKeyFor(conn.id, res.libraryId, b.calibreId)) || null;
    await app.db.run('UPDATE calibre_connections SET last_ok_at = ?, last_error = NULL WHERE id = ?', [Date.now(), conn.id]);
    return { total: res.total, page: p, pageSize: num, libraryId: res.libraryId, books };
  } catch (err) {
    if (err instanceof CalibreError) {
      await app.db.run('UPDATE calibre_connections SET last_error = ? WHERE id = ?', [err.message.slice(0, 300), conn.id]).catch(() => {});
    }
    throw calibreToHttp(err);
  }
}

// ---------------------------------------------------------------------------
// Importing (FR-CAL-12, 13, 15, 19, 20)

const LANG3 = { eng: 'en', spa: 'es', fra: 'fr', fre: 'fr', deu: 'de', ger: 'de', ita: 'it', por: 'pt', nld: 'nl', dut: 'nl', swe: 'sv', pol: 'pl', cat: 'ca', rus: 'ru', jpn: 'ja', zho: 'zh', chi: 'zh', kor: 'ko', ara: 'ar', ell: 'el', gre: 'el', dan: 'da', nor: 'no', fin: 'fi', tur: 'tr', ces: 'cs', cze: 'cs', hun: 'hu' };

function calibreDate(s) {
  const t = Date.parse(s || '');
  // Calibre uses 0101-01-01 for "undefined".
  return Number.isFinite(t) && new Date(t).getUTCFullYear() > 101 ? t : null;
}

async function importOne(app, { conn, client, owner, actor, calibreId, reimport }) {
  const lib = await client.library();
  const meta = await client.book(calibreId);
  const summary = summarizeBook(calibreId, meta);
  if (!summary.importFormat) {
    return {
      status: 'failed',
      title: summary.title,
      error: summary.formats.length ? `Unsupported formats: ${summary.formats.join(', ')}` : 'This book has no files',
    };
  }
  const sourceKey = sourceKeyFor(conn.id, lib, calibreId);
  const existing = await findBySourceKey(app.db, owner.id, sourceKey);
  if (existing && !reimport) return { status: 'duplicate', title: summary.title, bookId: existing.id };
  const tmp = path.join(app.storage.tmpDir, `${crypto.randomUUID()}.part`);
  try {
    await client.download(calibreId, summary.importFormat, tmp, app.config.maxUploadMb * 1024 * 1024);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    if (err.code === 'too_large') throw new HttpError(413, 'file_too_large', `File is larger than the ${app.config.maxUploadMb} MB limit`);
    throw err;
  }
  let cover = null;
  if (summary.hasCover) {
    try {
      cover = (await client.cover(calibreId, { thumb: false })).body;
    } catch {}
  }
  const lang = (meta.languages || [])[0];
  const authors = summary.authors.join(', ') || null;
  const info = {
    title: summary.title.slice(0, 300),
    author: authors ? authors.slice(0, 300) : null,
    tags: summary.tags.slice(0, 20).map((t) => String(t).slice(0, 40)),
    series: summary.series,
    series_index: summary.seriesIndex,
    description: stripHtml(meta.comments),
    published_at: calibreDate(meta.pubdate),
    language: lang ? LANG3[lang] || String(lang).slice(0, 8) : undefined,
    cover,
    item_type: 'book',
    source_type: 'calibre',
    source_key: sourceKey,
    source_ref: JSON.stringify({
      connection_id: conn.id,
      library_id: lib,
      calibre_book_id: Number(calibreId),
      format: summary.importFormat,
      calibre_last_modified: summary.lastModified,
    }),
  };
  const ext = summary.importFormat.toLowerCase();
  const safeTitle = summary.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 150);
  const row = await storeBookFile(app, { owner, tmpPath: tmp, filename: `${safeTitle}.${ext}`, info, replace: existing && reimport ? existing : null });
  if (owner.id !== actor.id) {
    await audit(app.db, actor, 'book.import_calibre', {
      targetType: 'book',
      targetId: row.id,
      targetLabel: `${row.title} (${owner.username})`,
      details: { ownerId: owner.id, connectionId: conn.id, calibreBookId: Number(calibreId), reimport: !!(existing && reimport) },
    });
  }
  return { status: 'done', title: summary.title, bookId: row.id };
}

/** Limits parallel downloads per user (FR-CAL-20). */
class Semaphore {
  constructor(max) {
    this.max = max;
    this.active = 0;
    this.waiters = [];
  }
  async run(fn) {
    if (this.active >= this.max) await new Promise((r) => this.waiters.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiters.shift()?.();
    }
  }
}

export function serializeJob(j) {
  const items = safeJson(j.items, []).map(({ opts, ...it }) => it);
  const count = (s) => items.filter((i) => i.status === s).length;
  return {
    id: j.id,
    kind: j.kind,
    status: j.status,
    userId: j.user_id,
    targetUserId: j.target_user_id,
    items,
    total: items.length,
    done: count('done'),
    failed: count('failed'),
    duplicates: count('duplicate'),
    createdAt: Number(j.created_at),
    finishedAt: j.finished_at != null ? Number(j.finished_at) : null,
  };
}

/** Background import jobs (FR-CAL-20). */
export class ImportJobs {
  constructor(app) {
    this.app = app;
    this.limits = new Map();
    this.running = new Map();
    this.stopped = false;
  }

  limiter(userId) {
    let s = this.limits.get(userId);
    if (!s) this.limits.set(userId, (s = new Semaphore(3)));
    return s;
  }

  async create(actor, conn, ids, owner, { reimport = false } = {}) {
    const items = [...new Set(ids.map(Number))].map((id) => ({ calibreId: id, status: 'queued', title: null, error: null, bookId: null }));
    const job = {
      id: crypto.randomUUID(),
      user_id: actor.id,
      target_user_id: owner.id,
      kind: 'calibre',
      status: 'queued',
      items: JSON.stringify(items),
      created_at: Date.now(),
      finished_at: null,
    };
    await this.app.db.run(
      'INSERT INTO import_jobs (id, user_id, target_user_id, kind, status, items, created_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [job.id, job.user_id, job.target_user_id, job.kind, job.status, job.items, job.created_at, null],
    );
    this.start(job.id, { connId: conn.id, reimport });
    return job;
  }

  start(jobId, opts) {
    const p = this.#run(jobId, opts)
      .catch((err) => this.app.log.error({ err, jobId }, 'import job crashed'))
      .finally(() => this.running.delete(jobId));
    this.running.set(jobId, p);
  }

  /** Resume jobs interrupted by a restart. */
  async resume() {
    const rows = await this.app.db.all("SELECT * FROM import_jobs WHERE status IN ('queued', 'running')");
    for (const j of rows) {
      const opts = safeJson(j.items, [])[0]?.opts || {};
      this.start(j.id, opts);
    }
  }

  async idle() {
    while (this.running.size) await Promise.allSettled([...this.running.values()]);
  }

  stop() {
    this.stopped = true;
  }

  async #run(jobId, { connId, reimport }) {
    const db = this.app.db;
    const job = await db.get('SELECT * FROM import_jobs WHERE id = ?', [jobId]);
    if (!job) return;
    const items = safeJson(job.items, []);
    // Remember how to resume this job.
    if (items[0]) items[0].opts = { connId, reimport };
    const save = async (status, finished = null) => {
      await db.run('UPDATE import_jobs SET status = ?, items = ?, finished_at = ? WHERE id = ?', [status, JSON.stringify(items), finished, jobId]);
    };
    const actor = await db.get('SELECT * FROM users WHERE id = ?', [job.user_id]);
    const owner = await db.get('SELECT * FROM users WHERE id = ?', [job.target_user_id]);
    const conn = await db.get(`${CONN_SQL} WHERE c.id = ?`, [connId]);
    if (!actor || !owner || !conn || !canUse(this.app, actor, conn)) {
      for (const it of items) if (it.status === 'queued' || it.status === 'running') Object.assign(it, { status: 'failed', error: 'The connection is no longer available' });
      return save('failed', Date.now());
    }
    await save('running');
    const client = new CalibreClient(conn, this.app.config);
    const limiter = this.limiter(actor.id);
    await Promise.all(
      items.map((it) => {
        if (it.status !== 'queued' && it.status !== 'running') return null;
        return limiter.run(async () => {
          if (this.stopped) return;
          it.status = 'running';
          await save('running');
          try {
            const r = await importOne(this.app, { conn, client, owner, actor, calibreId: it.calibreId, reimport });
            Object.assign(it, r);
          } catch (err) {
            const e = calibreToHttp(err);
            Object.assign(it, { status: 'failed', error: e.message || 'Import failed' });
          }
          await save('running');
        });
      }),
    );
    if (this.stopped) return;
    const failed = items.every((i) => i.status === 'failed');
    await save(failed ? 'failed' : 'done', Date.now());
  }
}

// ---------------------------------------------------------------------------
// Check for updates (FR-CAL-17) and progress sync (FR-CAL-14)

export async function refreshCalibreBook(app, actor, book, { force = false } = {}) {
  const ref = safeJson(book.source_ref, {});
  const conn = await app.db.get(`${CONN_SQL} WHERE c.id = ?`, [ref.connection_id]);
  if (!conn) throw new HttpError(410, 'connection_gone', 'The Calibre connection this book came from no longer exists');
  if (!canUse(app, actor, conn)) throw forbidden('forbidden', 'You cannot use the Calibre connection this book came from');
  const client = new CalibreClient({ ...conn, library_id: ref.library_id || conn.library_id }, app.config);
  let meta;
  try {
    meta = await client.book(ref.calibre_book_id);
  } catch (err) {
    throw calibreToHttp(err);
  }
  const summary = summarizeBook(ref.calibre_book_id, meta);
  if (!force && summary.lastModified && summary.lastModified === ref.calibre_last_modified) return { updated: false, row: book };
  const owner = await app.db.get('SELECT * FROM users WHERE id = ?', [book.owner_id]);
  try {
    const r = await importOne(app, { conn, client, owner, actor, calibreId: ref.calibre_book_id, reimport: true });
    if (r.status !== 'done') throw badRequest('import_failed', r.error || 'Could not import the new version');
  } catch (err) {
    throw calibreToHttp(err);
  }
  return { updated: true, row: await app.db.get('SELECT * FROM books WHERE id = ?', [book.id]) };
}

const syncTimers = new Map();

/** Write the reading % to the connection's custom column, debounced per book. */
export function scheduleProgressSync(app, book, percent, finished) {
  if (book.source_type !== 'calibre') return;
  const key = book.id;
  clearTimeout(syncTimers.get(key));
  const t = setTimeout(async () => {
    syncTimers.delete(key);
    try {
      const ref = safeJson(book.source_ref, {});
      const conn = await app.db.get('SELECT * FROM calibre_connections WHERE id = ?', [ref.connection_id]);
      if (!conn?.progress_sync_column) return;
      const client = new CalibreClient({ ...conn, library_id: ref.library_id || conn.library_id }, app.config);
      await client.setField(ref.calibre_book_id, conn.progress_sync_column, finished ? 100 : Math.max(0, Math.min(100, Math.round(percent))));
    } catch (err) {
      app.log.warn({ bookId: book.id, err: err.message }, 'calibre progress sync failed');
    }
  }, app.config.calibreSyncDelayMs ?? 10_000);
  t.unref?.();
  syncTimers.set(key, t);
}
