import { createClient, type Client } from '@libsql/client';
import { SCHEMA } from './schema.ts';

export type Db = Client;

function trainingMoveCountFromJson(value: unknown): number {
  try {
    const moves: unknown = JSON.parse(String(value));
    return Array.isArray(moves) && moves.every(move => typeof move === 'string')
      ? Math.ceil(moves.length / 2)
      : 0;
  } catch {
    return 0;
  }
}

export function createDb(url: string, authToken?: string): Db {
  return createClient({ url, authToken });
}

// Safe to log: identifies the database without exposing the auth token.
export function databaseLabel(url: string): string {
  if (url.startsWith('file:')) return url;
  try {
    return new URL(url).host;
  } catch {
    return 'remote database';
  }
}

export async function migrate(db: Db): Promise<void> {
  for (const statement of SCHEMA) await db.execute(statement);
  // Older databases predate sets.mode; add it with the normal-mode default.
  const columns = await db.execute(`PRAGMA table_info('sets')`);
  if (!columns.rows.some(row => String(row.name) === 'mode')) {
    await db.execute(`ALTER TABLE sets ADD COLUMN mode TEXT NOT NULL DEFAULT 'normal'`);
  }
  const dailyPlanColumns = await db.execute(`PRAGMA table_info('daily_plans')`);
  if (!dailyPlanColumns.rows.some(row => String(row.name) === 'hanging_ready')) {
    await db.execute(`ALTER TABLE daily_plans ADD COLUMN hanging_ready INTEGER NOT NULL DEFAULT 0`);
  }
  if (!dailyPlanColumns.rows.some(row => String(row.name) === 'blind_ready')) {
    await db.execute(`ALTER TABLE daily_plans ADD COLUMN blind_ready INTEGER NOT NULL DEFAULT 0`);
  }
  if (!dailyPlanColumns.rows.some(row => String(row.name) === 'settings_applied')) {
    await db.execute(`ALTER TABLE daily_plans ADD COLUMN settings_applied INTEGER NOT NULL DEFAULT 1`);
  }
  const dailyPlanSettingsColumns = await db.execute(`PRAGMA table_info('daily_plan_settings')`);
  const dailyPlanSettingMigrations = [
    `ALTER TABLE daily_plan_settings ADD COLUMN endgame_enabled INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE daily_plan_settings ADD COLUMN endgame_material_family TEXT NOT NULL DEFAULT 'KPvK'`,
    `ALTER TABLE daily_plan_settings ADD COLUMN endgame_side TEXT NOT NULL DEFAULT 'white'`,
    `ALTER TABLE daily_plan_settings ADD COLUMN endgame_objective TEXT NOT NULL DEFAULT 'win'`,
  ];
  const dailyPlanSettingColumnNames = new Set(dailyPlanSettingsColumns.rows.map(row => String(row.name)));
  for (const [index, column] of [
    'endgame_enabled',
    'endgame_material_family',
    'endgame_side',
    'endgame_objective',
  ].entries()) {
    if (!dailyPlanSettingColumnNames.has(column)) {
      await db.execute(dailyPlanSettingMigrations[index]!);
    }
  }
  const hangingColumns = await db.execute(`PRAGMA table_info('hanging_exercises')`);
  if (!hangingColumns.rows.some(row => String(row.name) === 'puzzle_rating')) {
    await db.execute(`ALTER TABLE hanging_exercises ADD COLUMN puzzle_rating INTEGER NOT NULL DEFAULT 1500`);
  }
  if (!hangingColumns.rows.some(row => String(row.name) === 'puzzle_deviation')) {
    await db.execute(`ALTER TABLE hanging_exercises ADD COLUMN puzzle_deviation REAL NOT NULL DEFAULT 0`);
  }
  if (!hangingColumns.rows.some(row => String(row.name) === 'gave_up_at')) {
    await db.execute(`ALTER TABLE hanging_exercises ADD COLUMN gave_up_at INTEGER`);
  }
  const endgameAttemptColumns = await db.execute(`PRAGMA table_info('endgame_attempts')`);
  if (!endgameAttemptColumns.rows.some(row => String(row.name) === 'moves_json')) {
    await db.execute(`ALTER TABLE endgame_attempts ADD COLUMN moves_json TEXT NOT NULL DEFAULT '[]'`);
  }
  const endgameChallengeColumns = await db.execute(`PRAGMA table_info('endgame_challenges')`);
  if (!endgameChallengeColumns.rows.some(row => String(row.name) === 'optimal_move_count')) {
    await db.execute(`ALTER TABLE endgame_challenges ADD COLUMN optimal_move_count INTEGER`);
  }
  const endgameReceiptColumns = await db.execute(`PRAGMA table_info('endgame_attempt_receipts')`);
  const needsEndgameMoveCountBackfill = !endgameReceiptColumns.rows.some(
    row => String(row.name) === 'training_move_count',
  );
  if (needsEndgameMoveCountBackfill) {
    await db.execute(
      `ALTER TABLE endgame_attempt_receipts ADD COLUMN training_move_count INTEGER NOT NULL DEFAULT 0`,
    );
  }
  if (needsEndgameMoveCountBackfill) {
    const legacyAttempts = await db.execute('SELECT user_id, id, moves_json FROM endgame_attempts');
    if (legacyAttempts.rows.length > 0) {
      await db.batch(
        legacyAttempts.rows.map(row => ({
          sql: `UPDATE endgame_attempt_receipts SET training_move_count = ?
                WHERE user_id = ? AND id = ?`,
          args: [trainingMoveCountFromJson(row.moves_json), row.user_id, row.id],
        })),
        'write',
      );
    }
  }
  const endgameReceiptOptimalColumns = await db.execute(`PRAGMA table_info('endgame_attempt_receipts')`);
  if (!endgameReceiptOptimalColumns.rows.some(row => String(row.name) === 'optimal')) {
    await db.execute(`ALTER TABLE endgame_attempt_receipts ADD COLUMN optimal INTEGER NOT NULL DEFAULT 0`);
  }
  const ratingEventColumns = await db.execute(`PRAGMA table_info('app_rating_events')`);
  if (!ratingEventColumns.rows.some(row => String(row.name) === 'dedupe_key')) {
    await db.execute(`ALTER TABLE app_rating_events ADD COLUMN dedupe_key TEXT`);
  }
  if (!ratingEventColumns.rows.some(row => String(row.name) === 'skill_type')) {
    await db.execute(
      `ALTER TABLE app_rating_events ADD COLUMN skill_type TEXT NOT NULL DEFAULT 'unclassified'`,
    );
  }
  await db.execute(
    `CREATE INDEX IF NOT EXISTS idx_app_rating_events_user_skill
     ON app_rating_events(user_id, skill_type, played_at, id)`,
  );
  await db.execute(
    `CREATE INDEX IF NOT EXISTS idx_app_rating_events_user_module
     ON app_rating_events(user_id, module, played_at, id)`,
  );
  await db.execute(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_app_rating_events_dedupe
     ON app_rating_events(dedupe_key)`,
  );
  const timingColumns = [
    'first_move_ms',
    'first_move_time_ms',
    'time_to_first_move_ms',
    'pre_first_move_ms',
    'pre_first_move_time_ms',
    'calculation_ms',
    'calculation_time_ms',
    'hidden_ply',
    'hidden_ply_count',
    'hidden_plies',
    'time_limit_violated',
    'timed_out',
    'solution_length',
  ];
  for (const table of ['daily_plan_attempts', 'solve_attempts', 'attempts', 'review_attempts']) {
    const existing = await db.execute(`PRAGMA table_info('${table}')`);
    const names = new Set(existing.rows.map(row => String(row.name)));
    for (const column of timingColumns) {
      if (!names.has(column)) {
        await db.execute(`ALTER TABLE ${table} ADD COLUMN ${column} INTEGER`);
      }
    }
  }
  await backfillRatingSkillTypes(db);
}

const backfillRatingSkillTypes = async (db: Db): Promise<void> => {
  // Only infer a type from authoritative source records. Unmatched/ambiguous
  // events retain the explicit legacy marker and remain part of the pooled rating.
  await db.execute({
    sql: `UPDATE app_rating_events
          SET skill_type = CASE
            WHEN (SELECT kind FROM daily_plan_attempts a
                  WHERE a.id = app_rating_events.id AND a.user_id = app_rating_events.user_id) = 'rating'
              THEN 'normalTactics'
            WHEN (SELECT kind FROM daily_plan_attempts a
                  WHERE a.id = app_rating_events.id AND a.user_id = app_rating_events.user_id) = 'review'
              THEN 'normalTactics'
            WHEN EXISTS (SELECT 1 FROM review_attempts a
                         WHERE a.id = app_rating_events.id AND a.user_id = app_rating_events.user_id)
              THEN 'normalTactics'
            WHEN (SELECT kind FROM daily_plan_attempts a
                  WHERE a.id = app_rating_events.id AND a.user_id = app_rating_events.user_id) = 'calculation'
              THEN 'fullCalculation'
            WHEN (SELECT kind FROM daily_plan_attempts a
                  WHERE a.id = app_rating_events.id AND a.user_id = app_rating_events.user_id) = 'blind'
              THEN 'blindTactics'
            WHEN (SELECT type FROM daily_plan_hanging_exercises h
                  WHERE h.id = app_rating_events.id AND h.user_id = app_rating_events.user_id) = 'oneMoveBlunder'
              THEN 'hangingAfterMove'
            WHEN (SELECT type FROM daily_plan_hanging_exercises h
                  WHERE h.id = app_rating_events.id AND h.user_id = app_rating_events.user_id) = 'variationBlunder'
              THEN 'hangingAfterVariation'
            WHEN (SELECT type FROM daily_plan_hanging_exercises h
                  WHERE h.id = app_rating_events.id AND h.user_id = app_rating_events.user_id) = 'loosePieces'
              THEN 'undefendedPieces'
            ELSE skill_type
          END
          WHERE module = 'dailyPlan' AND skill_type = 'unclassified'
            AND (
              EXISTS (SELECT 1 FROM daily_plan_attempts a
                      WHERE a.id = app_rating_events.id AND a.user_id = app_rating_events.user_id
                        AND a.kind IN ('rating', 'review', 'calculation', 'blind'))
              OR EXISTS (SELECT 1 FROM review_attempts a
                         WHERE a.id = app_rating_events.id AND a.user_id = app_rating_events.user_id)
              OR EXISTS (SELECT 1 FROM daily_plan_hanging_exercises h
                         WHERE h.id = app_rating_events.id AND h.user_id = app_rating_events.user_id
                           AND h.type IN ('oneMoveBlunder', 'variationBlunder', 'loosePieces'))
            )`,
  });
  await db.execute({
    sql: `UPDATE app_rating_events
          SET skill_type = CASE (
            SELECT i.kind FROM solve_attempts a
            JOIN solve_sessions s ON s.id = a.session_id AND s.user_id = app_rating_events.user_id
            JOIN solve_session_items i
              ON i.session_id = a.session_id AND i.puzzle_id = a.puzzle_id
            WHERE a.id = app_rating_events.id AND a.user_id = app_rating_events.user_id
          )
            WHEN 'normal' THEN 'normalTactics'
            WHEN 'calculation' THEN 'fullCalculation'
            ELSE skill_type
          END
          WHERE module = 'solve' AND skill_type = 'unclassified'
            AND EXISTS (
              SELECT 1 FROM solve_attempts a
              JOIN solve_sessions s ON s.id = a.session_id AND s.user_id = app_rating_events.user_id
              JOIN solve_session_items i
                ON i.session_id = a.session_id AND i.puzzle_id = a.puzzle_id
              WHERE a.id = app_rating_events.id AND a.user_id = app_rating_events.user_id
                AND i.kind IN ('normal', 'calculation')
            )`,
  });
  await db.execute({
    sql: `UPDATE app_rating_events
          SET skill_type = CASE (
            SELECT s.mode FROM attempts a
            JOIN runs r ON r.id = a.run_id AND r.user_id = app_rating_events.user_id
            JOIN sets s ON s.id = r.set_id AND s.user_id = app_rating_events.user_id
            WHERE a.id = app_rating_events.id
          )
            WHEN 'normal' THEN 'normalTactics'
            WHEN 'completeCalculation' THEN 'fullCalculation'
            ELSE skill_type
          END
          WHERE module = 'woodpecker' AND skill_type = 'unclassified'
            AND EXISTS (
              SELECT 1 FROM attempts a
              JOIN runs r ON r.id = a.run_id AND r.user_id = app_rating_events.user_id
              JOIN sets s ON s.id = r.set_id AND s.user_id = app_rating_events.user_id
              WHERE a.id = app_rating_events.id AND s.mode IN ('normal', 'completeCalculation')
            )`,
  });
  await db.execute({
    sql: `UPDATE app_rating_events SET skill_type = 'normalTactics'
          WHERE module = 'review' AND skill_type = 'unclassified'
            AND EXISTS (
              SELECT 1 FROM review_attempts a
              WHERE a.id = app_rating_events.id AND a.user_id = app_rating_events.user_id
            )`,
  });
  await db.execute({
    sql: `UPDATE app_rating_events
          SET skill_type = CASE (
            SELECT e.type FROM hanging_exercises e
            JOIN hanging_runs r ON r.id = e.run_id AND r.user_id = app_rating_events.user_id
            WHERE e.id = app_rating_events.id
          )
            WHEN 'oneMoveBlunder' THEN 'hangingAfterMove'
            WHEN 'variationBlunder' THEN 'hangingAfterVariation'
            WHEN 'loosePieces' THEN 'undefendedPieces'
            ELSE skill_type
          END
          WHERE module = 'hanging' AND skill_type = 'unclassified'
            AND EXISTS (
              SELECT 1 FROM hanging_exercises e
              JOIN hanging_runs r ON r.id = e.run_id AND r.user_id = app_rating_events.user_id
              WHERE e.id = app_rating_events.id
                AND e.type IN ('oneMoveBlunder', 'variationBlunder', 'loosePieces')
            )`,
  });
};
