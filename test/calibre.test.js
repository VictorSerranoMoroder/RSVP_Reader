import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { startServer, setupUsers, waitFor, waitReady, bookText, ENCRYPTION_KEY } from './helpers.js';
import { startCalibre } from './calibre-mock.js';
import { makeEpub, makeTextPdf } from './fixtures.js';

const PASSWORD = 's3cret-calibre-pw';
let srv;
let cal;
let u;
let logs = '';
let shared;

const epubFor = (title, extra = '') =>
  makeEpub({
    title: `${title} (file title)`,
    author: 'File Author',
    chapters: [
      { title: 'One', html: `<h1>One</h1><p>The first chapter of ${title} begins here, with a bright morning and a long walk to the sea.</p>${extra}` },
      { title: 'Two', html: '<h1>Two</h1><p>The second chapter ends the story with rain on the harbour and a quiet supper.</p>' },
    ],
  });

before(async () => {
  const pdf = await makeTextPdf({ title: 'PDF only' });
  const files = { 1: { EPUB: epubFor('The Dispossessed'), PDF: pdf }, 3: { PDF: pdf } };
  for (let id = 10; id < 20; id++) files[id] = { EPUB: epubFor(`Bulk ${id}`) };
  cal = await startCalibre({
    username: 'reader',
    password: PASSWORD,
    files,
    downloadDelayMs: 60,
    special: {
      1: { title: 'The Dispossessed', authors: ['Ursula K. Le Guin'], author_sort: 'Le Guin, Ursula K.', series: 'Hainish Cycle', series_index: 6, tags: ['classic', 'sf'], formats: ['EPUB', 'PDF'], languages: ['eng'] },
      2: { title: 'Mobi Only', formats: ['MOBI', 'AZW3'] },
      3: { title: 'Only A PDF', formats: ['PDF'] },
    },
  });
  const stream = new Writable({
    write(chunk, enc, cb) {
      logs += chunk.toString();
      cb();
    },
  });
  srv = await startServer({ encryptionKey: ENCRYPTION_KEY, calibreSyncDelayMs: 50, logger: { level: 'trace', stream } });
  u = await setupUsers(srv);
});

after(async () => {
  await srv?.app.importJobs.idle();
  await srv?.app.close();
  await cal?.close().catch(() => {});
});

async function runImport(client, connId, ids, extra = {}) {
  const r = await client.post(`/api/calibre/connections/${connId}/import`, { calibre_ids: ids, ...extra });
  assert.equal(r.status, 202, JSON.stringify(r.data));
  return waitFor(async () => {
    const j = await client.get(`/api/import-jobs/${r.data.id}`);
    return j.data.status === 'done' || j.data.status === 'failed' ? j.data : null;
  });
}

