// Shared locking and position allocation for daily-plan item writers.

import type { Db, Tx } from '../db.ts';

type Executor = Pick<Db, 'execute'> | Pick<Tx, 'execute'>;

// (user_id, plan_date, position) is the primary key, so every writer that
// appends or reorders items must take the daily_plans row lock first. Holding
// the lock inside a short transaction serializes concurrent serverless
// requests without keeping a database lock open during external API calls.
export const lockDailyPlanItems = async (tx: Executor, userId: string, planDate: string) => {
  await tx.execute({
    sql: 'SELECT 1 FROM daily_plans WHERE user_id = ? AND plan_date = ? FOR UPDATE',
    args: [userId, planDate],
  });
};

export const nextDailyPlanPosition = async (
  tx: Executor,
  userId: string,
  planDate: string,
): Promise<number> => {
  const res = await tx.execute({
    sql: `SELECT COALESCE(MAX(position), -1) + 1 AS next_position
          FROM daily_plan_items WHERE user_id = ? AND plan_date = ?`,
    args: [userId, planDate],
  });
  return Number(res.rows[0]?.next_position ?? 0);
};
