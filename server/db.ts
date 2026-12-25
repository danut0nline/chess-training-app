import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate as drizzleMigrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import * as schema from './schema.ts';

const { Pool } = pg;

export type Row = Record<string, any>;

export interface CompatResult<T = Row> {
  rows: T[];
  rowsAffected: number;
  /** Compat alias; Postgres does not expose SQLite's lastInsertRowid. */
  lastInsertRowid: undefined;
}

type DrizzleDb = NodePgDatabase<typeof schema>;

export type Tx = {
  execute<T = Row>(
    stmt: { sql: string; args?: unknown[] } | string,
    args?: unknown[],
  ): Promise<CompatResult<T>>;
  batch(
    statements: Array<{ sql: string; args?: unknown[] }>,
    mode?: 'write' | 'read',
  ): Promise<CompatResult[]>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  close(): void;
};

export type Db = Omit<DrizzleDb, 'execute' | 'transaction'> & {
  $client: pg.Pool;
  /** Transitional compat for legacy libsql-style calls. Prefer Drizzle/typed SQL. */
  execute<T = Row>(
    stmt: { sql: string; args?: unknown[] } | string,
    args?: unknown[],
  ): Promise<CompatResult<T>>;
  batch(
    statements: Array<{ sql: string; args?: unknown[] }>,
    mode?: 'write' | 'read',
  ): Promise<CompatResult[]>;
  transaction(mode: string): Promise<Tx>;
  transaction<T>(mode: string, fn: (tx: Tx & Db) => Promise<T>): Promise<T>;
  transaction<T>(fn: (tx: Tx & Db) => Promise<T>, config?: unknown): Promise<T>;
};

const toPgPlaceholders = (sqlText: string): string => {
  let i = 0;
  return sqlText.replace(/\?/g, () => `$${++i}`);
};

const makeExecutor = (queryable: Pick<pg.Pool, 'query'> | pg.PoolClient) => {
  const execute = async <T = Row>(
    stmt: { sql: string; args?: unknown[] } | string,
    argsMaybe?: unknown[],
  ) => {
    const sqlText = typeof stmt === 'string' ? stmt : stmt.sql;
    const args = typeof stmt === 'string' ? (argsMaybe ?? []) : (stmt.args ?? argsMaybe ?? []);
    const res = await queryable.query(toPgPlaceholders(sqlText), args as any[]);
    return { rows: res.rows as T[], rowsAffected: res.rowCount ?? 0, lastInsertRowid: undefined };
  };
  return execute;
};

const makeBatch =
  (pool: pg.Pool) =>
  async (statements: Array<{ sql: string; args?: unknown[] }>, _mode?: 'write' | 'read') => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const results: CompatResult[] = [];
      for (const stmt of statements) {
        const res = await client.query(toPgPlaceholders(stmt.sql), (stmt.args ?? []) as any[]);
        results.push({ rows: res.rows, rowsAffected: res.rowCount ?? 0, lastInsertRowid: undefined });
      }
      await client.query('COMMIT');
      return results;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  };

export function createDb(url: string, _authToken?: string): Db {
  const pool = new Pool({
    connectionString: url,
    // Neon/Vercel serverless: keep pool small; pooled Neon endpoint handles fan-in.
    max: process.env.VERCEL ? 1 : 10,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    allowExitOnIdle: true,
  });
  const db = drizzle(pool, { schema }) as unknown as Db;
  (db as any).$client = pool;
  (db as any).execute = makeExecutor(pool);
  (db as any).batch = makeBatch(pool);
  (db as any).transaction = async (modeOrFn: any, fnMaybe?: any) => {
    const fn = typeof modeOrFn === 'function' ? modeOrFn : fnMaybe;
    // Interactive transaction (libsql style): const tx = await db.transaction('write'); ... tx.commit()/rollback()
    if (typeof fn !== 'function') {
      const client = await pool.connect();
      await client.query('BEGIN');
      let closed = false;
      const release = () => {
        if (!closed) {
          closed = true;
          client.release();
        }
      };
      const tx: any = {
        execute: makeExecutor(client),
        batch: async (statements: Array<{ sql: string; args?: unknown[] }>) => {
          const results: CompatResult[] = [];
          for (const stmt of statements) {
            const res = await client.query(toPgPlaceholders(stmt.sql), (stmt.args ?? []) as any[]);
            results.push({ rows: res.rows, rowsAffected: res.rowCount ?? 0, lastInsertRowid: undefined });
          }
          return results;
        },
        commit: async () => {
          try {
            await client.query('COMMIT');
          } finally {
            release();
          }
        },
        rollback: async () => {
          try {
            await client.query('ROLLBACK');
          } finally {
            release();
          }
        },
        close: release,
      };
      return tx;
    }
    // Callback transaction
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tx: any = {
        execute: makeExecutor(client),
        batch: async (statements: Array<{ sql: string; args?: unknown[] }>) => {
          const results: CompatResult[] = [];
          for (const stmt of statements) {
            const res = await client.query(toPgPlaceholders(stmt.sql), (stmt.args ?? []) as any[]);
            results.push({ rows: res.rows, rowsAffected: res.rowCount ?? 0, lastInsertRowid: undefined });
          }
          return results;
        },
      };
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  };
  return db;
}

// Safe to log: identifies the database without exposing credentials.
export function databaseLabel(url: string): string {
  try {
    const u = new URL(url);
    const db = u.pathname.replace(/^\//, '') || 'postgres';
    return u.host ? `${u.host}/${db}` : db;
  } catch {
    return 'postgres database';
  }
}

export async function migrate(db: Db): Promise<void> {
  await drizzleMigrate(db as unknown as DrizzleDb, {
    migrationsFolder: fileURLToPath(new URL('./drizzle', import.meta.url)),
  });
}

export async function closeDb(db: Db): Promise<void> {
  await (db as any).$client.end();
}

export { schema };
