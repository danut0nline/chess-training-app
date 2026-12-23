import { Chess } from 'chess.js';
import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import { validateEndgameChallenge } from '../shared/endgame.ts';
import type { Db } from './db.ts';
import { requireUser, type Env } from './middleware.ts';
import { createSyzygyClient } from './syzygy.ts';

const MAX_FEN_LENGTH = 128;
const MAX_TRACKED_USERS = 10_000;
const PIECE_ORDER = 'QRBNP';

function endgameUserRateLimit() {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return async (c: Context<Env>, next: Next): Promise<Response | void> => {
    const userId = c.get('user').id;
    const now = Date.now();
    const entry = buckets.get(userId);

    if (!entry || entry.resetAt <= now) {
      if (!entry && buckets.size >= MAX_TRACKED_USERS) {
        const oldest = buckets.keys().next().value;
        if (oldest !== undefined) buckets.delete(oldest);
      }
      buckets.delete(userId);
      buckets.set(userId, { count: 1, resetAt: now + 60_000 });
    } else {
      buckets.delete(userId);
      buckets.set(userId, entry);
      entry.count++;
      if (entry.count > 60) return c.json({ error: 'Too many requests' }, 429);
    }

    await next();
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function materialFamily(chess: Chess): string {
  const board = chess.board().flat();
  const sideMaterial = (color: 'w' | 'b'): string => {
    const pieces = board.filter(piece => piece?.color === color).map(piece => piece!.type.toUpperCase());
    return `K${[...PIECE_ORDER]
      .map(type => type.repeat(pieces.filter(piece => piece === type).length))
      .join('')}`;
  };
  return `${sideMaterial('w')}v${sideMaterial('b')}`;
}

function validateFenInput(value: unknown): { ok: true; fen: string } | { ok: false; message: string } {
  if (!isRecord(value) || Object.keys(value).length !== 1 || typeof value.fen !== 'string') {
    return { ok: false, message: 'Request must contain only a FEN string.' };
  }
  if (value.fen.length === 0 || value.fen.length > MAX_FEN_LENGTH) {
    return { ok: false, message: `FEN must contain 1 to ${MAX_FEN_LENGTH} characters.` };
  }

  try {
    const chess = new Chess(value.fen);
    const validation = validateEndgameChallenge({
      materialFamily: materialFamily(chess),
      fen: value.fen,
      objective: 'draw',
      sideToTrain: chess.turn() === 'w' ? 'white' : 'black',
      tablebase: { source: 'syzygy', wdl: 0, dtz: 0 },
    });
    if (!validation.ok) return { ok: false, message: validation.error.message };
    return { ok: true, fen: validation.value.normalizedFen };
  } catch {
    return { ok: false, message: 'FEN is invalid.' };
  }
}

export interface EndgameRouteDeps {
  db: Db;
  fetch: typeof fetch;
}

export function endgameRoutes({ db, fetch }: EndgameRouteDeps): Hono<Env> {
  const app = new Hono<Env>();
  const querySyzygy = createSyzygyClient(fetch);

  app.use('*', requireUser(db));
  app.use('*', endgameUserRateLimit());

  app.post('/evaluate', async c => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'invalid-request', message: 'Request body must be valid JSON.' }, 400);
    }

    const input = validateFenInput(body);
    if (!input.ok) return c.json({ error: 'invalid-position', message: input.message }, 422);

    const result = await querySyzygy(input.fen);
    if (result.kind === 'unsupported') {
      return c.json(
        {
          error: 'unsupported-position',
          message: 'This position is not available in the Syzygy tablebases.',
        },
        422,
      );
    }
    if (result.kind === 'timeout') {
      return c.json(
        { error: 'tablebase-timeout', message: 'The Syzygy tablebase service timed out. Try again shortly.' },
        504,
      );
    }
    if (result.kind === 'failure') {
      return c.json(
        {
          error: 'tablebase-unavailable',
          message: 'The Syzygy tablebase service returned an invalid response or is unavailable.',
        },
        502,
      );
    }
    return c.json(result.evaluation);
  });

  return app;
}
