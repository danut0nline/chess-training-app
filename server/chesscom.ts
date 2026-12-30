import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import { queueAnalysisReceipt } from './repertoireIncremental.ts';
import { digest } from './repertoirePgn.ts';
import { Chess } from 'chess.js';
import type { Db } from './db.ts';
import { requireUser, type Env } from './middleware.ts';
import type {
  ChessComImportPayload,
  ChessComImportResponse,
  ChessComImportedGame,
  ChessComListResponse,
} from '../shared/chesscom.ts';
import type {
  ChessComAnalysisResponse,
  ChessComGameAnalysis,
  ChessComGameDetail,
  ChessComTrainerAnswerRequest,
  ChessComTrainerAnswerResponse,
  ChessComTrainerPosition,
  ChessComTrainerPositionResponse,
  ChessComTrainerRevealResponse,
  MoveAnalysis,
  SaveChessComAnalysisRequest,
  SideSummary,
  GameAnalysisSummary,
} from '../shared/chesscomAnalysis.ts';
import { chessComUserColor, extractMistakePuzzles, reconcileMistakePuzzles } from './gameMistakes.ts';

const MAX_IMPORT_GAMES = 500;
const MAX_PGN_LENGTH = 20_000;
const MAX_URL_LENGTH = 500;
const MAX_NAME_LENGTH = 100;
const MAX_RESULT_LENGTH = 32;
const MAX_TIME_CLASS_LENGTH = 32;
const MAX_ENGINE_LENGTH = 64;
const TRAINER_RANDOM_GAME_LIMIT = 32;
const MAX_ANALYSIS_MOVES = 600;

const asTrimmedString = (value: unknown, maxLength: number): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
};

const asEndTime = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value <= 0)
    return null;
  // Accept unix seconds or milliseconds; store milliseconds.
  return value < 10_000_000_000 ? value * 1000 : value;
};

const normalizeGame = (value: unknown): ChessComImportPayload | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const gameUrl = asTrimmedString(row.gameUrl, MAX_URL_LENGTH);
  const pgn = asTrimmedString(row.pgn, MAX_PGN_LENGTH);
  const endTime = asEndTime(row.endTime);
  const timeClass = asTrimmedString(row.timeClass, MAX_TIME_CLASS_LENGTH);
  const whiteUsername = asTrimmedString(row.whiteUsername, MAX_NAME_LENGTH);
  const whiteResult = asTrimmedString(row.whiteResult, MAX_RESULT_LENGTH);
  const blackUsername = asTrimmedString(row.blackUsername, MAX_NAME_LENGTH);
  const blackResult = asTrimmedString(row.blackResult, MAX_RESULT_LENGTH);
  if (
    !gameUrl ||
    !pgn ||
    endTime === null ||
    !timeClass ||
    !whiteUsername ||
    !whiteResult ||
    !blackUsername ||
    !blackResult
  )
    return null;
  if (!/^https:\/\/(www\.)?chess\.com\//.test(gameUrl)) return null;
  return {
    gameUrl,
    pgn,
    endTime,
    timeClass,
    rated: row.rated === true,
    whiteUsername,
    whiteResult,
    blackUsername,
    blackResult,
  };
};

const toImportedGame = (row: Record<string, unknown>): ChessComImportedGame => ({
  id: String(row.id),
  gameUrl: String(row.game_url),
  endTime: Number(row.end_time),
  timeClass: String(row.time_class),
  rated: Number(row.rated) === 1,
  whiteUsername: String(row.white_username),
  whiteResult: String(row.white_result),
  blackUsername: String(row.black_username),
  blackResult: String(row.black_result),
  pgn: String(row.pgn),
  importedAt: Number(row.imported_at),
  analyzedAt: row.analyzed_at == null ? null : Number(row.analyzed_at),
});

