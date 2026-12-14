import crypto from 'node:crypto';
import { HttpError } from './errors.js';

/**
 * Encryption of stored credentials (FR-CAL-05): AES-256-GCM with a key from
 * ENCRYPTION_KEY (32 bytes, base64). Stored form: "v1:" + base64(iv|tag|ciphertext).
 */
function keyOf(config) {
  if (!config.encryptionKey) {
    throw new HttpError(
      500,
      'encryption_key_missing',
      'ENCRYPTION_KEY is not set on the server, so passwords cannot be stored. Ask your administrator to set it.',
    );
  }
  return Buffer.from(config.encryptionKey, 'base64');
}

export function encryptSecret(config, plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyOf(config), iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return 'v1:' + Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64');
}

export function decryptSecret(config, stored) {
  if (!stored) return null;
  if (!stored.startsWith('v1:')) throw new Error('Unknown secret format');
  const raw = Buffer.from(stored.slice(3), 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyOf(config), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}
