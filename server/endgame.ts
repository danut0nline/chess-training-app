import { randomUUID } from 'node:crypto';
import { Chess } from 'chess.js';
import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import {
  ENDGAME_MAX_ATTEMPT_MOVES,
  isGeneratedMaterialFamily,
  validateEndgameChallenge,
  type EndgameAttemptSubmission,
  type EndgameChallenge,
  type EndgameGenerationRequest,
} from '../shared/endgame.ts';
import { isValidPlanDate } from '../shared/dailyPlan.ts';
import type { Db } from './db.ts';
import { generateEndgameChallenge } from './endgameGenerator.ts';
import { optimalTraineeMoveCount, terminalAttemptResult } from './endgameLine.ts';
import {
  getEndgameAttemptReceipt,
  getEndgameChallenge,
  getEndgameOptimalMoveCount,
  getEndgameOverview,
  recordEndgameAttempt,
  saveEndgameChallenge,
  setEndgameOptimalMoveCount,
} from './endgameRepository.ts';
import { requireUser, type Env } from './middleware.ts';
import { createSyzygyClient } from './syzygy.ts';
import { completeWeeklyEndgame } from './dailyPlan/endgame.ts';

const MAX_FEN_LENGTH = 128;
const MAX_ATTEMPT_ID_LENGTH = 128;
const MAX_ATTEMPT_DURATION_MS = 60 * 60 * 1000;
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

function validateAttemptSubmission(value: unknown): EndgameAttemptSubmission | undefined {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 5 ||
    !Object.hasOwn(value, 'id') ||
    !Object.hasOwn(value, 'challengeId') ||
    !Object.hasOwn(value, 'moves') ||
    !Object.hasOwn(value, 'durationMs') ||
    !Object.hasOwn(value, 'abandoned') ||
    typeof value.id !== 'string' ||
    value.id.length === 0 ||
    value.id.length > MAX_ATTEMPT_ID_LENGTH ||
    typeof value.challengeId !== 'string' ||
    value.challengeId.length === 0 ||
    value.challengeId.length > 512 ||
    !Array.isArray(value.moves) ||
    value.moves.length > ENDGAME_MAX_ATTEMPT_MOVES ||
    !value.moves.every(move => typeof move === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move)) ||
    !Number.isSafeInteger(value.durationMs) ||
    (value.durationMs as number) < 0 ||
    (value.durationMs as number) > MAX_ATTEMPT_DURATION_MS ||
    typeof value.abandoned !== 'boolean'
  ) {
    return undefined;
  }
  return value as unknown as EndgameAttemptSubmission;
}

type AttemptReplayResult =
  | { ok: true; result: 'solved' | 'failed' | 'abandoned'; optimal: boolean }
  | { ok: false; status: 409 | 422 | 502 | 504; error: string; message: string };

function isObjectiveStillPossible(objective: EndgameChallenge['objective'], userWdl: number): boolean {
  return objective === 'win' ? userWdl === 2 : userWdl >= -1;
}

