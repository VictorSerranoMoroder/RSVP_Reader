import fsp from 'node:fs/promises';
import path from 'node:path';
import { badRequest, notFound } from '../lib/errors.js';
import { snakeBody } from '../lib/body.js';
import { audit } from '../lib/audit.js';
import { BOOK_WITH_PROGRESS_SQL, serializeBook, getAccessibleBook, auditForeign, safeJson } from '../lib/books.js';
import { createPreview, saveArticle, refreshArticle } from '../articles/service.js';
import { refreshCalibreBook } from '../calibre/service.js';
import { targetUser } from './calibre.js';

export default async function articleRoutes(app) {
  const { db } = app;

  // FR-ART-01, 04, 06: preview from a URL or pasted text (not saved).
  app.post('/api/articles/preview', async (req) => {
    const body = snakeBody(req.body);
    if (!body.url && typeof body.text !== 'string') throw badRequest('missing_source', 'Enter a URL or paste the text');
    const owner = await targetUser(app, req, body.target_user_id);
    return createPreview(app, req.user, body, owner.id);
  });

  // Save from a preview (with removed blocks) or straight from a URL.
  app.post('/api/articles', async (req, reply) => {
    const body = snakeBody(req.body);
    const owner = await targetUser(app, req, body.target_user_id);
    const row = await saveArticle(app, req.user, body, owner.id);
    if (owner.id !== req.user.id) {
      await audit(db, req.user, 'book.add_article', {
        targetType: 'book',
        targetId: row.id,
        targetLabel: `${row.title} (${owner.username})`,
        details: { ownerId: owner.id, url: safeJson(row.source_ref, {}).original_url ?? null },
      });
    }
    return reply.status(201).send(serializeBook(row, null));
  });

  // Full article view (FR-ART-32): the stored, sanitised HTML.
  app.get('/api/books/:id/article', async (req) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    if (book.format !== 'article') throw notFound('Not an article');
    const html = await fsp.readFile(path.join(app.storage.bookDir(book.id), 'article.html'), 'utf8').catch(() => null);
    if (html === null) throw notFound('Article text not found');
    const row = await db.get(`${BOOK_WITH_PROGRESS_SQL} WHERE b.id = ?`, [req.user.id, book.id]);
    return { book: serializeBook(row, row), html };
  });

  // Check for updates / fetch again (FR-CAL-17, FR-ART-07).
  app.post('/api/books/:id/refresh', async (req) => {
    const book = await getAccessibleBook(app, req, req.params.id);
    const body = snakeBody(req.body);
    if (book.status === 'processing') throw badRequest('already_processing', 'The item is still being processed');
    let result;
    if (book.source_type === 'calibre') result = await refreshCalibreBook(app, req.user, book, { force: !!body.force });
    else if (book.source_type === 'url') result = await refreshArticle(app, req.user, book, { force: body.reextract ? 'reextract' : !!body.force });
    else throw badRequest('no_source', 'Only items from Calibre or the web can be refreshed');
    if (result.updated) await auditForeign(app, req, book, 'book.refresh', { source: book.source_type });
    const row = await db.get(`${BOOK_WITH_PROGRESS_SQL} WHERE b.id = ?`, [req.user.id, book.id]);
    return { updated: result.updated, book: serializeBook(row, row) };
  });
}
