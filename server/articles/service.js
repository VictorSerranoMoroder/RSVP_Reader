import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError, badRequest, notFound, conflict } from '../lib/errors.js';
import { NetError } from '../lib/net.js';
import { storeBookFile, saveCover, findBySourceKey, safeJson } from '../lib/books.js';
import { captureAnchors } from '../lib/relocate.js';
import { loadPrefs } from '../lib/preferences.js';
import { extractArticle, pastedArticle, blocksToHtml, previewBlock } from './extract.js';
import { parseUserUrl, normalizeUrl, siteNameFromUrl } from './url.js';
import { fetchForArticle, fetchImage, renderWithBrowser } from './fetch.js';

const PREVIEW_TTL_MS = 30 * 60_000;
const MAX_PREVIEWS_PER_USER = 20;
const MAX_PAGES = 10;

const NET_STATUS = {
  address_not_allowed: 400,
  bad_url: 400,
  timeout: 504,
  cannot_reach: 502,
  tls_error: 502,
  too_many_redirects: 502,
  fetch_failed: 502,
  bad_response: 502,
  render_failed: 502,
  too_large: 413,
  unsupported_type: 415,
};

export function netToHttp(err) {
  if (!(err instanceof NetError)) return err;
  return new HttpError(NET_STATUS[err.code] || 502, err.code, err.message, err.httpStatus ? { httpStatus: err.httpStatus } : undefined);
}

/** In-memory store of article previews (not saved until the user says so, FR-ART-04). */
export class PreviewStore {
  constructor() {
    this.map = new Map();
    this.timer = setInterval(() => this.sweep(), 60_000);
    this.timer.unref();
  }
  put(p) {
    const mine = [...this.map.values()].filter((x) => x.userId === p.userId).sort((a, b) => a.createdAt - b.createdAt);
    while (mine.length >= MAX_PREVIEWS_PER_USER) this.drop(mine.shift().id);
    this.map.set(p.id, p);
  }
  get(id, userId) {
    const p = this.map.get(id);
    if (!p || p.userId !== userId || Date.now() - p.createdAt > PREVIEW_TTL_MS) return null;
    return p;
  }
  drop(id) {
    const p = this.map.get(id);
    if (p?.file?.tmpPath) fsp.rm(p.file.tmpPath, { force: true }).catch(() => {});
    this.map.delete(id);
  }
  sweep() {
    for (const p of this.map.values()) if (Date.now() - p.createdAt > PREVIEW_TTL_MS) this.drop(p.id);
  }
  stop() {
    clearInterval(this.timer);
    for (const id of [...this.map.keys()]) this.drop(id);
  }
}

function extractOptions(prefs) {
  return { keepCaptions: !!prefs.articleKeepCaptions, removeEmoji: !!prefs.articleRemoveEmoji };
}

export const urlKey = (normalized) => `url:${normalized}`;

function validUrl(input) {
  const parsed = parseUserUrl(input);
  if (!parsed) throw badRequest('invalid_url', 'Enter a valid web address');
  if (parsed.error) throw badRequest('invalid_url', 'Only http and https URLs are accepted');
  return parsed.url.toString();
}

/** Fetch and extract a page, following "next page" links and using the renderer when needed. */
async function fetchAndExtract(app, url, opts) {
  let fetched;
  try {
    fetched = await fetchForArticle(app, url);
  } catch (err) {
    throw netToHttp(err);
  }
  if (fetched.kind === 'file') return { file: fetched };
  let result = extractArticle(fetched.html, { url: fetched.url, ...opts });
  let raw = fetched.raw;
  let finalUrl = fetched.url;
  // JavaScript-rendered page (FR-ART-15).
  if (result.needsJs && app.config.rendererUrl) {
    try {
      const rendered = await renderWithBrowser(app, finalUrl);
      if (rendered?.html) {
        const r2 = extractArticle(rendered.html, { url: rendered.url, ...opts });
        if (r2.wordCount > result.wordCount) {
          result = { ...r2, needsJs: false, lowReasons: r2.lowReasons.filter((x) => x !== 'javascript') };
          result.confidence = result.lowReasons.length ? 'low' : 'high';
          raw = Buffer.from(rendered.html);
        }
      }
    } catch (err) {
      app.log.warn({ err: err.message }, 'renderer failed');
    }
  }
  // Multi-page articles (FR-ART-14).
  const seen = new Set([finalUrl.split('#')[0], url.split('#')[0]]);
  let next = result.nextPageUrl;
  let pages = 1;
  while (next && pages < MAX_PAGES && !seen.has(next.split('#')[0])) {
    seen.add(next.split('#')[0]);
    let page;
    try {
      page = await fetchForArticle(app, next);
    } catch {
      break;
    }
    if (page.kind !== 'html') {
      if (page.tmpPath) await fsp.rm(page.tmpPath, { force: true }).catch(() => {});
      break;
    }
    const r = extractArticle(page.html, { url: page.url, ...opts });
    const known = new Set(result.blocks.map((b) => b.text));
    const fresh = r.blocks.filter((b) => !b.text || !known.has(b.text));
    if (!fresh.length) break;
    result.blocks.push(...fresh);
    result.wordCount += r.wordCount;
    pages++;
    next = r.nextPageUrl;
  }
  if (pages > 1) {
    const low = result.lowReasons.filter((x) => x !== 'short');
    if (result.wordCount < 150) low.push('short');
    result.lowReasons = low;
    result.confidence = low.length ? 'low' : 'high';
  }
  return { result, finalUrl, raw, pages };
}

