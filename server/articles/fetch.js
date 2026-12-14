import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { httpRequest, articlePolicy, calibrePolicy, mediaType, charsetOf, NetError } from '../lib/net.js';
import { detectBookType } from '../lib/books.js';

const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);
const BOOK_TYPES = new Set(['application/pdf', 'application/x-pdf', 'application/epub+zip']);

export function policyFor(app) {
  return articlePolicy({ allowlist: app.config.articleFetchAllowlist, ownPort: app.config.port });
}

/** Decode HTML bytes: header charset, BOM, <meta charset>, then UTF-8 / windows-1252 sniffing (FR-ART-11). */
export function decodeHtml(buf, headers) {
  const tryDecode = (label, fatal = false) => {
    try {
      return new TextDecoder(label, { fatal }).decode(buf);
    } catch {
      return null;
    }
  };
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return tryDecode('utf-8');
  if (buf[0] === 0xff && buf[1] === 0xfe) return tryDecode('utf-16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) return tryDecode('utf-16be');
  const fromHeader = charsetOf(headers);
  if (fromHeader) {
    const s = tryDecode(fromHeader);
    if (s !== null) return s;
  }
  const head = buf.subarray(0, 4096).toString('latin1');
  const m =
    /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head) ||
    /<\?xml[^>]+encoding\s*=\s*["']([\w.:-]+)/i.exec(head);
  if (m) {
    const label = m[1].toLowerCase() === 'utf-16' ? 'utf-8' : m[1];
    const s = tryDecode(label);
    if (s !== null) return s;
  }
  return tryDecode('utf-8', true) ?? tryDecode('windows-1252') ?? buf.toString('utf8');
}

function filenameFor(url, headers, format) {
  const cd = String(headers['content-disposition'] || '');
  const m = /filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd);
  let name = null;
  if (m) {
    try {
      name = decodeURIComponent(m[1]);
    } catch {
      name = m[1];
    }
  }
  if (!name) {
    try {
      name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    } catch {}
  }
  name = path.basename(String(name || 'download')).replace(/[\u0000-\u001f]/g, '').slice(0, 200) || 'download';
  if (!new RegExp(`\\.${format}$`, 'i').test(name)) name += `.${format}`;
  return name;
}

/**
 * Fetch a URL for an article (FR-ART-11..13, FR-ART-16): honest User-Agent,
 * timeout, max 5 redirects, size cap, SSRF policy, no cookies or credentials.
 * Returns { kind: 'html', html, url } or { kind: 'file', format, tmpPath, size, filename, url }.
 */
export async function fetchForArticle(app, url) {
  const { config, storage } = app;
  const htmlMax = config.articleMaxSizeMb * 1024 * 1024;
  const fileMax = config.maxUploadMb * 1024 * 1024;
  const tmpPath = path.join(storage.tmpDir, `${crypto.randomUUID()}.fetch`);
  let res;
  try {
    res = await httpRequest(url, {
      policy: policyFor(app),
      resolve: config.dnsLookup,
      timeoutMs: config.articleFetchTimeoutS * 1000,
      maxBytes: Math.max(htmlMax, fileMax),
      maxRedirects: 5,
      toFile: tmpPath,
      headers: {
        Accept: 'text/html,application/xhtml+xml;q=0.9,application/pdf;q=0.8,application/epub+zip;q=0.8,*/*;q=0.5',
        'Accept-Language': 'en;q=0.8, *;q=0.5',
      },
    });
  } catch (err) {
    await fsp.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
  const cleanup = () => fsp.rm(tmpPath, { force: true }).catch(() => {});
  if (res.status >= 400) {
    await cleanup();
    throw new NetError('fetch_failed', `The site answered with HTTP ${res.status}`, { httpStatus: res.status });
  }
  const type = mediaType(res.headers);
  const size = res.size;
  let format = null;
  if (BOOK_TYPES.has(type) || type === 'application/octet-stream' || type === 'binary/octet-stream' || !type) {
    format = size > 0 ? await detectBookType(tmpPath, size) : null;
  }
  if (format) {
    if (size > fileMax) {
      await cleanup();
      throw new NetError('too_large', `The file is larger than the ${config.maxUploadMb} MB limit`);
    }
    return { kind: 'file', format, tmpPath, size, filename: filenameFor(res.url, res.headers, format), url: res.url };
  }
  if (BOOK_TYPES.has(type)) {
    await cleanup();
    throw new NetError('unsupported_type', 'The link points to a file that is not a valid PDF or EPUB');
  }
  if (!HTML_TYPES.has(type) && type) {
    await cleanup();
    throw new NetError('unsupported_type', `This link is not a web page (${type.slice(0, 60)})`);
  }
  if (size > htmlMax) {
    await cleanup();
    throw new NetError('too_large', `The page is larger than the ${config.articleMaxSizeMb} MB limit`);
  }
  const buf = await fsp.readFile(tmpPath);
  await cleanup();
  return { kind: 'html', html: decodeHtml(buf, res.headers), url: res.url, raw: buf };
}

/** Fetch a small image (lead image / icon) for an article cover, with the same SSRF rules. */
export async function fetchImage(app, url) {
  try {
    const res = await httpRequest(url, {
      policy: policyFor(app),
      resolve: app.config.dnsLookup,
      timeoutMs: Math.min(10_000, app.config.articleFetchTimeoutS * 1000),
      maxBytes: 5 * 1024 * 1024,
      headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8' },
    });
    if (res.status !== 200) return null;
    return res.body;
  } catch {
    return null;
  }
}

/**
 * Optional headless renderer (FR-ART-15): POST {url} to RENDERER_URL, which
 * answers with { html, url }. The renderer applies the same address rules.
 */
export async function renderWithBrowser(app, url) {
  const { config } = app;
  if (!config.rendererUrl) return null;
  const res = await httpRequest(new URL('/render', config.rendererUrl).toString(), {
    method: 'POST',
    body: { url, timeoutMs: config.articleFetchTimeoutS * 1000, allowlist: config.articleFetchAllowlist },
    // The renderer is an admin-configured internal service.
    policy: calibrePolicy({ allowLoopback: true }),
    timeoutMs: config.articleFetchTimeoutS * 1000 + 15_000,
    maxBytes: config.articleMaxSizeMb * 1024 * 1024 * 2,
    headers: { Accept: 'application/json' },
  });
  if (res.status !== 200) throw new NetError('render_failed', 'The page could not be rendered');
  const data = JSON.parse(res.body.toString('utf8'));
  return { html: String(data.html || ''), url: data.url || url };
}
