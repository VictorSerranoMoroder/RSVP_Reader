import fs from 'node:fs';
import path from 'node:path';
import { migrations } from './migrations.js';

/**
 * Minimal database abstraction over SQLite (node:sqlite, default) and
 * PostgreSQL (pg, optional via DATABASE_URL=postgres://...).
 *
 * SQL is written with `?` placeholders and a portable subset of SQL.
 * Timestamps are stored as epoch milliseconds (BIGINT), booleans as 0/1.
 */

class Mutex {
  #p = Promise.resolve();
  run(fn) {
    const res = this.#p.then(fn, fn);
    this.#p = res.then(
      () => {},
      () => {},
    );
    return res;
  }
}

class SqliteDb {
  constructor(file) {
    this.dialect = 'sqlite';
    this.file = file;
  }
  async open() {
    const { DatabaseSync } = await import('node:sqlite');
    if (this.file !== ':memory:') fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.db = new DatabaseSync(this.file);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.stmts = new Map();
    this.mutex = new Mutex();
  }
  _stmt(sql) {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }
  _norm(params) {
    return params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p === undefined ? null : p));
  }
  _all(sql, params = []) {
    return this._stmt(sql).all(...this._norm(params)).map((r) => ({ ...r }));
  }
  _get(sql, params = []) {
    const r = this._stmt(sql).get(...this._norm(params));
    return r ? { ...r } : undefined;
  }
  _run(sql, params = []) {
    const r = this._stmt(sql).run(...this._norm(params));
    return { changes: Number(r.changes) };
  }
  // Every statement goes through the mutex so that unrelated statements never
  // run inside another request's BEGIN..COMMIT.
  all(sql, params) {
    return this.mutex.run(() => this._all(sql, params));
  }
  get(sql, params) {
    return this.mutex.run(() => this._get(sql, params));
  }
  run(sql, params) {
    return this.mutex.run(() => this._run(sql, params));
  }
  exec(sql) {
    return this.mutex.run(() => this.db.exec(sql));
  }
  tx(fn) {
    const view = {
      dialect: 'sqlite',
      all: async (sql, p) => this._all(sql, p),
      get: async (sql, p) => this._get(sql, p),
      run: async (sql, p) => this._run(sql, p),
      exec: async (sql) => this.db.exec(sql),
    };
    return this.mutex.run(async () => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const out = await fn(view);
        this.db.exec('COMMIT');
        return out;
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
    });
  }
  async ping() {
    await this.get('SELECT 1 AS ok');
    return true;
  }
  async close() {
    this.db.close();
  }
}

function toPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

class PgClientWrap {
  constructor(client) {
    this.client = client;
    this.dialect = 'postgres';
  }
  #norm(params) {
    return params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p === undefined ? null : p));
  }
  async all(sql, params = []) {
    return (await this.client.query(toPg(sql), this.#norm(params))).rows;
  }
  async get(sql, params = []) {
    return (await this.client.query(toPg(sql), this.#norm(params))).rows[0];
  }
  async run(sql, params = []) {
    const r = await this.client.query(toPg(sql), this.#norm(params));
    return { changes: r.rowCount ?? 0 };
  }
  async exec(sql) {
    await this.client.query(sql);
  }
}

class PgDb extends PgClientWrap {
  constructor(url) {
    super(null);
    this.url = url;
  }
  async open() {
    const pg = (await import('pg')).default;
    // BIGINT (int8) and NUMERIC come back as strings by default; our values fit in doubles.
    pg.types.setTypeParser(20, (v) => Number(v));
    pg.types.setTypeParser(1700, (v) => Number(v));
    this.pool = new pg.Pool({ connectionString: this.url, max: 10 });
    this.client = this.pool;
  }
  async tx(fn) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(new PgClientWrap(client));
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  async ping() {
    await this.get('SELECT 1 AS ok');
    return true;
  }
  async close() {
    await this.pool.end();
  }
}

export async function openDatabase(url, log) {
  let db;
  if (/^postgres(ql)?:\/\//i.test(url)) {
    db = new PgDb(url);
  } else if (url.startsWith('sqlite://')) {
    db = new SqliteDb(url.slice('sqlite://'.length) || ':memory:');
  } else if (url === ':memory:' || url.endsWith('.db')) {
    db = new SqliteDb(url);
  } else {
    throw new Error(`Unsupported DATABASE_URL: ${url.replace(/\/\/[^@]*@/, '//***@')}`);
  }
  await db.open();
  await migrate(db, log);
  return db;
}

/** Apply pending schema migrations in order (NFR-REL-02). Each runs in a transaction. */
export async function migrate(db, log) {
  await db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at BIGINT NOT NULL)',
  );
  const done = new Set((await db.all('SELECT version FROM schema_migrations')).map((r) => Number(r.version)));
  for (const m of migrations) {
    if (done.has(m.version)) continue;
    log?.info({ version: m.version, name: m.name }, 'applying database migration');
    await db.tx(async (t) => {
      for (const stmt of m.up(db.dialect)) await t.exec(stmt);
      await t.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [m.version, Date.now()]);
    });
  }
}
