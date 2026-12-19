import { createClient, type Client } from '@libsql/client';
import { SCHEMA } from './schema.ts';

export type Db = Client;

export function createDb(url: string, authToken?: string): Db {
  return createClient({ url, authToken });
}

export async function migrate(db: Db): Promise<void> {
  for (const statement of SCHEMA) await db.execute(statement);
  // Older databases predate sets.mode; add it with the normal-mode default.
  const columns = await db.execute(`PRAGMA table_info('sets')`);
  if (!columns.rows.some(row => String(row.name) === 'mode')) {
    await db.execute(`ALTER TABLE sets ADD COLUMN mode TEXT NOT NULL DEFAULT 'normal'`);
  }
  // Same for the daily plan session options.
  const planColumns = await db.execute(`PRAGMA table_info('daily_plans')`);
  const planNames = new Set(planColumns.rows.map(row => String(row.name)));
  if (!planNames.has('selection')) {
    await db.execute(`ALTER TABLE daily_plans ADD COLUMN selection TEXT NOT NULL DEFAULT 'random'`);
  }
  if (!planNames.has('mode')) {
    await db.execute(`ALTER TABLE daily_plans ADD COLUMN mode TEXT NOT NULL DEFAULT 'mixed'`);
  }
  if (!planNames.has('focus_themes')) {
    await db.execute(`ALTER TABLE daily_plans ADD COLUMN focus_themes TEXT`);
  }
}
