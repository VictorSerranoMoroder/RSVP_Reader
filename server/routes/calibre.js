import { badRequest, notFound, forbidden } from '../lib/errors.js';
import { isUuid } from '../lib/storage.js';
import { snakeBody } from '../lib/body.js';
import {
  listConnections,
  loadConnection,
  createConnection,
  updateConnection,
  deleteConnection,
  testConnection,
  connectionInput,
  serializeConnection,
  browse,
  serializeJob,
  calibreToHttp,
} from '../calibre/service.js';
import { CalibreClient } from '../calibre/client.js';

/** The library an action goes into: the user's own, or (admins only) another user's (FR-CAL-19, FR-ADM-06). */
export async function targetUser(app, req, id) {
  if (!id || id === req.user.id) return req.user;
  if (req.user.role !== 'admin') throw forbidden('admin_only', "Only admins can add to another user's library");
  if (!isUuid(id)) throw notFound('User not found');
  const u = await app.db.get('SELECT * FROM users WHERE id = ?', [id]);
  if (!u) throw notFound('User not found');
  return u;
}

export default async function calibreRoutes(app) {
  const { db } = app;

  app.get('/api/calibre/connections', async (req) => listConnections(app, req.user));

  app.post('/api/calibre/connections', async (req, reply) => {
    const c = await createConnection(app, req.user, snakeBody(req.body));
    return reply.status(201).send(serializeConnection(c, req.user));
  });

  // Test settings before saving them. With `id`, unchanged fields (and the stored password) come from that connection.
  app.post('/api/calibre/connections/test', async (req) => {
    const body = snakeBody(req.body);
    let base = {};
    if (body.id) base = await loadConnection(app, req.user, body.id, { manage: true });
    const { password: _pw, id: _id, ...rest } = body;
    const input = await connectionInput(app, req.user, { scope: base.scope || body.scope, ...rest }, base.id ? base : null);
    const conn = {
      ...base,
      ...input,
      id: null,
      scope: base.scope || (body.scope === 'shared' && req.user.role === 'admin' ? 'shared' : 'personal'),
      created_by_admin: req.user.role === 'admin' ? 1 : 0,
      auth_type: input.auth_type || base.auth_type || 'auto',
      verify_tls: input.verify_tls ?? base.verify_tls ?? 1,
    };
    const password = typeof body.password === 'string' && body.password ? body.password : undefined;
    return testConnection(app, conn, password);
  });

  app.patch('/api/calibre/connections/:id', async (req) => {
    const conn = await loadConnection(app, req.user, req.params.id, { manage: true });
    const c = await updateConnection(app, req.user, conn, snakeBody(req.body));
    return serializeConnection(c, req.user);
  });

  app.delete('/api/calibre/connections/:id', async (req) => {
    const conn = await loadConnection(app, req.user, req.params.id, { manage: true });
    await deleteConnection(app, req.user, conn);
    return { ok: true };
  });

  app.post('/api/calibre/connections/:id/test', async (req) => {
    const conn = await loadConnection(app, req.user, req.params.id);
    return testConnection(app, conn);
  });

  app.get('/api/calibre/connections/:id/books', async (req) => {
    const conn = await loadConnection(app, req.user, req.params.id);
    const q = snakeBody(req.query);
    const owner = await targetUser(app, req, q.target_user_id);
    return browse(app, conn, { q: q.q, sort: q.sort, order: q.order, page: q.page, pageSize: q.page_size, libraryUserId: owner.id });
  });

  // Cover thumbnails, passed through the server (the browser never talks to Calibre).
  app.get('/api/calibre/connections/:id/books/:calibreId/cover', async (req, reply) => {
    const conn = await loadConnection(app, req.user, req.params.id);
    const id = Number(req.params.calibreId);
    if (!Number.isInteger(id) || id < 0) throw notFound('Book not found');
    let cover;
    try {
      cover = await new CalibreClient(conn, app.config).cover(id, { thumb: true });
    } catch (err) {
      throw calibreToHttp(err);
    }
    const type = /^image\/(jpeg|png|webp|gif)$/.test(cover.type) ? cover.type : 'image/jpeg';
    reply.header('Content-Type', type);
    reply.header('Cache-Control', 'private, max-age=86400');
    return reply.send(cover.body);
  });

  app.post('/api/calibre/connections/:id/import', async (req, reply) => {
    const conn = await loadConnection(app, req.user, req.params.id);
    const body = snakeBody(req.body);
    const ids = body.calibre_ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || !ids.every((x) => Number.isInteger(Number(x)) && Number(x) >= 0)) {
      throw badRequest('invalid_ids', 'Choose between 1 and 1000 books to import');
    }
    const owner = await targetUser(app, req, body.target_user_id);
    const job = await app.importJobs.create(req.user, conn, ids, owner, { reimport: !!body.reimport });
    return reply.status(202).send(serializeJob(job));
  });

  app.get('/api/import-jobs', async (req) => {
    const rows = await db.all('SELECT * FROM import_jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', [req.user.id]);
    return rows.map(serializeJob);
  });

  app.get('/api/import-jobs/:id', async (req) => {
    if (!isUuid(req.params.id)) throw notFound('Job not found');
    const job = await db.get('SELECT * FROM import_jobs WHERE id = ?', [req.params.id]);
    if (!job || (job.user_id !== req.user.id && req.user.role !== 'admin')) throw notFound('Job not found');
    return serializeJob(job);
  });
}
