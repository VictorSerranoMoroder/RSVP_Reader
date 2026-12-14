import path from 'node:path';
import { createRequire } from 'node:module';
import { TokenBuilder, finalizeChapters } from './tokenize.js';

const require = createRequire(import.meta.url);
const pdfjsDir = path.dirname(require.resolve('pdfjs-dist/package.json'));

let pdfjsPromise;
function loadPdfjs() {
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsPromise;
}

const median = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** Group pdf.js text items into lines, keeping content-stream order. */
export function itemsToLines(items) {
  const lines = [];
  let cur = null;
  const flush = () => {
    if (cur && cur.text.trim()) {
      cur.text = cur.text.replace(/\s+/g, ' ').trim();
      lines.push(cur);
    }
    cur = null;
  };
  for (const it of items) {
    if (typeof it.str !== 'string') continue;
    const [a, b, c, d, x, y] = it.transform;
    const size = Math.hypot(c, d) || it.height || 10;
    const rotated = Math.abs(b) > Math.abs(a); // vertical/rotated text (e.g. margin notes)
    if (it.str.length && !rotated) {
      if (cur && Math.abs(y - cur.y) > Math.max(cur.size, size) * 0.5) flush();
      if (!cur) {
        cur = { text: '', x, y, xEnd: x, size };
      } else {
        const gap = x - cur.xEnd;
        if (gap > size * 0.15 && !/\s$/.test(cur.text) && !/^\s/.test(it.str)) cur.text += ' ';
        else if (gap < -size * 2 && !/\s$/.test(cur.text)) cur.text += ' ';
      }
      cur.text += it.str;
      cur.x = Math.min(cur.x, x);
      cur.xEnd = Math.max(cur.xEnd, x + (it.width || 0));
      cur.size = Math.max(cur.size, size);
    }
    if (it.hasEOL) flush();
  }
  flush();
  return lines;
}

const norm = (t) => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
const PAGE_NUMBER_RE = /^(?:[-–—]\s*)?(?:page\s+)?(?:\d{1,5}|[ivxlcdm]{1,8})(?:\s*(?:of|\/)\s*\d{1,5})?(?:\s*[-–—])?$/i;

/**
 * Remove repeated running headers/footers and page numbers (FR-LIB-06).
 * `pages` is an array of line arrays; returns new arrays.
 */
export function removeHeadersFooters(pages) {
  const n = pages.length;
  const EDGE = 2;
  const edges = pages.map((lines) => {
    const byY = [...lines].sort((p, q) => q.y - p.y);
    return { top: byY.slice(0, EDGE), bottom: byY.slice(-EDGE) };
  });
  const countTop = new Map();
  const countBottom = new Map();
  for (const e of edges) {
    for (const l of new Set(e.top.map((x) => norm(x.text)))) countTop.set(l, (countTop.get(l) || 0) + 1);
    for (const l of new Set(e.bottom.map((x) => norm(x.text)))) countBottom.set(l, (countBottom.get(l) || 0) + 1);
  }
  const threshold = Math.max(3, Math.ceil(n * 0.3));
  // Running headers/footers are set no larger than body text; larger repeated
  // lines are headings (e.g. "Chapter 3" at the top of each chapter page).
  const bodySize = median(pages.flat().map((l) => l.size)) || 10;
  const small = (l) => l.size <= bodySize * 1.1;
  return pages.map((lines, i) => {
    const drop = new Set();
    for (const l of edges[i].top) {
      if (PAGE_NUMBER_RE.test(l.text) || (n >= 3 && small(l) && countTop.get(norm(l.text)) >= threshold)) drop.add(l);
    }
    for (const l of edges[i].bottom) {
      if (PAGE_NUMBER_RE.test(l.text) || (n >= 3 && small(l) && countBottom.get(norm(l.text)) >= threshold)) drop.add(l);
    }
    return lines.filter((l) => !drop.has(l));
  });
}

