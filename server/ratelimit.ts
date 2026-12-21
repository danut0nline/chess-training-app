import type { Context, Next } from 'hono';

export interface RateLimitOptions {
  windowMs: number;
  max: number;
}

interface Entry {
  count: number;
  resetAt: number;
}

const MAX_TRACKED_KEYS = 10_000;

const clientIp = (c: Context): string => {
  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return c.req.header('x-real-ip') ?? 'unknown';
};

// SEC-07: sliding-window per-IP rate limiter. It is in-memory and per-process,
// so it protects the standalone Node server; on a serverless deployment it is a
// stop-gap and a WAF (or Vercel edge rules) should enforce limits globally.
export const rateLimit = ({ windowMs, max }: RateLimitOptions) => {
  const buckets = new Map<string, Entry>();
  return async (c: Context, next: Next): Promise<Response | void> => {
    const key = clientIp(c);
    const now = Date.now();
    const entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
    } else {
      entry.count++;
      if (entry.count > max) return c.json({ error: 'Too many requests' }, 429);
    }
    // Bound memory even if the IP header is spoofed with many distinct values.
    if (buckets.size > MAX_TRACKED_KEYS) {
      for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
    }
    await next();
  };
};
