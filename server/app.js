import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from './db/index.js';
import { SessionStore, SESSION_COOKIE } from './lib/sessions.js';
import { LoginLimiter } from './lib/ratelimit.js';
import { Storage } from './lib/storage.js';
import { HttpError, unauthorized, forbidden } from './lib/errors.js';
import { ProcessingQueue } from './processing/queue.js';
import { ensureInitialAdmin } from './lib/users.js';
import authRoutes from './routes/auth.js';
import meRoutes from './routes/me.js';
import bookRoutes from './routes/books.js';
import adminRoutes from './routes/admin.js';
import calibreRoutes from './routes/calibre.js';
import articleRoutes from './routes/articles.js';
import { PreviewStore } from './articles/service.js';
import { ImportJobs } from './calibre/service.js';

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

// Routes that a user who must change their password can still call.
const PASSWORD_CHANGE_ALLOWED = new Set([
  'GET /api/me',
  'PATCH /api/me/password',
  'POST /api/auth/logout',
  'GET /api/me/preferences',
]);

export async function buildApp(config, { logger } = {}) {
  const app = Fastify({
    logger: logger ?? {
      level: config.logLevel,
      redact: {
        paths: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]', '*.password', '*.token'],
        censor: '[redacted]',
      },
    },
    trustProxy: config.trustedProxies.length ? config.trustedProxies : false,
    bodyLimit: 1024 * 1024,
  });

  const storage = new Storage(config.dataDir);
  await storage.init();
  const db = await openDatabase(config.databaseUrl, app.log);
  const sessions = new SessionStore(db, config);
  const limiter = new LoginLimiter({ maxFailures: config.loginMaxFailures });
  const queue = new ProcessingQueue({ db, storage, log: app.log, concurrency: config.processingConcurrency });

  app.decorate('config', config);
  app.decorate('db', db);
  app.decorate('sessions', sessions);
  app.decorate('limiter', limiter);
  app.decorate('storage', storage);
  app.decorate('queue', queue);
  app.decorate('previews', new PreviewStore());
  app.decorate('importJobs', new ImportJobs(app));
  app.decorateRequest('user', null);
  app.decorateRequest('sessionId', null);

  await ensureInitialAdmin(db, config, app.log);

  await app.register(cookie);
  await app.register(multipart, {
    limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 20, fields: 20, fieldSize: 10_000 },
  });

  // sendBeacon may post JSON as text/plain.
  app.addContentTypeParser('text/plain', { parseAs: 'string' }, (req, body, done) => {
    try {
      done(null, body ? JSON.parse(body) : {});
    } catch {
      done(new HttpError(400, 'invalid_json', 'Invalid JSON body'));
    }
  });

  // Security headers on every response (NFR-SEC-05).
  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('Content-Security-Policy', CSP);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.url.startsWith('/api/') && !reply.getHeader('cache-control')) reply.header('Cache-Control', 'no-store');
    return payload;
  });

  // CSRF protection for state-changing requests (NFR-SEC-03): SameSite cookies
  // plus a check that the Origin (or Referer) matches the host we are served from.
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const host = (req.host || req.headers.host || '').toLowerCase();
    const source = req.headers.origin || req.headers.referer;
    if (source && source !== 'null') {
      let srcHost;
      try {
        srcHost = new URL(source).host.toLowerCase();
      } catch {
        throw forbidden('csrf', 'Cross-site request blocked');
      }
      if (srcHost !== host) throw forbidden('csrf', 'Cross-site request blocked');
      return;
    }
    // No Origin/Referer (non-browser client): require a custom header, which a
    // cross-site form cannot send without a CORS preflight.
    if (!req.headers['x-requested-with']) throw forbidden('csrf', 'Missing Origin header');
  });

  // Authentication (NFR-SEC-01).
  app.addHook('preHandler', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    const routeKey = `${req.method} ${req.routeOptions?.url}`;
    if (routeKey === 'POST /api/auth/login') return;
    const token = req.cookies?.[SESSION_COOKIE];
    const s = token ? await sessions.resolve(token, { ip: req.ip }) : null;
    if (!s) throw unauthorized();
    req.user = s.user;
    req.sessionId = s.sessionId;
    if (s.user.must_change_password && !PASSWORD_CHANGE_ALLOWED.has(routeKey)) {
      throw forbidden('password_change_required', 'You must change your password first');
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({ error: err.code, message: err.message, ...(err.extra || {}) });
    }
    if (err.code === 'FST_REQ_FILE_TOO_LARGE' || err.statusCode === 413) {
      return reply.status(413).send({
        error: 'file_too_large',
        message: `File is larger than the ${config.maxUploadMb} MB limit`,
      });
    }
    if (err.validation || (err.statusCode && err.statusCode < 500)) {
      return reply.status(err.statusCode || 400).send({ error: 'bad_request', message: err.message });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.status(500).send({ error: 'server_error', message: 'Something went wrong' });
  });

  app.get('/healthz', async (req, reply) => {
    try {
      await db.ping();
      return { status: 'ok', db: 'ok' };
    } catch {
      return reply.status(503).send({ status: 'error', db: 'unavailable' });
    }
  });

  await app.register(authRoutes);
  await app.register(meRoutes);
  await app.register(bookRoutes);
  await app.register(adminRoutes);
  await app.register(calibreRoutes);
  await app.register(articleRoutes);

  // PWA Web Share Target (FR-ART-02) and bookmarklet (FR-ART-03): open the
  // Add-from-URL preview in the app. Android often puts the link in "text".
  app.get('/share-target', async (req, reply) => {
    const q = req.query || {};
    const pick = (v) => (typeof v === 'string' ? v : '');
    let url = pick(q.url).trim();
    if (!/^https?:\/\//i.test(url)) {
      const m = /https?:\/\/[^\s<>"]+/i.exec(`${pick(q.text)} ${pick(q.title)}`);
      url = m ? m[0] : url;
    }
    const params = new URLSearchParams();
    if (url) params.set('url', url.slice(0, 4000));
    return reply.redirect(`/add?${params.toString()}`, 303);
  });

  // Single-page app and static assets.
  const indexFile = path.join(config.staticDir, 'index.html');
  const hasStatic = config.serveStatic && fs.existsSync(indexFile);
  if (hasStatic) {
    await app.register(fastifyStatic, {
      root: config.staticDir,
      wildcard: false,
      index: false,
      setHeaders(res, filePath) {
        // @fastify/static passes the Fastify reply (v11+) or the raw response (older versions).
        const set = (k, v) => (typeof res.header === 'function' ? res.header(k, v) : res.setHeader(k, v));
        const rel = path.relative(config.staticDir, filePath);
        if (rel.startsWith('assets' + path.sep)) set('Cache-Control', 'public, max-age=31536000, immutable');
        else set('Cache-Control', 'no-cache');
      },
    });
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || req.url === '/api') {
      return reply.status(404).send({ error: 'not_found', message: 'Not found' });
    }
    if (hasStatic && (req.method === 'GET' || req.method === 'HEAD')) {
      const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
      const file = path.join(config.staticDir, rel);
      if (rel && file.startsWith(config.staticDir + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        return reply.sendFile(rel);
      }
      if (path.extname(rel) && !rel.endsWith('.html')) return reply.status(404).send('Not found');
      reply.header('Cache-Control', 'no-cache');
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.status(404).send({ error: 'not_found', message: 'Not found' });
  });

  app.addHook('onClose', async () => {
    queue.stop();
    app.previews.stop();
    app.importJobs.stop();
    limiter.stop();
    clearInterval(purgeTimer);
    await db.close();
  });

  const purgeTimer = setInterval(() => sessions.purgeExpired().catch(() => {}), 3600_000);
  purgeTimer.unref();

  await queue.resume();
  await app.importJobs.resume();
  return app;
}
