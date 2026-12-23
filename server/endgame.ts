import { randomUUID } from 'node:crypto';
import { Chess } from 'chess.js';
import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import {
  ENDGAME_GENERATED_MATERIAL_FAMILIES,
  validateEndgameChallenge,
  type GeneratedMaterialFamily,
  type EndgameGenerationRequest,
} from '../shared/endgame.ts';
import type { Db } from './db.ts';
import { generateEndgameChallenge } from './endgameGenerator.ts';
import { getEndgameChallenge, saveEndgameChallenge } from './endgameRepository.ts';
import { requireUser, type Env } from './middleware.ts';
import { createSyzygyClient } from './syzygy.ts';

const MAX_FEN_LENGTH = 128;
const MAX_TRACKED_USERS = 10_000;
const PIECE_ORDER = 'QRBNP';

function endgameUserRateLimit(maxRequests = 60) {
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
      if (entry.count > maxRequests) return c.json({ error: 'Too many requests' }, 429);
    }

    await next();
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isGeneratedMaterialFamily(value: unknown): value is GeneratedMaterialFamily {
  return ENDGAME_GENERATED_MATERIAL_FAMILIES.some(family => family === value);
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
  app.use('/generate', endgameUserRateLimit(5));

  app.get('/challenges/:id', async c => {
    const challenge = await getEndgameChallenge(db, c.req.param('id'));
    if (!challenge) {
      return c.json(
        { error: 'challenge-not-found', message: 'This endgame challenge could not be found.' },
        404,
      );
    }
    return c.json({ challenge });
  });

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

  app.post('/generate', async c => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'invalid-request', message: 'Request body must be valid JSON.' }, 400);
    }

    if (
      !isRecord(body) ||
      Object.keys(body).length !== 3 ||
      !Object.hasOwn(body, 'materialFamily') ||
      !Object.hasOwn(body, 'objective') ||
      !Object.hasOwn(body, 'sideToTrain')
    ) {
      return c.json(
        {
          error: 'invalid-request',
          message: 'Request must contain only materialFamily, objective, and sideToTrain.',
        },
        422,
      );
    }

    const materialFamily = body.materialFamily;
    const objective = body.objective;
    const sideToTrain = body.sideToTrain;
    if (
      !isGeneratedMaterialFamily(materialFamily) ||
      (objective !== 'win' && objective !== 'draw') ||
      (sideToTrain !== 'white' && sideToTrain !== 'black')
    ) {
      return c.json(
        {
          error: 'invalid-request',
          message: 'Choose a supported material family, a white or black side, and a win or draw objective.',
        },
        422,
      );
    }

    const request: EndgameGenerationRequest = { materialFamily, objective, sideToTrain };
    let generation;
    try {
      generation = await generateEndgameChallenge({ ...request, seed: randomUUID() }, querySyzygy);
    } catch {
      return c.json(
        {
          error: 'generation-unavailable',
          message: 'Endgame generation is temporarily unavailable. Try again.',
        },
        502,
      );
    }

    if (generation.kind !== 'found') {
      if (generation.kind === 'upstream-error') {
        return c.json(
          {
            error: generation.reason === 'timeout' ? 'tablebase-timeout' : 'tablebase-unavailable',
            message:
              generation.reason === 'timeout'
                ? 'The Syzygy tablebase service timed out during generation. Please try again.'
                : 'The Syzygy tablebase service is unavailable. Please try again.',
          },
          generation.reason === 'timeout' ? 504 : 502,
        );
      }
      return c.json(
        {
          error: 'no-candidate',
          message:
            'No matching Syzygy-supported position was found in this bounded search. Try again for a new sample.',
        },
        422,
      );
    }

    try {
      await saveEndgameChallenge(db, generation.challenge);
    } catch {
      return c.json(
        { error: 'challenge-save-failed', message: 'The challenge could not be saved. Please try again.' },
        500,
      );
    }

    return c.json({ challenge: generation.challenge });
  });

  return app;
}
