import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const KEY_BYTES = 32;

// SEC-09: a token-encryption key must be exactly 32 bytes of base64. Short or
// otherwise non-conforming keys are rejected instead of being silently hashed
// into a usable AES-256 key.
export const isValidEncryptionKey = (key: string): boolean => {
  if (typeof key !== 'string' || key.length === 0) return false;
  const buf = Buffer.from(key, 'base64');
  return buf.length === KEY_BYTES;
};

const keyOf = (key: string): Buffer => {
  if (!isValidEncryptionKey(key)) throw new Error('TOKEN_ENCRYPTION_KEY must be a 32-byte base64 string');
  return Buffer.from(key, 'base64');
};

// AES-256-GCM, output format: base64(iv).base64(tag).base64(ciphertext)
export const encrypt = (plain: string, key: string): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyOf(key), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(b => b.toString('base64')).join('.');
};

export const decrypt = (value: string, key: string): string => {
  const [iv, tag, data] = value.split('.').map(s => Buffer.from(s, 'base64'));
  const decipher = createDecipheriv('aes-256-gcm', keyOf(key), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
};

export const randomToken = (): string => randomBytes(32).toString('base64url');

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export const pkceChallenge = (verifier: string): string =>
  createHash('sha256').update(verifier).digest('base64url');
