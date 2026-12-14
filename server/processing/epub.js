import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { parseDocument } from 'htmlparser2';
import { TokenBuilder, finalizeChapters } from './tokenize.js';

const posix = path.posix;

const localName = (name) => (name || '').toLowerCase().replace(/^.*:/, '');

function* walk(node) {
  for (const child of node.children || []) {
    yield child;
    if (child.children) yield* walk(child);
  }
}

function findAll(root, name) {
  const out = [];
  for (const n of walk(root)) if (n.type === 'tag' && localName(n.name) === name) out.push(n);
  return out;
}

const findFirst = (root, name) => {
  for (const n of walk(root)) if (n.type === 'tag' && localName(n.name) === name) return n;
  return null;
};

function textOf(node) {
  let s = '';
  for (const n of walk(node)) if (n.type === 'text') s += n.data;
  return s.replace(/\s+/g, ' ').trim();
}

function attr(node, name) {
  if (!node?.attribs) return undefined;
  if (name in node.attribs) return node.attribs[name];
  for (const [k, v] of Object.entries(node.attribs)) if (localName(k) === name) return v;
  return undefined;
}

const xml = (s) => parseDocument(s, { xmlMode: true, decodeEntities: true });
const html = (s) => parseDocument(s, { xmlMode: false, decodeEntities: true, recognizeSelfClosing: true, lowerCaseTags: true });

function resolveHref(baseFile, href) {
  const [p, frag] = href.split('#');
  let decoded = p;
  try {
    decoded = decodeURIComponent(p);
  } catch {}
  const resolved = p ? posix.normalize(posix.join(posix.dirname(baseFile), decoded)) : baseFile;
  return { file: resolved.replace(/^\.\//, ''), frag: frag || null };
}

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'aside', 'header', 'footer', 'main', 'nav', 'blockquote', 'li', 'ul', 'ol',
  'dl', 'dt', 'dd', 'pre', 'figure', 'figcaption', 'table', 'tr', 'td', 'th', 'caption', 'hr', 'address',
  'body', 'center', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hgroup',
]);
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const SKIP_TAGS = new Set(['script', 'style', 'head', 'title', 'svg', 'math', 'rt', 'rp', 'noscript', 'template', 'object', 'iframe']);

/**
 * Walk an XHTML content document, appending its text to the builder.
 * Records the word index of every element id in `anchors` (`file#id`).
 */
function extractDocument(dom, file, builder, anchors) {
  const body = findFirst(dom, 'body') || dom;
  anchors.set(file, builder.mark());
  let firstHeading = null;
  const visit = (node, inHeading) => {
    for (const child of node.children || []) {
      if (child.type === 'text') {
        builder.addText(child.data);
        continue;
      }
      if (child.type !== 'tag' && child.type !== 'script' && child.type !== 'style') continue;
      const tag = localName(child.name);
      if (SKIP_TAGS.has(tag)) continue;
      const etype = attr(child, 'type') || '';
      if (/\bnoteref\b/.test(etype) || attr(child, 'hidden') !== undefined) continue;
      const isBlock = BLOCK_TAGS.has(tag);
      const isHeading = HEADING_TAGS.has(tag);
      if (isBlock) builder.endBlock(inHeading ? 'h' : 'p');
      const id = attr(child, 'id');
      if (id) anchors.set(`${file}#${id}`, builder.mark());
      if (tag === 'br') {
        builder.addText(' ');
        continue;
      }
      if (tag === 'img') continue;
      if (isHeading && !firstHeading) firstHeading = textOf(child);
      visit(child, inHeading || isHeading);
      if (isBlock) builder.endBlock(inHeading || isHeading ? 'h' : 'p');
      else if (!/^(a|span|em|i|b|strong|u|sup|sub|small|abbr|cite|code|q|s|mark|font|ruby|bdi|bdo|time|var|kbd|samp|dfn|del|ins|tt|big|label)$/.test(tag))
        builder.addText(' ');
    }
  };
  visit(body, false);
  builder.endBlock('p');
  return firstHeading;
}

function parseNavToc(dom, navFile) {
  const navs = findAll(dom, 'nav');
  const nav = navs.find((n) => /\btoc\b/.test(attr(n, 'type') || '')) || navs[0];
  if (!nav) return [];
  const out = [];
  const visitList = (ol, level) => {
    for (const li of ol.children || []) {
      if (li.type !== 'tag' || localName(li.name) !== 'li') continue;
      const a = (li.children || []).find((c) => c.type === 'tag' && ['a', 'span'].includes(localName(c.name)));
      const title = a ? textOf(a) : '';
      const href = a ? attr(a, 'href') : null;
      if (title && href) out.push({ title, level, ...resolveHref(navFile, href) });
      const sub = (li.children || []).find((c) => c.type === 'tag' && localName(c.name) === 'ol');
      if (sub) visitList(sub, level + 1);
    }
  };
  const ol = findFirst(nav, 'ol');
  if (ol) visitList(ol, 0);
  return out;
}

