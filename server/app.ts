import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { authRoutes } from './auth.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import type { Env } from './middleware.ts';
import { rateLimit } from './ratelimit.ts';
import { statsRoutes } from './stats.ts';
import { dailyPlanRoutes } from './dailyPlan.ts';
import { solveRoutes } from './solve.ts';
import { woodpeckerRoutes } from './woodpecker.ts';
import { reviewRoutes } from './review.ts';
import { hangingRoutes } from './hanging.ts';
import { ratingRoutes } from './rating.ts';

export interface AppDeps {
  db: Db;
  config: Config;
  fetch?: typeof fetch;
}

// SEC-05: a real Content Security Policy. `'unsafe-inline'` for styles is
// required because Snabbdom renders inline `style` attributes. `frame-ancestors`
// can only be expressed as an HTTP header, never via a meta tag.
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: https://lichess1.org; media-src https://lichess1.org; " +
  "connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; " +
  "frame-ancestors 'none'";

export function createApp({ db, config, fetch: fetchImpl }: AppDeps): Hono<Env> {
  const fetch = fetchImpl ?? globalThis.fetch;
  const app = new Hono<Env>();

  // SEC-05/SEC-06/SEC-15: security response headers on every response.
  app.use('*', async (c, next) => {
    await next();
    c.header('Content-Security-Policy', CSP);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (c.req.path.startsWith('/api/')) c.header('Cache-Control', 'no-store');
  });

  // CSRF guard: browsers only send this custom header same-origin (CORS is off).
  app.use('/api/*', async (c, next) => {
    const method = c.req.method;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && c.req.header('x-requested-with') !== 'fetch')
      return c.json({ error: 'Missing X-Requested-With header' }, 403);
    await next();
  });

  // SEC-07: throttle the unauthenticated OAuth endpoints, which otherwise let
  // any client grow `oauth_states` without credentials.
  const oauthLimiter = rateLimit({ windowMs: 60_000, max: 30 });
  app.use('/api/auth/login', oauthLimiter);
  app.use('/api/auth/callback', oauthLimiter);

  // Exercise generation is CPU-heavy and every hanging request writes rows,
  // so bound the drill API per client and cap the tiny JSON bodies it accepts.
  const hangingLimiter = rateLimit({ windowMs: 60_000, max: 120 });
  app.use('/api/hanging/*', hangingLimiter);
  app.use(
    '/api/hanging/*',
    bodyLimit({
      maxSize: 16 * 1024,
      onError: c => c.json({ error: 'Request body too large' }, 413),
    }),
  );

  // Daily-plan reads may lazily generate several chess exercises for a date.
  app.use('/api/daily-plan/*', rateLimit({ windowMs: 60_000, max: 60 }));
  app.use(
    '/api/daily-plan/*',
    bodyLimit({
      maxSize: 16 * 1024,
      onError: c => c.json({ error: 'Request body too large' }, 413),
    }),
  );
  // Blind puzzle runs fetch the matching full Lichess game on demand.
  app.use('/api/solve/*', rateLimit({ windowMs: 60_000, max: 120 }));

  app.get('/api/health', c => c.json({ ok: true }));
  app.route('/api/auth', authRoutes({ db, config, fetch }));
  app.route('/api/daily-plan', dailyPlanRoutes({ db, config, fetch }));
  app.route('/api/solve', solveRoutes({ db, config, fetch }));
  app.route('/api/woodpecker', woodpeckerRoutes({ db, config, fetch }));
  app.route('/api/review', reviewRoutes({ db, config, fetch }));
  app.route('/api/hanging', hangingRoutes({ db }));
  app.route('/api/rating', ratingRoutes({ db }));
  app.route('/api/stats', statsRoutes({ db, config, fetch }));
  return app;
}
