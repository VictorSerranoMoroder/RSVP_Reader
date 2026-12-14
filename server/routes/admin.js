import { badRequest, notFound, conflict, forbidden } from '../lib/errors.js';
import { hashPassword } from '../lib/passwords.js';
import {
  createUser,
  publicUser,
  validatePassword,
  validateUsername,
  findUserByName,
  countActiveAdmins,
} from '../lib/users.js';
import { audit } from '../lib/audit.js';
import { listBooks, handleUpload, deleteBook, getAccessibleBook } from '../lib/books.js';
import { isUuid } from '../lib/storage.js';

function parseQuota(v) {
  if (v === null || v === '' || v === undefined) return null;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 0) throw badRequest('invalid_quota', 'Quota must be a positive number of bytes');
  return n;
}

export default async function adminRoutes(app) {
  const { db, sessions, config } = app;

  // FR-ADM-10: enforced on the server for every admin endpoint.
  app.addHook('preHandler', async (req) => {
    if (req.url.startsWith('/api/admin') && req.user?.role !== 'admin') throw forbidden('admin_only', 'Admins only');
  });

  async function loadUser(id) {
    if (!isUuid(id)) throw notFound('User not found');
    const u = await db.get('SELECT * FROM users WHERE id = ?', [id]);
    if (!u) throw notFound('User not found');
    return u;
  }

  app.get('/api/admin/users', async () => {
    const rows = await db.all(
      `SELECT u.*, COUNT(b.id) AS book_count, COALESCE(SUM(b.file_size), 0) AS storage_used
       FROM users u LEFT JOIN books b ON b.owner_id = u.id
       GROUP BY u.id ORDER BY lower(u.username)`,
    );
    return rows.map((r) => ({
      ...publicUser(r),
      bookCount: Number(r.book_count),
      storageUsedBytes: Number(r.storage_used),
    }));
  });

  app.post('/api/admin/users', async (req, reply) => {
    const body = req.body || {};
    const username = validateUsername(body.username);
    validatePassword(body.password, config);
    const role = body.role === 'admin' ? 'admin' : 'user';
    const user = await createUser(db, {
      username,
      password: body.password,
      role,
      mustChangePassword: body.mustChangePassword !== false,
      quota: parseQuota(body.storageQuotaBytes),
    });
    await audit(db, req.user, 'user.create', { targetType: 'user', targetId: user.id, targetLabel: username, details: { role } });
    return reply.status(201).send({ ...publicUser(user), bookCount: 0, storageUsedBytes: 0 });
  });

  app.patch('/api/admin/users/:id', async (req) => {
    const target = await loadUser(req.params.id);
    const body = req.body || {};
    const changes = {};
    if ('username' in body) {
      const username = validateUsername(body.username);
      const other = await findUserByName(db, username);
      if (other && other.id !== target.id) throw conflict('username_taken', 'That username is already taken');
      changes.username = username;
    }
    if ('role' in body) {
      if (!['user', 'admin'].includes(body.role)) throw badRequest('invalid_role', 'Role must be user or admin');
      changes.role = body.role;
    }
    if ('status' in body) {
      if (!['active', 'disabled'].includes(body.status)) throw badRequest('invalid_status', 'Status must be active or disabled');
      changes.status = body.status;
    }
    if ('storageQuotaBytes' in body) changes.storage_quota_bytes = parseQuota(body.storageQuotaBytes);

    const losesAdmin =
      target.role === 'admin' &&
      target.status === 'active' &&
      ((changes.role && changes.role !== 'admin') || changes.status === 'disabled');
    if (losesAdmin && (await countActiveAdmins(db, target.id)) === 0) {
      throw conflict('last_admin', 'At least one active admin must remain');
    }
    const keys = Object.keys(changes);
    if (keys.length) {
      await db.run(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [
        ...keys.map((k) => changes[k]),
        target.id,
      ]);
      // FR-ADM-03: disabling ends all sessions straight away.
      if (changes.status === 'disabled') await sessions.destroyAllForUser(target.id);
      await audit(db, req.user, 'user.update', {
        targetType: 'user',
        targetId: target.id,
        targetLabel: changes.username || target.username,
        details: { ...changes, ...(changes.username ? { previousUsername: target.username } : {}) },
      });
    }
    const row = await db.get(
      `SELECT u.*, (SELECT COUNT(*) FROM books b WHERE b.owner_id = u.id) AS book_count,
              (SELECT COALESCE(SUM(file_size), 0) FROM books b WHERE b.owner_id = u.id) AS storage_used
       FROM users u WHERE u.id = ?`,
      [target.id],
    );
    return { ...publicUser(row), bookCount: Number(row.book_count), storageUsedBytes: Number(row.storage_used) };
  });

  app.post('/api/admin/users/:id/reset-password', async (req) => {
    const target = await loadUser(req.params.id);
    const password = validatePassword(req.body?.password, config);
    await db.run('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', [
      await hashPassword(password),
      target.id,
    ]);
    await sessions.destroyAllForUser(target.id, target.id === req.user.id ? req.sessionId : null);
    await audit(db, req.user, 'user.reset_password', { targetType: 'user', targetId: target.id, targetLabel: target.username });
    return { ok: true };
  });

  // FR-ADM-05: delete a user, deleting or transferring their books.
  app.delete('/api/admin/users/:id', async (req) => {
    const target = await loadUser(req.params.id);
    const mode = req.body?.books ?? req.query?.books ?? 'delete';
    const transferTo = req.body?.transferTo ?? req.query?.transferTo;
    if (target.id === req.user.id) throw conflict('cannot_delete_self', "You can't delete your own account");
    if (target.role === 'admin' && target.status === 'active' && (await countActiveAdmins(db, target.id)) === 0) {
      throw conflict('last_admin', 'At least one active admin must remain');
    }
    if (!['delete', 'transfer'].includes(mode)) throw badRequest('invalid_mode', 'books must be "delete" or "transfer"');
    let recipient = null;
    if (mode === 'transfer') {
      recipient = transferTo && isUuid(transferTo) ? await db.get('SELECT * FROM users WHERE id = ?', [transferTo]) : null;
      if (!recipient || recipient.id === target.id) throw badRequest('invalid_recipient', 'Choose a user to receive the books');
    }
    const books = await db.all('SELECT id FROM books WHERE owner_id = ?', [target.id]);
    await db.tx(async (t) => {
      if (recipient) {
        await t.run('UPDATE books SET owner_id = ?, updated_at = ? WHERE owner_id = ?', [recipient.id, Date.now(), target.id]);
      }
      await t.run('DELETE FROM users WHERE id = ?', [target.id]);
    });
    if (!recipient) {
      for (const b of books) await app.storage.removeBook(b.id).catch(() => {});
    }
    await audit(db, req.user, 'user.delete', {
      targetType: 'user',
      targetId: target.id,
      targetLabel: target.username,
      details: { books: mode, bookCount: books.length, ...(recipient ? { transferTo: recipient.username } : {}) },
    });
    return { ok: true };
  });

  // FR-ADM-06: another user's library.
  app.get('/api/admin/users/:id/books', async (req) => {
    const target = await loadUser(req.params.id);
    return { user: publicUser(target), books: await listBooks(db, target.id, target.id) };
  });

  app.post('/api/admin/users/:id/books', async (req, reply) => {
    const target = await loadUser(req.params.id);
    const result = await handleUpload(app, req, target.id);
    for (const b of result.books) {
      await audit(db, req.user, 'book.upload', {
        targetType: 'book',
        targetId: b.id,
        targetLabel: `${b.originalFilename} (${target.username})`,
        details: { ownerId: target.id },
      });
    }
    return reply.status(result.books.length ? 201 : result.errors[0]?.status || 400).send(result);
  });

  async function loadUserBook(req) {
    const target = await loadUser(req.params.id);
    const book = await getAccessibleBook(app, req, req.params.bookId);
    if (book.owner_id !== target.id) throw notFound('Book not found');
    return { target, book };
  }

  app.delete('/api/admin/users/:id/books/:bookId', async (req) => {
    const { target, book } = await loadUserBook(req);
    await deleteBook(app, book.id);
    await audit(db, req.user, 'book.delete', {
      targetType: 'book',
      targetId: book.id,
      targetLabel: `${book.title} (${target.username})`,
      details: { ownerId: target.id },
    });
    return { ok: true };
  });

  // FR-ADM-07: reset a user's reading progress for a book.
  app.delete('/api/admin/users/:id/books/:bookId/progress', async (req) => {
    const { target, book } = await loadUserBook(req);
    await db.run('DELETE FROM reading_progress WHERE user_id = ? AND book_id = ?', [target.id, book.id]);
    await audit(db, req.user, 'progress.reset', {
      targetType: 'book',
      targetId: book.id,
      targetLabel: `${book.title} (${target.username})`,
      details: { ownerId: target.id },
    });
    return { ok: true };
  });

  app.get('/api/admin/audit', async (req) => {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
    const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
    const rows = await db.all('SELECT * FROM audit_log WHERE created_at < ? ORDER BY created_at DESC LIMIT ?', [before, limit]);
    return rows.map((r) => ({
      id: r.id,
      actorId: r.actor_id,
      actorUsername: r.actor_username,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      targetLabel: r.target_label,
      details: r.details ? JSON.parse(r.details) : null,
      createdAt: Number(r.created_at),
    }));
  });
}
