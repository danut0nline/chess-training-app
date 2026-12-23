import { createClient, type Client } from '@libsql/client';
import { SCHEMA } from './schema.ts';

export type Db = Client;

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
  const hangingColumns = await db.execute(`PRAGMA table_info('hanging_exercises')`);
  if (!hangingColumns.rows.some(row => String(row.name) === 'puzzle_rating')) {
    await db.execute(`ALTER TABLE hanging_exercises ADD COLUMN puzzle_rating INTEGER NOT NULL DEFAULT 1500`);
  }
  if (!hangingColumns.rows.some(row => String(row.name) === 'puzzle_deviation')) {
    await db.execute(`ALTER TABLE hanging_exercises ADD COLUMN puzzle_deviation REAL NOT NULL DEFAULT 0`);
  }
  const endgameAttemptColumns = await db.execute(`PRAGMA table_info('endgame_attempts')`);
  if (!endgameAttemptColumns.rows.some(row => String(row.name) === 'moves_json')) {
    await db.execute(`ALTER TABLE endgame_attempts ADD COLUMN moves_json TEXT NOT NULL DEFAULT '[]'`);
  }
}