const toGameDetail = (row: Record<string, unknown>): ChessComGameDetail => ({
  id: String(row.id),
  gameUrl: String(row.game_url),
  endTime: Number(row.end_time),
  timeClass: String(row.time_class),
  rated: Number(row.rated) === 1,
  whiteUsername: String(row.white_username),
  whiteResult: String(row.white_result),
  blackUsername: String(row.black_username),
  blackResult: String(row.black_result),
  pgn: String(row.pgn),
  importedAt: Number(row.imported_at),
  analyzedAt: row.analyzed_at == null ? null : Number(row.analyzed_at),
});

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

const isSideSummary = (value: unknown): value is SideSummary => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    [r.best, r.good, r.inaccuracy, r.mistake, r.blunder].every(isCount) &&
    (r.brilliant === undefined || isCount(r.brilliant)) &&
    (r.sharp === undefined || isCount(r.sharp))
  );
};

const normalizeSideSummary = (value: SideSummary): SideSummary => ({
  brilliant: value.brilliant ?? 0,
  sharp: value.sharp ?? 0,
  best: value.best,
  good: value.good,
  inaccuracy: value.inaccuracy,
  mistake: value.mistake,
  blunder: value.blunder,
});

const normalizeSummary = (value: GameAnalysisSummary): GameAnalysisSummary => ({
  ...value,
  white: normalizeSideSummary(value.white),
  black: normalizeSideSummary(value.black),
});

const isSummary = (value: unknown): value is GameAnalysisSummary => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    isFiniteNumber(r.accuracyWhite) &&
    isFiniteNumber(r.accuracyBlack) &&
    isSideSummary(r.white) &&
    isSideSummary(r.black)
  );
};

const isMoveAnalysis = (value: unknown): value is MoveAnalysis => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  const classification = r.classification;
  if (
    classification !== 'brilliant' &&
    classification !== 'sharp' &&
    classification !== 'best' &&
    classification !== 'good' &&
    classification !== 'inaccuracy' &&
    classification !== 'mistake' &&
    classification !== 'blunder'
  )
    return false;
  if (typeof r.ply !== 'number' || !Number.isInteger(r.ply) || r.ply < 1) return false;
  if (typeof r.san !== 'string' || typeof r.uci !== 'string') return false;
  if (typeof r.fenBefore !== 'string' || typeof r.fenAfter !== 'string') return false;
  if (!(r.evalCp === null || isFiniteNumber(r.evalCp))) return false;
  if (!(r.mate === null || (typeof r.mate === 'number' && Number.isInteger(r.mate)))) return false;
  if (!(r.bestUci === null || typeof r.bestUci === 'string')) return false;
  if (!(r.bestEvalCp === null || isFiniteNumber(r.bestEvalCp))) return false;
  if (!(r.bestMate === null || (typeof r.bestMate === 'number' && Number.isInteger(r.bestMate))))
    return false;
  if (!isFiniteNumber(r.winLoss) || r.winLoss < 0) return false;
  if (typeof r.keyMoment !== 'boolean') return false;
  return true;
};

const parseSaveBody = (body: unknown): SaveChessComAnalysisRequest | null => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const r = body as Record<string, unknown>;
  const engine = asTrimmedString(r.engine, MAX_ENGINE_LENGTH);
  const depth = r.depth;
  if (!engine) return null;
  if (typeof depth !== 'number' || !Number.isInteger(depth) || depth < 1 || depth > 30) return null;
  if (!Array.isArray(r.moves) || r.moves.length > MAX_ANALYSIS_MOVES) return null;
  if (!r.moves.every(isMoveAnalysis)) return null;
  if (!isSummary(r.summary)) return null;
  return {
    engine,
    depth,
    moves: r.moves as MoveAnalysis[],
    summary: normalizeSummary(r.summary),
  };
};

const toAnalysis = (row: Record<string, unknown>, gameId: string): ChessComGameAnalysis | null => {
  try {
    const parsed = JSON.parse(String(row.analysis_json)) as { moves?: unknown; summary?: unknown };
    if (!Array.isArray(parsed.moves) || !isSummary(parsed.summary)) return null;
    if (!parsed.moves.every(isMoveAnalysis)) return null;
    return {
      gameId,
      engine: String(row.engine),
      depth: Number(row.depth),
      analyzedAt: Number(row.analyzed_at),
      summary: normalizeSummary(parsed.summary),
      moves: parsed.moves as MoveAnalysis[],
    };
  } catch {
    return null;
  }
};

