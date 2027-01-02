// Database access for the persisted daily plan and its settings.

import type { Db } from '../db.ts';
import { DEFAULT_DAILY_PLAN_SETTINGS, type DailyPlanSettings } from '../../shared/dailyPlan.ts';
import { isGeneratedMaterialFamily } from '../../shared/endgame.ts';

export const getPlan = async (db: Db, userId: string, planDate: string) => {
  const res = await db.execute({
    sql: 'SELECT * FROM daily_plans WHERE user_id = ? AND plan_date = ?',
    args: [userId, planDate],
  });
  return res.rows[0];
};

export const getSettings = async (db: Db, userId: string): Promise<DailyPlanSettings> => {
  const res = await db.execute({
    sql: `SELECT review_count, review_mistakes_count, rating_count, calculation_count, blind_count, hanging_count,
                 analyzed_blunders_count, endgame_enabled, endgame_material_family, endgame_side, endgame_objective
          FROM daily_plan_settings WHERE user_id = ?`,
    args: [userId],
  });
  const row = res.rows[0];
  if (!row) return { ...DEFAULT_DAILY_PLAN_SETTINGS };
  return {
    review: Number(row.review_count),
    reviewMistakes:
      row.review_mistakes_count == null
        ? DEFAULT_DAILY_PLAN_SETTINGS.reviewMistakes
        : Number(row.review_mistakes_count),
    rating: Number(row.rating_count),
    calculation: Number(row.calculation_count),
    blind: Number(row.blind_count),
    hanging: Number(row.hanging_count),
    analyzedBlunders:
      row.analyzed_blunders_count == null
        ? DEFAULT_DAILY_PLAN_SETTINGS.analyzedBlunders
        : Number(row.analyzed_blunders_count),
    endgameEnabled: Number(row.endgame_enabled) !== 0,
    endgameMaterialFamily: isGeneratedMaterialFamily(row.endgame_material_family)
      ? row.endgame_material_family
      : DEFAULT_DAILY_PLAN_SETTINGS.endgameMaterialFamily,
    endgameSide: row.endgame_side === 'black' ? 'black' : 'white',
    endgameObjective: row.endgame_objective === 'draw' ? 'draw' : 'win',
  };
};

export const saveSettings = async (db: Db, userId: string, settings: DailyPlanSettings): Promise<void> => {
  await db.execute({
    sql: `INSERT INTO daily_plan_settings
            (user_id, review_count, review_mistakes_count, rating_count, calculation_count, blind_count, hanging_count,
             analyzed_blunders_count, endgame_enabled, endgame_material_family, endgame_side, endgame_objective)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            review_count = excluded.review_count,
            review_mistakes_count = excluded.review_mistakes_count,
            rating_count = excluded.rating_count,
            calculation_count = excluded.calculation_count,
            blind_count = excluded.blind_count,
            hanging_count = excluded.hanging_count,
            analyzed_blunders_count = excluded.analyzed_blunders_count,
            endgame_enabled = excluded.endgame_enabled,
            endgame_material_family = excluded.endgame_material_family,
            endgame_side = excluded.endgame_side,
            endgame_objective = excluded.endgame_objective`,
    args: [
      userId,
      settings.review,
      settings.reviewMistakes,
      settings.rating,
      settings.calculation,
      settings.blind,
      settings.hanging,
      settings.analyzedBlunders,
      settings.endgameEnabled ? 1 : 0,
      settings.endgameMaterialFamily,
      settings.endgameSide,
      settings.endgameObjective,
    ],
  });
};
