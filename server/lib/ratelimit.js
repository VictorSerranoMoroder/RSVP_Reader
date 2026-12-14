/**
 * Sign-in failure limiter (FR-AUTH-06). Tracks failures per key (IP and
 * username). After `maxFailures` failures within the window, the key is locked
 * out; each further failure doubles the lockout, up to `maxLockMs`.
 */
export class LoginLimiter {
  constructor({ maxFailures = 5, baseLockMs = 60_000, maxLockMs = 60 * 60_000, windowMs = 15 * 60_000 } = {}) {
    this.maxFailures = maxFailures;
    this.baseLockMs = baseLockMs;
    this.maxLockMs = maxLockMs;
    this.windowMs = windowMs;
    this.entries = new Map();
    this.timer = setInterval(() => this.sweep(), 60_000);
    this.timer.unref?.();
  }

  /** Milliseconds until the key may try again, or 0 if not locked. */
  lockedFor(key, now = Date.now()) {
    const e = this.entries.get(key);
    if (!e || !e.lockedUntil) return 0;
    return Math.max(0, e.lockedUntil - now);
  }

  fail(key, now = Date.now()) {
    let e = this.entries.get(key);
    if (!e || (now - e.lastFailure > this.windowMs && (!e.lockedUntil || e.lockedUntil < now))) {
      e = { failures: 0, lastFailure: now, lockedUntil: 0 };
      this.entries.set(key, e);
    }
    e.failures += 1;
    e.lastFailure = now;
    if (e.failures >= this.maxFailures) {
      const extra = e.failures - this.maxFailures;
      const lock = Math.min(this.maxLockMs, this.baseLockMs * 2 ** extra);
      e.lockedUntil = now + lock;
    }
  }

  succeed(key) {
    this.entries.delete(key);
  }

  sweep(now = Date.now()) {
    for (const [k, e] of this.entries) {
      if (now - e.lastFailure > Math.max(this.windowMs, this.maxLockMs) && e.lockedUntil < now) this.entries.delete(k);
    }
  }

  stop() {
    clearInterval(this.timer);
  }
}
