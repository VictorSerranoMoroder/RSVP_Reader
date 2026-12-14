import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Client, ADMIN_PASSWORD, waitFor } from './helpers.js';
import { makeEpub, makeTextPdf, makeScannedPdf } from './fixtures.js';

let srv;
let admin;
let alice;
let bob;
const NEW_ADMIN_PW = 'brand-new-admin-pass';

before(async () => {
  srv = await startServer();
  admin = new Client(srv.base);
  alice = new Client(srv.base);
  bob = new Client(srv.base);
});

after(async () => {
  await srv?.app.close();
});

const waitReady = (client, id) =>
  waitFor(async () => {
    const r = await client.get(`/api/books/${id}`);
    return r.data.status !== 'processing' ? r.data : null;
  });

test('health check needs no sign-in', async () => {
  const r = await fetch(`${srv.base}/healthz`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { status: 'ok', db: 'ok' });
});

test('every other endpoint requires a session (NFR-SEC-01)', async () => {
  const anon = new Client(srv.base);
  for (const u of ['/api/me', '/api/books', '/api/admin/users', '/api/admin/audit', '/api/me/preferences']) {
    assert.equal((await anon.get(u)).status, 401, u);
  }
  // No self-registration endpoint (acceptance #2).
  assert.equal((await anon.post('/api/admin/users', { username: 'x', password: 'xxxxxxxxxxxx' })).status, 401);
  assert.equal((await anon.post('/api/users', { username: 'x', password: 'xxxxxxxxxxxx' })).status, 401);
});

test('security headers are set (NFR-SEC-05)', async () => {
  const r = await fetch(`${srv.base}/healthz`);
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(r.headers.get('referrer-policy'));
});

test('acceptance #1: first admin signs in, must change password, then can create a user', async () => {
  const r = await admin.login('admin', ADMIN_PASSWORD);
  assert.equal(r.status, 200);
  assert.equal(r.data.user.mustChangePassword, true);
  const setCookie = r.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  // Blocked until the password is changed.
  assert.equal((await admin.get('/api/books')).status, 403);
  assert.equal((await admin.get('/api/admin/users')).data.error, 'password_change_required');
  // Wrong current password / too short.
  assert.equal((await admin.patch('/api/me/password', { currentPassword: 'nope', newPassword: NEW_ADMIN_PW })).status, 400);
  assert.equal((await admin.patch('/api/me/password', { currentPassword: ADMIN_PASSWORD, newPassword: 'short' })).data.error, 'weak_password');
  const ch = await admin.patch('/api/me/password', { currentPassword: ADMIN_PASSWORD, newPassword: NEW_ADMIN_PW });
  assert.equal(ch.status, 200);
  assert.equal((await admin.get('/api/me')).data.user.mustChangePassword, false);
  const created = await admin.post('/api/admin/users', { username: 'alice', password: 'alice-password-1', role: 'user', mustChangePassword: false });
  assert.equal(created.status, 201);
  assert.equal((await admin.post('/api/admin/users', { username: 'bob', password: 'bob-password-12', mustChangePassword: false })).status, 201);
  assert.equal((await admin.post('/api/admin/users', { username: 'ALICE', password: 'alice-password-1' })).data.error, 'username_taken');
  assert.equal((await alice.login('alice', 'alice-password-1')).status, 200);
  assert.equal((await bob.login('bob', 'bob-password-12')).status, 200);
});

