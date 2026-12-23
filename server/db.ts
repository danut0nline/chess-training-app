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
}
