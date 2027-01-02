import type { Db } from '../db.ts';
import { getGameMistakeReport } from '../mistakes.ts';
import type { MistakePlanExplanation } from '../../shared/dailyPlan.ts';

export async function selectMistakeReviews(
  db: Db,
  userId: string,
  now: number,
  limit: number,
): Promise<{ ids: string[]; explanation: MistakePlanExplanation }> {
  const report = limit > 0 ? await getGameMistakeReport(db, userId) : undefined;
  // A range needs evidence from at least two affected games to suggest recurrence.
  const areas = (report?.areas ?? [])
    .filter(area => area.games >= 2)
    .map(({ startMove, endMove, mistakes, blunders, games }) => ({
      startMove,
      endMove,
      mistakes,
      blunders,
      games,
      selected: 0,
    }));
  if (limit === 0) {
    return {
      ids: [],
      explanation: { status: 'disabled', limit, selected: 0, prioritized: 0, areas },
    };
  }
  const due = await db.execute({
    sql: `SELECT c.puzzle_id, c.due_at, gmp.ply, gmp.classification, c.last_result
          FROM review_cards c
          JOIN puzzles p ON p.id = c.puzzle_id
          JOIN game_mistake_puzzles gmp ON gmp.user_id = c.user_id AND gmp.puzzle_id = c.puzzle_id
          WHERE c.user_id = ? AND c.due_at <= ?
          ORDER BY c.due_at,
                   CASE WHEN c.last_result = 'failed' THEN 0 WHEN c.last_result IS NULL THEN 1 ELSE 2 END,
                   c.puzzle_id`,
    args: [userId, now],
  });
  const ranked = new Map(areas.map((area, index) => [area.startMove, index]));
  const choices = new Map<string, { id: string; rank: number; order: number }>();
  for (const row of due.rows) {
    const id = String(row.puzzle_id);
    const ply = Number(row.ply);
    const start = Math.floor((ply - 1) / 20) * 10 + 1;
    const rank =
      ply > 0 && (row.classification === 'mistake' || row.classification === 'blunder')
        ? (ranked.get(start) ?? Infinity)
        : Infinity;
    const previous = choices.get(id);
    if (!previous) choices.set(id, { id, rank, order: choices.size });
    else if (rank < previous.rank) previous.rank = rank;
  }
  const selected = [...choices.values()].sort((a, b) => a.rank - b.rank || a.order - b.order).slice(0, limit);
  const prioritized = selected.filter(item => Number.isFinite(item.rank)).length;
  for (const item of selected) if (Number.isFinite(item.rank)) areas[item.rank]!.selected++;
  return {
    ids: selected.map(item => item.id),
    explanation: {
      status: !areas.length ? 'insufficient' : prioritized ? 'prioritized' : 'no-matching-due',
      limit,
      selected: selected.length,
      prioritized,
      areas,
    },
  };
}
