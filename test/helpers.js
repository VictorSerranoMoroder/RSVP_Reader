import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../server/config.js';
import { buildApp } from '../server/app.js';

export const ADMIN_PASSWORD = 'initial-admin-pass';

export async function startServer(overrides = {}) {
  const dataDir = overrides.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'rsvp-test-'));
  const prevEnv = { ...process.env };
  process.env.SESSION_SECRET = 'test-secret-0123456789abcdef';
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = ADMIN_PASSWORD;
  delete process.env.DATABASE_URL;
  // Run the suite against PostgreSQL with TEST_DATABASE_URL=postgres://...
  const pgUrl = process.env.TEST_DATABASE_URL;
  if (pgUrl && !overrides.dataDir) {
    const pg = (await import('pg')).default;
    const client = new pg.Client({ connectionString: pgUrl });
    await client.connect();
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await client.end();
  }
  const config = loadConfig({
    dataDir,
    serveStatic: false,
    maxUploadMb: 5,
    ...(pgUrl ? { databaseUrl: pgUrl } : {}),
    ...overrides,
  });
  process.env = prevEnv;
  const { logger = false } = overrides;
  delete config.logger;
  const app = await buildApp(config, { logger });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address();
  return { app, base: `http://127.0.0.1:${port}`, dataDir, config };
}

/** Tiny HTTP client with a cookie jar that behaves like a same-origin browser. */
export class Client {
  constructor(base) {
    this.base = base;
    this.cookie = '';
  }
  async req(method, url, { body, form, headers = {}, origin = this.base } = {}) {
    const h = { ...headers };
    if (origin) h.Origin = origin;
    if (this.cookie) h.Cookie = this.cookie;
    let payload;
    if (form) payload = form;
    else if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(this.base + url, { method, headers: h, body: payload, redirect: 'manual' });
    const set = res.headers.getSetCookie?.() || [];
    for (const c of set) {
      const [pair] = c.split(';');
      const [name, value] = pair.split('=');
      if (name === 'rsvp_session') this.cookie = value ? `rsvp_session=${value}` : '';
    }
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data, headers: res.headers };
  }
  get(u, o) {
    return this.req('GET', u, o);
  }
  post(u, body, o = {}) {
    return this.req('POST', u, { ...o, body });
  }
  put(u, body, o = {}) {
    return this.req('PUT', u, { ...o, body });
  }
  patch(u, body, o = {}) {
    return this.req('PATCH', u, { ...o, body });
  }
  del(u, body, o = {}) {
    return this.req('DELETE', u, { ...o, body });
  }
  async login(username, password, remember = true) {
    return this.post('/api/auth/login', { username, password, remember });
  }
  async upload(url, buf, name, field = 'file') {
    const form = new FormData();
    form.append(field, new Blob([buf]), name);
    return this.req('POST', url, { form });
  }
}

export async function waitFor(fn, timeout = 30000) {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeout) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}

export const ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

/** Sign in the first admin, change its password, and create alice and bob. */
export async function setupUsers(srv) {
  const admin = new Client(srv.base);
  const alice = new Client(srv.base);
  const bob = new Client(srv.base);
  await admin.login('admin', ADMIN_PASSWORD);
  await admin.patch('/api/me/password', { currentPassword: ADMIN_PASSWORD, newPassword: 'brand-new-admin-pass' });
  const a = await admin.post('/api/admin/users', { username: 'alice', password: 'alice-password-1', mustChangePassword: false });
  const b = await admin.post('/api/admin/users', { username: 'bob', password: 'bob-password-12', mustChangePassword: false });
  await alice.login('alice', 'alice-password-1');
  await bob.login('bob', 'bob-password-12');
  return { admin, alice, bob, aliceId: a.data.id, bobId: b.data.id };
}

/** Wait until a library item is no longer processing. */
export function waitReady(client, id) {
  return waitFor(async () => {
    const r = await client.get(`/api/books/${id}`);
    return r.data.status !== 'processing' ? r.data : null;
  });
}

/** Every token of a book, as text. */
export async function bookText(client, id) {
  const r = await client.get(`/api/books/${id}/content?from=0&count=5000`);
  return r.data.tokens.map((t) => t[0]).join(' ');
}
