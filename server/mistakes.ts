import { Hono } from 'hono';
import type { Db } from './db.ts';
import { requireUser, type Env } from './middleware.ts';
import type { GameMistakeListResponse, GameMistakePuzzle } from '../shared/mistakes.ts';

const MAX_LIST = 200;

export function mistakeRoutes(deps: { db: Db }): Hono<Env> {
  const { db } = deps;
  const app = new Hono<Env>();
  app.use('*', requireUser(db));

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
