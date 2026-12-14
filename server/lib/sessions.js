import crypto from 'node:crypto';

export const SESSION_COOKIE = 'rsvp_session';
const TOUCH_INTERVAL_MS = 60_000;

export class SessionStore {
  constructor(db, config) {
    this.db = db;
    this.secret = config.sessionSecret;
    this.rememberTtl = config.sessionTtlDays * 24 * 3600_000;
    this.idleTtl = config.sessionIdleHours * 3600_000;
  }

  hash(token) {
    return crypto.createHmac('sha256', this.secret).update(token).digest('base64url');
  }

  async create(userId, { remember, userAgent, ip }) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const ttl = remember ? this.rememberTtl : this.idleTtl;
    const id = crypto.randomUUID();
    await this.db.run(
      `INSERT INTO sessions (id, token_hash, user_id, created_at, last_seen_at, expires_at, ttl_ms, remember, user_agent, ip)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, this.hash(token), userId, now, now, now + ttl, ttl, remember ? 1 : 0, (userAgent || '').slice(0, 300), ip || null],
    );
    return { id, token, ttl, remember };
  }

  /** Look up a session by its cookie token, extending its idle expiry. */
  async resolve(token, { ip } = {}) {
    if (!token || token.length > 100) return null;
    const row = await this.db.get(
      `SELECT s.id AS session_id, s.expires_at, s.last_seen_at, s.ttl_ms, u.*
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
      [this.hash(token)],
    );
    if (!row) return null;
    const now = Date.now();
    if (row.expires_at <= now || row.status !== 'active') {
      await this.db.run('DELETE FROM sessions WHERE id = ?', [row.session_id]);
      return null;
    }
    if (now - row.last_seen_at > TOUCH_INTERVAL_MS) {
      await this.db.run('UPDATE sessions SET last_seen_at = ?, expires_at = ?, ip = COALESCE(?, ip) WHERE id = ?', [
        now,
        now + Number(row.ttl_ms),
        ip || null,
        row.session_id,
      ]);
    }
    const { session_id, expires_at, last_seen_at, ttl_ms, ...user } = row;
    return { sessionId: session_id, user };
  }

  async destroy(sessionId) {
    await this.db.run('DELETE FROM sessions WHERE id = ?', [sessionId]);
  }

  async destroyAllForUser(userId, exceptSessionId = null) {
    if (exceptSessionId) {
      await this.db.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', [userId, exceptSessionId]);
    } else {
      await this.db.run('DELETE FROM sessions WHERE user_id = ?', [userId]);
    }
  }

  async purgeExpired() {
    await this.db.run('DELETE FROM sessions WHERE expires_at <= ?', [Date.now()]);
  }
}