test('CSRF: cross-site state-changing requests are rejected (NFR-SEC-03)', async () => {
  const r = await alice.put('/api/me/preferences', { wpm: 400 }, { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  const r2 = await alice.put('/api/me/preferences', { wpm: 400 }, { origin: null });
  assert.equal(r2.status, 403);
  const r3 = await alice.put('/api/me/preferences', { wpm: 400 }, { origin: null, headers: { 'X-Requested-With': 'x' } });
  assert.equal(r3.status, 200);
});

test('preferences are validated and saved to the account (FR-PRG-06)', async () => {
  const r = await alice.put('/api/me/preferences', { theme: 'sepia', wpm: 455, fontSize: 9999, bogus: 1, multipliers: { sentence: 3 } });
  assert.equal(r.data.theme, 'sepia');
  assert.equal(r.data.wpm, 455);
  assert.equal(r.data.fontSize, 140);
  assert.equal(r.data.bogus, undefined);
  assert.equal(r.data.multipliers.sentence, 3);
  assert.equal(r.data.multipliers.clause, 1.5);
  // Another device sees the same settings (acceptance #10).
  const other = new Client(srv.base);
  await other.login('alice', 'alice-password-1');
  const p = await other.get('/api/me/preferences');
  assert.equal(p.data.theme, 'sepia');
  assert.equal(p.data.wpm, 455);
});

let epubId;
let pdfId;

test('acceptance #5: EPUB and text PDF become Ready with metadata, cover and chapters; scanned PDF → No text layer', async () => {
  const up = await alice.upload('/api/books', makeEpub(), 'book.epub');
  assert.equal(up.status, 201, JSON.stringify(up.data));
  epubId = up.data.books[0].id;
  assert.match(epubId, /^[0-9a-f-]{36}$/);
  assert.equal(up.data.books[0].status, 'processing');

  const pdf = await alice.upload('/api/books', await makeTextPdf(), 'my_book.pdf');
  assert.equal(pdf.status, 201);
  pdfId = pdf.data.books[0].id;
  const scanned = await alice.upload('/api/books', await makeScannedPdf(), 'scan.pdf');
  const scanId = scanned.data.books[0].id;

  const e = await waitReady(alice, epubId);
  assert.equal(e.status, 'ready', e.errorMessage);
  assert.equal(e.title, 'The Test Book');
  assert.equal(e.author, 'Ada Writer');
  assert.equal(e.language, 'en');
  assert.equal(e.hasCover, true);
  const toc = await alice.get(`/api/books/${epubId}/toc`);
  assert.deepEqual(
    toc.data.chapters.map((c) => [c.title, c.level]),
    [
      ['Chapter One', 0],
      ['Middle', 1],
      ['Chapter Two', 0],
    ],
  );
  const cover = await alice.get(`/api/books/${epubId}/cover`);
  assert.equal(cover.status, 200);
  assert.match(cover.headers.get('content-type'), /^image\//);

  const p = await waitReady(alice, pdfId);
  assert.equal(p.status, 'ready', p.errorMessage);
  assert.equal(p.title, 'PDF Test Book');
  assert.equal(p.author, 'Pat Author');
  assert.equal(p.hasCover, true);
  const ptoc = await alice.get(`/api/books/${pdfId}/toc`);
  assert.deepEqual(
    ptoc.data.chapters.map((c) => c.title),
    ['Section 1', 'Section 2', 'Section 3', 'Section 4'],
  );

  const s = await waitReady(alice, scanId);
  assert.equal(s.status, 'no_text');
  assert.equal(s.errorMessage, 'No text layer (scanned PDF)');
});

test('EPUB text: spine order, markup and scripts removed, phrases computed', async () => {
  const r = await alice.get(`/api/books/${epubId}/content?from=0&count=500`);
  assert.equal(r.status, 200);
  const words = r.data.tokens.map((t) => t[0]);
  assert.equal(words[0], 'Chapter');
  assert.ok(!words.join(' ').includes('do not read'));
  assert.ok(words.includes('Mr.'));
  const text = words.join(' ');
  assert.ok(text.indexOf('April.') < text.indexOf('Second'));
  // "Mr." does not end a phrase; "April." does.
  const mr = r.data.tokens.findIndex((t) => t[0] === 'Mr.');
  assert.ok(r.data.tokens[mr][1] & 1, 'new paragraph starts a phrase');
  assert.ok(!(r.data.tokens[mr + 1][1] & 1), '"Smith" continues the phrase');
  const toc = await alice.get(`/api/books/${epubId}/toc`);
  const middle = toc.data.chapters.find((c) => c.title === 'Middle');
  assert.equal(words[middle.start], 'No,');
});

test('PDF text: headers, footers and page numbers removed; hyphenated words joined', async () => {
  const r = await alice.get(`/api/books/${pdfId}/content?from=0&count=2000`);
  const words = r.data.tokens.map((t) => t[0]);
  const text = words.join(' ');
  assert.ok(!text.includes('Running Header'), text.slice(0, 200));
  assert.ok(words.includes('paragraph'), 'para- + graph joined');
  assert.ok(!words.includes('para-'));
  // Page numbers at the bottom of each page are gone: "Short." is followed by the next page's heading.
  words.forEach((w, i) => {
    if (w === 'Short.') assert.ok(words[i + 1] === undefined || words[i + 1] === 'Section', words[i + 1]);
  });
  // Paragraph boundary after "here."
  const here = r.data.tokens.findIndex((t) => t[0] === 'here.');
  assert.ok(r.data.tokens[here][1] & 2, 'paragraph end');
  // Chapter starts at its page's first word ("Section N" heading).
  const toc = await alice.get(`/api/books/${pdfId}/toc`);
  for (const c of toc.data.chapters) assert.equal(words[c.start], 'Section');
});

test('uploads: real type is checked, size limit enforced (FR-LIB-02/03)', async () => {
  const fake = await alice.upload('/api/books', Buffer.from('just some text, not a pdf'), 'fake.pdf');
  assert.equal(fake.status, 415);
  assert.equal(fake.data.errors[0].error, 'unsupported_type');
  const zip = await alice.upload('/api/books', Buffer.from('PK\x03\x04garbage'), 'x.epub');
  assert.equal(zip.status, 415);
  const big = await alice.upload('/api/books', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(6 * 1024 * 1024)]), 'big.pdf');
  assert.equal(big.status, 413);
  assert.equal(big.data.errors[0].error, 'file_too_large');
});

test('acceptance #3: library isolation between users', async () => {
  const list = await bob.get('/api/books');
  assert.equal(list.data.length, 0);
  for (const [m, u] of [
    ['GET', `/api/books/${epubId}`],
    ['GET', `/api/books/${epubId}/file`],
    ['GET', `/api/books/${epubId}/content?from=0&count=10`],
    ['GET', `/api/books/${epubId}/progress`],
    ['GET', `/api/books/${epubId}/cover`],
    ['PUT', `/api/books/${epubId}/progress`],
    ['PATCH', `/api/books/${epubId}`],
    ['DELETE', `/api/books/${epubId}`],
  ]) {
    const r = await bob.req(m, u, { body: m === 'GET' ? undefined : { wordIndex: 1, title: 'x' } });
    assert.ok(r.status === 404 || r.status === 403, `${m} ${u} → ${r.status}`);
  }
  assert.equal((await bob.get('/api/admin/users')).status, 403);
  assert.equal((await bob.get(`/api/admin/users/${(await alice.get('/api/me')).data.user.id}/books`)).status, 403);
  // Still there for alice.
  assert.equal((await alice.get(`/api/books/${epubId}`)).status, 200);
});

test('progress: saved per user, opens at server position, stale offline replays rejected (FR-PRG-*)', async () => {
  const r = await alice.put(`/api/books/${epubId}/progress`, { wordIndex: 15, chapterTitle: 'Chapter One', timeReadMs: 60000, wordsRead: 300 });
  assert.equal(r.status, 200);
  assert.equal(r.data.wordIndex, 15);
  assert.ok(r.data.percent > 0);
  const base = r.data.updatedAt;
  // Another device moves on.
  const desktop = new Client(srv.base);
  await desktop.login('alice', 'alice-password-1');
  const g = await desktop.get(`/api/books/${epubId}/progress`);
  assert.equal(g.data.wordIndex, 15);
  await new Promise((r) => setTimeout(r, 5));
  const r2 = await desktop.put(`/api/books/${epubId}/progress`, { wordIndex: 30 });
  assert.ok(r2.data.updatedAt > base);
  // An old offline update from the phone is rejected.
  const stale = await alice.put(`/api/books/${epubId}/progress`, { wordIndex: 20, replay: true, baseUpdatedAt: base });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.progress.wordIndex, 30);
  // Stats accumulate.
  const list = await alice.get('/api/books');
  const b = list.data.find((x) => x.id === epubId);
  assert.equal(b.progress.wordIndex, 30);
  assert.equal(b.progress.averageWpm, 300);
  // Library shows progress and last-read date.
  assert.ok(b.progress.updatedAt > 0);
  // Finished flag.
  const f = await alice.put(`/api/books/${epubId}/progress`, { finished: true });
  assert.equal(f.data.finished, true);
});

