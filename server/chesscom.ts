import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import type { Db } from './db.ts';
import { requireUser, type Env } from './middleware.ts';
import type {
  ChessComImportPayload,
  ChessComImportResponse,
  ChessComImportedGame,
  ChessComListResponse,
} from '../shared/chesscom.ts';

const MAX_IMPORT_GAMES = 500;
const MAX_PGN_LENGTH = 20_000;
const MAX_URL_LENGTH = 500;
const MAX_NAME_LENGTH = 100;
const MAX_RESULT_LENGTH = 32;
const MAX_TIME_CLASS_LENGTH = 32;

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