test('acceptance #1: shared connection to a password-protected server; credentials never exposed (FR-CAL-01..06)', async () => {
  const r = await u.admin.post('/api/calibre/connections', {
    name: 'Home Calibre',
    baseUrl: cal.url,
    username: 'reader',
    password: PASSWORD,
    scope: 'shared',
    allowedUserIds: [u.aliceId],
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  shared = r.data;
  assert.equal(shared.hasPassword, true);
  assert.equal(shared.username, 'reader');
  assert.equal(shared.authType, 'auto');
  assert.equal(shared.verifyTls, true);

  const t = await u.admin.post(`/api/calibre/connections/${shared.id}/test`);
  assert.equal(t.status, 200, JSON.stringify(t.data));
  assert.equal(t.data.ok, true);
  assert.equal(t.data.libraryId, 'Main');
  assert.ok(t.data.bookCount >= 10000);

  // Wrong password → "Invalid credentials".
  const bad = await u.admin.post('/api/calibre/connections/test', { id: shared.id, password: 'wrong-password' });
  assert.equal(bad.status, 502);
  assert.equal(bad.data.error, 'invalid_credentials');
  assert.equal(bad.data.message, 'Invalid credentials');
  // Other errors are told apart.
  const offline = await u.admin.post('/api/calibre/connections/test', { name: 'x', baseUrl: 'http://127.0.0.1:9', scope: 'shared' });
  assert.equal(offline.data.error, 'cannot_reach');
  const notCalibre = await u.admin.post('/api/calibre/connections/test', { name: 'x', baseUrl: `${srv.base}/nothing`, scope: 'shared' });
  assert.equal(notCalibre.data.error, 'not_calibre');

  // Encrypted at rest, never in API responses, audit entries or logs (FR-CAL-05).
  const row = await srv.app.db.get('SELECT password_encrypted FROM calibre_connections WHERE id = ?', [shared.id]);
  assert.match(row.password_encrypted, /^v1:/);
  assert.ok(!row.password_encrypted.includes(PASSWORD));
  const all = JSON.stringify([(await u.admin.get('/api/calibre/connections')).data, (await u.admin.get('/api/admin/audit')).data, t.data]);
  assert.ok(!all.includes(PASSWORD));
  assert.ok(!all.includes('password_encrypted'));
  assert.ok(!logs.includes(PASSWORD), 'password found in logs');
  assert.ok((await u.admin.get('/api/admin/audit')).data.some((e) => e.action === 'calibre.connection.create'));
});

test('acceptance #2: visibility of shared and personal connections (FR-CAL-02, FR-CAL-03, NFR-SEC-02)', async () => {
  const aliceList = (await u.alice.get('/api/calibre/connections')).data;
  const seen = aliceList.find((c) => c.id === shared.id);
  assert.ok(seen, 'alice sees the shared connection');
  // Users never see the address or credentials of a shared connection.
  assert.equal(seen.baseUrl, null);
  assert.equal(seen.username, null);
  assert.equal(seen.hasPassword, null);
  assert.equal(seen.canEdit, false);
  assert.ok(!(await u.bob.get('/api/calibre/connections')).data.some((c) => c.id === shared.id), 'bob does not');
  assert.equal((await u.bob.get(`/api/calibre/connections/${shared.id}/books`)).status, 404);
  // Users can't create or change shared connections.
  assert.equal((await u.alice.post('/api/calibre/connections', { name: 'x', baseUrl: 'http://10.0.0.9:8080', scope: 'shared' })).status, 403);
  assert.equal((await u.alice.patch(`/api/calibre/connections/${shared.id}`, { name: 'mine' })).status, 403);

  // Bob's personal connection: only bob (and admins) see it.
  const mine = await u.bob.post('/api/calibre/connections', { name: "Bob's Calibre", baseUrl: 'http://192.168.77.77:8080' });
  assert.equal(mine.status, 201, JSON.stringify(mine.data));
  assert.equal(mine.data.scope, 'personal');
  assert.ok(!(await u.alice.get('/api/calibre/connections')).data.some((c) => c.id === mine.data.id));
  assert.equal((await u.alice.del(`/api/calibre/connections/${mine.data.id}`)).status, 404);
  assert.ok((await u.admin.get('/api/calibre/connections')).data.some((c) => c.id === mine.data.id));

  // Only admins may point a connection at the app's own loopback address (FR-CAL-07).
  const loop = await u.bob.post('/api/calibre/connections', { name: 'loop', baseUrl: `http://127.0.0.1:${cal.port}` });
  assert.equal(loop.status, 400);
  assert.equal(loop.data.error, 'address_not_allowed');

  // ALLOW_USER_CALIBRE_CONNECTIONS=false turns personal connections off.
  srv.app.config.allowUserCalibreConnections = false;
  try {
    assert.equal((await u.bob.post('/api/calibre/connections', { name: 'x', baseUrl: 'http://192.168.1.2' })).status, 403);
    assert.ok(!(await u.bob.get('/api/calibre/connections')).data.length);
  } finally {
    srv.app.config.allowUserCalibreConnections = true;
  }
  assert.equal((await u.bob.del(`/api/calibre/connections/${mine.data.id}`)).status, 200);
});

test('acceptance #3: browsing 10,000+ books is paged and fast; Calibre search works (FR-CAL-10, FR-CAL-11)', async () => {
  const t0 = Date.now();
  const r = await u.alice.get(`/api/calibre/connections/${shared.id}/books?page=1`);
  const ms = Date.now() - t0;
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(ms < 2000, `first page took ${ms} ms`);
  assert.ok(r.data.total >= 10000);
  assert.equal(r.data.books.length, 50);
  const b = r.data.books[0];
  for (const k of ['calibreId', 'title', 'authors', 'series', 'formats', 'hasCover']) assert.ok(k in b, k);

  const q = await u.alice.get(`/api/calibre/connections/${shared.id}/books?q=${encodeURIComponent('author:"Le Guin"')}&sort=title&pageSize=100`);
  assert.ok(q.data.total > 0);
  assert.ok(q.data.books.every((x) => x.authors.some((a) => a.includes('Le Guin'))));
  const titles = q.data.books.map((x) => x.title);
  assert.deepEqual(titles, [...titles].sort((a, c) => a.localeCompare(c, 'en', { numeric: true })));

  const page2 = await u.alice.get(`/api/calibre/connections/${shared.id}/books?page=2`);
  assert.notEqual(page2.data.books[0].calibreId, b.calibreId);

  const cover = await u.alice.get(`/api/calibre/connections/${shared.id}/books/1/cover`);
  assert.equal(cover.status, 200);
  assert.match(cover.headers.get('content-type'), /^image\//);
});

let importedId;

test('acceptance #4: import prefers EPUB, uses Calibre metadata, is readable, no duplicates (FR-CAL-12, 13, 15, 16)', async () => {
  const job = await runImport(u.alice, shared.id, [1]);
  assert.equal(job.status, 'done', JSON.stringify(job));
  assert.equal(job.items[0].status, 'done');
  importedId = job.items[0].bookId;
  const book = await waitReady(u.alice, importedId);
  assert.equal(book.status, 'ready', book.errorMessage);
  assert.equal(book.format, 'epub');
  assert.equal(book.title, 'The Dispossessed');
  assert.equal(book.author, 'Ursula K. Le Guin');
  assert.equal(book.series, 'Hainish Cycle');
  assert.equal(book.seriesIndex, 6);
  assert.deepEqual(book.tags, ['classic', 'sf']);
  assert.equal(book.description, 'Description of book 1.');
  assert.equal(book.hasCover, true);
  assert.equal(book.sourceType, 'calibre');
  assert.equal(book.itemType, 'book');
  assert.equal(book.source.calibreBookId, 1);
  assert.equal(book.source.format, 'EPUB');
  assert.match(await bookText(u.alice, importedId), /bright morning/);

  // Marked "In library" and not imported twice.
  const browse = await u.alice.get(`/api/calibre/connections/${shared.id}/books?q=${encodeURIComponent('title:"The Dispossessed"')}`);
  assert.equal(browse.data.books[0].inLibrary, importedId);
  const again = await runImport(u.alice, shared.id, [1]);
  assert.equal(again.items[0].status, 'duplicate');
  assert.equal(again.items[0].bookId, importedId);
  const list = (await u.alice.get('/api/books')).data.filter((x) => x.title === 'The Dispossessed');
  assert.equal(list.length, 1);

  // PDF when there is no EPUB.
  const pdfJob = await runImport(u.alice, shared.id, [3]);
  const pdfBook = await waitReady(u.alice, pdfJob.items[0].bookId);
  assert.equal(pdfBook.format, 'pdf');
  assert.equal(pdfBook.title, 'Only A PDF');
});

test('acceptance #5: books with only unsupported formats cannot be imported (FR-CAL-12)', async () => {
  const r = await u.alice.get(`/api/calibre/connections/${shared.id}/books?q=${encodeURIComponent('title:"Mobi Only"')}`);
  const b = r.data.books[0];
  assert.equal(b.importFormat, null);
  assert.deepEqual(b.unsupportedFormats, ['MOBI', 'AZW3']);
  const job = await runImport(u.alice, shared.id, [2]);
  assert.equal(job.items[0].status, 'failed');
  assert.equal(job.items[0].error, 'Unsupported formats: MOBI, AZW3');
});

test('bulk imports run as a job with at most 3 parallel downloads per user (FR-CAL-20)', async () => {
  cal.state.maxActive = 0;
  const ids = Array.from({ length: 10 }, (_, i) => 10 + i);
  const job = await runImport(u.alice, shared.id, ids);
  assert.equal(job.done, 10);
  assert.ok(cal.state.maxActive <= 3, `max parallel downloads ${cal.state.maxActive}`);
  assert.ok(cal.state.maxActive >= 2);
});

test('check for updates moves reading progress by matching the text (FR-CAL-17)', async () => {
  // Read to "harbour" in chapter two.
  const words = (await bookText(u.alice, importedId)).split(' ');
  const idx = words.indexOf('harbour');
  assert.ok(idx > 0);
  await u.alice.put(`/api/books/${importedId}/progress`, { wordIndex: idx });
  // Not changed in Calibre: nothing to do.
  const same = await u.alice.post(`/api/books/${importedId}/refresh`, {});
  assert.equal(same.status, 200, JSON.stringify(same.data));
  assert.equal(same.data.updated, false);
  // A new version with an extra paragraph before the reading position.
  cal.state.files[1].EPUB = epubFor('The Dispossessed', '<p>A brand new paragraph that the author added in the second edition of this book.</p>');
  cal.state.books.get(1).last_modified = new Date().toISOString();
  const r = await u.alice.post(`/api/books/${importedId}/refresh`, {});
  assert.equal(r.data.updated, true);
  const book = await waitReady(u.alice, importedId);
  assert.equal(book.status, 'ready');
  assert.equal(book.title, 'The Dispossessed');
  const newWords = (await bookText(u.alice, importedId)).split(' ');
  const p = (await u.alice.get(`/api/books/${importedId}/progress`)).data;
  assert.equal(newWords[p.wordIndex], 'harbour');
  assert.ok(p.wordIndex > idx);
});

test('admins import into another user’s library, audited (FR-CAL-19); progress sync to a custom column (FR-CAL-14)', async () => {
  const job = await runImport(u.admin, shared.id, [10], { targetUserId: u.bobId });
  assert.equal(job.items[0].status, 'done', JSON.stringify(job));
  const id = job.items[0].bookId;
  const bobBooks = (await u.bob.get('/api/books')).data;
  assert.ok(bobBooks.some((b) => b.id === id));
  const audit = (await u.admin.get('/api/admin/audit')).data;
  assert.ok(audit.some((e) => e.action === 'book.import_calibre' && e.targetId === id));
  // Users can't target someone else's library.
  assert.equal((await u.alice.post(`/api/calibre/connections/${shared.id}/import`, { calibre_ids: [10], target_user_id: u.bobId })).status, 403);

  // Progress sync is off by default…
  await waitReady(u.alice, importedId);
  await u.alice.put(`/api/books/${importedId}/progress`, { wordIndex: 3 });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(cal.state.writes.length, 0);
  // …and admins can turn it on per connection.
  const users = await u.alice.patch(`/api/calibre/connections/${shared.id}`, { progressSyncColumn: '#read_progress' });
  assert.equal(users.status, 403);
  const on = await u.admin.patch(`/api/calibre/connections/${shared.id}`, { progressSyncColumn: '#read_progress' });
  assert.equal(on.data.progressSyncColumn, '#read_progress');
  await u.alice.put(`/api/books/${importedId}/progress`, { finished: true });
  await waitFor(() => cal.state.writes.length > 0);
  assert.deepEqual(cal.state.writes.at(-1), { id: 1, library: 'Main', body: { changes: { '#read_progress': 100 }, loaded_book_ids: [1] } });
});

test('acceptance #6: imported books stay readable when Calibre is offline or the connection is deleted (FR-CAL-18)', async () => {
  await cal.close();
  const b = await u.alice.get(`/api/books/${importedId}`);
  assert.equal(b.status, 200);
  assert.match(await bookText(u.alice, importedId), /harbour/);
  const p = await u.alice.put(`/api/books/${importedId}/progress`, { wordIndex: 5 });
  assert.equal(p.status, 200);
  assert.equal((await u.alice.get(`/api/books/${importedId}/progress`)).data.wordIndex, 5);
  // Browsing shows a clear error.
  const browse = await u.alice.get(`/api/calibre/connections/${shared.id}/books`);
  assert.equal(browse.data.error, 'cannot_reach');
  // Deleting the connection keeps the books.
  assert.equal((await u.admin.del(`/api/calibre/connections/${shared.id}`)).status, 200);
  assert.equal((await u.alice.get(`/api/books/${importedId}`)).status, 200);
  assert.match(await bookText(u.alice, importedId), /harbour/);
  const refresh = await u.alice.post(`/api/books/${importedId}/refresh`, {});
  assert.equal(refresh.data.error, 'connection_gone');
  assert.ok((await u.admin.get('/api/admin/audit')).data.some((e) => e.action === 'calibre.connection.delete'));
});