test('book edit, tags, cover replace, download, bookmarks', async () => {
  const e = await alice.patch(`/api/books/${epubId}`, { title: '  New Title ', author: 'Someone', tags: ['fiction', 'fiction', 'fav'] });
  assert.equal(e.data.title, 'New Title');
  assert.deepEqual(e.data.tags, ['fiction', 'fav']);
  assert.equal((await alice.patch(`/api/books/${epubId}`, { title: '' })).status, 400);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a50000000049454e44ae426082', 'hex');
  const form = new FormData();
  form.append('cover', new Blob([png]), 'c.png');
  const c = await alice.req('PUT', `/api/books/${epubId}/cover`, { form });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  const cov = await alice.get(`/api/books/${epubId}/cover`);
  assert.equal(cov.headers.get('content-type'), 'image/png');
  const dl = await alice.get(`/api/books/${epubId}/file`);
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-disposition'), /attachment/);
  assert.equal(dl.data.subarray(0, 2).toString(), 'PK');
  const bm = await alice.post(`/api/books/${epubId}/bookmarks`, { wordIndex: 5, note: 'hi' });
  assert.equal(bm.status, 201);
  assert.equal((await alice.get(`/api/books/${epubId}/bookmarks`)).data.length, 1);
  assert.equal((await alice.del(`/api/books/${epubId}/bookmarks/${bm.data.id}`)).status, 200);
});