const trainerMove = (fen: unknown, bestUci: unknown) => {
  if (typeof fen !== 'string' || typeof bestUci !== 'string') return null;
  const uci = bestUci.toLowerCase();
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return null;
  try {
    const chess = new Chess(fen);
    const legal = chess.moves({ verbose: true }).find(move => {
      const moveUci = `${move.from}${move.to}${move.promotion ?? ''}`;
      return moveUci === uci;
    });
    if (!legal) return null;
    return {
      chess,
      san: legal.san,
      uci,
      fen: chess.fen(),
      sideToMove: chess.turn(),
    };
  } catch {
    return null;
  }
};

const trainerMoveAt = (analysisJson: unknown, ply: number) => {
  try {
    const parsed = JSON.parse(String(analysisJson)) as { moves?: unknown };
    if (!Array.isArray(parsed.moves)) return null;
    const move = parsed.moves.find(
      candidate => candidate && typeof candidate === 'object' && (candidate as { ply?: unknown }).ply === ply,
    ) as { fenBefore?: unknown; bestUci?: unknown } | undefined;
    return move ? trainerMove(move.fenBefore, move.bestUci) : null;
  } catch {
    return null;
  }
};

export function chesscomRoutes(deps: { db: Db }): Hono<Env> {
  const { db } = deps;
  const app = new Hono<Env>();
  app.use('*', requireUser(db));

  app.get('/games', async c => {
    const user = c.get('user');
    const res = await db.execute({
      sql: `SELECT id, game_url, end_time, time_class, rated, white_username, white_result,
                   black_username, black_result, pgn, imported_at, analyzed_at
            FROM chesscom_games
            WHERE user_id = ?
            ORDER BY end_time DESC, imported_at DESC`,
      args: [user.id],
    });
    const games = res.rows.map(row => toImportedGame(row as Record<string, unknown>));
    return c.json({ games } satisfies ChessComListResponse);
  });

  app.get('/games/:id', async c => {
    const user = c.get('user');
    const id = c.req.param('id');
    const res = await db.execute({
      sql: `SELECT id, game_url, end_time, time_class, rated, white_username, white_result,
                   black_username, black_result, pgn, imported_at, analyzed_at
            FROM chesscom_games
            WHERE id = ? AND user_id = ?
            LIMIT 1`,
      args: [id, user.id],
    });
    const row = res.rows[0] as Record<string, unknown> | undefined;
    if (!row) return c.json({ error: 'Game not found' }, 404);
    return c.json({ game: toGameDetail(row) });
  });

  app.get('/games/:id/analysis', async c => {
    const user = c.get('user');
    const id = c.req.param('id');
    const res = await db.execute({
      sql: `SELECT analysis_json, accuracy_white, accuracy_black, engine, depth, analyzed_at
            FROM chesscom_analyses
            WHERE user_id = ? AND game_id = ?
            LIMIT 1`,
      args: [user.id, id],
    });
    const row = res.rows[0] as Record<string, unknown> | undefined;
    const analysis = row ? toAnalysis(row, id) : null;
    return c.json({ analysis } satisfies ChessComAnalysisResponse);
  });

  app.get('/trainer/random', async c => {
    const user = c.get('user');
    const res = await db.execute({
      sql: `SELECT game_id, analysis_json
            FROM chesscom_analyses
            WHERE user_id = ?
            ORDER BY random()
            LIMIT ?`,
      args: [user.id, TRAINER_RANDOM_GAME_LIMIT],
    });

    const candidates: ChessComTrainerPosition[] = [];
    for (const raw of res.rows) {
      const row = raw as Record<string, unknown>;
      try {
        const parsed = JSON.parse(String(row.analysis_json)) as { moves?: unknown };
        if (!Array.isArray(parsed.moves)) continue;
        for (const candidate of parsed.moves) {
          if (!candidate || typeof candidate !== 'object') continue;
          const move = candidate as { ply?: unknown; fenBefore?: unknown; bestUci?: unknown };
          if (typeof move.ply !== 'number' || !Number.isInteger(move.ply)) continue;
          const valid = trainerMove(move.fenBefore, move.bestUci);
          if (!valid) continue;
          candidates.push({
            gameId: String(row.game_id),
            ply: move.ply,
            fen: valid.fen,
            sideToMove: valid.sideToMove,
          });
        }
      } catch {
        // Ignore malformed legacy analysis rows; other analyzed games can still be used.
      }
    }

    const position =
      candidates.length > 0 ? candidates[Math.floor(Math.random() * candidates.length)]! : null;
    return c.json({ position } satisfies ChessComTrainerPositionResponse);
  });

  app.post('/trainer/answer', async c => {
    const user = c.get('user');
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    if (
      !body ||
      typeof body !== 'object' ||
      typeof (body as Record<string, unknown>).gameId !== 'string' ||
      !Number.isInteger((body as Record<string, unknown>).ply) ||
      typeof (body as Record<string, unknown>).move !== 'string'
    )
      return c.json({ error: 'Invalid answer payload' }, 400);
    const answer = body as ChessComTrainerAnswerRequest;
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(answer.move)) return c.json({ error: 'Invalid move' }, 400);
    const res = await db.execute({
      sql: `SELECT analysis_json
            FROM chesscom_analyses
            WHERE user_id = ? AND game_id = ?
            LIMIT 1`,
      args: [user.id, answer.gameId],
    });
    const row = res.rows[0] as Record<string, unknown> | undefined;
    const best = row ? trainerMoveAt(row.analysis_json, answer.ply) : null;
    if (!best) return c.json({ error: 'Position not found' }, 404);
    return c.json({
      correct: best.uci === answer.move.toLowerCase(),
    } satisfies ChessComTrainerAnswerResponse);
  });

  app.post('/trainer/reveal', async c => {
    const user = c.get('user');
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    if (
      !body ||
      typeof body !== 'object' ||
      typeof (body as Record<string, unknown>).gameId !== 'string' ||
      !Number.isInteger((body as Record<string, unknown>).ply)
    )
      return c.json({ error: 'Invalid position payload' }, 400);
    const { gameId, ply } = body as { gameId: string; ply: number };
    const res = await db.execute({
      sql: `SELECT analysis_json
            FROM chesscom_analyses
            WHERE user_id = ? AND game_id = ?
            LIMIT 1`,
      args: [user.id, gameId],
    });
    const row = res.rows[0] as Record<string, unknown> | undefined;
    const best = row ? trainerMoveAt(row.analysis_json, ply) : null;
    if (!best) return c.json({ error: 'Position not found' }, 404);
    return c.json({ san: best.san, uci: best.uci } satisfies ChessComTrainerRevealResponse);
  });

  app.post('/games/:id/analysis', async c => {
    const user = c.get('user');
    const id = c.req.param('id');
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const parsed = parseSaveBody(body);
    if (!parsed) return c.json({ error: 'Invalid analysis payload' }, 400);

    const gameRes = await db.execute({
      sql: `SELECT id, game_url, white_username, black_username FROM chesscom_games WHERE id = ? AND user_id = ? LIMIT 1`,
      args: [id, user.id],
    });
    const gameRow = gameRes.rows[0] as Record<string, unknown> | undefined;
    if (!gameRow) return c.json({ error: 'Game not found' }, 404);

    const gameUrl = String(gameRow.game_url);
    const isLichess = gameUrl.startsWith('https://lichess.org/');
    let username: string | null | undefined;
    if (isLichess) {
      username = user.username;
    } else {
      const userRow = await db.execute({
        sql: `SELECT chess_com_username FROM users WHERE id = ? LIMIT 1`,
        args: [user.id],
      });
      username = (userRow.rows[0] as Record<string, unknown> | undefined)?.chess_com_username as
        | string
        | null
        | undefined;
    }
    const userColor = chessComUserColor(
      username,
      String(gameRow.white_username),
      String(gameRow.black_username),
    );
    if ((body as Record<string, unknown>).forceReanalysis === true && !userColor)
      return c.json(
        { error: 'Cannot identify your side of this game; check your username in Settings.' },
        400,
      );

    const analyzedAt = Date.now();
    const analysisJson = JSON.stringify({ moves: parsed.moves, summary: parsed.summary });
    // Serialize saves for this game and commit analysis and derived mistakes together.
    await db.transaction(async tx => {
      await tx.execute({
        sql: `SELECT id FROM chesscom_games WHERE id = ? AND user_id = ? FOR UPDATE`,
        args: [id, user.id],
      });
      await tx.execute({
        sql: `INSERT INTO chesscom_analyses
              (user_id, game_id, analysis_json, accuracy_white, accuracy_black, engine, depth, analyzed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (user_id, game_id) DO UPDATE SET
              analysis_json = excluded.analysis_json,
              accuracy_white = excluded.accuracy_white,
              accuracy_black = excluded.accuracy_black,
              engine = excluded.engine,
              depth = excluded.depth,
              analyzed_at = excluded.analyzed_at`,
        args: [
          user.id,
          id,
          analysisJson,
          parsed.summary.accuracyWhite,
          parsed.summary.accuracyBlack,
          parsed.engine,
          parsed.depth,
          analyzedAt,
        ],
      });
      await tx.execute({
        sql: `UPDATE chesscom_games SET analyzed_at = ? WHERE id = ? AND user_id = ?`,
        args: [analyzedAt, id, user.id],
      });
      await queueAnalysisReceipt(tx, user.id, id, digest([analysisJson, parsed.engine, parsed.depth]));

      // Auto-extract the user's mistakes/blunders into review-queue puzzles.
      if (userColor) {
        const source: 'lichess' | 'chesscom' = isLichess ? 'lichess' : 'chesscom';
        const sourceGameId = isLichess ? gameUrl.split('/').filter(Boolean).pop()! : id;
        const mistakeSource = { source, sourceGameId, gameUrl };
        const extracted = extractMistakePuzzles(mistakeSource, parsed.moves, userColor);
        await reconcileMistakePuzzles(tx, user.id, mistakeSource, extracted, analyzedAt);
      }
    });

    const analysis: ChessComGameAnalysis = {
      gameId: id,
      engine: parsed.engine,
      depth: parsed.depth,
      analyzedAt,
      summary: parsed.summary,
      moves: parsed.moves,
    };
    return c.json({ analysis } satisfies ChessComAnalysisResponse);
  });

  app.post('/import', async c => {
    const user = c.get('user');
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ error: 'Invalid request body' }, 400);
    }
    const rawGames = (body as { games?: unknown }).games;
    if (!Array.isArray(rawGames)) return c.json({ error: 'games must be an array' }, 400);
    if (rawGames.length > MAX_IMPORT_GAMES) {
      return c.json({ error: `Too many games (max ${MAX_IMPORT_GAMES})` }, 400);
    }

    const now = Date.now();
    let imported = 0;
    let skipped = 0;
    for (const raw of rawGames) {
      const game = normalizeGame(raw);
      if (!game) {
        skipped++;
        continue;
      }
      const res = await db.execute({
        sql: `INSERT INTO chesscom_games
                (id, user_id, game_url, pgn, end_time, time_class, rated,
                 white_username, white_result, black_username, black_result, imported_at, analyzed_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
              ON CONFLICT (user_id, game_url) DO NOTHING`,
        args: [
          randomUUID(),
          user.id,
          game.gameUrl,
          game.pgn,
          game.endTime,
          game.timeClass,
          game.rated ? 1 : 0,
          game.whiteUsername,
          game.whiteResult,
          game.blackUsername,
          game.blackResult,
          now,
        ],
      });
      if (res.rowsAffected > 0) imported++;
      else skipped++;
    }

    return c.json({ imported, skipped, total: rawGames.length } satisfies ChessComImportResponse);
  });

  return app;
}
