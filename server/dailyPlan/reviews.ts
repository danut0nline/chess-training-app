import type { DailyPlanSettings, MistakePlanExplanation } from '../../shared/dailyPlan.ts';
import type { Db } from '../db.ts';
import type { SqlStatement } from '../review.ts';
import { selectMistakeReviews } from './mistakeSelection.ts';

export async function selectPlanReviews(
  db: Db,
  userId: string,
  planDate: string,
  now: number,
  settings: DailyPlanSettings,
): Promise<{ explanation: MistakePlanExplanation; statements: SqlStatement[] }> {
  const mistakes = await selectMistakeReviews(db, userId, now, settings.reviewMistakes);
  const due = await db.execute({
    sql: `SELECT c.puzzle_id
          FROM review_cards c JOIN puzzles p ON p.id = c.puzzle_id
          WHERE c.user_id = ? AND c.due_at <= ?
            AND NOT EXISTS (SELECT 1 FROM game_mistake_puzzles gmp WHERE gmp.user_id = c.user_id AND gmp.puzzle_id = c.puzzle_id)
          ORDER BY c.due_at,
                   CASE WHEN c.last_result = 'failed' THEN 0 WHEN c.last_result IS NULL THEN 1 ELSE 2 END,
                   c.puzzle_id
          LIMIT ?`,
    args: [userId, now, settings.review],
  });
  const statements: SqlStatement[] = [
    ...mistakes.ids.map((puzzleId, position) => ({
      sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
            VALUES (?, ?, ?, 'reviewMistake', ?)
            ON CONFLICT DO NOTHING`,
      args: [userId, planDate, position, puzzleId],
    })),
    ...due.rows.map((row, index) => ({
      sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
            VALUES (?, ?, ?, 'review', ?)
            ON CONFLICT DO NOTHING`,
      args: [userId, planDate, mistakes.ids.length + index, String(row.puzzle_id)],
    })),
  ];
  return { explanation: mistakes.explanation, statements };
}
