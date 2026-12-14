// URL handling for articles (FR-ART-07, FR-ART-10).

const TRACKING_PARAMS = [
  /^utm_/i, /^fbclid$/i, /^gclid$/i, /^dclid$/i, /^gbraid$/i, /^wbraid$/i, /^msclkid$/i, /^mc_cid$/i, /^mc_eid$/i,
  /^igshid$/i, /^yclid$/i, /^_hsenc$/i, /^_hsmi$/i, /^mkt_tok$/i, /^vero_id$/i, /^oly_enc_id$/i, /^oly_anon_id$/i,
  /^__s$/i, /^ref_src$/i, /^ref_url$/i, /^s_cid$/i, /^cmpid$/i, /^ncid$/i, /^sr_share$/i, /^at_medium$/i, /^at_campaign$/i,
];

/** Parse a user-supplied URL. Accepts bare hosts ("example.com/x"). Only http(s). */
export function parseUserUrl(input) {
  let s = String(input ?? '').trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s}`;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: 'scheme' };
  if (!u.hostname) return null;
  return { url: u };
}

/** Normalised form used to find duplicates: no tracking params, fragment, default port or trailing slash. */
export function normalizeUrl(input) {
  const u = new URL(String(input));
  u.hash = '';
  u.hostname = u.hostname.toLowerCase().replace(/\.$/, '');
  if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) u.port = '';
  u.username = '';
  u.password = '';
  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAMS.some((re) => re.test(k)));
  params.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  u.search = '';
  for (const [k, v] of params) u.searchParams.append(k, v);
  let out = u.toString();
  // http and https versions of a page are the same article.
  out = out.replace(/^http:/, 'https:');
  if (u.pathname !== '/' && out.endsWith('/') && !u.search) out = out.slice(0, -1);
  if (u.pathname.endsWith('/') && u.pathname !== '/' && u.search) out = out.replace(/\/\?/, '?');
  return out.replace(/^https:\/\/www\./, 'https://');
}

export function siteNameFromUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}
