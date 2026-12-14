import path from 'node:path';
import fs from 'node:fs';

/**
 * Read a setting from the environment, or from a Docker secret file
 * (`NAME_FILE=/run/secrets/name`), as recommended for secrets (NFR-SEC-07).
 */
function env(name, fallback) {
  const fileVar = process.env[`${name}_FILE`];
  if (fileVar) {
    try {
      return fs.readFileSync(fileVar, 'utf8').trim();
    } catch {
      throw new Error(`Cannot read ${name}_FILE at ${fileVar}`);
    }
  }
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

function int(name, fallback) {
  const v = env(name);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
}

function bool(name, fallback) {
  const v = env(name);
  if (v === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}

export function loadConfig(overrides = {}) {
  const dataDir = path.resolve(overrides.dataDir ?? env('DATA_DIR', '/data'));
  const cfg = {
    port: int('PORT', 8080),
    host: env('HOST', '0.0.0.0'),
    dataDir,
    databaseUrl: env('DATABASE_URL', `sqlite://${path.join(dataDir, 'app.db')}`),
    sessionSecret: env('SESSION_SECRET'),
    adminUsername: env('ADMIN_USERNAME', 'admin'),
    adminPassword: env('ADMIN_PASSWORD'),
    maxUploadMb: int('MAX_UPLOAD_MB', 200),
    sessionTtlDays: int('SESSION_TTL_DAYS', 30),
    sessionIdleHours: int('SESSION_IDLE_HOURS', 24),
    trustedProxies: (env('TRUSTED_PROXIES', '') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    logLevel: env('LOG_LEVEL', 'info'),
    minPasswordLength: int('MIN_PASSWORD_LENGTH', 10),
    cookieSecure: env('COOKIE_SECURE', 'auto'), // auto | true | false
    processingConcurrency: int('PROCESSING_CONCURRENCY', 1),
    loginMaxFailures: int('LOGIN_MAX_FAILURES', 5),
    staticDir: env('STATIC_DIR', path.resolve(import.meta.dirname, '../dist')),
    serveStatic: bool('SERVE_STATIC', true),
    // v1.1: Calibre and URL articles.
    encryptionKey: env('ENCRYPTION_KEY'),
    allowUserCalibreConnections: bool('ALLOW_USER_CALIBRE_CONNECTIONS', true),
    calibreTimeoutS: int('CALIBRE_TIMEOUT_S', 20),
    articleFetchTimeoutS: int('ARTICLE_FETCH_TIMEOUT_S', 15),
    articleMaxSizeMb: int('ARTICLE_MAX_SIZE_MB', 10),
    articleFetchAllowlist: (env('ARTICLE_FETCH_ALLOWLIST', '') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    articleKeepRawHtml: bool('ARTICLE_KEEP_RAW_HTML', false),
    rendererUrl: env('RENDERER_URL', ''),
    ...overrides,
  };
  if (overrides.dataDir && !overrides.databaseUrl && !process.env.DATABASE_URL) {
    cfg.databaseUrl = `sqlite://${path.join(dataDir, 'app.db')}`;
  }
  if (!cfg.sessionSecret || cfg.sessionSecret.length < 16) {
    throw new Error('SESSION_SECRET is required and must be at least 16 characters long');
  }
  if (cfg.minPasswordLength < 1) cfg.minPasswordLength = 1;
  if (cfg.encryptionKey) {
    const key = Buffer.from(cfg.encryptionKey, 'base64');
    if (key.length !== 32) throw new Error('ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)');
  }
  return cfg;
}
