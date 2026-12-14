import { parseHTML } from 'linkedom';
import { Readability } from '@mozilla/readability';
import { detectLanguage } from './lang.js';
import { siteNameFromUrl } from './url.js';

/**
 * Article extraction (FR-ART-20..29).
 *
 *   1. read metadata (Open Graph, schema.org JSON-LD, <meta>) – FR-ART-30
 *   2. find the main content root (articleBody / <article> / <main>) – FR-ART-20
 *   3. remove non-content elements and clutter – FR-ART-21, FR-ART-22
 *   4. run Mozilla Readability (text/link density scoring) on what is left
 *   5. turn the result into simple blocks, clean inline text – FR-ART-23..26
 *   6. drop boilerplate at the edges and repeated lines – FR-ART-26, FR-ART-27
 *   7. quality check – FR-ART-28
 *
 * Blocks: { type: 'h'|'p'|'li'|'quote'|'code'|'table'|'caption', level?, list?, group?, text, html, rows? }
 */

const REMOVE_TAGS = new Set([
  'script', 'style', 'noscript', 'iframe', 'svg', 'canvas', 'form', 'button', 'input', 'select', 'textarea',
  'option', 'nav', 'aside', 'template', 'object', 'embed', 'video', 'audio', 'source', 'track', 'map', 'dialog',
  'link', 'meta', 'label', 'fieldset', 'menu', 'picture', 'img', 'math', 'portal', 'frame', 'frameset', 'applet',
]);

// Class / id patterns of clutter blocks (FR-ART-22). Matched against "-", "_" and space separated tokens.
const CLUTTER_TOKENS = [
  'ad', 'ads', 'adv', 'advert', 'adverts', 'advertisement', 'advertising', 'adslot', 'adunit', 'adsbygoogle', 'dfp', 'gpt',
  'promo', 'promos', 'promoted', 'promotion', 'sponsor', 'sponsors', 'sponsored', 'sponsorship', 'partner-content',
  'share', 'shares', 'sharing', 'sharebar', 'shareable', 'social', 'socials', 'sociallinks',
  'related', 'recommend', 'recommended', 'recommendations', 'recirc', 'recirculation', 'readmore', 'read-more', 'more-stories',
  'popular', 'most-popular', 'most-read', 'mostread', 'trending',
  'newsletter', 'newsletters', 'subscribe', 'subscription', 'signup', 'sign-up', 'optin',
  'cookie', 'cookies', 'consent', 'gdpr', 'cmp', 'onetrust', 'didomi', 'cc-window', 'cc-banner', 'usercentrics',
  'comment', 'comments', 'commentlist', 'disqus', 'respond', 'replies',
  'breadcrumb', 'breadcrumbs', 'tagcloud', 'tag-cloud', 'tags', 'taglist', 'tag-list', 'post-tags', 'article-tags', 'topics',
  'author-bio', 'authorbio', 'author-box', 'author-info', 'author-card', 'about-author', 'about-the-author', 'bio', 'byline',
  'post-meta', 'entry-meta', 'article-meta', 'dateline', 'reading-time',
  'outbrain', 'taboola', 'zergnet', 'revcontent', 'paywall', 'modal', 'popup', 'overlay', 'toolbar', 'skip', 'skip-link',
  'sidebar', 'widget', 'widgets', 'print-only', 'hidden', 'visually-hidden', 'sr-only', 'screen-reader-text',
  'mw-editsection', 'navbox', 'catlinks', 'mw-jump-link', 'noprint', 'hatnote', 'ambox', 'sistersitebox', 'reflist',
  'references', 'footnotes', 'endnotes', 'jump-link', 'pagination', 'pager', 'feedback', 'rating', 'clap', 'claps',
];
const CLUTTER_SINGLE = new Set(CLUTTER_TOKENS.filter((t) => !t.includes('-')));
const CLUTTER_MULTI = CLUTTER_TOKENS.filter((t) => t.includes('-'));
const CLUTTER_ROLES = new Set(['navigation', 'complementary', 'contentinfo', 'search', 'dialog', 'alertdialog', 'menu', 'menubar', 'toolbar', 'banner']);
const AD_LABEL_RE = /^(advertisement|advertisements|advertising|sponsored( content)?|ad|ads|anzeige|werbung|publicité|publicidad|publicidade|pubblicità|story continues below( this)? advertisement|article continues below( this)? (advertisement|ad))$/i;

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'main', 'header', 'footer', 'blockquote', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'pre', 'figure', 'figcaption', 'table', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'caption', 'hr', 'address',
  'center', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hgroup', 'details', 'summary', 'body', 'html',
]);
const FORMATTING = new Set(['em', 'i', 'b', 'strong', 'u', 's', 'mark', 'small', 'sup', 'sub', 'abbr', 'code', 'q', 'cite', 'dfn', 'var', 'kbd', 'samp', 'tt', 'big', 'del', 'ins', 'time', 'bdi', 'bdo', 'wbr']);
const EMPH = new Set(['em', 'i', 'cite', 'dfn', 'var']);
const STRONG = new Set(['strong', 'b']);

const ZERO_WIDTH = /[­​-‍⁠﻿᠎]/g;
const ODD_SPACES = /[\t   -   　]/g;

const textLen = (s) => s.replace(/\s+/g, ' ').trim().length;
const countWords = (s) => (String(s).match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) || []).length;

// ---------------------------------------------------------------------------
// 1. Metadata

function metaContent(doc, ...names) {
  for (const n of names) {
    const el =
      doc.querySelector(`meta[property="${n}"]`) ||
      doc.querySelector(`meta[name="${n}"]`) ||
      doc.querySelector(`meta[itemprop="${n}"]`);
    const v = el?.getAttribute('content');
    if (v && v.trim()) return v.trim();
  }
  return null;
}

