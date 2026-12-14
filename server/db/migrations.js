/**
 * Ordered schema migrations. DDL is written so it works on both SQLite and
 * PostgreSQL. Never edit an applied migration; add a new one instead.
 */
export const migrations = [
  {
    version: 1,
    name: 'initial schema',
    up: () => [
      `CREATE TABLE users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        status TEXT NOT NULL DEFAULT 'active',
        must_change_password INTEGER NOT NULL DEFAULT 0,
        storage_quota_bytes BIGINT,
        created_at BIGINT NOT NULL,
        last_login_at BIGINT
      )`,
      `CREATE UNIQUE INDEX users_username_lower ON users (lower(username))`,
      `CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at BIGINT NOT NULL,
        last_seen_at BIGINT NOT NULL,
        expires_at BIGINT NOT NULL,
        ttl_ms BIGINT NOT NULL,
        remember INTEGER NOT NULL DEFAULT 0,
        user_agent TEXT,
        ip TEXT
      )`,
      `CREATE INDEX sessions_user ON sessions (user_id)`,
      `CREATE TABLE user_preferences (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        data TEXT NOT NULL,
        updated_at BIGINT NOT NULL
      )`,
      `CREATE TABLE books (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        author TEXT,
        language TEXT,
        format TEXT NOT NULL,
        original_filename TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_size BIGINT NOT NULL,
        cover_path TEXT,
        status TEXT NOT NULL,
        error_message TEXT,
        word_count INTEGER NOT NULL DEFAULT 0,
        chunk_size INTEGER NOT NULL DEFAULT 0,
        tags TEXT NOT NULL DEFAULT '[]',
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL
      )`,
      `CREATE INDEX books_owner ON books (owner_id)`,
      `CREATE TABLE book_chapters (
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        idx INTEGER NOT NULL,
        title TEXT NOT NULL,
        level INTEGER NOT NULL DEFAULT 0,
        start_word_index INTEGER NOT NULL,
        end_word_index INTEGER NOT NULL,
        PRIMARY KEY (book_id, idx)
      )`,
      `CREATE TABLE reading_progress (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        word_index INTEGER NOT NULL DEFAULT 0,
        percent REAL NOT NULL DEFAULT 0,
        chapter_title TEXT,
        finished INTEGER NOT NULL DEFAULT 0,
        time_read_ms BIGINT NOT NULL DEFAULT 0,
        words_read BIGINT NOT NULL DEFAULT 0,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY (user_id, book_id)
      )`,
      `CREATE TABLE bookmarks (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        word_index INTEGER NOT NULL,
        note TEXT,
        created_at BIGINT NOT NULL
      )`,
      `CREATE INDEX bookmarks_user_book ON bookmarks (user_id, book_id)`,
      `CREATE TABLE audit_log (
        id TEXT PRIMARY KEY,
        actor_id TEXT,
        actor_username TEXT,
        action TEXT NOT NULL,
        target_type TEXT,
        target_id TEXT,
        target_label TEXT,
        details TEXT,
        created_at BIGINT NOT NULL
      )`,
      `CREATE INDEX audit_created ON audit_log (created_at)`,
    ],
  },
];
