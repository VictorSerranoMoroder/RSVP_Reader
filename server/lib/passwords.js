import crypto from 'node:crypto';
import { promisify } from 'node:util';

const argon2 = promisify(crypto.argon2);

// OWASP recommended Argon2id baseline: m=19 MiB, t=2, p=1.
const PARAMS = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };

const b64 = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '');
const unb64 = (s) => Buffer.from(s, 'base64');

/** Hash a password with Argon2id and return a PHC-format string (FR-AUTH-02). */
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await argon2('argon2id', { message: password, nonce: salt, ...PARAMS });
  return `$argon2id$v=19$m=${PARAMS.memory},t=${PARAMS.passes},p=${PARAMS.parallelism}$${b64(salt)}$${b64(key)}`;
}

export async function verifyPassword(password, phc) {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/.exec(phc || '');
  if (!m) return false;
  const expected = unb64(m[5]);
  const key = await argon2('argon2id', {
    message: password,
    nonce: unb64(m[4]),
    memory: Number(m[1]),
    passes: Number(m[2]),
    parallelism: Number(m[3]),
    tagLength: expected.length,
  });
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

let dummyHash;
/** Run a verification anyway when the user does not exist, so timing does not reveal it. */
export async function verifyDummy(password) {
  dummyHash ??= await hashPassword('dummy-password-for-timing');
  await verifyPassword(password, dummyHash);
  return false;
}
