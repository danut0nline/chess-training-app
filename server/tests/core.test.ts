// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { decrypt, encrypt, pkceChallenge } from '../crypto.ts';
import { seededShuffle } from '../random.ts';
import { createTestDb } from './helpers/testDb.ts';

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';

describe('token encryption', () => {
  it('round-trips', () => {
    const secret = 'oauth-access-token';
    const encrypted = encrypt(secret, KEY);
    expect(encrypted).not.toContain(secret);
    expect(decrypt(encrypted, KEY)).toBe(secret);
  });
  it('uses a fresh IV per call', () => {
    expect(encrypt('x', KEY)).not.toBe(encrypt('x', KEY));
  });
  it('fails with the wrong key', () => {
    const encrypted = encrypt('x', KEY);
    expect(() => decrypt(encrypted, 'b3RoZXIta2V5')).toThrow();
  });
});

describe('pkce', () => {
  it('is deterministic and base64url', () => {
    const challenge = pkceChallenge('verifier');
    expect(challenge).toBe(pkceChallenge('verifier'));
    expect(challenge).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe('seededShuffle', () => {
  it('is deterministic for a seed and differs across seeds', () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f'];
    expect(seededShuffle(items, 'run:1')).toEqual(seededShuffle(items, 'run:1'));
    expect(seededShuffle(items, 'run:1')).not.toEqual(seededShuffle(items, 'run:2'));
    expect(seededShuffle(items, 'run:1').sort()).toEqual(items);
  });
});

describe('migrations', () => {
  it('creates the sets table with normal default mode', async () => {
    const db = await createTestDb();
    await db.execute({
      sql: `INSERT INTO sets (id, user_id, name, themes, puzzle_count, repetitions, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: ['set-1', 'user-1', 'Legacy set', '[]', 20, 4, 1],
    });

    const row = await db.execute({ sql: 'SELECT mode, difficulty FROM sets WHERE id = ?', args: ['set-1'] });
    expect(row.rows[0].mode).toBe('normal');
    expect(row.rows[0].difficulty).toBe('normal');
  });

  it('creates idempotent indexes for recent drill runs and uses them for ordered queries', async () => {
    const db = await createTestDb();
    const migration = await readFile(
      new URL('../drizzle/0012_recent_run_indexes.sql', import.meta.url),
      'utf8',
    );
    await db.execute(migration);
    await db.execute(migration);

    for (const table of ['hanging_runs', 'attacked_runs']) {
      const indexName = `idx_${table}_user_started_at`;
      const indexes = await db.execute({
        sql: 'SELECT indexdef FROM pg_indexes WHERE schemaname = ? AND indexname = ?',
        args: ['public', indexName],
      });
      expect(indexes.rows).toHaveLength(1);
      expect(indexes.rows[0].indexdef).toContain('(user_id, started_at DESC)');
      await db.execute(`
        INSERT INTO ${table} (id, user_id, mode, status, score, started_at)
        SELECT 'run-' || n, CASE WHEN n <= 12000 THEN 'user-1' ELSE 'user-2' END,
               'test', 'completed', 0, n
        FROM generate_series(1, 15000) AS n
      `);
      await db.execute(`ANALYZE ${table}`);
      const query = `SELECT * FROM ${table} WHERE user_id = ? ORDER BY started_at DESC LIMIT 10`;
      const rows = await db.execute({ sql: query, args: ['user-1'] });
      expect(rows.rows.map(row => Number(row.started_at))).toEqual([
        12000, 11999, 11998, 11997, 11996, 11995, 11994, 11993, 11992, 11991,
      ]);
      const plan = await db.execute({ sql: `EXPLAIN ${query}`, args: ['user-1'] });
      const text = plan.rows.map(row => row['QUERY PLAN']).join('\n');
      expect(text).toContain(indexName);
      expect(text).not.toContain('Sort');
    }
  });
});
