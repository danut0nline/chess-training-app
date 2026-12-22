// Database access for the persisted daily plan and its settings.

import type { Db } from '../db.ts';
import { DEFAULT_DAILY_PLAN_SETTINGS, type DailyPlanSettings } from '../../shared/dailyPlan.ts';

export const getPlan = async (db: Db, userId: string, planDate: string) => {
  const res = await db.execute({
    sql: 'SELECT * FROM daily_plans WHERE user_id = ? AND plan_date = ?',
    args: [userId, planDate],
  });
  return res.rows[0];
};

export const getSettings = async (db: Db, userId: string): Promise<DailyPlanSettings> => {
  const res = await db.execute({
    sql: `SELECT review_count, rating_count, calculation_count, blind_count, hanging_count
          FROM daily_plan_settings WHERE user_id = ?`,
    args: [userId],
  });
  const row = res.rows[0];
  if (!row) return { ...DEFAULT_DAILY_PLAN_SETTINGS };
  return {
    review: Number(row.review_count),
    rating: Number(row.rating_count),
    calculation: Number(row.calculation_count),
    blind: Number(row.blind_count),
    hanging: Number(row.hanging_count),
  };
};

export const saveSettings = async (db: Db, userId: string, settings: DailyPlanSettings): Promise<void> => {
  await db.execute({
    sql: `INSERT INTO daily_plan_settings
            (user_id, review_count, rating_count, calculation_count, blind_count, hanging_count)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            review_count = excluded.review_count,
            rating_count = excluded.rating_count,
            calculation_count = excluded.calculation_count,
            blind_count = excluded.blind_count,
            hanging_count = excluded.hanging_count`,
    args: [userId, settings.review, settings.rating, settings.calculation, settings.blind, settings.hanging],
  });
};