function parseNcxToc(dom, ncxFile) {
  const out = [];
  const visit = (node, level) => {
    for (const np of node.children || []) {
      if (np.type !== 'tag' || localName(np.name) !== 'navpoint') continue;
      const label = findFirst(np, 'navlabel');
      const content = (np.children || []).find((c) => c.type === 'tag' && localName(c.name) === 'content');
      const title = label ? textOf(label) : '';
      const src = content ? attr(content, 'src') : null;
      if (title && src) out.push({ title, level, ...resolveHref(ncxFile, src) });
      visit(np, level + 1);
    }
  };
  const navMap = findFirst(dom, 'navmap');
  if (navMap) visit(navMap, 0);
  return out;
}

function imageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'gif';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/**
 * Extract text in spine order, metadata, TOC and cover from an EPUB (FR-LIB-05).
 * Returns { title, author, language, tokens, chapters, cover (Buffer|null) }.
 */
export async function processEpub(data) {
  const files = unzipSync(new Uint8Array(data));
  const get = (p) => {
    if (files[p]) return files[p];
    const lower = p.toLowerCase();
    const key = Object.keys(files).find((k) => k.toLowerCase() === lower);
    return key ? files[key] : null;
  };
  const container = get('META-INF/container.xml');
  if (!container) throw new Error('Not a valid EPUB (missing META-INF/container.xml)');
  const rootfile = findFirst(xml(strFromU8(container)), 'rootfile');
  const opfPath = rootfile && attr(rootfile, 'full-path');
  const opfData = opfPath && get(opfPath);
  if (!opfData) throw new Error('Not a valid EPUB (package document not found)');
  const opf = xml(strFromU8(opfData));

  const metadata = findFirst(opf, 'metadata') || opf;
  const title = findAll(metadata, 'title').map(textOf).find(Boolean) || null;
  const authors = findAll(metadata, 'creator').map(textOf).filter(Boolean);
  const language = findAll(metadata, 'language').map(textOf).find(Boolean) || null;

  const manifest = new Map();
  for (const item of findAll(opf, 'item')) {
    const id = attr(item, 'id');
    const href = attr(item, 'href');
    if (!id || !href) continue;
    manifest.set(id, {
      id,
      file: resolveHref(opfPath, href).file,
      mediaType: attr(item, 'media-type') || '',
      properties: attr(item, 'properties') || '',
    });
  }
  const spineEl = findFirst(opf, 'spine');
  const spine = findAll(opf, 'itemref')
    .map((r) => manifest.get(attr(r, 'idref')))
    .filter((it) => it && /html|xml/i.test(it.mediaType));

  // Text, in spine order.
  const builder = new TokenBuilder();
  const anchors = new Map();
  const fileHeadings = [];
  for (const item of spine) {
    const bytes = get(item.file);
    if (!bytes) continue;
    const dom = html(strFromU8(bytes));
    const start = builder.mark();
    const heading = extractDocument(dom, item.file, builder, anchors);
    builder.endBlock('p');
    if (builder.mark() > start) fileHeadings.push({ title: heading, start });
  }
  const tokens = builder.finish();

  // Table of contents: EPUB 3 nav document, else EPUB 2 NCX.
  let toc = [];
  const navItem = [...manifest.values()].find((m) => /\bnav\b/.test(m.properties));
  if (navItem && get(navItem.file)) {
    try {
      toc = parseNavToc(html(strFromU8(get(navItem.file))), navItem.file);
    } catch {}
  }
  if (!toc.length) {
    const ncxItem =
      manifest.get(spineEl && attr(spineEl, 'toc')) ||
      [...manifest.values()].find((m) => m.mediaType === 'application/x-dtbncx+xml');
    if (ncxItem && get(ncxItem.file)) {
      try {
        toc = parseNcxToc(xml(strFromU8(get(ncxItem.file))), ncxItem.file);
      } catch {}
    }
  }
  let chapters = toc
    .map((t) => {
      const start = (t.frag && anchors.get(`${t.file}#${t.frag}`)) ?? anchors.get(t.file);
      return start === undefined ? null : { title: t.title, level: t.level, start };
    })
    .filter(Boolean);
  if (!chapters.length) {
    chapters = fileHeadings.map((h, i) => ({ title: h.title || `Section ${i + 1}`, level: 0, start: h.start }));
  }
  chapters = finalizeChapters(chapters, tokens.length);

  // Cover image.
  let cover = null;
  let coverItem = [...manifest.values()].find((m) => /\bcover-image\b/.test(m.properties));
  if (!coverItem) {
    const meta = findAll(opf, 'meta').find((m) => attr(m, 'name') === 'cover');
    if (meta) coverItem = manifest.get(attr(meta, 'content'));
  }
  if (!coverItem) {
    coverItem = [...manifest.values()].find((m) => m.mediaType.startsWith('image/') && /cover/i.test(m.id + m.file));
  }
  if (coverItem && coverItem.mediaType.startsWith('image/')) {
    const bytes = get(coverItem.file);
    if (bytes) cover = Buffer.from(bytes);
  }
  if (cover && !imageType(cover)) cover = null;

  return { title, author: authors.join(', ') || null, language, tokens, chapters, cover, noText: tokens.length === 0 };
}

export { imageType };
