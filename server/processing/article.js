import { parseDocument } from 'htmlparser2';
import { TokenBuilder, finalizeChapters } from './tokenize.js';

export const CODE_MARKER = '[Code block skipped]';
export const TABLE_MARKER = '[Table skipped]';

const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

function textOf(node) {
  let s = '';
  const visit = (n) => {
    for (const c of n.children || []) {
      if (c.type === 'text') s += c.data;
      else if (c.name === 'br') s += ' ';
      else visit(c);
    }
  };
  visit(node);
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Tokens for a stored article (FR-ART-23, FR-ART-24, FR-ART-33).
 * Headings and paragraph ends are phrase boundaries, each list item is its own
 * phrase, line breaks (verse) end a phrase, and code blocks / tables become a
 * single marker phrase. With 3+ headings, the headings become chapters.
 */
export function processArticleHtml(html) {
  const dom = parseDocument(String(html), { decodeEntities: true, lowerCaseTags: true });
  const builder = new TokenBuilder();
  const headings = [];
  const visit = (node) => {
    for (const c of node.children || []) {
      if (c.type === 'text') {
        builder.addText(c.data);
        continue;
      }
      if (c.type !== 'tag') continue;
      const tag = c.name;
      if (HEADINGS.has(tag)) {
        builder.endBlock('p');
        const start = builder.mark();
        visit(c);
        builder.endBlock('h');
        const title = textOf(c);
        if (title && builder.mark() > start) headings.push({ title, level: Number(tag[1]), start });
        continue;
      }
      if (tag === 'pre' || tag === 'table') {
        builder.endBlock('p');
        builder.addText(tag === 'pre' ? CODE_MARKER : TABLE_MARKER);
        builder.endBlock('p');
        continue;
      }
      if (tag === 'br') {
        builder.endBlock('p');
        continue;
      }
      const block = ['p', 'li', 'blockquote', 'ul', 'ol', 'div', 'section', 'article'].includes(tag);
      if (block) builder.endBlock('p');
      visit(c);
      if (block) builder.endBlock('p');
    }
  };
  visit(dom);
  const tokens = builder.finish();
  let chapters = [];
  if (headings.length >= 3) {
    const minLevel = Math.min(...headings.map((h) => h.level));
    chapters = finalizeChapters(
      headings.map((h) => ({ title: h.title, level: h.level - minLevel, start: h.start })),
      tokens.length,
    );
  }
  return { tokens, chapters, noText: tokens.length === 0 };
}
