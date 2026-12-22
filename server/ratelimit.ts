import type { Context, Next } from 'hono';

export interface RateLimitOptions {
  windowMs: number;
  max: number;
}

interface Entry {
  count: number;
  resetAt: number;
}

export const MAX_TRACKED_KEYS = 10_000;

const clientIp = (c: Context): string => {
  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return c.req.header('x-real-ip') ?? 'unknown';
};

// SEC-07 / PERF-11: fixed-window per-IP rate limiter. Each key gets a counter
// that resets `windowMs` after its first request in the window, so a client can
// send up to `max` requests per window (and may briefly burst up to 2x across a
// window boundary). It is in-memory and per-process, so it protects the
// standalone Node server; on a serverless deployment it is a stop-gap and a WAF
// (or Vercel edge rules) should enforce limits globally.
export const rateLimit = ({ windowMs, max }: RateLimitOptions) => {
  const buckets = new Map<string, Entry>();
  return async (c: Context, next: Next): Promise<Response | void> => {
    const key = clientIp(c);
    const now = Date.now();
    const entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      // Evict the least-recently-used key at capacity so spoofed IP headers
      // cannot grow the map without bound.
      if (!entry && buckets.size >= MAX_TRACKED_KEYS) {
        const oldest = buckets.keys().next().value;
        if (oldest !== undefined) buckets.delete(oldest);
      }
      // Re-inserting moves the key to the most-recently-used end of the map.
      buckets.delete(key);
      buckets.set(key, { count: 1, resetAt: now + windowMs });
    } else {
      buckets.delete(key);
      buckets.set(key, entry);
      entry.count++;
      if (entry.count > max) return c.json({ error: 'Too many requests' }, 429);
    }
    await next();
  };
};
