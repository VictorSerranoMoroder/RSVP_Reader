/** Accept both camelCase and snake_case keys in JSON bodies (the v1.1 API outline uses snake_case). */
export function snakeBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  const out = {};
  for (const [k, v] of Object.entries(body)) out[k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)] = v;
  return out;
}
