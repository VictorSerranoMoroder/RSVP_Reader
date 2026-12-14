import { httpRequest, calibrePolicy, NetError, mediaType } from '../lib/net.js';
import { decryptSecret } from '../lib/secrets.js';

/**
 * Read-only client for a Calibre content server's JSON (AJAX) API
 * (https://manual.calibre-ebook.com/server.html). All requests are made by
 * the RSVP Reader server, never by the browser.
 *
 *   GET  /ajax/library-info                          libraries on the server
 *   GET  /ajax/search/{lib}?query=&sort=&sort_order=&offset=&num=
 *   GET  /ajax/books/{lib}?ids=1,2,3                 metadata
 *   GET  /get/{FORMAT}/{id}/{lib}                    book file
 *   GET  /get/thumb/{id}/{lib}?sz=WxH, /get/cover/{id}/{lib}
 *   GET  /ajax/field-metadata/{lib}                  custom columns (progress sync)
 *   POST /cdb/set-fields/{id}/{lib}                  progress sync only (FR-CAL-14)
 */

export class CalibreError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const CALIBRE_MESSAGES = {
  cannot_reach: 'Cannot reach the Calibre server',
  tls_error: 'TLS certificate error',
  invalid_credentials: 'Invalid credentials',
  not_calibre: 'This does not look like a Calibre content server',
  timeout: 'The Calibre server did not answer in time',
  address_not_allowed: 'Address not allowed',
  library_not_found: 'The library was not found on this Calibre server',
  forbidden: 'The Calibre user is not allowed to do this',
  not_found: 'Not found on the Calibre server',
  too_large: 'The file is too large',
  bad_url: 'Invalid server URL',
};

// Digest nonces are reused between requests to the same connection.
const authStates = new Map();

export class CalibreClient {
  /** `conn` is a calibre_connections row. */
  constructor(conn, config, { password } = {}) {
    this.conn = conn;
    this.config = config;
    this.base = String(conn.base_url).replace(/\/+$/, '');
    const pw = password !== undefined ? password : conn.password_encrypted ? decryptSecret(config, conn.password_encrypted) : null;
    this.timeoutMs = (config.calibreTimeoutS || 20) * 1000;
    this.policy = calibrePolicy({ allowLoopback: conn.scope === 'shared' || !!Number(conn.created_by_admin) });
    if (conn.username) {
      const key = `${conn.id}:${conn.updated_at}`;
      let state = conn.id ? authStates.get(key) : null;
      if (!state) {
        state = { username: conn.username, password: pw ?? '', type: conn.auth_type || 'auto' };
        if (conn.id) authStates.set(key, state);
      }
      this.auth = state;
    } else this.auth = null;
    this.libraryId = conn.library_id || null;
  }

