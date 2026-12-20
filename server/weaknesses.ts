import type { Db } from './db.ts';
import type { Weakness } from '../shared/woodpecker.ts';
import { rankWeaknesses } from './evaluation.ts';
import { themesForPuzzles } from './puzzles.ts';

// Themes the user misses most across every solving surface: Woodpecker runs,
// daily-plan sessions, spaced-repetition reviews and standalone solving.
export async function rankUserWeaknesses(db: Db, userId: string): Promise<Weakness[]> {
  const res = await db.execute({
    sql: `SELECT puzzle_id, duration_ms, result FROM (
            SELECT a.puzzle_id, a.duration_ms, a.result
            FROM attempts a JOIN runs r ON r.id = a.run_id
            WHERE r.user_id = ?
            UNION ALL
            SELECT puzzle_id, duration_ms, result FROM daily_plan_attempts WHERE user_id = ?
            UNION ALL
            SELECT puzzle_id, duration_ms, result FROM review_attempts WHERE user_id = ?
            UNION ALL
            SELECT puzzle_id, duration_ms, result FROM solve_attempts WHERE user_id = ?
          )`,
    args: [userId, userId, userId, userId],
  });
  const attempts = res.rows.map(row => ({
    puzzleId: String(row.puzzle_id),
    durationMs: Number(row.duration_ms),
    result: String(row.result) === 'solved' ? ('solved' as const) : ('failed' as const),
  }));
  if (!attempts.length) return [];
  const themes = await themesForPuzzles(db, [...new Set(attempts.map(attempt => attempt.puzzleId))]);
  return rankWeaknesses(attempts, themes);
}