test('acceptance #4: admin manages another user’s library and it is audited', async () => {
  const bobId = (await bob.get('/api/me')).data.user.id;
  const up = await admin.upload(`/api/admin/users/${bobId}/books`, makeEpub({ title: 'Admin Upload' }), 'gift.epub');
  assert.equal(up.status, 201);
  const bookId = up.data.books[0].id;
  await waitReady(bob, bookId);
  assert.equal((await bob.get('/api/books')).data.length, 1);
  await bob.put(`/api/books/${bookId}/progress`, { wordIndex: 10 });
  const view = await admin.get(`/api/admin/users/${bobId}/books`);
  assert.equal(view.data.books[0].progress.wordIndex, 10);
  assert.equal((await admin.del(`/api/admin/users/${bobId}/books/${bookId}/progress`)).status, 200);
  assert.equal((await bob.get(`/api/books/${bookId}/progress`)).data, null);
  const edit = await admin.patch(`/api/books/${bookId}`, { title: 'Renamed by admin' });
  assert.equal(edit.status, 200);
  assert.equal((await admin.del(`/api/admin/users/${bobId}/books/${bookId}`)).status, 200);
  assert.equal((await bob.get('/api/books')).data.length, 0);
  const audit = await admin.get('/api/admin/audit');
  const actions = audit.data.map((a) => a.action);
  for (const a of ['book.upload', 'progress.reset', 'book.update', 'book.delete', 'user.create']) assert.ok(actions.includes(a), a);
  assert.ok(audit.data.every((a) => a.actorUsername === 'admin'));
});

test('admin user management: list, quota, disable ends sessions, reset password, last admin protected', async () => {
  const list = await admin.get('/api/admin/users');
  const a = list.data.find((u) => u.username === 'alice');
  assert.equal(a.bookCount, 3);
  assert.ok(a.storageUsedBytes > 0);
  assert.ok('lastLoginAt' in a && 'createdAt' in a && 'status' in a);
  // Quota.
  await admin.patch(`/api/admin/users/${a.id}`, { storageQuotaBytes: 10 });
  const q = await alice.upload('/api/books', makeEpub(), 'q.epub');
  assert.equal(q.status, 413);
  assert.equal(q.data.errors[0].error, 'quota_exceeded');
  await admin.patch(`/api/admin/users/${a.id}`, { storageQuotaBytes: null });
  // Disable → sessions end at once.
  await admin.patch(`/api/admin/users/${a.id}`, { status: 'disabled' });
  assert.equal((await alice.get('/api/me')).status, 401);
  assert.equal((await alice.login('alice', 'alice-password-1')).data.error, 'account_disabled');
  await admin.patch(`/api/admin/users/${a.id}`, { status: 'active' });
  // Reset password → must change at next sign-in.
  await admin.post(`/api/admin/users/${a.id}/reset-password`, { password: 'reset-password-99' });
  const l = await alice.login('alice', 'reset-password-99');
  assert.equal(l.data.user.mustChangePassword, true);
  await alice.patch('/api/me/password', { currentPassword: 'reset-password-99', newPassword: 'alice-password-2' });
  // Last admin cannot be demoted, disabled or deleted.
  const me = (await admin.get('/api/me')).data.user;
  assert.equal((await admin.patch(`/api/admin/users/${me.id}`, { role: 'user' })).data.error, 'last_admin');
  assert.equal((await admin.patch(`/api/admin/users/${me.id}`, { status: 'disabled' })).data.error, 'last_admin');
  assert.equal((await admin.del(`/api/admin/users/${me.id}`)).status, 409);
  // Rename.
  const rn = await admin.patch(`/api/admin/users/${a.id}`, { username: 'alice2' });
  assert.equal(rn.data.username, 'alice2');
  await admin.patch(`/api/admin/users/${a.id}`, { username: 'alice' });
});

