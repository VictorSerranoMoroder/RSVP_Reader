import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { classifyIp, articlePolicy, calibrePolicy, resolveChecked, httpRequest } from '../server/lib/net.js';

let server;
let port;
const seen = [];

before(async () => {
  server = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/redirect') {
      res.writeHead(302, { Location: u.searchParams.get('to') });
      return res.end();
    }
    if (u.pathname === '/loop') {
      res.writeHead(302, { Location: `/loop?n=${Number(u.searchParams.get('n') || 0) + 1}` });
      return res.end();
    }
    if (u.pathname === '/big') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('x'.repeat(5000));
    }
    if (u.pathname === '/slow') return setTimeout(() => res.end('late'), 2000);
    if (u.pathname === '/digest') {
      const auth = req.headers.authorization || '';
      const realm = 'calibre';
      const nonce = 'abc123';
      if (auth.startsWith('Digest ')) {
        const p = Object.fromEntries([...auth.matchAll(/(\w+)="?([^",]*)"?/g)].map((m) => [m[1], m[2]]));
        const H = (s) => crypto.createHash('md5').update(s).digest('hex');
        const expected = H(`${H(`reader:${realm}:s3cret`)}:${nonce}:${p.nc}:${p.cnonce}:auth:${H(`GET:${p.uri}`)}`);
        if (p.response === expected) return res.end('{"ok":true}');
      }
      res.writeHead(401, { 'WWW-Authenticate': `Digest realm="${realm}", nonce="${nonce}", qop="auth", algorithm="MD5"` });
      return res.end();
    }
    if (u.pathname === '/basic') {
      if (req.headers.authorization === 'Basic ' + Buffer.from('reader:s3cret').toString('base64')) return res.end('{"ok":true}');
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'track=1' });
    res.end('<p>hello</p>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});

after(() => server.close());

const resolver = (map) => async (host) => {
  const v = map[host];
  if (!v) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
  return [].concat(v).map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
};

test('address classification', () => {
  const cases = {
    '127.0.0.1': 'loopback',
    '::1': 'loopback',
    '10.0.0.5': 'private',
    '172.20.1.1': 'private',
    '192.168.1.10': 'private',
    '169.254.169.254': 'linklocal',
    'fe80::1': 'linklocal',
    '100.64.0.1': 'cgnat',
    '224.0.0.1': 'multicast',
    'ff02::1': 'multicast',
    'fd12:3456::1': 'ula',
    '0.0.0.0': 'unspecified',
    '::ffff:127.0.0.1': 'loopback',
    '::ffff:7f00:1': 'loopback',
    '::ffff:a00:5': 'private',
    '93.184.216.34': 'public',
    '2606:4700::1111': 'public',
  };
  for (const [ip, cat] of Object.entries(cases)) assert.equal(classifyIp(ip), cat, ip);
});

test('acceptance #8: article fetches never reach internal addresses (FR-ART-12)', async () => {
  const policy = articlePolicy();
  for (const url of ['http://127.0.0.1/', 'http://localhost:8080/', 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.5/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://0.0.0.0/', 'http://100.64.1.1/', 'http://[fd00::1]/']) {
    await assert.rejects(httpRequest(url, { policy, timeoutMs: 2000 }), (e) => e.code === 'address_not_allowed' && e.message === 'Address not allowed', url);
  }
  // A DNS name pointing at an internal address, or mixing public and internal answers.
  const resolve = resolver({ 'evil.test': '127.0.0.1', 'mixed.test': ['93.184.216.34', '10.0.0.1'], 'meta.test': '169.254.169.254' });
  for (const host of ['evil.test', 'mixed.test', 'meta.test']) {
    await assert.rejects(resolveChecked(host, policy, resolve), /Address not allowed/);
  }
});

test('redirects are checked again on every hop (FR-ART-12)', async () => {
  const resolve = resolver({ 'site.test': '127.0.0.1', 'evil.test': '127.0.0.1' });
  const policy = articlePolicy({ allowlist: ['site.test'] });
  const base = `http://site.test:${port}`;
  const ok = await httpRequest(`${base}/page`, { policy, resolve });
  assert.equal(ok.status, 200);
  for (const to of [`http://127.0.0.1:${port}/page`, `http://evil.test:${port}/page`, 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/']) {
    await assert.rejects(httpRequest(`${base}/redirect?to=${encodeURIComponent(to)}`, { policy, resolve }), /Address not allowed/, to);
  }
  // CIDR entries in the allowlist work too.
  const cidr = articlePolicy({ allowlist: ['127.0.0.0/8'] });
  assert.equal((await httpRequest(`http://127.0.0.1:${port}/page`, { policy: cidr })).status, 200);
  // The app's own port is never allowed, even when allowlisted.
  const own = articlePolicy({ allowlist: ['127.0.0.0/8'], ownPort: port });
  await assert.rejects(httpRequest(`http://127.0.0.1:${port}/page`, { policy: own }), /Address not allowed/);
});

test('limits: redirects, size, timeout, schemes; no cookies kept (FR-ART-11, FR-ART-16)', async () => {
  const policy = articlePolicy({ allowlist: ['127.0.0.1'] });
  const base = `http://127.0.0.1:${port}`;
  await assert.rejects(httpRequest(`${base}/loop`, { policy, maxRedirects: 5 }), (e) => e.code === 'too_many_redirects');
  await assert.rejects(httpRequest(`${base}/big`, { policy, maxBytes: 1000 }), (e) => e.code === 'too_large');
  await assert.rejects(httpRequest(`${base}/slow`, { policy, timeoutMs: 300 }), (e) => e.code === 'timeout');
  await assert.rejects(httpRequest('ftp://example.com/', { policy }), (e) => e.code === 'bad_url');
  await assert.rejects(httpRequest(`${base}/redirect?to=${encodeURIComponent('file:///etc/passwd')}`, { policy }), (e) => e.code === 'bad_url');
  seen.length = 0;
  await httpRequest(`${base}/page`, { policy });
  await httpRequest(`${base}/page`, { policy });
  assert.ok(seen.every((r) => !r.headers.cookie && !r.headers.authorization));
  assert.match(seen[0].headers['user-agent'], /^RSVPReader\/1\.1/);
});

test('Calibre connections: private addresses OK, loopback only for admins; Basic and Digest auth (FR-CAL-06, FR-CAL-07)', async () => {
  const user = calibrePolicy({ allowLoopback: false });
  const admin = calibrePolicy({ allowLoopback: true });
  assert.equal(user.check('192.168.1.20'), true);
  assert.equal(user.check('10.1.2.3'), true);
  assert.equal(user.check('127.0.0.1'), false);
  assert.equal(admin.check('127.0.0.1'), true);
  const base = `http://127.0.0.1:${port}`;
  const digest = await httpRequest(`${base}/digest`, { policy: admin, auth: { username: 'reader', password: 's3cret', type: 'auto' } });
  assert.equal(digest.status, 200);
  const bad = await httpRequest(`${base}/digest`, { policy: admin, auth: { username: 'reader', password: 'wrong', type: 'auto' } });
  assert.equal(bad.status, 401);
  const basic = await httpRequest(`${base}/basic`, { policy: admin, auth: { username: 'reader', password: 's3cret', type: 'auto' } });
  assert.equal(basic.status, 200);
  // Credentials are never sent to another origin after a redirect.
  seen.length = 0;
  await httpRequest(`${base}/redirect?to=${encodeURIComponent(`http://localhost:${port}/page`)}`, { policy: admin, auth: { username: 'reader', password: 's3cret', type: 'basic' } });
  assert.equal(seen[1].headers.authorization, undefined);
});
