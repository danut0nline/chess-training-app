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
import { attackedPiecesRoutes } from './attackedPieces.ts';
import { ratingRoutes } from './rating.ts';
import { endgameRoutes } from './endgame.ts';
import { tacticsRoutes } from './tacticsMetrics.ts';
import { lichessBatchRefreshRoutes } from './lichessBatchRefresh.ts';
import { chesscomRoutes } from './chesscom.ts';
import { mistakeRoutes } from './mistakes.ts';
import { lichessGamesRoutes } from './lichessGames.ts';
import { positionPlansRoutes } from './positionPlans.ts';
import {
  currentBatchRefreshHints,
  encodeBatchRefreshHints,
  runWithBatchRefreshContext,
} from './batchRefreshContext.ts';
import { CSP_HEADER } from '../shared/csp.ts';
import { repertoireRoutes } from './repertoire.ts';
import { repertoireTrainingRoutes } from './repertoireTraining.ts';
import { repertoireIncrementalRoutes, resumeOpeningGames } from './repertoireIncrementalRoutes.ts';

export interface AppDeps {
  db: Db;
  config: Config;
  fetch?: typeof fetch;
}

export function createApp({ db, config, fetch: fetchImpl }: AppDeps): Hono<Env> {
  const fetch = fetchImpl ?? globalThis.fetch;
  const app = new Hono<Env>();

  // SEC-05/SEC-06/SEC-15: security response headers on every response.
  app.use('*', async (c, next) => {
    await next();
    // SEC-05: the policy lives in `shared/csp.ts` so every delivery path agrees.
    c.header('Content-Security-Policy', CSP_HEADER);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (config.cookieSecure) c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (c.req.path.startsWith('/api/')) c.header('Cache-Control', 'no-store');
  });

  // CSRF guard: browsers only send this custom header same-origin (CORS is off).
  app.use('/api/*', async (c, next) => {
    const method = c.req.method;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && c.req.header('x-requested-with') !== 'fetch')
      return c.json({ error: 'Missing X-Requested-With header' }, 403);
    await next();
  });

  // Collect stale puzzle-cache refresh hints recorded by batch reads and expose
  // them to the browser so it can refresh in the background after the response.
  app.use('/api/*', async (c, next) => {
    await runWithBatchRefreshContext(async () => {
      await next();
      const hints = currentBatchRefreshHints();
      if (hints.length && !c.res.headers.has('X-Lichess-Batch-Refresh')) {
        c.header('X-Lichess-Batch-Refresh', encodeBatchRefreshHints(hints));
      }
    });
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

  // Attacked-pieces drill: same shape as hanging (CPU generation + per-click writes).
  const attackedLimiter = rateLimit({ windowMs: 60_000, max: 240 });
  app.use('/api/attacked-pieces/*', attackedLimiter);
  app.use(
    '/api/attacked-pieces/*',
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
  app.use('/api/endgame/*', rateLimit({ windowMs: 60_000, max: 60 }));
  app.use(
    '/api/endgame/*',
    bodyLimit({
      maxSize: 2 * 1024,
      onError: c => c.json({ error: 'Request body too large' }, 413),
    }),
  );

  app.use('/api/lichess-batch/*', rateLimit({ windowMs: 60_000, max: 60 }));

  // Chess.com import: browser fetches chess.com, then posts normalized games.
  app.use('/api/chesscom/*', rateLimit({ windowMs: 60_000, max: 30 }));
  app.use(
    '/api/chesscom/*',
    bodyLimit({
      maxSize: 1024 * 1024,
      onError: c => c.json({ error: 'Request body too large' }, 413),
    }),
  );

  app.get('/api/health', c => c.json({ ok: true }));
  app.use('/api/repertoire/*', rateLimit({ windowMs: 60_000, max: 30 }));
  app.use(
    '/api/repertoire/*',
    bodyLimit({
      maxSize: 16 * 1024,
      onError: c => c.json({ error: 'Request body too large' }, 413),
    }),
  );
  app.use('/api/*', resumeOpeningGames({ db, config, fetch }));
  app.use('/api/repertoire-incremental/*', rateLimit({ windowMs: 60_000, max: 30 }));
  app.use(
    '/api/repertoire-incremental/*',
    bodyLimit({
      maxSize: 16 * 1024,
      onError: c => c.json({ error: 'Request body too large' }, 413),
    }),
  );
  app.route('/api/repertoire-incremental', repertoireIncrementalRoutes({ db, config, fetch }));
  app.route('/api/repertoire', repertoireRoutes({ db, config, fetch }));
  app.use('/api/opening-training/*', rateLimit({ windowMs: 60_000, max: 120 }));
  app.use(
    '/api/opening-training/*',
    bodyLimit({
      maxSize: 1024 * 1024,
      onError: c => c.json({ error: 'Request body too large' }, 413),
    }),
  );
  app.route('/api/opening-training', repertoireTrainingRoutes({ db, config, fetch }));
  app.route('/api/auth', authRoutes({ db, config, fetch }));
  app.route('/api/lichess-batch', lichessBatchRefreshRoutes({ db, config, fetch }));
  app.route('/api/daily-plan', dailyPlanRoutes({ db, config, fetch }));
  app.route('/api/solve', solveRoutes({ db, config, fetch }));
  app.route('/api/woodpecker', woodpeckerRoutes({ db, config, fetch }));
  app.route('/api/review', reviewRoutes({ db, config, fetch }));
  app.route('/api/hanging', hangingRoutes({ db, config, fetch }));
  app.route('/api/attacked-pieces', attackedPiecesRoutes({ db, config, fetch }));
  app.route('/api/rating', ratingRoutes({ db }));
  app.route('/api/endgame', endgameRoutes({ db, fetch }));
  app.route('/api/chesscom', chesscomRoutes({ db }));
  app.route('/api/mistakes', mistakeRoutes({ db }));
  app.use('/api/lichess-games/*', rateLimit({ windowMs: 60_000, max: 10 }));
  app.route('/api/lichess-games', lichessGamesRoutes({ db, config, fetch }));
  app.use('/api/position-plans/*', rateLimit({ windowMs: 60_000, max: 20 }));
  app.use(
    '/api/position-plans/*',
    bodyLimit({
      maxSize: 4 * 1024,
      onError: c => c.json({ error: 'Request body too large' }, 413),
    }),
  );
  app.route('/api/position-plans', positionPlansRoutes({ db }));
  app.route('/api/stats', statsRoutes({ db, config, fetch }));
  app.route('/api/tactics', tacticsRoutes({ db }));
  app.route('/api/tactics-metrics', tacticsRoutes({ db }));
  app.route('/api/metrics', tacticsRoutes({ db }));
  app.route('/api/performance-metrics', tacticsRoutes({ db }));
  return app;
}