function previewResponse(p, existing) {
  const base = { previewId: p.id, kind: p.kind, url: p.url, existing: existing ? { id: existing.id, title: existing.title } : null };
  if (p.kind === 'book') {
    return { ...base, format: p.file.format, filename: p.file.filename, size: p.file.size, title: p.file.filename };
  }
  const { meta, blocks } = p.result;
  return {
    ...base,
    sourceType: p.sourceType,
    title: meta.title,
    byline: meta.byline,
    siteName: meta.siteName,
    publishedAt: meta.publishedAt,
    language: meta.language,
    canonicalUrl: meta.canonicalUrl,
    excerpt: meta.excerpt,
    wordCount: p.result.wordCount,
    confidence: p.result.confidence,
    lowReasons: p.result.lowReasons,
    needsJs: p.result.needsJs,
    pages: p.pages || 1,
    blocks: blocks.map(previewBlock),
  };
}

/** POST /api/articles/preview: { url } or { title, text } → cleaned preview, not saved. */
export async function createPreview(app, actor, body, targetUserId) {
  const prefs = await loadPrefs(app.db, actor.id);
  const opts = extractOptions(prefs);
  const id = crypto.randomUUID();
  if (typeof body.text === 'string' && !body.url) {
    if (!body.text.trim()) throw badRequest('empty_text', 'Paste the article text');
    if (body.text.length > 2_000_000) throw new HttpError(413, 'too_large', 'The text is too long');
    const result = pastedArticle({ title: body.title, text: body.text }, opts);
    if (!result.meta.title) result.meta.title = result.blocks[0]?.text.split(/[.!?\n]/)[0].slice(0, 120) || 'Untitled';
    if (!result.wordCount) throw badRequest('empty_text', 'No readable text found');
    const p = { id, userId: actor.id, targetUserId, createdAt: Date.now(), kind: 'article', sourceType: 'paste', url: null, result };
    // A pasted text may belong to a URL the user tried before.
    if (body.url_hint) {
      try {
        p.url = validUrl(body.url_hint);
        p.normalizedUrl = normalizeUrl(p.url);
        result.meta.siteName ||= siteNameFromUrl(p.url);
      } catch {}
    }
    app.previews.put(p);
    return previewResponse(p, null);
  }
  const url = validUrl(body.url);
  const normalized = normalizeUrl(url);
  const existing = await findBySourceKey(app.db, targetUserId, urlKey(normalized));
  const out = await fetchAndExtract(app, url, opts);
  let p;
  if (out.file) {
    p = { id, userId: actor.id, targetUserId, createdAt: Date.now(), kind: 'book', url, normalizedUrl: normalized, file: out.file };
  } else {
    p = {
      id,
      userId: actor.id,
      targetUserId,
      createdAt: Date.now(),
      kind: 'article',
      sourceType: 'url',
      url,
      normalizedUrl: normalized,
      finalUrl: out.finalUrl,
      result: out.result,
      raw: app.config.articleKeepRawHtml ? out.raw : null,
      pages: out.pages,
    };
  }
  app.previews.put(p);
  return previewResponse(p, existing);
}

