import { verifyPassword, verifyDummy } from '../lib/passwords.js';
import { HttpError, badRequest } from '../lib/errors.js';
import { findUserByName, publicUser } from '../lib/users.js';
import { SESSION_COOKIE } from '../lib/sessions.js';
import { loadPrefs } from '../lib/preferences.js';

export function cookieOptions(app, req, maxAgeMs) {
  const mode = String(app.config.cookieSecure);
  // auto: Secure whenever the browser reached us over HTTPS. Trusting the
  // forwarded protocol here is harmless: it can only make the cookie stricter.
  const forwardedHttps = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  const secure = mode === 'auto' ? req.protocol === 'https' || forwardedHttps : mode === 'true';
  const opts = { path: '/', httpOnly: true, sameSite: 'lax', secure };
  if (maxAgeMs) opts.maxAge = Math.floor(maxAgeMs / 1000);
  return opts;
}

export default async function authRoutes(app) {
  const { db, sessions, limiter } = app;

  app.post('/api/auth/login', async (req, reply) => {
    const { username, password, remember } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      throw badRequest('missing_credentials', 'Enter your username and password');
    }
    const ipKey = `ip:${req.ip}`;
    const userKey = `user:${username.trim().toLowerCase()}`;
    const wait = Math.max(limiter.lockedFor(ipKey), limiter.lockedFor(userKey));
    if (wait > 0) {
      const retryAfter = Math.ceil(wait / 1000);
      reply.header('Retry-After', String(retryAfter));
      throw new HttpError(429, 'too_many_attempts', 'Too many failed sign-in attempts. Try again later.', {
        retryAfter,
      });
    }
    const user = await findUserByName(db, username);
    const ok = user ? await verifyPassword(password, user.password_hash) : await verifyDummy(password);
    if (!ok) {
      limiter.fail(ipKey);
      limiter.fail(userKey);
      req.log.info({ username: username.slice(0, 64) }, 'failed sign-in');
      throw new HttpError(401, 'invalid_credentials', 'Wrong username or password');
    }
    if (user.status !== 'active') {
      throw new HttpError(403, 'account_disabled', 'This account has been disabled');
    }
    limiter.succeed(ipKey);
    limiter.succeed(userKey);
    const s = await sessions.create(user.id, {
      remember: !!remember,
      userAgent: req.headers['user-agent'],
      ip: req.ip,
    });
    await db.run('UPDATE users SET last_login_at = ? WHERE id = ?', [Date.now(), user.id]);
    reply.setCookie(SESSION_COOKIE, s.token, cookieOptions(app, req, s.remember ? s.ttl : null));
    req.log.info({ userId: user.id }, 'signed in');
    return { user: publicUser(user), preferences: await loadPrefs(db, user.id) };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    await sessions.destroy(req.sessionId);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });
}
