import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { requireUser, type Env } from './middleware.ts';
import { LICHESS_DEFAULT_TIMEOUT_MS } from './lichess.ts';

interface LichessGameJson {
  id?: unknown;
  rated?: unknown;
  speed?: unknown;
  variant?: unknown;
  createdAt?: unknown;
  lastMoveAt?: unknown;
  winner?: unknown;
  pgn?: unknown;
  players?: {
    white?: { user?: { name?: unknown } };
    black?: { user?: { name?: unknown } };
  };
}

const asTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

const resultFor = (winner: string | null, side: 'white' | 'black'): string => {
  if (!winner) return 'draw';
  return winner === side ? 'win' : 'loss';
};

const parseGames = (text: string): LichessGameJson[] => {
  const games: LichessGameJson[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as LichessGameJson;
      if (parsed && typeof parsed === 'object') games.push(parsed);
    } catch {
      // Ignore malformed lines from a partial stream.
    }
  }
  return games;
};

export function lichessGamesRoutes(deps: { db: Db; config: Config; fetch: typeof fetch }): Hono<Env> {
  const { db, config, fetch: fetchImpl } = deps;
  const app = new Hono<Env>();
  app.use('*', requireUser(db));

  app.post('/sync', async c => {
    const user = c.get('user');
    const url = `${config.lichessHost}/api/games/user/${encodeURIComponent(user.username)}?max=50&rated=true&pgnInJson=true&clocks=false&evals=false&opening=false`;
    let res: Response;
    try {
      res = await fetchImpl(url, {
        headers: { Accept: 'application/x-ndjson' },
        signal: AbortSignal.timeout(LICHESS_DEFAULT_TIMEOUT_MS * 3),
      });
    } catch {
      return c.json({ error: 'Failed to reach Lichess games API' }, 502);
    }
    if (!res.ok) return c.json({ error: `Lichess games request failed (${res.status})` }, 502);
    const text = await res.text();
    const parsed = parseGames(text);
    const now = Date.now();
    const cutoff = now - 30 * 24 * 60 * 60 * 1000;
    let imported = 0;
    let skipped = 0;
    for (const game of parsed) {
      const id = asTrimmedString(game.id);
      const pgn = asTrimmedString(game.pgn);
      const whiteUsername = asTrimmedString(game.players?.white?.user?.name);
      const blackUsername = asTrimmedString(game.players?.black?.user?.name);
      const speed = asTrimmedString(game.speed);
      const variant = asTrimmedString(game.variant);
      const endTime =
        typeof game.lastMoveAt === 'number'
          ? game.lastMoveAt
          : typeof game.createdAt === 'number'
            ? game.createdAt
            : null;
      if (
        !id ||
        !pgn ||
        !whiteUsername ||
        !blackUsername ||
        !speed ||
        !endTime ||
        endTime < cutoff ||
        (variant && variant !== 'standard') ||
        !['rapid', 'classical', 'correspondence'].includes(speed)
      ) {
        skipped++;
        continue;
      }
      const winner = game.winner === 'white' || game.winner === 'black' ? game.winner : null;
      const insert = await db.execute({
        sql: `INSERT INTO chesscom_games
                (id, user_id, game_url, pgn, end_time, time_class, rated,
                 white_username, white_result, black_username, black_result, imported_at, analyzed_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
              ON CONFLICT (user_id, game_url) DO NOTHING`,
        args: [
          randomUUID(),
          user.id,
          `https://lichess.org/${id}`,
          pgn,
          endTime,
          speed === 'correspondence' ? 'daily' : speed,
          game.rated === true ? 1 : 0,
          whiteUsername,
          resultFor(winner, 'white'),
          blackUsername,
          resultFor(winner, 'black'),
          now,
        ],
      });
      if (insert.rowsAffected > 0) imported++;
      else skipped++;
    }
    return c.json({ imported, skipped, total: parsed.length });
  });

  return app;
}
