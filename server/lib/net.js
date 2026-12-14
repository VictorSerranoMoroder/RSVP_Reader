import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import dns from 'node:dns';
import zlib from 'node:zlib';
import fs from 'node:fs';
import crypto from 'node:crypto';

/**
 * Outbound HTTP for Calibre and article fetches, with SSRF protection
 * (FR-ART-12, FR-CAL-07).
 *
 * Every host name is resolved by our own `lookup`, which checks each address
 * against the policy *before* the socket connects, and the socket then
 * connects to exactly the address that was checked, so DNS rebinding can't
 * slip a different address in. IP-literal hosts (which Node never passes to
 * `lookup`) are checked up front. Redirects go through the same checks.
 */

export class NetError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

export const ADDRESS_NOT_ALLOWED = 'Address not allowed';

// ---------------------------------------------------------------------------
// Address classification

function blockList(entries) {
  const bl = new net.BlockList();
  for (const e of entries) {
    const [addr, prefix] = e.split('/');
    const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4';
    bl.addSubnet(addr, Number(prefix), type);
  }
  return bl;
}

const RANGES = {
  unspecified: blockList(['0.0.0.0/8', '::/128']),
  loopback: blockList(['127.0.0.0/8', '::1/128']),
  private: blockList(['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']),
  linklocal: blockList(['169.254.0.0/16', 'fe80::/10']),
  cgnat: blockList(['100.64.0.0/10']),
  multicast: blockList(['224.0.0.0/4', 'ff00::/8']),
  ula: blockList(['fc00::/7', 'fec0::/10']),
  reserved: blockList([
    '192.0.0.0/24', '192.0.2.0/24', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '240.0.0.0/4',
    '2001:db8::/32', '100::/64',
  ]),
};

/** The IPv4 address embedded in an IPv4-mapped / NAT64 / compatible IPv6 address, if any. */
function embeddedV4(ip) {
  const m = /^(?:::ffff:(?:0:)?|64:ff9b::|::)(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (m) return m[1];
  // Hex form: ::ffff:7f00:1
  const h = /^(?:::ffff:(?:0:)?|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (h) {
    const a = parseInt(h[1], 16);
    const b = parseInt(h[2], 16);
    return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  return null;
}

/** Category of an IP address: 'public' or the name of the special range it is in. */
export function classifyIp(ip) {
  let addr = String(ip).replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const v4 = net.isIPv6(addr) ? embeddedV4(addr) : null;
  if (v4) addr = v4;
  const type = net.isIPv6(addr) ? 'ipv6' : net.isIPv4(addr) ? 'ipv4' : null;
  if (!type) return 'invalid';
  for (const [name, bl] of Object.entries(RANGES)) if (bl.check(addr, type)) return name;
  if (type === 'ipv4' && addr === '255.255.255.255') return 'reserved';
  return 'public';
}

let localAddrCache = null;
function localAddresses() {
  if (localAddrCache && Date.now() - localAddrCache.at < 60_000) return localAddrCache.set;
  const set = new Set();
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) set.add(i.address.replace(/%.*$/, ''));
  localAddrCache = { at: Date.now(), set };
  return set;
}

function cidrMatch(ip, entry) {
  const [addr, prefix] = entry.split('/');
  if (!net.isIP(addr)) return false;
  const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4';
  const ipType = net.isIPv6(ip) ? 'ipv6' : 'ipv4';
  if (type !== ipType) return false;
  if (prefix === undefined) return ip === addr;
  const bl = new net.BlockList();
  bl.addSubnet(addr, Number(prefix), type);
  return bl.check(ip, type);
}

/**
 * Policies:
 *  - article: only public addresses, except allowlisted hosts / CIDRs
 *    (ARTICLE_FETCH_ALLOWLIST). The app's own addresses are never allowed.
 *  - calibre: private addresses are fine (FR-CAL-07). Loopback (the app's own
 *    host) only for connections created by an admin.
 */
export function articlePolicy({ allowlist = [], ownPort } = {}) {
  const hosts = allowlist.filter((e) => !net.isIP(e.split('/')[0])).map((h) => h.toLowerCase());
  const cidrs = allowlist.filter((e) => net.isIP(e.split('/')[0]));
  return {
    name: 'article',
    check(ip, hostname, port) {
      const plain = String(ip).replace(/%.*$/, '');
      const own = localAddresses().has(plain);
      const cat = classifyIp(plain);
      if (cat === 'invalid' || cat === 'unspecified') return false;
      if (hosts.includes(String(hostname || '').toLowerCase()) || cidrs.some((c) => cidrMatch(plain, c))) {
        // Even allowlisted, never the app's own port on its own host.
        return !(ownPort && (own || cat === 'loopback') && port === ownPort);
      }
      if (own) return false;
      return cat === 'public';
    },
  };
}

export function calibrePolicy({ allowLoopback }) {
  return {
    name: 'calibre',
    check(ip) {
      const plain = String(ip).replace(/%.*$/, '');
      const cat = classifyIp(plain);
      if (cat === 'invalid' || cat === 'multicast') return false;
      if (allowLoopback) return true;
      if (cat === 'loopback' || cat === 'unspecified' || cat === 'linklocal') return false;
      return !localAddresses().has(plain);
    },
  };
}

// ---------------------------------------------------------------------------
// Guarded DNS lookup

async function defaultResolve(hostname) {
  return dns.promises.lookup(hostname, { all: true, verbatim: true });
}

/** Resolve `hostname` and check every address. Returns the list of allowed addresses. */
export async function resolveChecked(hostname, policy, resolve = defaultResolve, port) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (!policy.check(host, host, port)) throw new NetError('address_not_allowed', ADDRESS_NOT_ALLOWED);
    return [{ address: host, family: net.isIPv6(host) ? 6 : 4 }];
  }
  let addrs;
  try {
    addrs = await resolve(host);
  } catch (err) {
    throw new NetError('cannot_reach', `Cannot resolve host ${host}`, { cause: err });
  }
  if (!addrs?.length) throw new NetError('cannot_reach', `Cannot resolve host ${host}`);
  // Reject if *any* address is disallowed, so round-robin answers can't mix in internal ones.
  for (const a of addrs) {
    if (!policy.check(a.address, host, port)) throw new NetError('address_not_allowed', ADDRESS_NOT_ALLOWED);
  }
  return addrs;
}