function flattenLd(node, out) {
  if (!node) return;
  if (Array.isArray(node)) node.forEach((n) => flattenLd(n, out));
  else if (typeof node === 'object') {
    out.push(node);
    if (node['@graph']) flattenLd(node['@graph'], out);
    if (node.mainEntity) flattenLd(node.mainEntity, out);
  }
}

function readJsonLd(doc) {
  const nodes = [];
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      flattenLd(JSON.parse(s.textContent.replace(/^\s*<!--|-->\s*$/g, '')), nodes);
    } catch {}
  }
  const typeOf = (n) => [].concat(n['@type'] || []).join(' ');
  return (
    nodes.find((n) => /(^|\s)(\w*Article|BlogPosting|Report|Posting)(\s|$)/.test(typeOf(n))) ||
    nodes.find((n) => /WebPage/.test(typeOf(n)) && (n.headline || n.articleBody)) ||
    null
  );
}

const ldName = (v) => {
  if (!v) return null;
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(ldName).filter(Boolean).join(', ') || null;
  return v.name || null;
};
const ldImage = (v) => {
  if (!v) return null;
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return ldImage(v[0]);
  return v.url || v.contentUrl || null;
};

function parseDate(s) {
  if (!s) return null;
  const t = Date.parse(String(s).trim());
  return Number.isFinite(t) && t > 0 ? t : null;
}

function cleanTitle(title, siteName) {
  if (!title) return null;
  let t = normalizeSpace(title);
  const parts = t.split(/\s+[|–—·•:-]\s+/);
  if (parts.length > 1) {
    const last = parts[parts.length - 1];
    const first = parts[0];
    const site = (siteName || '').toLowerCase();
    if (site && last.toLowerCase().includes(site.replace(/^www\./, '').split('.')[0])) t = parts.slice(0, -1).join(' – ');
    else if (site && first.toLowerCase() === site.toLowerCase()) t = parts.slice(1).join(' – ');
    else if (countWords(last) <= 3 && countWords(parts.slice(0, -1).join(' ')) >= 3) t = parts.slice(0, -1).join(' – ');
  }
  return t.slice(0, 300);
}

