// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Context, Next } from 'hono';
import { MAX_TRACKED_KEYS, rateLimit } from '../ratelimit.ts';

type Middleware = ReturnType<typeof rateLimit>;

const next: Next = async () => {};

const contextFor = (ip: string): Context =>
  ({
    req: {
      header: (name: string) => (name.toLowerCase() === 'x-forwarded-for' ? ip : undefined),
    },
    json: (body: unknown, status: number) => Response.json(body, { status }),
  }) as unknown as Context;

const hit = (middleware: Middleware, ip: string) => middleware(contextFor(ip), next);

describe('rateLimit', () => {
  it('allows requests up to the limit', async () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 3 });
    for (let i = 0; i < 3; i++) expect(await hit(limiter, '1.2.3.4')).toBeUndefined();
  });

  it('rejects requests over the limit with 429', async () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 2 });
    await hit(limiter, '1.2.3.4');
    await hit(limiter, '1.2.3.4');
    const response = await hit(limiter, '1.2.3.4');
    expect(response?.status).toBe(429);
    expect(await response?.json()).toEqual({ error: 'Too many requests' });
  });

  it('evicts the least-recently-used key when the map is at capacity', async () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 1 });
    for (let i = 0; i < MAX_TRACKED_KEYS; i++) {
      expect(await hit(limiter, `ip-${i}`)).toBeUndefined();
    }
    // A new key evicts ip-0, the oldest entry.
    expect(await hit(limiter, 'ip-extra')).toBeUndefined();
    // ip-0 starts a fresh bucket instead of being rejected as a repeat.
    expect(await hit(limiter, 'ip-0')).toBeUndefined();
  });

  it('keeps recently used keys when evicting', async () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 1 });
    for (let i = 0; i < MAX_TRACKED_KEYS; i++) await hit(limiter, `ip-${i}`);
    // A rejected repeat still marks ip-0 as recently used.
    expect((await hit(limiter, 'ip-0'))?.status).toBe(429);
    await hit(limiter, 'ip-extra');
    expect((await hit(limiter, 'ip-0'))?.status).toBe(429);
    // ip-1 was the least recently used key, so it is treated as fresh.
    expect(await hit(limiter, 'ip-1')).toBeUndefined();
  });
});