function makeLookup(policy, resolve, port) {
  return (hostname, options, cb) => {
    if (typeof options === 'function') {
      cb = options;
      options = {};
    }
    resolveChecked(hostname, policy, resolve ?? defaultResolve, port).then(
      (addrs) => {
        let list = addrs;
        if (options.family === 4 || options.family === 6) list = addrs.filter((a) => a.family === options.family);
        if (!list.length) return cb(new NetError('cannot_reach', `No usable address for ${hostname}`));
        if (options.all) cb(null, list.map((a) => ({ address: a.address, family: a.family })));
        else cb(null, list[0].address, list[0].family);
      },
      (err) => cb(err),
    );
  };
}

// ---------------------------------------------------------------------------
// HTTP authentication (Basic and Digest, FR-CAL-06)

function parseChallenge(header) {
  if (!header) return null;
  const h = Array.isArray(header) ? header.join(', ') : header;
  const m = /^\s*(\w+)\s*(.*)$/s.exec(h);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  const params = {};
  const re = /(\w+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]*))/g;
  let p;
  while ((p = re.exec(m[2]))) params[p[1].toLowerCase()] = p[2] !== undefined ? p[2].replace(/\\(.)/g, '$1') : p[3];
  return { scheme, params };
}

function hashFn(algorithm) {
  const a = String(algorithm || 'MD5').toUpperCase().replace(/-SESS$/, '');
  const name = a === 'SHA-256' ? 'sha256' : a === 'SHA-512-256' ? 'sha512-256' : 'md5';
  return (s) => crypto.createHash(name).update(s).digest('hex');
}