function articleSourceRef(p, meta, confidence) {
  return JSON.stringify({
    original_url: p.url,
    normalized_url: p.normalizedUrl ?? null,
    canonical_url: meta.canonicalUrl ?? null,
    site_name: meta.siteName ?? (p.url ? siteNameFromUrl(p.url) : null),
    fetched_at: p.sourceType === 'paste' ? null : Date.now(),
    extraction_confidence: confidence,
  });
}

async function articleCover(app, meta) {
  for (const src of [meta.leadImage, meta.favicon]) {
    if (!src) continue;
    const buf = await fetchImage(app, src);
    if (buf) return buf;
  }
  return null;
}

const slug = (s) =>
  String(s || 'article')
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 80) || 'article';

/** Write an article's files and its books row (new, or replacing `replace`). */
async function writeArticle(app, { owner, p, blocks, title, replace }) {
  const { db, storage, queue } = app;
  const { meta } = p.result;
  const html = blocksToHtml(blocks);
  if (!html.trim()) throw badRequest('empty_article', 'Nothing left to save');
  const id = replace ? replace.id : crypto.randomUUID();
  const dir = storage.bookDir(id);
  await fsp.mkdir(dir, { recursive: true });
  const size = Buffer.byteLength(html);
  if (owner.storage_quota_bytes != null) {
    const { storageUsed } = await import('../lib/users.js');
    const used = (await storageUsed(db, owner.id)) - (replace ? Number(replace.file_size) : 0);
    if (used + size > Number(owner.storage_quota_bytes)) throw new HttpError(413, 'quota_exceeded', 'This would go over the storage quota');
  }
  const anchor = replace ? await captureAnchors(db, storage, replace) : null;
  if (replace?.file_path && replace.file_path !== 'article.html') await fsp.rm(path.join(dir, replace.file_path), { force: true });
  await fsp.writeFile(path.join(dir, 'article.html'), html);
  if (p.raw) await fsp.writeFile(path.join(dir, 'raw.html'), p.raw);
  let coverName = null;
  if (p.sourceType === 'url' && (!replace || !replace.cover_path)) {
    const buf = await articleCover(app, meta);
    if (buf) coverName = await saveCover(storage, id, buf);
  }
  const now = Date.now();
  const cols = {
    title: (title || meta.title || 'Untitled').slice(0, 300),
    author: meta.byline || null,
    language: meta.language || null,
    format: 'article',
    original_filename: `${slug(title || meta.title)}.html`,
    file_path: 'article.html',
    file_size: size,
    status: 'processing',
    error_message: null,
    item_type: 'article',
    source_type: p.sourceType,
    source_ref: articleSourceRef(p, meta, p.result.confidence),
    source_key: p.normalizedUrl && p.sourceType === 'url' ? urlKey(p.normalizedUrl) : null,
    published_at: meta.publishedAt ?? null,
    description: meta.excerpt ?? null,
    updated_at: now,
    ...(coverName ? { cover_path: coverName } : {}),
  };
  if (replace) {
    cols.progress_anchor = anchor;
    const keys = Object.keys(cols);
    await db.run(`UPDATE books SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => cols[k]), id]);
  } else {
    Object.assign(cols, { id, owner_id: owner.id, word_count: 0, chunk_size: 0, tags: '[]', created_at: now });
    const keys = Object.keys(cols);
    await db.run(`INSERT INTO books (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, keys.map((k) => cols[k]));
  }
  queue.enqueue(id);
  return db.get('SELECT * FROM books WHERE id = ?', [id]);
}

/**
 * POST /api/articles: save from a preview (with removed blocks) or straight
 * from a URL. Returns { book } or throws 409 duplicate / 422 low_confidence.
 */
export async function saveArticle(app, actor, body, targetUserId) {
  const owner = await app.db.get('SELECT * FROM users WHERE id = ?', [targetUserId]);
  if (!owner) throw notFound('User not found');
  let p;
  if (body.preview_id) {
    p = app.previews.get(String(body.preview_id), actor.id);
    if (!p) throw new HttpError(410, 'preview_expired', 'This preview has expired. Fetch the page again.');
    if (p.targetUserId !== targetUserId) throw badRequest('target_mismatch', 'The preview was made for another library');
  } else if (body.url) {
    await createPreview(app, actor, { url: body.url }, targetUserId).then((r) => (p = app.previews.get(r.previewId, actor.id)));
    if (p.kind === 'article' && p.result.confidence === 'low' && !body.allow_low_confidence) {
      throw new HttpError(422, 'low_confidence', 'The article text could not be found reliably. Check the preview or paste the text.', {
        previewId: p.id,
      });
    }
  } else throw badRequest('missing_source', 'Give a URL or a preview');

  const existing = p.normalizedUrl ? await findBySourceKey(app.db, targetUserId, urlKey(p.normalizedUrl)) : null;
  const replace = existing && body.replace_existing ? existing : null;
  if (existing && !replace && p.sourceType !== 'paste') {
    throw conflict('duplicate', 'This page is already in the library', { existing: { id: existing.id, title: existing.title } });
  }

  let row;
  if (p.kind === 'book') {
    const info = {
      item_type: 'book',
      source_type: 'url',
      source_ref: JSON.stringify({ original_url: p.url, normalized_url: p.normalizedUrl, canonical_url: p.file.url, site_name: siteNameFromUrl(p.url), fetched_at: Date.now() }),
      source_key: urlKey(p.normalizedUrl),
    };
    const tmp = path.join(app.storage.tmpDir, `${crypto.randomUUID()}.part`);
    await fsp.rename(p.file.tmpPath, tmp);
    p.file.tmpPath = null;
    row = await storeBookFile(app, { owner, tmpPath: tmp, filename: p.file.filename, info, replace });
  } else {
    const removed = new Set((Array.isArray(body.removed_blocks) ? body.removed_blocks : []).map(Number));
    const blocks = p.result.blocks.filter((_, i) => !removed.has(i));
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.replace(/\s+/g, ' ').trim().slice(0, 300) : null;
    row = await writeArticle(app, { owner, p, blocks, title, replace });
  }
  app.previews.drop(p.id);
  return row;
}

/** POST /api/books/:id/refresh for web articles: fetch again, replace if the text changed. */
export async function refreshArticle(app, actor, book, { force = false } = {}) {
  const ref = safeJson(book.source_ref, {});
  if (!ref.original_url) throw badRequest('no_source', 'This item has no source URL to fetch again');
  const prefs = await loadPrefs(app.db, book.owner_id);
  const opts = extractOptions(prefs);
  const owner = await app.db.get('SELECT * FROM users WHERE id = ?', [book.owner_id]);
  // Re-extract from the raw snapshot instead of fetching, when asked and kept.
  let out;
  const rawFile = path.join(app.storage.bookDir(book.id), 'raw.html');
  if (force === 'reextract') {
    const raw = await fsp.readFile(rawFile).catch(() => null);
    if (!raw) throw badRequest('no_snapshot', 'No raw snapshot was kept for this article');
    out = { result: extractArticle(raw.toString('utf8'), { url: ref.canonical_url || ref.original_url, ...opts }), raw };
  } else {
    out = await fetchAndExtract(app, ref.original_url, opts);
  }
  const p = {
    id: crypto.randomUUID(),
    userId: actor.id,
    kind: out.file ? 'book' : 'article',
    sourceType: 'url',
    url: ref.original_url,
    normalizedUrl: ref.normalized_url || normalizeUrl(ref.original_url),
    result: out.result,
    raw: app.config.articleKeepRawHtml ? out.raw : null,
    file: out.file,
  };
  if (out.file) {
    if (book.item_type === 'article') {
      await fsp.rm(out.file.tmpPath, { force: true }).catch(() => {});
      throw badRequest('type_changed', 'The link now points to a file, not an article');
    }
    const tmp = path.join(app.storage.tmpDir, `${crypto.randomUUID()}.part`);
    await fsp.rename(out.file.tmpPath, tmp);
    const row = await storeBookFile(app, { owner, tmpPath: tmp, filename: out.file.filename, info: { title: book.title }, replace: book });
    return { updated: true, row };
  }
  const html = blocksToHtml(out.result.blocks);
  const current = await fsp.readFile(path.join(app.storage.bookDir(book.id), 'article.html'), 'utf8').catch(() => null);
  if (current === html && !force) return { updated: false, row: book };
  if (out.result.confidence === 'low' && out.result.wordCount < Number(book.word_count) * 0.5 && !force) {
    throw new HttpError(422, 'low_confidence', 'The page now has much less text. Not replaced.');
  }
  const row = await writeArticle(app, { owner, p, blocks: out.result.blocks, title: book.title, replace: book });
  return { updated: true, row };
}
