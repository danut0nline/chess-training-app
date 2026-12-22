// Reading a plan back: materializes completed reviews, builds items and counts,
// and projects the API summary shape.

import type { Config } from '../config.ts';
import type { Db } from '../db.ts';
import { themesForPuzzles } from '../puzzles.ts';
import type {
  DailyPlan,
  DailyPlanCounts,
  DailyPlanItem,
  DailyPlanKind,
  DailyPlanResult,
  DailyPlanSummary,
} from '../../shared/dailyPlan.ts';
import type { HangExerciseType } from '../../shared/hanging.ts';
import { ensurePlan } from './generation.ts';
import { getPlan, getSettings } from './store.ts';
import type { PlanError } from './types.ts';

export const parseKind = (value: unknown): DailyPlanKind =>
  value === 'review'
    ? 'review'
    : value === 'calculation'
      ? 'calculation'
      : value === 'blind'
        ? 'blind'
        : value === 'hanging'
          ? 'hanging'
          : 'rating';

export const parseHangType = (value: unknown): HangExerciseType =>
  value === 'variationBlunder' || value === 'loosePieces' ? value : 'oneMoveBlunder';

const parseResult = (value: unknown): DailyPlanResult => (value === 'solved' ? 'solved' : 'failed');

const sectionCount = (items: DailyPlanItem[], kind: DailyPlanKind) => {
  const matching = items.filter(item => item.kind === kind);
  return {
    total: matching.length,
    completed: matching.filter(item => item.completed).length,
    solved: matching.filter(item => item.result === 'solved').length,
    failed: matching.filter(item => item.result === 'failed').length,
  };
};

const countItems = (items: DailyPlanItem[]): DailyPlanCounts => ({
  total: items.length,
  completed: items.filter(item => item.completed).length,
  solved: items.filter(item => item.result === 'solved').length,
  failed: items.filter(item => item.result === 'failed').length,
  review: sectionCount(items, 'review'),
  rating: sectionCount(items, 'rating'),
  calculation: sectionCount(items, 'calculation'),
  blind: sectionCount(items, 'blind'),
  hanging: sectionCount(items, 'hanging'),
});

export const summaryOf = (plan: DailyPlan): DailyPlanSummary => ({
  date: plan.date,
  createdAt: plan.createdAt,
  ...(plan.puzzleRating === undefined ? {} : { puzzleRating: plan.puzzleRating }),
  ...(plan.ratingMin === undefined ? {} : { ratingMin: plan.ratingMin }),
  ...(plan.ratingMax === undefined ? {} : { ratingMax: plan.ratingMax }),
  ...(plan.randomError === undefined ? {} : { randomError: plan.randomError }),
  needsReconnect: plan.needsReconnect,
  counts: plan.counts,
});

export const loadPlan = async (
  db: Db,
  userId: string,
  planDate: string,
  error: PlanError = { needsReconnect: false },
): Promise<DailyPlan> => {
  const plan = await getPlan(db, userId, planDate);
  if (!plan) throw new Error('Daily plan missing');
  const createdAt = Number(plan.created_at);

  // If a review card was answered on the regular review page after the plan
  // snapshot was taken, reflect that completion here instead of asking for a
  // second review the same day.
  await db.execute({
    sql: `UPDATE daily_plan_items
          SET completed_at = (
                SELECT rc.last_reviewed_at FROM review_cards rc
                WHERE rc.user_id = daily_plan_items.user_id AND rc.puzzle_id = daily_plan_items.puzzle_id
              ),
              result = (
                SELECT rc.last_result FROM review_cards rc
                WHERE rc.user_id = daily_plan_items.user_id AND rc.puzzle_id = daily_plan_items.puzzle_id
              )
          WHERE user_id = ? AND plan_date = ? AND kind = 'review' AND completed_at IS NULL
            AND EXISTS (
              SELECT 1 FROM review_cards rc
              WHERE rc.user_id = daily_plan_items.user_id AND rc.puzzle_id = daily_plan_items.puzzle_id
                AND rc.last_reviewed_at IS NOT NULL AND rc.last_reviewed_at >= ?
            )`,
    args: [userId, planDate, createdAt],
  });

  const res = await db.execute({
    sql: `SELECT i.position, i.kind, i.puzzle_id, i.completed_at, i.result,
                 COALESCE(p.rating, h.puzzle_rating) AS item_rating, h.type AS hanging_type
          FROM daily_plan_items i LEFT JOIN puzzles p ON p.id = i.puzzle_id
          LEFT JOIN daily_plan_hanging_exercises h
            ON h.id = i.puzzle_id AND h.user_id = i.user_id AND h.plan_date = i.plan_date
          WHERE i.user_id = ? AND i.plan_date = ?
          ORDER BY i.position`,
    args: [userId, planDate],
  });
  const ids = res.rows.map(row => String(row.puzzle_id));
  const themes = await themesForPuzzles(db, ids);
  const items: DailyPlanItem[] = res.rows.map(row => {
    const puzzleId = String(row.puzzle_id);
    return {
      position: Number(row.position),
      kind: parseKind(row.kind),
      puzzleId,
      ...(row.hanging_type == null ? {} : { hangingType: parseHangType(row.hanging_type) }),
      rating: row.item_rating == null ? 0 : Number(row.item_rating),
      themes: themes.get(puzzleId) ?? [],
      completed: row.completed_at != null,
      ...(row.result == null ? {} : { result: parseResult(row.result) }),
      ...(row.completed_at == null ? {} : { completedAt: Number(row.completed_at) }),
    };
  });
  const counts = countItems(items);
  return {
    date: planDate,
    createdAt,
    settings: await getSettings(db, userId),
    settingsAppliedToCurrentPlan: Number(plan.settings_applied ?? 1) !== 0,
    ...(plan.puzzle_rating == null ? {} : { puzzleRating: Number(plan.puzzle_rating) }),
    ...(plan.rating_min == null ? {} : { ratingMin: Number(plan.rating_min) }),
    ...(plan.rating_max == null ? {} : { ratingMax: Number(plan.rating_max) }),
    ...(error.randomError === undefined ? {} : { randomError: error.randomError }),
    needsReconnect: error.needsReconnect,
    counts,
    items,
  };
};

export const loadFor = async (
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  planDate: string,
): Promise<DailyPlan> => {
  const error = await ensurePlan(db, config, fetchImpl, userId, planDate);
  return loadPlan(db, userId, planDate, error);
};