function digestHeader(auth, method, uri) {
  const c = auth.challenge.params;
  const H = hashFn(c.algorithm);
  auth.nc = (auth.nc || 0) + 1;
  const nc = auth.nc.toString(16).padStart(8, '0');
  const cnonce = crypto.randomBytes(8).toString('hex');
  let ha1 = H(`${auth.username}:${c.realm}:${auth.password}`);
  if (/-sess$/i.test(c.algorithm || '')) ha1 = H(`${ha1}:${c.nonce}:${cnonce}`);
  const ha2 = H(`${method}:${uri}`);
  const qop = c.qop ? (c.qop.split(',').map((s) => s.trim()).includes('auth') ? 'auth' : null) : null;
  const response = qop ? H(`${ha1}:${c.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : H(`${ha1}:${c.nonce}:${ha2}`);
  const q = (s) => String(s).replace(/(["\\])/g, '\\$1');
  const parts = [
    `username="${q(auth.username)}"`,
    `realm="${q(c.realm ?? '')}"`,
    `nonce="${q(c.nonce ?? '')}"`,
    `uri="${q(uri)}"`,
    `response="${response}"`,
  ];
  if (c.algorithm) parts.push(`algorithm=${c.algorithm}`);
  if (qop) parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
  if (c.opaque !== undefined) parts.push(`opaque="${q(c.opaque)}"`);
  return `Digest ${parts.join(', ')}`;
}

function authHeader(auth, method, uri) {
  if (!auth?.username) return null;
  if (auth.challenge?.scheme === 'digest') return digestHeader(auth, method, uri);
  const useBasic = auth.type === 'basic' || auth.challenge?.scheme === 'basic';
  if (useBasic) return 'Basic ' + Buffer.from(`${auth.username}:${auth.password ?? ''}`).toString('base64');
  return null; // auto/digest without a challenge yet: wait for the 401
}

// ---------------------------------------------------------------------------
// Requests

const TLS_CODES = new Set([
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_GET_ISSUER_CERT', 'CERT_NOT_YET_VALID', 'CERT_UNTRUSTED',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'EPROTO', 'ERR_SSL_WRONG_VERSION_NUMBER',
]);

function mapError(err) {
  if (err instanceof NetError) return err;
  const code = err?.code || '';
  if (TLS_CODES.has(code) || code.startsWith('ERR_TLS') || code.startsWith('ERR_SSL') || /certificate|SSL|TLS/i.test(err?.message || '')) {
    return new NetError('tls_error', `TLS error: ${err.message}`);
  }
  if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'EPIPE', 'ENETDOWN', 'EADDRNOTAVAIL'].includes(code)) {
    return new NetError('cannot_reach', `Cannot reach host (${code})`);
  }
  if (err?.cause instanceof NetError) return err.cause;
  return new NetError('cannot_reach', `Request failed: ${err?.message || err}`);
}

/**
 * One HTTP request with redirects, an overall timeout, a response size cap,
 * decompression and optional Basic/Digest auth. Resolves to
 * { status, headers, body (Buffer, or null with toFile), url, size }.
 */
export async function httpRequest(url, opts = {}) {
  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 15_000,
    maxBytes = 10 * 1024 * 1024,
    maxRedirects = 5,
    policy,
    resolve,
    verifyTls = true,
    auth = null,
    toFile = null,
    userAgent = 'RSVPReader/1.1 (+self-hosted)',
  } = opts;
  if (!policy) throw new Error('httpRequest needs a policy');
  const deadline = Date.now() + timeoutMs;
  let current;
  try {
    current = new URL(url);
  } catch {
    throw new NetError('bad_url', 'Invalid URL');
  }
  let redirects = 0;
  let authRetries = 0;
  let curMethod = method;
  let curBody = body;
  const origin = current.origin;
  for (;;) {
    if (!['http:', 'https:'].includes(current.protocol)) throw new NetError('bad_url', 'Only http and https URLs are allowed');
    if (current.username || current.password) throw new NetError('bad_url', 'URLs with credentials are not allowed');
    const host = current.hostname.replace(/^\[|\]$/g, '');
    const port = Number(current.port) || (current.protocol === 'https:' ? 443 : 80);
    if (net.isIP(host)) await resolveChecked(host, policy, resolve, port);
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new NetError('timeout', 'The request timed out');
    const sameOrigin = current.origin === origin;
    const h = { 'User-Agent': userAgent, 'Accept-Encoding': 'gzip, deflate, br', ...headers };
    const uri = current.pathname + current.search;
    const ah = sameOrigin ? authHeader(auth, curMethod, uri) : null;
    if (ah) h.Authorization = ah;
    let payload = curBody;
    if (payload !== undefined && payload !== null && !Buffer.isBuffer(payload) && typeof payload !== 'string') {
      payload = JSON.stringify(payload);
      h['Content-Type'] = 'application/json';
    }
    if (payload !== undefined && payload !== null) h['Content-Length'] = Buffer.byteLength(payload);
    const res = await rawRequest(current, { method: curMethod, headers: h, payload, policy, resolve, port, verifyTls, remaining, maxBytes, toFile });
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      if (++redirects > maxRedirects) throw new NetError('too_many_redirects', 'Too many redirects');
      let next;
      try {
        next = new URL(res.headers.location, current);
      } catch {
        throw new NetError('bad_url', 'Invalid redirect');
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && curMethod === 'POST')) {
        curMethod = 'GET';
        curBody = undefined;
      }
      current = next;
      continue;
    }
    if (res.status === 401 && auth?.username && sameOrigin && authRetries < 2) {
      const ch = parseChallenge(res.headers['www-authenticate']);
      const usable = ch && (ch.scheme === 'digest' || ch.scheme === 'basic');
      const stale = ch?.params?.stale === 'true';
      // Retry when we have not answered this challenge yet (or the nonce went stale).
      if (usable && (!ah || stale || (ch.scheme === 'digest' && auth.challenge?.params?.nonce !== ch.params.nonce))) {
        auth.challenge = ch;
        auth.nc = 0;
        authRetries++;
        continue;
      }
    }
    return { ...res, url: current.toString() };
  }
}

function rawRequest(url, { method, headers, payload, policy, resolve, port, verifyTls, remaining, maxBytes, toFile }) {
  return new Promise((resolveP, rejectP) => {
    const mod = url.protocol === 'https:' ? https : http;
    let settled = false;
    let out = null;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        if (out) out.destroy();
        if (toFile) fs.rm(toFile, { force: true }, () => {});
        rejectP(err);
      } else resolveP(val);
    };
    const req = mod.request(
      url,
      {
        method,
        headers,
        lookup: makeLookup(policy, resolve, port),
        agent: false,
        rejectUnauthorized: verifyTls,
        servername: net.isIP(url.hostname.replace(/^\[|\]$/g, '')) ? undefined : url.hostname,
      },
      (res) => {
        const status = res.statusCode;
        const hdrs = res.headers;
        if ([301, 302, 303, 307, 308].includes(status) || status === 401) {
          res.resume();
          res.on('end', () => finish(null, { status, headers: hdrs, body: Buffer.alloc(0), size: 0 }));
          res.on('error', (e) => finish(mapError(e)));
          return;
        }
        const declared = Number(hdrs['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) {
          req.destroy();
          return finish(new NetError('too_large', 'The response is too large', { maxBytes }));
        }
        let stream = res;
        const enc = String(hdrs['content-encoding'] || '').toLowerCase();
        if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip());
        else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
        else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
        if (stream !== res) res.on('error', (e) => finish(mapError(e)));
        let size = 0;
        const chunks = [];
        if (toFile) out = fs.createWriteStream(toFile, { mode: 0o640 });
        stream.on('data', (c) => {
          size += c.length;
          if (size > maxBytes) {
            req.destroy();
            stream.destroy();
            return finish(new NetError('too_large', 'The response is too large', { maxBytes }));
          }
          if (out) {
            if (!out.write(c)) {
              stream.pause();
              out.once('drain', () => stream.resume());
            }
          } else chunks.push(c);
        });
        stream.on('end', () => {
          if (settled) return;
          const done = () => finish(null, { status, headers: hdrs, body: out ? null : Buffer.concat(chunks), size });
          if (out) out.end(done);
          else done();
        });
        stream.on('error', (e) => finish(new NetError('bad_response', `Could not read the response: ${e.message}`)));
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      finish(new NetError('timeout', 'The request timed out'));
    }, remaining);
    req.on('error', (e) => finish(mapError(e)));
    if (payload !== undefined && payload !== null) req.write(payload);
    req.end();
  });
}

/** Content type without parameters, lower-case. */
export function mediaType(headers) {
  return String(headers?.['content-type'] || '').split(';')[0].trim().toLowerCase();
}

export function charsetOf(headers) {
  const m = /charset\s*=\s*"?([\w.:-]+)/i.exec(String(headers?.['content-type'] || ''));
  return m ? m[1].toLowerCase() : null;
}