test('delete user: transfer books to another user', async () => {
  const tmp = await admin.post('/api/admin/users', { username: 'temp', password: 'temp-password-1', mustChangePassword: false });
  const c = new Client(srv.base);
  await c.login('temp', 'temp-password-1');
  const up = await c.upload('/api/books', makeEpub({ title: 'Transfer me' }), 't.epub');
  await waitReady(c, up.data.books[0].id);
  const bobId = (await bob.get('/api/me')).data.user.id;
  const del = await admin.del(`/api/admin/users/${tmp.data.id}`, { books: 'transfer', transferTo: bobId });
  assert.equal(del.status, 200);
  assert.equal((await c.get('/api/me')).status, 401);
  const bobBooks = await bob.get('/api/books');
  assert.equal(bobBooks.data[0].title, 'Transfer me');
  const users = (await admin.get('/api/admin/users')).data.map((u) => u.username);
  assert.ok(!users.includes('temp'));
});

test('sessions: list and sign out other devices; sign out ends the session (FR-AUTH-04/09)', async () => {
  const other = new Client(srv.base);
  await other.login('bob', 'bob-password-12', false);
  const list = await bob.get('/api/me/sessions');
  assert.ok(list.data.length >= 2);
  const o = list.data.find((s) => !s.current);
  assert.equal((await bob.del(`/api/me/sessions/${o.id}`)).status, 200);
  assert.equal((await other.get('/api/me')).status, 401);
  const tmp = new Client(srv.base);
  await tmp.login('bob', 'bob-password-12');
  const cookie = tmp.cookie;
  await tmp.post('/api/auth/logout');
  tmp.cookie = cookie; // replaying the old cookie must not work
  assert.equal((await tmp.get('/api/me')).status, 401);
});

test('sign-in is rate limited per username (FR-AUTH-06)', async () => {
  const c = new Client(srv.base);
  for (let i = 0; i < 5; i++) assert.equal((await c.login('bob', 'wrong-password')).status, 401);
  const locked = await c.login('bob', 'bob-password-12');
  assert.equal(locked.status, 429);
  assert.ok(Number(locked.headers.get('retry-after')) > 0);
  srv.app.limiter.entries.clear();
});

test('deleting a book deletes its progress and files (FR-LIB-11)', async () => {
  const r = await alice.del(`/api/books/${pdfId}`);
  assert.equal(r.status, 200);
  assert.equal((await alice.get(`/api/books/${pdfId}`)).status, 404);
  const fs = await import('node:fs');
  assert.equal(fs.existsSync(`${srv.dataDir}/books/${pdfId}`), false);
});

test('acceptance #12: data survives a restart', async () => {
  await srv.app.close();
  const again = await startServer({ dataDir: srv.dataDir });
  srv = again;
  const c = new Client(again.base);
  const l = await c.login('alice', 'alice-password-2');
  assert.equal(l.status, 200);
  const books = await c.get('/api/books');
  const e = books.data.find((b) => b.id === epubId);
  assert.equal(e.progress.wordIndex, 30);
  assert.equal((await c.get(`/api/books/${epubId}/content?from=0&count=5`)).data.tokens.length, 5);
});