function resolveUrl(href, base) {
  if (!href) return null;
  try {
    const u = new URL(href.trim(), base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

export function readMetadata(doc, pageUrl) {
  const ld = readJsonLd(doc) || {};
  const ogSite = metaContent(doc, 'og:site_name');
  const siteName =
    ogSite || ldName(ld.publisher) || metaContent(doc, 'application-name', 'twitter:site')?.replace(/^@/, '') || siteNameFromUrl(pageUrl);
  const rawTitle =
    metaContent(doc, 'og:title') ||
    ld.headline ||
    ld.name ||
    metaContent(doc, 'twitter:title', 'title', 'citation_title') ||
    doc.querySelector('title')?.textContent ||
    doc.querySelector('h1')?.textContent;
  let byline = metaContent(doc, 'article:author');
  if (byline && /^https?:\/\//.test(byline)) byline = null;
  byline =
    byline ||
    ldName(ld.author) ||
    metaContent(doc, 'author', 'citation_author', 'parsely-author', 'sailthru.author', 'dc.creator') ||
    doc.querySelector('[rel="author"]')?.textContent?.trim() ||
    null;
  const published = parseDate(
    metaContent(doc, 'article:published_time') ||
      ld.datePublished ||
      metaContent(doc, 'date', 'pubdate', 'publish-date', 'parsely-pub-date', 'dc.date', 'DC.date.issued', 'citation_publication_date', 'sailthru.date') ||
      doc.querySelector('article time[datetime], time[pubdate]')?.getAttribute('datetime'),
  );
  const declaredLang =
    doc.documentElement?.getAttribute('lang') ||
    metaContent(doc, 'og:locale') ||
    (typeof ld.inLanguage === 'string' ? ld.inLanguage : null) ||
    doc.querySelector('meta[http-equiv="content-language" i]')?.getAttribute('content') ||
    null;
  const canonical =
    resolveUrl(doc.querySelector('link[rel~="canonical"]')?.getAttribute('href'), pageUrl) ||
    resolveUrl(metaContent(doc, 'og:url'), pageUrl) ||
    pageUrl;
  const leadImage = resolveUrl(
    metaContent(doc, 'og:image', 'og:image:url', 'og:image:secure_url') || ldImage(ld.image) || metaContent(doc, 'twitter:image', 'twitter:image:src'),
    pageUrl,
  );
  const icons = [...doc.querySelectorAll('link[rel~="apple-touch-icon"], link[rel~="icon"]')]
    .map((l) => ({ href: resolveUrl(l.getAttribute('href'), pageUrl), rel: l.getAttribute('rel') || '', sizes: l.getAttribute('sizes') || '' }))
    .filter((i) => i.href && !/\.(ico|svg)(\?|$)/i.test(i.href));
  icons.sort((a, b) => (/apple/.test(b.rel) ? 1 : 0) - (/apple/.test(a.rel) ? 1 : 0) || parseInt(b.sizes) - parseInt(a.sizes) || 0);
  return {
    title: cleanTitle(rawTitle, ogSite || ldName(ld.publisher)),
    byline: byline ? normalizeSpace(byline).replace(/^by\s+/i, '').slice(0, 300) : null,
    siteName: siteName ? normalizeSpace(siteName).slice(0, 200) : null,
    publishedAt: published,
    declaredLanguage: declaredLang ? declaredLang.trim().replace('_', '-').split(/[-\s,]/)[0].toLowerCase().slice(0, 8) : null,
    canonicalUrl: canonical,
    excerpt: normalizeSpace(metaContent(doc, 'og:description') || ld.description || metaContent(doc, 'description', 'twitter:description') || '').slice(0, 1000) || null,
    leadImage,
    favicon: icons[0]?.href || null,
    ldBody: typeof ld.articleBody === 'string' ? ld.articleBody : null,
  };
}

function findNextPage(doc, pageUrl) {
  const rel = doc.querySelector('link[rel~="next"]')?.getAttribute('href') || doc.querySelector('a[rel~="next"]')?.getAttribute('href');
  let href = rel;
  if (!href) {
    for (const a of doc.querySelectorAll('[class*="pagination"] a, [class*="pager"] a, [class*="page-numbers"] a, nav a')) {
      const txt = normalizeSpace(a.textContent).toLowerCase();
      const h = a.getAttribute('href') || '';
      if (/^(next( page)?|next ›|next »|›|»|→|siguiente|suivant|weiter|avanti)$/i.test(txt) && /([?&](page|p|pg)=\d+|\/page\/\d+|\/\d+\/?$)/i.test(h)) {
        href = h;
        break;
      }
    }
  }
  const u = resolveUrl(href, pageUrl);
  if (!u) return null;
  try {
    if (new URL(u).host !== new URL(pageUrl).host || u.split('#')[0] === pageUrl.split('#')[0]) return null;
  } catch {
    return null;
  }
  return u;
}

// ---------------------------------------------------------------------------
// 2 + 3. Main content root and clutter removal

function tokensOf(el) {
  const s = `${el.getAttribute('class') || ''} ${el.getAttribute('id') || ''}`.toLowerCase();
  return s;
}

function isClutterName(el) {
  const s = tokensOf(el);
  if (!s.trim()) return false;
  for (const word of s.split(/\s+/)) {
    if (!word) continue;
    if (CLUTTER_MULTI.some((m) => word === m || word.startsWith(m + '-') || word.endsWith('-' + m) || word.includes('-' + m + '-') || word.replace(/_/g, '-') === m)) return true;
    for (const part of word.split(/[-_]+/)) if (CLUTTER_SINGLE.has(part)) return true;
  }
  return false;
}

function isHidden(el) {
  if (el.hasAttribute('hidden')) return true;
  if ((el.getAttribute('aria-hidden') || '').toLowerCase() === 'true') return true;
  const style = (el.getAttribute('style') || '').toLowerCase().replace(/\s+/g, '');
  return /(^|;)(display:none|visibility:hidden)/.test(style);
}

function removeComments(node) {
  for (const c of [...node.childNodes]) {
    if (c.nodeType === 8) c.remove();
    else if (c.nodeType === 1) removeComments(c);
  }
}

/** Text length of every element, computed once (post-order). */
function measure(root) {
  const lens = new Map();
  const visit = (el) => {
    let n = 0;
    for (const c of el.childNodes) {
      if (c.nodeType === 3) n += c.data.replace(/\s+/g, ' ').length;
      else if (c.nodeType === 1) n += visit(c);
    }
    lens.set(el, n);
    return n;
  };
  visit(root);
  return lens;
}

function pickRoot(doc) {
  const len = (el) => textLen(el.textContent || '');
  const largest = (els) => els.map((e) => [e, len(e)]).sort((a, b) => b[1] - a[1])[0];
  const body = [...doc.querySelectorAll('[itemprop~="articleBody"]')];
  if (body.length) {
    const [el, n] = largest(body);
    if (n >= 250) return el;
  }
  const articles = [...doc.querySelectorAll('article')].filter((a) => !a.parentElement?.closest('article'));
  if (articles.length) {
    const sized = articles.map((a) => [a, len(a)]);
    const total = sized.reduce((s, [, n]) => s + n, 0);
    const [el, n] = sized.sort((a, b) => b[1] - a[1])[0];
    if (n >= 250 && n >= total * 0.6) return el;
  }
  const mains = [...doc.querySelectorAll('main, [role="main"]')];
  if (mains.length) {
    const [el, n] = largest(mains);
    if (n >= 250) return el;
  }
  return null;
}

function preClean(doc, root, opts) {
  const body = doc.body || doc.documentElement;
  removeComments(doc.documentElement);
  for (const el of [...body.querySelectorAll('*')]) {
    if (!el.isConnected) continue;
    const tag = el.localName;
    if (REMOVE_TAGS.has(tag)) {
      if (tag === 'img' || tag === 'picture' || tag === 'video' || tag === 'svg') {
        el.remove();
        continue;
      }
      // Never drop the content root (e.g. a <form> wrapping a whole ASP.NET page).
      if (root && (el === root || el.contains(root))) continue;
      if (tag === 'form' && !root && textLen(el.textContent) > 2000) continue;
      el.remove();
      continue;
    }
    if ((tag === 'header' || tag === 'footer') && !(root && root.contains(el) && root !== el)) {
      if (!(root && el.contains(root))) el.remove();
      continue;
    }
    if (!opts.keepCaptions && tag === 'figcaption') {
      el.remove();
      continue;
    }
    if (isHidden(el) && !(root && el.contains(root))) {
      el.remove();
      continue;
    }
  }
  // Clutter by class/id/role, keeping anything that holds the main content.
  const lens = measure(body);
  const bodyLen = lens.get(body) || 1;
  const protectedEl = (el) =>
    el === body ||
    ['html', 'body', 'main', 'article'].includes(el.localName) ||
    (root && (el === root || el.contains(root))) ||
    el.querySelector('article, main, [itemprop~="articleBody"]');
  for (const el of [...body.querySelectorAll('*')]) {
    if (!el.isConnected) continue;
    const role = (el.getAttribute('role') || '').toLowerCase();
    const byRole = CLUTTER_ROLES.has(role) && !(role === 'banner' && root?.contains(el));
    const byName = isClutterName(el) || el.getAttribute('aria-modal') === 'true' || [...el.getAttributeNames()].some((a) => /^data-(ad|ads|ad-slot|google-query-id|ad-unit)/.test(a));
    if (!byRole && !byName) continue;
    if (protectedEl(el)) continue;
    // A wrapper holding most of the page is not clutter, whatever its class says.
    if ((lens.get(el) || 0) > bodyLen * 0.5 && !byRole) continue;
    el.remove();
  }
  // Stand-alone "Advertisement" labels.
  for (const el of [...body.querySelectorAll('div, p, span, small, section')]) {
    if (el.isConnected && !el.children.length && AD_LABEL_RE.test(normalizeSpace(el.textContent))) el.remove();
  }
}

const READ_ALSO_RE = /^(read (more|also|next)|see (also|more)|related|more|also read|watch|listen|lee (también|más)|leer más|ver (también|más)|lire (aussi|plus)|à lire aussi|voir aussi|mehr (dazu|zum thema)|lesen sie auch|auch interessant|leggi anche|vedi anche|leia (também|mais)|veja também|lees ook|llegiu també)$/i;

/** Remove link-heavy blocks such as "Related" lists (FR-ART-22). */
function dropLinkLists(root) {
  for (const el of [...root.querySelectorAll('ul, ol, div, section, p, table, dl')]) {
    if (!el.isConnected) continue;
    const text = normalizeSpace(el.textContent);
    const words = countWords(text);
    if (!words) continue;
    let linkWords = 0;
    for (const a of el.querySelectorAll('a')) linkWords += countWords(a.textContent);
    const ratio = linkWords / words;
    const isList = el.localName === 'ul' || el.localName === 'ol';
    // "Read more: <a>Other story</a>" style lead-ins, in several languages.
    if (el.localName === 'p' && words < 30) {
      const m = /^([^:]{2,30}):\s*(.+)$/s.exec(text);
      if (m && READ_ALSO_RE.test(m[1].trim()) && ratio > 0.4) {
        el.remove();
        continue;
      }
    }
    if ((isList && ratio > 0.7 && words < 400) || (!isList && el.localName !== 'p' && ratio > 0.6 && words < 200) || (el.localName === 'p' && ratio > 0.9 && words < 25 && el.querySelectorAll('a').length >= 1 && /^(read|see|watch|listen|more|related|also|click|subscribe|follow|sign|get|download)\b/i.test(text))) {
      el.remove();
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Blocks

function normalizeSpace(s) {
  return String(s ?? '')
    .normalize('NFC')
    .replace(ZERO_WIDTH, '')
    .replace(ODD_SPACES, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const FOOTNOTE_TEXT_RE = /\s?\[(?:\d{1,3}(?:[–,-]\d{1,3})*|[a-z]|[ivx]{1,4}|citation needed|clarification needed|better source needed|verification needed|dubious[^\]]{0,20}|when\?|who\?|which\?|according to whom\?|by whom\?|note \d+|nb \d+|n \d+|edit)\]/gi;
const BACKLINK_RE = /\s?[↩⤴](︎|️)?/g;
const URL_RE = /\bhttps?:\/\/[^\s<>"'()\]]+/gi;
const WWW_RE = /\bwww\.([a-z0-9-]+\.)+[a-z]{2,}(\/[^\s<>"'()\]]*)?/gi;
const EMOJI_RE = /\p{Extended_Pictographic}(️|‍\p{Extended_Pictographic}|\p{Emoji_Modifier})*/gu;

export function cleanInlineText(s, opts = {}) {
  let t = s.replace(ZERO_WIDTH, '').replace(ODD_SPACES, ' ');
  t = t.replace(FOOTNOTE_TEXT_RE, '').replace(BACKLINK_RE, '');
  t = t.replace(URL_RE, (u) => {
    try {
      return new URL(u.replace(/[.,;:!?]+$/, '')).hostname.replace(/^www\./, '') + (u.match(/[.,;:!?]+$/)?.[0] || '');
    } catch {
      return u;
    }
  });
  t = t.replace(WWW_RE, (u) => u.replace(/^www\./i, '').split('/')[0]);
  if (opts.removeEmoji) t = t.replace(EMOJI_RE, '').replace(/️/g, '');
  return t;
}

function isFootnoteRef(el) {
  const tag = el.localName;
  const role = (el.getAttribute('role') || '').toLowerCase();
  if (role === 'doc-noteref' || role === 'doc-backlink') return true;
  const cls = tokensOf(el);
  if (/\b(reference|footnote-ref|footnote-backref|fn-ref|noteref|mw-ref|footnote-link|backlink|cite-backlink|mw-cite-backlink)\b/.test(cls)) return true;
  const txt = normalizeSpace(el.textContent);
  if (tag === 'sup' && /^[[(]?\s*(\d{1,3}|[a-z]|[ivx]{1,4}|\*+|†|‡|note \d+|citation needed)\s*[\])]?$/i.test(txt)) return true;
  if (tag === 'a') {
    const href = el.getAttribute('href') || '';
    if (/^#/.test(href) && /^[[(]?(\d{1,3}|[↩⤴^]|[a-z])[\])]?$/i.test(txt)) return true;
  }
  return false;
}

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Collect inline content of `node` as segments: {t, em, strong, link} or {br: true}. */
function inlineSegments(node, segs, fmt, opts) {
  let prevEl = null;
  for (const c of node.childNodes) {
    if (c.nodeType === 3) {
      if (c.data) segs.push({ t: c.data, em: fmt.em, strong: fmt.strong, link: fmt.link });
      prevEl = null;
      continue;
    }
    if (c.nodeType !== 1) continue;
    const tag = c.localName;
    if (REMOVE_TAGS.has(tag) || isFootnoteRef(c)) continue;
    if (tag === 'figcaption' && !opts.keepCaptions) continue;
    if (tag === 'br') {
      segs.push({ br: true });
      prevEl = null;
      continue;
    }
    // "word</span><span>word": adjacent elements are separate words (FR-ART-26).
    if (prevEl && !FORMATTING.has(prevEl) && !FORMATTING.has(tag)) segs.push({ t: ' ' });
    const isBlock = BLOCK_TAGS.has(tag);
    if (isBlock) segs.push({ t: ' ' });
    inlineSegments(
      c,
      segs,
      {
        em: fmt.em || EMPH.has(tag),
        strong: fmt.strong || STRONG.has(tag),
        link: fmt.link || tag === 'a',
      },
      opts,
    );
    if (isBlock) segs.push({ t: ' ' });
    prevEl = tag;
  }
  return segs;
}

function segmentsToBlockContent(segs, opts) {
  let text = '';
  let html = '';
  let linkText = '';
  for (const s of segs) {
    if (s.br) {
      text += '\n';
      html += '<br>';
      continue;
    }
    const t = cleanInlineText(s.t, opts).replace(/[ \r\n\f\v]+/g, ' ');
    if (!t) continue;
    text += t;
    if (s.link) linkText += t + ' ';
    let h = escapeHtml(t);
    if (s.em && t.trim()) h = `<em>${h}</em>`;
    if (s.strong && t.trim()) h = `<strong>${h}</strong>`;
    html += h;
  }
  text = text
    .normalize('NFC')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l, i, a) => l || (i > 0 && i < a.length - 1 && a[i - 1]))
    .join('\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
  html = html
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .replace(/(\s*<br>\s*)+$/g, '')
    .replace(/^(\s*<br>\s*)+/g, '')
    .replace(/\s*<br>\s*/g, '<br>')
    .replace(/<\/em><em>/g, '')
    .replace(/<\/strong><strong>/g, '')
    .trim();
  return { text, html, linkWords: countWords(linkText) };
}

function isDataTable(table) {
  if (table.querySelector('table')) return false;
  if (table.querySelector('th, thead, caption')) return true;
  const rows = [...table.querySelectorAll('tr')];
  if (rows.length < 2) return false;
  const cells = [...table.querySelectorAll('td')];
  const maxCells = Math.max(...rows.map((r) => r.querySelectorAll('td, th').length));
  if (maxCells < 2) return false;
  const avg = cells.reduce((s, c) => s + textLen(c.textContent), 0) / Math.max(1, cells.length);
  return avg < 150;
}

function tableRows(table, opts) {
  return [...table.querySelectorAll('tr')].slice(0, 200).map((tr) =>
    [...tr.querySelectorAll('th, td')].slice(0, 30).map((cell) => ({
      th: cell.localName === 'th',
      text: cleanInlineText(normalizeSpace(cell.textContent), opts).slice(0, 2000),
    })),
  );
}

function toBlocks(root, opts) {
  const blocks = [];
  let loose = [];
  let groupId = 0;
  const push = (b) => {
    if (b.type === 'code' || b.type === 'table' || (b.text && /[\p{L}\p{N}]/u.test(b.text))) blocks.push(b);
  };
  const flush = (ctx) => {
    if (!loose.length) return;
    const c = segmentsToBlockContent(loose, opts);
    loose = [];
    if (c.text) push({ type: ctx.quote ? 'quote' : 'p', group: ctx.quote, ...c });
  };
  const walk = (node, ctx) => {
    for (const c of node.childNodes) {
      if (c.nodeType === 3) {
        if (c.data.trim()) loose.push({ t: c.data });
        else if (loose.length) loose.push({ t: ' ' });
        continue;
      }
      if (c.nodeType !== 1) continue;
      const tag = c.localName;
      if (REMOVE_TAGS.has(tag) || isFootnoteRef(c)) continue;
      if (/^h[1-6]$/.test(tag)) {
        flush(ctx);
        const content = segmentsToBlockContent(inlineSegments(c, [], {}, opts), opts);
        if (content.text) push({ type: 'h', level: Number(tag[1]), ...content, html: content.html.replace(/<br>/g, ' ') });
        continue;
      }
      if (tag === 'p' || tag === 'dt' || tag === 'dd' || tag === 'address' || tag === 'summary') {
        if (c.querySelector('p, div, ul, ol, table, pre, blockquote, h1, h2, h3, h4, h5, h6')) {
          flush(ctx);
          walk(c, ctx);
          flush(ctx);
          continue;
        }
        flush(ctx);
        const content = segmentsToBlockContent(inlineSegments(c, [], {}, opts), opts);
        push({ type: ctx.quote ? 'quote' : 'p', group: ctx.quote, ...content });
        continue;
      }
      if (tag === 'ul' || tag === 'ol') {
        flush(ctx);
        const gid = ++groupId;
        for (const li of c.children) {
          if (li.localName !== 'li') {
            walk({ childNodes: [li] }, ctx);
            continue;
          }
          const nested = [...li.children].filter((x) => ['ul', 'ol', 'p', 'div', 'pre', 'table', 'blockquote'].includes(x.localName));
          if (nested.some((x) => x.localName === 'ul' || x.localName === 'ol' || x.localName === 'pre' || x.localName === 'table')) {
            const own = [];
            const rest = [];
            for (const n of li.childNodes) (n.nodeType === 1 && nested.includes(n) ? rest : own).push(n);
            const content = segmentsToBlockContent(inlineSegments({ childNodes: own }, [], {}, opts), opts);
            if (content.text) push({ type: 'li', list: tag, group: gid, ...content });
            walk({ childNodes: rest }, ctx);
          } else {
            const content = segmentsToBlockContent(inlineSegments(li, [], {}, opts), opts);
            push({ type: 'li', list: tag, group: gid, ...content });
          }
        }
        continue;
      }
      if (tag === 'li') {
        flush(ctx);
        const content = segmentsToBlockContent(inlineSegments(c, [], {}, opts), opts);
        push({ type: 'li', list: 'ul', group: ++groupId, ...content });
        continue;
      }
      if (tag === 'blockquote') {
        flush(ctx);
        const q = ctx.quote || ++groupId;
        walk(c, { ...ctx, quote: q });
        flush({ ...ctx, quote: q });
        continue;
      }
      if (tag === 'pre') {
        flush(ctx);
        const code = c.textContent.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
        if (code.trim()) push({ type: 'code', text: code.slice(0, 20000), html: '' });
        continue;
      }
      if (tag === 'table') {
        flush(ctx);
        if (isDataTable(c)) push({ type: 'table', rows: tableRows(c, opts), text: '', html: '' });
        else
          for (const cell of c.querySelectorAll('td, th')) {
            walk(cell, ctx);
            flush(ctx);
          }
        continue;
      }
      if (tag === 'figcaption') {
        flush(ctx);
        if (opts.keepCaptions) {
          const content = segmentsToBlockContent(inlineSegments(c, [], {}, opts), opts);
          push({ type: 'caption', ...content });
        }
        continue;
      }
      if (tag === 'hr') {
        flush(ctx);
        continue;
      }
      if (tag === 'br') {
        // Two <br> in a row at block level: paragraph break. One: line break.
        loose.push({ br: true });
        continue;
      }
      if (BLOCK_TAGS.has(tag)) {
        flush(ctx);
        walk(c, ctx);
        flush(ctx);
        continue;
      }
      // Inline element in a block container.
      if (loose.length && loose[loose.length - 1].el && !FORMATTING.has(loose[loose.length - 1].el) && !FORMATTING.has(tag)) loose.push({ t: ' ' });
      inlineSegments({ childNodes: [c] }, loose, {}, opts);
      loose.push({ t: '', el: tag });
    }
  };
  walk(root, {});
  flush({});
  // Loose text split by double <br>: break into paragraphs.
  const out = [];
  for (const b of blocks) {
    if ((b.type === 'p' || b.type === 'quote') && /<br><br>/.test(b.html)) {
      const htmlParts = b.html.split(/(?:<br>){2,}/);
      const textParts = b.text.split(/\n/);
      if (htmlParts.length > 1 && textParts.length >= htmlParts.length) {
        for (const h of htmlParts) {
          const tx = h.replace(/<br>/g, '\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim();
          if (tx) out.push({ ...b, text: tx, html: h.trim() });
        }
        continue;
      }
    }
    out.push(b);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 6. Boilerplate at the edges and repeated lines (FR-ART-26, FR-ART-27)

const EDGE_PATTERNS = [
  /^(share|tweet|email|e-mail|print|copy link|save|bookmark)( (this|on|via))?( (article|story|post|page|facebook|twitter|x|linkedin|whatsapp|email))*\b.{0,60}$/i,
  /^share (this|the) (article|story|post|page)\b/i,
  /^follow (us|me)\b/i,
  /^follow\s+@?[\w.]+\s+on\b/i,
  /^(©|\(c\)|copyright\b)/i,
  /^all rights reserved/i,
  /^(updated|published|posted|last (updated|modified|reviewed)|first published)\b.{0,80}$/i,
  /^\d+\s+(seconds?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?)\s+ago\.?$/i,
  /^(photo|photograph|image|picture|illustration|credit|source|video|graphic|caption)s?\s*(credit)?\s*:/i,
  /^(sign up|subscribe|join (our|the)|get (our|the)|don['’]t miss|never miss|want more)\b.{0,160}$/i,
  /^(advertisement|sponsored( content)?|ad|anzeige|publicidad|publicité)$/i,
  /^\d+\s*(min|mins|minute|minutes)\.?\s*read$/i,
  /^(read (more|next|also)|continue reading|related( (articles|stories|posts|content|reading))?|more (from|on|stories)|recommended( for you)?|most (popular|read|viewed)|you (may|might) (also )?(like|enjoy)|keep reading|trending( now)?)\b.{0,80}$/i,
  /^(listen to (this|the) (article|story|episode)|listen\b.{0,20}|audio\b.{0,40}|play\b.{0,20})$/i,
  /^this (article|story|post|piece) (was|is|has been|first) (originally |first )?(published|appeared|posted|updated)\b/i,
  /^(tags?|tagged|filed under|topics?|categories|category|posted in)\s*:/i,
  /^(by|written by|words by|story by|por|par|von|door)\s+[^.!?]{2,80}$/i,
  /^(compartir|partager|teilen|condividi|compartilhar|delen)\b.{0,60}$/i,
  /^(publicidad|publicité|anzeige|werbung|pubblicità|publicidade|advertentie)$/i,
  /^((\d+|no)\s+)?(comments?|responses?|replies)$/i,
  /^(leave a (comment|reply)|join the (conversation|discussion)|show comments|view comments|comment on this)\b.{0,40}$/i,
  /^(we use cookies|this (web)?site uses cookies|by (using|continuing to use) this (web)?site)\b/i,
  /^(click|tap) here\b.{0,80}$/i,
  /^(more|related|see also|further reading|external links|references|notes|footnotes|sources|bibliography):?$/i,
  /^(about the author|about (me|us)|author bio)\b.{0,60}$/i,
  /^(previous|next) (article|post|story)\b.{0,100}$/i,
  /^(was this (article|page) helpful|did you find this|rate this)\b.{0,80}$/i,
  /^(skip to (main )?content|jump to)\b.{0,40}$/i,
];

const looseKey = (s) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

function isEdgeBoilerplate(b, meta) {
  if (b.type === 'code' || b.type === 'table') return false;
  const t = b.text.replace(/\n/g, ' ').trim();
  if (!t) return true;
  if (t.length > 260) return false;
  if (EDGE_PATTERNS.some((re) => re.test(t))) return true;
  const k = looseKey(t);
  if (meta.byline && (k === looseKey(meta.byline) || k === looseKey(`by ${meta.byline}`))) return true;
  if (meta.siteName && k === looseKey(meta.siteName)) return true;
  // Date / time stamps on their own.
  if (t.length < 60 && !/[.!?]$/.test(t) && Number.isFinite(Date.parse(t.replace(/^(on|at)\s+/i, '').replace(/\s+(at|um|à)\s+/i, ' ')))) return true;
  if (t.length < 60 && /^((jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{4}|\d{4}-\d{2}-\d{2})\b[^.!?]{0,30}$/i.test(t)) return true;
  // Counters, icons and other text without words ("1.2K", "♥ 42").
  if (!/\p{L}{2,}/u.test(t)) return true;
  return false;
}

function cleanBlocks(blocks, meta) {
  let list = blocks.slice();
  // Repeated title / lead lines and duplicate blocks.
  const titleKey = looseKey(meta.title);
  const seen = new Set();
  list = list.filter((b, i) => {
    if (b.type === 'code' || b.type === 'table') return true;
    const k = looseKey(b.text);
    if (!k) return false;
    if (i < 4 && titleKey && (k === titleKey || (b.type === 'h' && titleKey.startsWith(k) && k.length > 10))) return false;
    if (k.length > 15 && seen.has(k)) return false;
    seen.add(k);
    // Anywhere in the article: stand-alone advertisement labels.
    if (AD_LABEL_RE.test(b.text.trim())) return false;
    return true;
  });
  // Boilerplate at the start and the end.
  let changed = true;
  while (changed && list.length) {
    changed = false;
    for (let i = 0; i < Math.min(4, list.length); i++) {
      if (isEdgeBoilerplate(list[i], meta)) {
        list.splice(i, 1);
        changed = true;
        break;
      }
    }
    for (let i = list.length - 1; i >= Math.max(0, list.length - 6); i--) {
      if (isEdgeBoilerplate(list[i], meta)) {
        list.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  // Headings with nothing under them (left behind by removed sections).
  for (let i = list.length - 1; i >= 0; i--) {
    const b = list[i];
    if (b.type !== 'h') continue;
    const next = list[i + 1];
    if (!next || (next.type === 'h' && next.level <= b.level)) list.splice(i, 1);
  }
  return list;
}

// ---------------------------------------------------------------------------
// Public API

const DEFAULT_OPTS = { keepCaptions: false, removeEmoji: false };

/**
 * Extract the article from one HTML page.
 * Returns { meta, blocks, wordCount, linkRatio, confidence, lowReasons, nextPageUrl, needsJs }.
 */
export function extractArticle(html, { url, ...options } = {}) {
  const opts = { ...DEFAULT_OPTS, ...options };
  const { document: doc } = parseHTML(String(html));
  const meta = readMetadata(doc, url);
  const nextPageUrl = findNextPage(doc, url);
  const rawText = normalizeSpace(doc.body?.textContent || '');
  const rawWords = countWords(rawText);
  const hasPassword = !!doc.querySelector('input[type="password"]');
  const spaShell =
    !!doc.querySelector('#root, #app, #__next, #__nuxt, [data-reactroot], [ng-app], [ng-version], #svelte') &&
    doc.querySelectorAll('script[src]').length > 0;

  const root = pickRoot(doc);
  preClean(doc, root, opts);
  const container = root && root.isConnected ? root : doc.body || doc.documentElement;
  dropLinkLists(container);

  // Readability on the cleaned main content.
  const fallbackHtml = container.innerHTML;
  const { document: rdoc } = parseHTML(
    `<!DOCTYPE html><html><head><title>${escapeHtml(meta.title || '')}</title></head><body>${fallbackHtml}</body></html>`,
  );
  let contentHtml = fallbackHtml;
  try {
    const result = new Readability(rdoc, { charThreshold: 200, keepClasses: false, disableJSONLD: true }).parse();
    if (result?.content) {
      const rWords = countWords(result.textContent || '');
      const cWords = countWords(normalizeSpace(container.textContent));
      // Readability can over-trim inside a known article root; keep the root then.
      if (!root || rWords >= cWords * 0.7) contentHtml = result.content;
      if (!meta.byline && result.byline && result.byline.length < 100) meta.byline = normalizeSpace(result.byline).replace(/^by\s+/i, '');
    }
  } catch {}

  const { document: cdoc } = parseHTML(`<!DOCTYPE html><html><body>${contentHtml}</body></html>`);
  dropLinkLists(cdoc.body);
  let blocks = cleanBlocks(toBlocks(cdoc.body, opts), meta);

  // Very little text but the page declares a full articleBody in JSON-LD.
  if (countWords(blocks.map((b) => b.text).join(' ')) < 80 && meta.ldBody && countWords(meta.ldBody) >= 150) {
    blocks = textToBlocks(meta.ldBody, opts);
  }
  return finish(meta, blocks, { rawWords, hasPassword, spaShell, nextPageUrl });
}

function finish(meta, blocks, { rawWords = 0, hasPassword = false, spaShell = false, nextPageUrl = null } = {}) {
  const textBlocks = blocks.filter((b) => b.type !== 'code' && b.type !== 'table');
  const allText = textBlocks.map((b) => b.text).join('\n');
  const wordCount = countWords(allText);
  const linkWords = textBlocks.reduce((s, b) => s + (b.linkWords || 0), 0);
  const linkRatio = wordCount ? linkWords / wordCount : 0;
  const lowReasons = [];
  if (wordCount < 150) lowReasons.push('short');
  if (linkRatio > 0.5) lowReasons.push('links');
  if (hasPassword && wordCount < 400) lowReasons.push('login');
  const needsJs = rawWords < 200 && spaShell;
  if (needsJs) lowReasons.push('javascript');
  meta.language = meta.declaredLanguage || detectLanguage(allText);
  return {
    meta,
    blocks,
    wordCount,
    linkRatio: Math.round(linkRatio * 100) / 100,
    confidence: lowReasons.length ? 'low' : 'high',
    lowReasons,
    nextPageUrl,
    needsJs,
  };
}

/** Pasted text → blocks (FR-ART-06). Blank lines separate paragraphs. */
export function textToBlocks(text, opts = DEFAULT_OPTS) {
  const src = String(text || '').replace(/\r\n?/g, '\n').normalize('NFC');
  const paras = /\n\s*\n/.test(src) ? src.split(/\n\s*\n+/) : src.split('\n');
  const blocks = [];
  for (const p of paras) {
    const lines = p.split('\n').map((l) => normalizeSpace(cleanInlineText(l, opts))).filter(Boolean);
    if (!lines.length) continue;
    const md = /^(#{1,6})\s+(.+)$/.exec(lines[0]);
    if (lines.length === 1 && md) {
      blocks.push({ type: 'h', level: Math.min(6, md[1].length + 1), text: md[2], html: escapeHtml(md[2]) });
      continue;
    }
    if (lines.every((l) => /^[-*•]\s+/.test(l))) {
      const g = blocks.length + 1;
      for (const l of lines) {
        const tx = l.replace(/^[-*•]\s+/, '');
        blocks.push({ type: 'li', list: 'ul', group: g, text: tx, html: escapeHtml(tx) });
      }
      continue;
    }
    // Keep line breaks inside a paragraph only when the source used blank lines between paragraphs (verse).
    const keepLines = /\n\s*\n/.test(src) && lines.length > 1;
    const tx = keepLines ? lines.join('\n') : lines.join(' ');
    blocks.push({ type: 'p', text: tx, html: (keepLines ? lines : [tx]).map(escapeHtml).join('<br>') });
  }
  return blocks;
}

export function pastedArticle({ title, text }, opts = {}) {
  const blocks = textToBlocks(text, { ...DEFAULT_OPTS, ...opts });
  const meta = {
    title: normalizeSpace(title).slice(0, 300) || null,
    byline: null,
    siteName: null,
    publishedAt: null,
    declaredLanguage: null,
    canonicalUrl: null,
    excerpt: null,
    leadImage: null,
    favicon: null,
  };
  const r = finish(meta, blocks);
  // The user chose this text themselves: no low-confidence warning.
  return { ...r, confidence: 'high', lowReasons: [] };
}

// ---------------------------------------------------------------------------
// Stored HTML (FR-ART-29)

/**
 * Build the sanitised article HTML from blocks. Only h1–h6, p, ul, ol, li,
 * blockquote, br, em and strong carry text; code blocks and tables are kept
 * as <pre>/<table> for the full article view and skipped by the RSVP reader.
 */
export function blocksToHtml(blocks) {
  const out = [];
  let i = 0;
  while (i < blocks.length) {
    const b = blocks[i];
    if (b.type === 'li') {
      const tag = b.list === 'ol' ? 'ol' : 'ul';
      const items = [];
      while (i < blocks.length && blocks[i].type === 'li' && blocks[i].group === b.group) items.push(`<li>${blocks[i++].html}</li>`);
      out.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }
    if (b.type === 'quote') {
      const ps = [];
      while (i < blocks.length && blocks[i].type === 'quote' && blocks[i].group === b.group) ps.push(`<p>${blocks[i++].html}</p>`);
      out.push(`<blockquote>${ps.join('')}</blockquote>`);
      continue;
    }
    if (b.type === 'h') out.push(`<h${b.level}>${b.html}</h${b.level}>`);
    else if (b.type === 'code') out.push(`<pre><code>${escapeHtml(b.text)}</code></pre>`);
    else if (b.type === 'table') {
      const rows = (b.rows || [])
        .map((r) => `<tr>${r.map((c) => (c.th ? `<th>${escapeHtml(c.text)}</th>` : `<td>${escapeHtml(c.text)}</td>`)).join('')}</tr>`)
        .join('');
      out.push(`<table><tbody>${rows}</tbody></table>`);
    } else if (b.type === 'caption') out.push(`<p><em>${b.html}</em></p>`);
    else out.push(`<p>${b.html}</p>`);
    i++;
  }
  return out.join('\n');
}

/** Short preview of a block for the UI. */
export function previewBlock(b, i) {
  if (b.type === 'table') return { i, type: 'table', text: `${b.rows?.length || 0} × ${Math.max(0, ...(b.rows || []).map((r) => r.length))}` };
  if (b.type === 'code') return { i, type: 'code', text: b.text.slice(0, 400) };
  return { i, type: b.type, level: b.level, text: b.text };
}

export const _test = { normalizeSpace, isClutterName, cleanTitle, countWords };
