import { verifyPassword, hashPassword } from '../lib/passwords.js';
import { badRequest, notFound } from '../lib/errors.js';
import { publicUser, validatePassword, storageUsed } from '../lib/users.js';
import { loadPrefs, savePrefs, mergePrefs } from '../lib/preferences.js';

function describeAgent(ua = '') {
  const browser =
    /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : null;
  const os = /iPhone|iPad|iPod/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /Mac OS X/.test(ua)
        ? 'macOS'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Linux/.test(ua)
            ? 'Linux'
            : null;
  if (!browser && !os) return ua ? ua.slice(0, 60) : 'Unknown device';
  return [browser, os].filter(Boolean).join(' on ');
}

export default async function meRoutes(app) {
  const { db, sessions, config } = app;

  app.get('/api/me', async (req) => {
    return {
      user: publicUser(req.user),
      storageUsedBytes: await storageUsed(db, req.user.id),
      config: {
        minPasswordLength: config.minPasswordLength,
        maxUploadMb: config.maxUploadMb,
        allowUserCalibreConnections: !!config.allowUserCalibreConnections,
        rendererAvailable: !!config.rendererUrl,
        version: '1.1',
      },
    };
  });

  app.patch('/api/me/password', async (req) => {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || !(await verifyPassword(currentPassword, req.user.password_hash))) {
      throw badRequest('wrong_password', 'Your current password is not correct');
    }
    validatePassword(newPassword, config);
    if (newPassword === currentPassword) {
      throw badRequest('same_password', 'Choose a password that is different from the current one');
    }
    await db.run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', [
      await hashPassword(newPassword),
      req.user.id,
    ]);
    // Sign out every other device.
    await sessions.destroyAllForUser(req.user.id, req.sessionId);
    return { ok: true };
  });

  app.get('/api/me/preferences', async (req) => loadPrefs(db, req.user.id));

  app.put('/api/me/preferences', async (req) => {
    if (!req.body || typeof req.body !== 'object') throw badRequest('invalid_body', 'Expected a JSON object');
    const current = await loadPrefs(db, req.user.id);
    const next = mergePrefs(current, req.body);
    await savePrefs(db, req.user.id, next);
    return next;
  });

  // Active sessions (FR-AUTH-09).
  app.get('/api/me/sessions', async (req) => {
    const rows = await db.all(
      'SELECT id, created_at, last_seen_at, user_agent, ip FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC',
      [req.user.id, Date.now()],
    );
    return rows.map((r) => ({
      id: r.id,
      device: describeAgent(r.user_agent || ''),
      ip: r.ip,
      createdAt: Number(r.created_at),
      lastSeenAt: Number(r.last_seen_at),
      current: r.id === req.sessionId,
    }));
  });

  app.delete('/api/me/sessions/:id', async (req) => {
    const r = await db.run('DELETE FROM sessions WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!r.changes) throw notFound();
    return { ok: true };
  });

  // Reading statistics across all books (FR-PRG-08).
  app.get('/api/me/stats', async (req) => {
    const row = await db.get(
      `SELECT COALESCE(SUM(time_read_ms), 0) AS time_ms, COALESCE(SUM(words_read), 0) AS words,
              COALESCE(SUM(finished), 0) AS finished
       FROM reading_progress WHERE user_id = ?`,
      [req.user.id],
    );
    const timeMs = Number(row.time_ms);
    const words = Number(row.words);
    return {
      timeReadMs: timeMs,
      wordsRead: words,
      booksFinished: Number(row.finished),
      averageWpm: timeMs > 0 ? Math.round(words / (timeMs / 60000)) : 0,
    };
  });
}
