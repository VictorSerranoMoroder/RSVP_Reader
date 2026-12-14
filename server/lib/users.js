import crypto from 'node:crypto';
import { hashPassword } from './passwords.js';
import { badRequest, conflict } from './errors.js';

export const USERNAME_RE = /^[\p{L}\p{N}._@-]{2,64}$/u;

export function validateUsername(username) {
  if (typeof username !== 'string' || !USERNAME_RE.test(username.trim())) {
    throw badRequest(
      'invalid_username',
      'Usernames must be 2–64 characters: letters, numbers, dots, dashes, underscores or @',
    );
  }
  return username.trim();
}

export function validatePassword(password, config) {
  if (typeof password !== 'string' || [...password].length < config.minPasswordLength) {
    throw badRequest('weak_password', `Passwords must be at least ${config.minPasswordLength} characters long`, {
      minLength: config.minPasswordLength,
    });
  }
  if (password.length > 1024) throw badRequest('weak_password', 'Password is too long');
  return password;
}

export function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    role: u.role,
    status: u.status,
    mustChangePassword: !!u.must_change_password,
    storageQuotaBytes: u.storage_quota_bytes ?? null,
    createdAt: Number(u.created_at),
    lastLoginAt: u.last_login_at ? Number(u.last_login_at) : null,
  };
}

export async function findUserByName(db, username) {
  return db.get('SELECT * FROM users WHERE lower(username) = lower(?)', [String(username || '').trim()]);
}

export async function createUser(db, { username, password, role = 'user', mustChangePassword = false, quota = null }) {
  const existing = await findUserByName(db, username);
  if (existing) throw conflict('username_taken', 'That username is already taken');
  const id = crypto.randomUUID();
  const hash = await hashPassword(password);
  await db.run(
    `INSERT INTO users (id, username, password_hash, role, status, must_change_password, storage_quota_bytes, created_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
    [id, username, hash, role, mustChangePassword ? 1 : 0, quota, Date.now()],
  );
  return db.get('SELECT * FROM users WHERE id = ?', [id]);
}

export async function countActiveAdmins(db, excludeId = null) {
  const row = await db.get(
    "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active' AND id <> ?",
    [excludeId ?? ''],
  );
  return Number(row.n);
}

/** Create the first admin from ADMIN_USERNAME / ADMIN_PASSWORD if no admin exists (§2, §7.3). */
export async function ensureInitialAdmin(db, config, log) {
  const row = await db.get("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'");
  if (Number(row.n) > 0) return;
  if (!config.adminPassword) {
    throw new Error('No admin account exists yet: set ADMIN_PASSWORD (and optionally ADMIN_USERNAME) for the first start');
  }
  const username = validateUsername(config.adminUsername || 'admin');
  validatePassword(config.adminPassword, config);
  const existing = await findUserByName(db, username);
  if (existing) {
    await db.run("UPDATE users SET role = 'admin', status = 'active' WHERE id = ?", [existing.id]);
    log.warn({ username }, 'promoted existing user to admin because no admin existed');
    return;
  }
  await createUser(db, { username, password: config.adminPassword, role: 'admin', mustChangePassword: true });
  log.info({ username }, 'created initial admin account');
}

export async function storageUsed(db, userId) {
  const row = await db.get('SELECT COALESCE(SUM(file_size), 0) AS used FROM books WHERE owner_id = ?', [userId]);
  return Number(row.used);
}
