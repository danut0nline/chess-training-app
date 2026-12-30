import { Hono } from 'hono';
import type { Db } from './db.ts';
import { requireUser, type Env } from './middleware.ts';
import type { GameMistakeListResponse, GameMistakePuzzle, GameMistakeReport } from '../shared/mistakes.ts';

const MAX_LIST = 200;

export async function getGameMistakeReport(db: Db, userId: string): Promise<GameMistakeReport> {
  const res = await db.execute({
    sql: `WITH recent_games AS (
              SELECT id, game_url
              FROM chesscom_games
              WHERE user_id = ? AND analyzed_at IS NOT NULL
              ORDER BY end_time DESC, imported_at DESC, id DESC
              LIMIT 100
            ), saved AS (
              SELECT gmp.*, ((gmp.ply - 1) / 20) * 10 + 1 AS start_move
              FROM game_mistake_puzzles gmp
              JOIN recent_games g ON
                (gmp.source = 'chesscom' AND gmp.source_game_id = g.id)
                OR (gmp.source = 'lichess' AND g.game_url = 'https://lichess.org/' || gmp.source_game_id)
              WHERE gmp.user_id = ? AND gmp.ply > 0 AND gmp.classification IN ('mistake', 'blunder')
            ), totals AS (
              SELECT COUNT(*) AS total, COUNT(DISTINCT (source, source_game_id)) AS games,
                     (SELECT COUNT(*) FROM recent_games) AS analyzed_games FROM saved
            ), areas AS (
              SELECT start_move, COUNT(*) FILTER (WHERE classification = 'mistake') AS mistakes,
                     COUNT(*) FILTER (WHERE classification = 'blunder') AS blunders,
                     COUNT(DISTINCT (source, source_game_id)) AS games
              FROM saved GROUP BY start_move
            ), examples AS (
              SELECT DISTINCT ON (start_move) start_move, source, game_url, ply, played_san, best_uci, classification
              FROM saved
              ORDER BY start_move, CASE WHEN classification = 'blunder' THEN 0 ELSE 1 END, created_at DESC, id
            )
            SELECT areas.*, totals.total, totals.games AS total_games, totals.analyzed_games,
                   examples.source, examples.game_url, examples.ply, examples.played_san,
                   examples.best_uci, examples.classification
            FROM totals LEFT JOIN areas ON TRUE LEFT JOIN examples USING (start_move)
            ORDER BY (areas.mistakes + areas.blunders) DESC, areas.blunders DESC, areas.start_move`,
    args: [userId, userId],
  });
  const areas: GameMistakeReport['areas'] = res.rows
    .filter(row => row.start_move != null)
    .map(row => ({
      startMove: Number(row.start_move),
      endMove: Number(row.start_move) + 9,
      mistakes: Number(row.mistakes),
      blunders: Number(row.blunders),
      games: Number(row.games),
      example: {
        source: row.source as GameMistakePuzzle['source'],
        gameUrl: row.game_url == null ? null : String(row.game_url),
        ply: Number(row.ply),
        playedSan: String(row.played_san),
        bestUci: row.best_uci == null ? null : String(row.best_uci),
        classification: row.classification as GameMistakePuzzle['classification'],
      },
    }));
  return {
    total: Number(res.rows[0]?.total ?? 0),
    games: Number(res.rows[0]?.total_games ?? 0),
    analyzedGames: Number(res.rows[0]?.analyzed_games ?? 0),
    areas,
  };
}

export function mistakeRoutes(deps: { db: Db }): Hono<Env> {
  const { db } = deps;
  const app = new Hono<Env>();
  app.use('*', requireUser(db));

  app.get('/report', async c => c.json(await getGameMistakeReport(db, c.get('user').id)));

  app.get('/', async c => {
    const userId = c.get('user').id;
    const res = await db.execute({
      sql: `SELECT id, puzzle_id, source, source_game_id, game_url, ply, classification, played_san, best_uci, fen_before, created_at
            FROM game_mistake_puzzles
            WHERE user_id = ?
            ORDER BY created_at DESC, ply DESC
            LIMIT ${MAX_LIST}`,
      args: [userId],
    });
    const items: GameMistakePuzzle[] = res.rows.map(row => {
      const r = row as Record<string, unknown>;
      return {
        id: String(r.id),
        puzzleId: String(r.puzzle_id),
        source: String(r.source) as GameMistakePuzzle['source'],
        sourceGameId: String(r.source_game_id),
        gameUrl: r.game_url == null ? null : String(r.game_url),
        ply: Number(r.ply),
        classification: String(r.classification) as GameMistakePuzzle['classification'],
        playedSan: String(r.played_san),
        bestUci: r.best_uci == null ? null : String(r.best_uci),
        fenBefore: String(r.fen_before),
        createdAt: Number(r.created_at),
      };
    });
    return c.json({ items } satisfies GameMistakeListResponse);
  });

  return app;
}
