// A small fake Calibre content server for tests: AJAX API, downloads, covers,
// Digest auth and progress-sync writes.
import http from 'node:http';
import crypto from 'node:crypto';
import { createCanvas } from '@napi-rs/canvas';

const AUTHORS = ['Ursula K. Le Guin', 'Iain M. Banks', 'Octavia E. Butler', 'Stanisław Lem', 'Ted Chiang', 'N. K. Jemisin', 'Terry Pratchett'];
const TAGS = ['fiction', 'science fiction', 'fantasy', 'essays', 'history'];

function cover(text) {
  const c = createCanvas(120, 180);
  const g = c.getContext('2d');
  g.fillStyle = '#884422';
  g.fillRect(0, 0, 120, 180);
  g.fillStyle = '#fff';
  g.fillText(text, 10, 90);
  return c.toBuffer('image/png');
}

/**
 * startCalibre({ count, username, password, files: { [id]: { EPUB?: Buffer, PDF?: Buffer } }, special: { [id]: partial metadata } })
 */
export async function startCalibre({ count = 10500, username = null, password = null, files = {}, special = {}, downloadDelayMs = 0 } = {}) {
  const books = new Map();
  for (let id = 1; id <= count; id++) {
    books.set(id, {
      title: `Book number ${id}`,
      authors: [AUTHORS[id % AUTHORS.length]],
      author_sort: AUTHORS[id % AUTHORS.length],
      series: id % 5 === 0 ? 'Long Series' : null,
      series_index: id % 5 === 0 ? id / 5 : 1,
      tags: [TAGS[id % TAGS.length]],
      formats: ['EPUB'],
      timestamp: new Date(Date.UTC(2020, 0, 1) + id * 3600_000).toISOString(),
      last_modified: new Date(Date.UTC(2021, 0, 1) + id * 3600_000).toISOString(),
      pubdate: '2001-05-01T00:00:00+00:00',
      comments: `<p>Description of book <b>${id}</b>.</p>`,
      languages: ['eng'],
      cover: `/get/cover/${id}/Main`,
      ...special[id],
    });
  }
  const state = { books, files, writes: [], requests: 0, nonce: crypto.randomBytes(8).toString('hex'), active: 0, maxActive: 0, downloadDelayMs };
  const H = (s) => crypto.createHash('md5').update(s).digest('hex');

  function authorized(req) {
    if (!username) return true;
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Digest ')) return false;
    const p = Object.fromEntries([...auth.matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)].map((m) => [m[1], m[2] ?? m[3]]));
    if (p.username !== username || p.nonce !== state.nonce) return false;
    const ha1 = H(`${username}:calibre:${password}`);
    const ha2 = H(`${req.method}:${p.uri}`);
    return p.response === H(`${ha1}:${p.nonce}:${p.nc}:${p.cnonce}:${p.qop}:${ha2}`);
  }

  function matches(b, query) {
    if (!query) return true;
    const terms = [...query.matchAll(/(\w+):"([^"]+)"|(\w+):(\S+)|"([^"]+)"|(\S+)/g)];
    return terms.every((m) => {
      const field = (m[1] || m[3] || '').toLowerCase();
      const value = (m[2] || m[4] || m[5] || m[6] || '').toLowerCase();
      const has = (s) => String(s || '').toLowerCase().includes(value);
      if (field === 'author' || field === 'authors') return b.authors.some(has);
      if (field === 'title') return has(b.title);
      if (field === 'tags' || field === 'tag') return b.tags.some(has);
      if (field === 'series') return has(b.series);
      return has(b.title) || b.authors.some(has) || b.tags.some(has) || has(b.series);
    });
  }

  const json = (res, data) => {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=UTF-8' });
    res.end(JSON.stringify(data));
  };

  const server = http.createServer((req, res) => {
    state.requests++;
    if (!authorized(req)) {
      res.writeHead(401, { 'WWW-Authenticate': `Digest realm="calibre", nonce="${state.nonce}", qop="auth", algorithm="MD5"` });
      return res.end();
    }
    const u = new URL(req.url, 'http://x');
    const parts = u.pathname.split('/').filter(Boolean);
    if (u.pathname === '/ajax/library-info') return json(res, { library_map: { Main: 'Main', Other: 'Other library' }, default_library: 'Main' });
    if (parts[0] === 'ajax' && parts[1] === 'search') {
      const query = u.searchParams.get('query') || '';
      const sort = u.searchParams.get('sort') || 'timestamp';
      const order = u.searchParams.get('sort_order') || 'desc';
      const key = sort === 'author_sort' ? 'author_sort' : sort;
      let ids = [...books.entries()].filter(([, b]) => matches(b, query)).map(([id]) => id);
      ids.sort((a, b) => {
        const x = books.get(a)[key] ?? '';
        const y = books.get(b)[key] ?? '';
        const c = String(Array.isArray(x) ? x[0] : x).localeCompare(String(Array.isArray(y) ? y[0] : y), 'en', { numeric: true });
        return order === 'asc' ? c : -c;
      });
      const offset = Number(u.searchParams.get('offset') || 0);
      const num = Number(u.searchParams.get('num') || 100);
      return json(res, { total_num: ids.length, offset, num, sort, sort_order: order, query, library_id: parts[2] || 'Main', book_ids: ids.slice(offset, offset + num) });
    }
    if (parts[0] === 'ajax' && parts[1] === 'books') {
      const out = {};
      for (const id of (u.searchParams.get('ids') || '').split(',').map(Number)) if (books.has(id)) out[id] = books.get(id);
      return json(res, out);
    }
    if (parts[0] === 'ajax' && parts[1] === 'field-metadata') return json(res, { '#read_progress': { datatype: 'int', name: 'Read progress' } });
    if (parts[0] === 'get' && (parts[1] === 'thumb' || parts[1] === 'cover')) {
      const id = Number(parts[2]);
      if (!books.has(id)) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(cover(String(id)));
    }
    if (parts[0] === 'get') {
      const fmt = parts[1].toUpperCase();
      const id = Number(parts[2]);
      const data = files[id]?.[fmt];
      if (!data || !books.get(id)?.formats.includes(fmt)) {
        res.writeHead(404);
        return res.end();
      }
      state.active++;
      state.maxActive = Math.max(state.maxActive, state.active);
      setTimeout(() => {
        state.active--;
        res.writeHead(200, { 'Content-Type': fmt === 'EPUB' ? 'application/epub+zip' : 'application/pdf', 'Content-Length': data.length });
        res.end(data);
      }, state.downloadDelayMs);
      return;
    }
    if (parts[0] === 'cdb' && parts[1] === 'set-fields' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        state.writes.push({ id: Number(parts[2]), library: parts[3], body: JSON.parse(body) });
        json(res, { ok: true });
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    port: server.address().port,
    state,
    close: () => new Promise((r) => server.close(r)),
  };
}
