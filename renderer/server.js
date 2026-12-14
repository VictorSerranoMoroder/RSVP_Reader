// Optional renderer for JavaScript-built pages (FR-ART-15). Runs in its own
// container (docker compose --profile renderer). API:
//   POST /render { url, timeoutMs?, allowlist? } → { html, url }
// Every request Chromium makes goes through a local proxy that resolves the
// host, checks the address with the app's SSRF rules (FR-ART-12) and connects
// to exactly that address, so pages can't reach internal services.
import http from 'node:http';
import net from 'node:net';
import { chromium } from 'playwright-core';
import { articlePolicy, resolveChecked } from '../server/lib/net.js';

const PORT = Number(process.env.PORT || 3000);
const MAX_HTML = 20 * 1024 * 1024;
const BASE_ALLOW = (process.env.RENDERER_ALLOWLIST || '').split(',').map((s) => s.trim()).filter(Boolean);
let policy = articlePolicy({ allowlist: BASE_ALLOW });

// ---- Guarded forward proxy used by Chromium ----
const proxy = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url);
    const port = Number(u.port) || 80;
    const [addr] = await resolveChecked(u.hostname, policy, undefined, port);
    const up = http.request({ host: addr.address, port, method: req.method, path: u.pathname + u.search, headers: { ...req.headers, host: u.host } }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  } catch {
    res.writeHead(403, { 'X-Renderer-Blocked': '1', 'Content-Type': 'text/plain' });
    res.end('Address not allowed');
  }
});
proxy.on('connect', async (req, socket, head) => {
  try {
    const [host, p] = req.url.split(/:(?=\d+$)/);
    const port = Number(p) || 443;
    const [addr] = await resolveChecked(host.replace(/^\[|\]$/g, ''), policy, undefined, port);
    const up = net.connect(port, addr.address, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
  } catch {
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  }
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
const proxyUrl = `http://127.0.0.1:${proxy.address().port}`;

const browser = await chromium.launch({
  args: ['--disable-dev-shm-usage', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
  proxy: { server: proxyUrl, bypass: '<-loopback>' },
});

// One page at a time: keeps memory bounded and the per-request allowlist simple.
let chain = Promise.resolve();
function render(data) {
  const run = chain.then(() => {
    policy = articlePolicy({ allowlist: [...BASE_ALLOW, ...(Array.isArray(data.allowlist) ? data.allowlist : [])] });
    return renderPage(data);
  });
  chain = run.catch(() => {});
  return run;
}

async function renderPage({ url, timeoutMs = 15000 }) {
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http and https URLs');
  // Fresh context each time: no cookies or storage kept between fetches (FR-ART-16).
  const ctx = await browser.newContext({ userAgent: 'RSVPReader/1.1 (+self-hosted; renderer)', javaScriptEnabled: true, serviceWorkers: 'block' });
  try {
    const page = await ctx.newPage();
    await page.route('**/*', (route) => {
      const type = route.request().resourceType();
      if (['image', 'media', 'font'].includes(type)) return route.abort();
      return route.continue();
    });
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    if (!resp) throw new Error('No response');
    if (resp.headers()['x-renderer-blocked']) throw new Error('Address not allowed');
    if (resp.status() >= 400) throw new Error(`The site answered with HTTP ${resp.status()}`);
    await page.waitForLoadState('networkidle', { timeout: Math.min(5000, timeoutMs) }).catch(() => {});
    const html = await page.content();
    return { html: html.slice(0, MAX_HTML), url: page.url() };
  } finally {
    await ctx.close();
  }
}

http
  .createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/healthz') return res.end('ok');
    if (req.method !== 'POST' || req.url !== '/render') {
      res.writeHead(404);
      return res.end();
    }
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 100_000) req.destroy();
    });
    req.on('end', async () => {
      try {
        const data = JSON.parse(body || '{}');
        const out = await render(data);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'render_failed', message: String(err.message || err).slice(0, 300) }));
      }
    });
  })
  .listen(PORT, '0.0.0.0', () => console.log(JSON.stringify({ level: 'info', msg: `renderer listening on ${PORT}` })));

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    await browser.close().catch(() => {});
    process.exit(0);
  });
}