async function replayEndgameAttempt(
  challenge: EndgameChallenge,
  submission: EndgameAttemptSubmission,
  querySyzygy: ReturnType<typeof createSyzygyClient>,
): Promise<AttemptReplayResult> {
  const invalid = (message: string): AttemptReplayResult => ({
    ok: false,
    status: 422,
    error: 'invalid-attempt',
    message,
  });
  const evaluate = async (fen: string) => {
    const response = await querySyzygy(fen);
    if (response.kind === 'unsupported') {
      return {
        ok: false as const,
        status: 422 as const,
        error: 'unsupported-position',
        message: 'A position in this attempt is not available in the Syzygy tablebases.',
      };
    }
    if (response.kind === 'timeout') {
      return {
        ok: false as const,
        status: 504 as const,
        error: 'tablebase-timeout',
        message: 'The Syzygy tablebase service timed out while validating this attempt.',
      };
    }
    if (response.kind === 'failure') {
      return {
        ok: false as const,
        status: 502 as const,
        error: 'tablebase-unavailable',
        message: 'The Syzygy tablebase service could not validate this attempt.',
      };
    }
    return { ok: true as const, evaluation: response.evaluation };
  };
  const applyUci = (game: Chess, uci: string): boolean => {
    const move = game
      .moves({ verbose: true })
      .find(candidate => `${candidate.from}${candidate.to}${candidate.promotion ?? ''}` === uci);
    if (!move) return false;
    game.move({
      from: move.from,
      to: move.to,
      ...(move.promotion ? { promotion: move.promotion } : {}),
    });
    return true;
  };

  let game: Chess;
  try {
    game = new Chess(challenge.normalizedFen);
  } catch {
    return { ok: false, status: 409, error: 'challenge-invalid', message: 'The saved challenge is invalid.' };
  }

  const root = await evaluate(game.fen());
  if (!root.ok) return root;
  if (root.evaluation.wdl !== challenge.tablebase.wdl || root.evaluation.dtz !== challenge.tablebase.dtz) {
    return {
      ok: false,
      status: 409,
      error: 'challenge-mismatch',
      message: 'The saved challenge no longer matches the current Syzygy tablebase result.',
    };
  }

  let userPositionEvaluation = root.evaluation;
  let optimalLine = true;
  let moveIndex = 0;
  while (true) {
    const terminal = terminalAttemptResult(game, challenge);
    if (terminal) {
      return moveIndex === submission.moves.length
        ? { ok: true, result: terminal, optimal: terminal === 'solved' && optimalLine }
        : invalid('The submitted line continues after the game has ended.');
    }
    if (moveIndex >= submission.moves.length) {
      return submission.abandoned
        ? { ok: true, result: 'abandoned', optimal: false }
        : invalid('The submitted line is incomplete; mark the attempt as abandoned to save it.');
    }

    const userTurn = challenge.sideToTrain === 'white' ? 'w' : 'b';
    if (game.turn() !== userTurn) return invalid('The submitted line is out of turn.');
    const userMove = submission.moves[moveIndex++]!;
    if (userPositionEvaluation.bestMove?.uci !== userMove) optimalLine = false;
    if (!applyUci(game, userMove)) {
      return invalid('The submitted line contains an illegal user move.');
    }

    const afterUserMove = terminalAttemptResult(game, challenge);
    if (afterUserMove) {
      return moveIndex === submission.moves.length
        ? { ok: true, result: afterUserMove, optimal: afterUserMove === 'solved' && optimalLine }
        : invalid('The submitted line continues after the game has ended.');
    }

    const opponentPosition = await evaluate(game.fen());
    if (!opponentPosition.ok) return opponentPosition;
    const userWdl = -opponentPosition.evaluation.wdl;
    if (!isObjectiveStillPossible(challenge.objective, userWdl)) {
      return moveIndex === submission.moves.length
        ? { ok: true, result: 'failed', optimal: false }
        : invalid('The submitted line continues after the objective became impossible.');
    }

    if (moveIndex >= submission.moves.length) {
      return submission.abandoned
        ? { ok: true, result: 'abandoned', optimal: false }
        : invalid('The submitted line is incomplete; mark the attempt as abandoned to save it.');
    }

    const bestReply = opponentPosition.evaluation.bestMove?.uci;
    if (!bestReply || submission.moves[moveIndex] !== bestReply || !applyUci(game, bestReply)) {
      return invalid('The opponent move does not match the best legal Syzygy reply.');
    }
    moveIndex++;

    const afterOpponentMove = terminalAttemptResult(game, challenge);
    if (afterOpponentMove) {
      return moveIndex === submission.moves.length
        ? { ok: true, result: afterOpponentMove, optimal: afterOpponentMove === 'solved' && optimalLine }
        : invalid('The submitted line continues after the game has ended.');
    }

    if (moveIndex >= submission.moves.length) {
      if (submission.abandoned) return { ok: true, result: 'abandoned', optimal: false };
    }

    const nextUserPosition = await evaluate(game.fen());
    if (!nextUserPosition.ok) return nextUserPosition;
    userPositionEvaluation = nextUserPosition.evaluation;
    if (!isObjectiveStillPossible(challenge.objective, userPositionEvaluation.wdl)) {
      return moveIndex === submission.moves.length
        ? submission.abandoned
          ? { ok: true, result: 'abandoned', optimal: false }
          : { ok: true, result: 'failed', optimal: false }
        : invalid('The submitted line is incomplete; mark the attempt as abandoned to save it.');
    } else if (moveIndex >= submission.moves.length && !submission.abandoned) {
      return invalid('The submitted line is incomplete; mark the attempt as abandoned to save it.');
    }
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
  app.use('/attempts', endgameUserRateLimit(5));

  app.get('/challenges/:id', async c => {
    const challenge = await getEndgameChallenge(db, c.req.param('id'));
    if (!challenge) {
      return c.json(
        { error: 'challenge-not-found', message: 'This endgame challenge could not be found.' },
        404,
      );
    }
    // Backfill older challenges the first time they are opened, so the
    // canonical Syzygy line length never depends on someone solving optimally.
    if ((await getEndgameOptimalMoveCount(db, challenge.challengeId)) === undefined) {
      const optimalMoveCount = await optimalTraineeMoveCount(challenge, querySyzygy);
      if (optimalMoveCount !== undefined) {
        await setEndgameOptimalMoveCount(db, challenge.challengeId, optimalMoveCount);
      }
    }
    return c.json({ challenge });
  });

  app.get('/progress', async c => c.json(await getEndgameOverview(db, c.get('user').id)));

  app.post('/attempts', async c => {
    const dailyPlanDate = c.req.query('dailyPlanDate');
    if (dailyPlanDate !== undefined && !isValidPlanDate(dailyPlanDate)) {
      return c.json({ error: 'invalid-request', message: 'dailyPlanDate must be YYYY-MM-DD.' }, 422);
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'invalid-request', message: 'Request body must be valid JSON.' }, 400);
    }
    const submission = validateAttemptSubmission(body);
    if (!submission) {
      return c.json(
        {
          error: 'invalid-request',
          message: `Submit an attempt ID, challenge ID, up to ${ENDGAME_MAX_ATTEMPT_MOVES} UCI moves, a duration, and an abandoned flag.`,
        },
        422,
      );
    }

    const userId = c.get('user').id;
    const receipt = await getEndgameAttemptReceipt(db, userId, submission);
    if (receipt.kind === 'conflict') {
      return c.json(
        {
          error: 'attempt-id-conflict',
          message: 'This attempt ID was already used for a different submission.',
        },
        409,
      );
    }
    if (receipt.kind === 'duplicate') {
      if (dailyPlanDate && receipt.result === 'solved' && receipt.optimal) {
        await completeWeeklyEndgame(db, c.get('user').id, dailyPlanDate, submission.challengeId, Date.now());
      }
      return c.json(
        { attemptId: submission.id, result: receipt.result, optimal: receipt.optimal, duplicate: true },
        200,
      );
    }

    const challenge = await getEndgameChallenge(db, submission.challengeId);
    if (!challenge) {
      return c.json(
        { error: 'challenge-not-found', message: 'This endgame challenge could not be found.' },
        404,
      );
    }
    const replay = await replayEndgameAttempt(challenge, submission, querySyzygy);
    if (!replay.ok) {
      return c.json({ error: replay.error, message: replay.message }, replay.status);
    }

    const recorded = await recordEndgameAttempt(db, {
      id: submission.id,
      userId,
      challengeId: challenge.challengeId,
      result: replay.result,
      optimal: replay.optimal,
      startedAt: Date.now() - submission.durationMs,
      durationMs: submission.durationMs,
      moves: submission.moves,
      submission,
    });
    if (recorded.kind === 'missing-challenge') {
      return c.json(
        { error: 'challenge-not-found', message: 'This endgame challenge could not be found.' },
        404,
      );
    }
    if (recorded.kind === 'conflict') {
      return c.json(
        {
          error: 'attempt-id-conflict',
          message: 'This attempt ID was already used for a different submission.',
        },
        409,
      );
    }
    const result = recorded.kind === 'duplicate' ? recorded.result : replay.result;
    const optimal = recorded.kind === 'duplicate' ? recorded.optimal : replay.optimal;
    if (dailyPlanDate && result === 'solved' && optimal) {
      await completeWeeklyEndgame(db, userId, dailyPlanDate, challenge.challengeId, Date.now());
    }
    return c.json(
      {
        attemptId: submission.id,
        result,
        optimal,
        duplicate: recorded.kind === 'duplicate',
      },
      recorded.kind === 'duplicate' ? 200 : 201,
    );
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

    let optimalMoveCount: number | undefined;
    try {
      optimalMoveCount = await optimalTraineeMoveCount(generation.challenge, querySyzygy);
    } catch {
      optimalMoveCount = undefined;
    }
    try {
      await saveEndgameChallenge(db, generation.challenge, Date.now(), optimalMoveCount);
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