const SENT_END_RE = /[.!?…:"”’)\]]$/;

/** Feed the cleaned page lines into a TokenBuilder, detecting paragraphs and joining hyphenated words. */
export function linesToTokens(pages) {
  const builder = new TokenBuilder();
  const pageStarts = [];
  const allSizes = pages.flat().map((l) => l.size);
  const bodySize = median(allSizes) || 10;
  let prev = null;
  let prevStats = null;

  for (let p = 0; p < pages.length; p++) {
    const lines = pages[p];
    pageStarts[p] = builder.mark(); // updated below once the first line's separator is known
    const spacings = [];
    for (let i = 1; i < lines.length; i++) {
      const dy = lines[i - 1].y - lines[i].y;
      if (dy > 0 && dy < lines[i].size * 3) spacings.push(dy);
    }
    const stats = {
      spacing: median(spacings) || bodySize * 1.2,
      left: median(lines.map((l) => l.x)),
      right: median(lines.map((l) => l.xEnd)),
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const isHeading = line.size > bodySize * 1.2 && line.text.length < 200;
      if (prev) {
        const samePage = i > 0;
        const st = samePage ? stats : prevStats || stats;
        const dy = samePage ? prev.y - line.y : null;
        const prevShort = prev.xEnd < st.right - prev.size * 4;
        const prevHeading = prev.size > bodySize * 1.2;
        const indented = line.x > stats.left + line.size * 1.2 && line.x < stats.left + line.size * 8;
        let breakPara =
          isHeading !== prevHeading ||
          (samePage && dy > st.spacing * 1.45) ||
          (prevShort && SENT_END_RE.test(prev.text)) ||
          (indented && SENT_END_RE.test(prev.text));
        if (Math.abs(line.size - prev.size) > bodySize * 0.25) breakPara = true;
        if (breakPara) {
          builder.endBlock(prevHeading ? 'h' : 'p');
        } else if (/\p{L}[-­]$/u.test(builder.pending) && /^\p{Ll}/u.test(line.text)) {
          // Hyphen at line end followed by a lowercase continuation: join the word.
          builder.pending = builder.pending.slice(0, -1);
        } else {
          builder.addText(' ');
        }
      }
      if (i === 0) pageStarts[p] = builder.mark();
      builder.addText(line.text);
      prev = line;
    }
    prevStats = stats;
  }
  if (prev) builder.endBlock(prev.size > bodySize * 1.2 ? 'h' : 'p');
  return { tokens: builder.finish(), pageStarts };
}

async function flattenOutline(doc, items, level, out) {
  for (const item of items || []) {
    let pageIndex = null;
    try {
      let dest = item.dest;
      if (typeof dest === 'string') dest = await doc.getDestination(dest);
      if (Array.isArray(dest) && dest[0]) {
        pageIndex = typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0]);
      }
    } catch {}
    if (pageIndex !== null && item.title) out.push({ title: item.title.trim(), level, pageIndex });
    if (item.items?.length) await flattenOutline(doc, item.items, level + 1, out);
  }
  return out;
}

function cleanTitle(t) {
  if (!t || typeof t !== 'string') return null;
  const s = t
    .replace(/^Microsoft (Word|PowerPoint) - /i, '')
    .replace(/\.(docx?|pdf|odt|rtf|tex|indd)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || /^untitled$/i.test(s)) return null;
  return s;
}

/**
 * Extract text, metadata, chapters and a cover from a PDF.
 * Returns { title, author, language, tokens, chapters, cover (Buffer|null), noText }.
 */
export async function processPdf(data, { renderCover = true } = {}) {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    standardFontDataUrl: path.join(pdfjsDir, 'standard_fonts') + path.sep,
    cMapUrl: path.join(pdfjsDir, 'cmaps') + path.sep,
    cMapPacked: true,
    verbosity: 0,
  });
  const doc = await task.promise;
  try {
    let title = null;
    let author = null;
    let language = null;
    try {
      const meta = await doc.getMetadata();
      title = cleanTitle(meta?.info?.Title) || cleanTitle(meta?.metadata?.get?.('dc:title'));
      author = (meta?.info?.Author || meta?.metadata?.get?.('dc:creator') || '').toString().trim() || null;
      language = (meta?.info?.Language || meta?.metadata?.get?.('dc:language') || '').toString().trim() || null;
    } catch {}

    const pages = [];
    let letters = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent({ includeMarkedContent: false });
      const lines = itemsToLines(tc.items);
      for (const l of lines) letters += (l.text.match(/\p{L}/gu) || []).length;
      pages.push(lines);
      page.cleanup();
    }

    let cover = null;
    if (renderCover && doc.numPages > 0) cover = await renderPageJpeg(doc, 1).catch(() => null);

    const avgLetters = letters / Math.max(1, doc.numPages);
    if (letters < 20 || avgLetters < 15) {
      return { title, author, language, tokens: [], chapters: [], cover, noText: true };
    }

    const cleaned = removeHeadersFooters(pages);
    const { tokens, pageStarts } = linesToTokens(cleaned);

    let chapters = [];
    try {
      const outline = await doc.getOutline();
      const flat = await flattenOutline(doc, outline, 0, []);
      chapters = flat.map((o) => ({ title: o.title, level: o.level, start: pageStarts[o.pageIndex] ?? 0 }));
    } catch {}
    chapters = finalizeChapters(chapters, tokens.length);
    return { title, author, language, tokens, chapters, cover, noText: tokens.length === 0 };
  } finally {
    await task.destroy();
  }
}

async function renderPageJpeg(doc, pageNumber, width = 600) {
  const { createCanvas } = await import('@napi-rs/canvas');
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: width / base.width });
  const canvas = createCanvas(Math.round(viewport.width), Math.round(viewport.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  return canvas.encode('jpeg', 82);
}
