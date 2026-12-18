// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { decrypt, encrypt, pkceChallenge } from '../crypto.ts';
import { seededShuffle } from '../random.ts';

const KEY = 'dGVzdC1rZXktZm9yLXVuaXQtdGVzdHMtb25seS0xMjM0NTY3OA==';

describe('token encryption', () => {
  it('round-trips', () => {
    const secret = 'oauth-access-token';
    const encrypted = encrypt(secret, KEY);
    expect(encrypted).not.toContain(secret);
    expect(decrypt(encrypted, KEY)).toBe(secret);
  });
  it('uses a fresh IV per call', () => {
    expect(encrypt('x', KEY)).not.toBe(encrypt('x', KEY));
  });
  it('fails with the wrong key', () => {
    const encrypted = encrypt('x', KEY);
    expect(() => decrypt(encrypted, 'b3RoZXIta2V5')).toThrow();
  });
});

describe('pkce', () => {
  it('is deterministic and base64url', () => {
    const challenge = pkceChallenge('verifier');
    expect(challenge).toBe(pkceChallenge('verifier'));
    expect(challenge).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe('seededShuffle', () => {
  it('is deterministic for a seed and differs across seeds', () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f'];
    expect(seededShuffle(items, 'run:1')).toEqual(seededShuffle(items, 'run:1'));
    expect(seededShuffle(items, 'run:1')).not.toEqual(seededShuffle(items, 'run:2'));
    expect(seededShuffle(items, 'run:1').sort()).toEqual(items);
  });
});