  async request(p, { query, json = true, toFile, maxBytes = 20 * 1024 * 1024, timeoutMs, method = 'GET', body } = {}) {
    const url = new URL(this.base + p);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    let res;
    try {
      res = await httpRequest(url.toString(), {
        method,
        body,
        policy: this.policy,
        resolve: this.config.dnsLookup,
        timeoutMs: timeoutMs ?? this.timeoutMs,
        maxBytes,
        maxRedirects: 5,
        verifyTls: !!Number(this.conn.verify_tls ?? 1),
        auth: this.auth,
        toFile,
        headers: { Accept: json ? 'application/json' : '*/*' },
      });
    } catch (err) {
      if (err instanceof NetError) throw new CalibreError(err.code, CALIBRE_MESSAGES[err.code] || err.message);
      throw err;
    }
    if (res.status === 401) throw new CalibreError('invalid_credentials', CALIBRE_MESSAGES.invalid_credentials, 401);
    if (res.status === 403) throw new CalibreError('forbidden', CALIBRE_MESSAGES.forbidden, 403);
    if (res.status === 404) throw new CalibreError('not_found', CALIBRE_MESSAGES.not_found, 404);
    if (res.status >= 400) throw new CalibreError('server_error', `The Calibre server answered with HTTP ${res.status}`, res.status);
    if (!json) return res;
    if (!/json/.test(mediaType(res.headers)) && !/^\s*[[{]/.test(res.body?.toString('utf8', 0, 50) || '')) {
      throw new CalibreError('not_calibre', CALIBRE_MESSAGES.not_calibre);
    }
    try {
      return JSON.parse(res.body.toString('utf8'));
    } catch {
      throw new CalibreError('not_calibre', CALIBRE_MESSAGES.not_calibre);
    }
  }

  async libraryInfo() {
    let info;
    try {
      info = await this.request('/ajax/library-info');
    } catch (err) {
      if (err.code === 'not_found') throw new CalibreError('not_calibre', CALIBRE_MESSAGES.not_calibre);
      throw err;
    }
    if (!info || typeof info.library_map !== 'object') throw new CalibreError('not_calibre', CALIBRE_MESSAGES.not_calibre);
    return info;
  }

  /** The library to use: configured id, else the server's default. */
  async library() {
    if (this.libraryId) return this.libraryId;
    const info = await this.libraryInfo();
    this.libraryId = info.default_library || Object.keys(info.library_map)[0];
    return this.libraryId;
  }

  /** FR-CAL-04: reachable, credentials OK, library readable. */
  async test() {
    const info = await this.libraryInfo();
    const libs = Object.keys(info.library_map || {});
    const lib = this.conn.library_id || info.default_library || libs[0];
    if (!lib || (this.conn.library_id && !libs.includes(this.conn.library_id))) {
      throw new CalibreError('library_not_found', CALIBRE_MESSAGES.library_not_found);
    }
    const res = await this.request(`/ajax/search/${encodeURIComponent(lib)}`, { query: { num: 1, offset: 0 } });
    return {
      libraries: Object.entries(info.library_map).map(([id, name]) => ({ id, name })),
      libraryId: lib,
      bookCount: Number(res.total_num ?? 0),
    };
  }

  async search({ query = '', sort = 'timestamp', order = 'desc', offset = 0, num = 50 }) {
    const lib = await this.library();
    const res = await this.request(`/ajax/search/${encodeURIComponent(lib)}`, {
      query: { query, sort, sort_order: order, offset, num },
    });
    return { total: Number(res.total_num ?? 0), ids: (res.book_ids || []).map(Number), libraryId: lib };
  }

  async books(ids) {
    if (!ids.length) return {};
    const lib = await this.library();
    return this.request(`/ajax/books/${encodeURIComponent(lib)}`, { query: { ids: ids.join(',') } });
  }

  async book(id) {
    const all = await this.books([id]);
    const b = all?.[String(id)];
    if (!b) throw new CalibreError('not_found', 'Book not found on the Calibre server', 404);
    return b;
  }

  async download(id, format, toFile, maxBytes) {
    const lib = await this.library();
    return this.request(`/get/${encodeURIComponent(format.toUpperCase())}/${id}/${encodeURIComponent(lib)}`, {
      json: false,
      toFile,
      maxBytes,
      // Large books: allow well beyond the per-request API timeout.
      timeoutMs: Math.max(this.timeoutMs * 15, 120_000),
    });
  }

  async cover(id, { thumb = true } = {}) {
    const lib = await this.library();
    const res = await this.request(thumb ? `/get/thumb/${id}/${encodeURIComponent(lib)}` : `/get/cover/${id}/${encodeURIComponent(lib)}`, {
      json: false,
      query: thumb ? { sz: '300x450' } : undefined,
      maxBytes: 10 * 1024 * 1024,
    });
    return { body: res.body, type: mediaType(res.headers) || 'image/jpeg' };
  }

  async fieldMetadata() {
    const lib = await this.library();
    return this.request(`/ajax/field-metadata/${encodeURIComponent(lib)}`);
  }

  /** FR-CAL-14: write the reading % to a custom integer column. */
  async setField(id, column, value) {
    const lib = await this.library();
    return this.request(`/cdb/set-fields/${id}/${encodeURIComponent(lib)}`, {
      method: 'POST',
      body: { changes: { [column]: value }, loaded_book_ids: [id] },
    });
  }
}

const SUPPORTED = ['EPUB', 'PDF'];

/** Summary of one Calibre book for the browser (FR-CAL-10, FR-CAL-12). */
export function summarizeBook(id, b) {
  const formats = (b.formats || []).map((f) => String(f).toUpperCase());
  const importFormat = SUPPORTED.find((f) => formats.includes(f)) || null;
  return {
    calibreId: Number(id),
    title: b.title || 'Untitled',
    authors: b.authors || [],
    series: b.series || null,
    seriesIndex: b.series != null && b.series_index != null ? Number(b.series_index) : null,
    tags: b.tags || [],
    formats,
    importFormat,
    unsupportedFormats: importFormat ? [] : formats,
    lastModified: b.last_modified || null,
    timestamp: b.timestamp || null,
    hasCover: b.cover !== undefined ? !!b.cover : true,
  };
}

export function stripHtml(s) {
  if (!s) return null;
  return String(s)
    .replace(/<(br|\/p|\/div|\/li)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 5000);
}
