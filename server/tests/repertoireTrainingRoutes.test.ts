// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { createTestDb } from './helpers/testDb.ts';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { encrypt } from '../crypto.ts';
import { createSession } from '../sessions.ts';
import type { OpeningNext } from '../../shared/repertoireTraining.ts';

describe('opening training routes', () => {
  it('requires a session and CSRF header, scopes attempts, and grades from current study', async () => {
    const db = await createTestDb();
    const migration = await db.$client.query(
      "SELECT to_regclass('public.repertoire_training_attempts') AS name",
    );
    if (!migration.rows[0].name)
      await db.$client.query(
        await readFile(new URL('../drizzle/0018_repertoire_training.sql', import.meta.url), 'utf8'),
      );
    const config = loadConfig({ COOKIE_SECURE: 'false' });
    for (const user of ['alice', 'bob'])
      await db.execute({
        sql: 'INSERT INTO users (id,username,access_token,created_at,updated_at) VALUES (?, ?, ?, 1, 1)',
        args: [user, user, encrypt(`token-${user}`, config.tokenEncryptionKey)],
      });
    await db.execute(
      "INSERT INTO repertoire_studies (user_id,color,study_id,name) VALUES ('alice','white','study001','White')",
    );
    let comment = 'Private note';
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/token/test') {
        const token = new Headers(init?.headers).get('Authorization')!.replace('Bearer ', '');
        return Response.json({
          [token]: { userId: token.replace('token-', ''), scopes: 'study:read,study:write' },
        });
      }
      if (url.pathname === '/api/study/study001.pgn')
        return new Response(
          `[Event "Test"]\n[Result "*"]\n[ChapterURL "https://lichess.org/study/study001/chapter1"]\n\n1. e4 { ${comment} } e5 *`,
        );
      throw new Error('Unexpected request');
    });
    const app = createApp({ db, config, fetch: fetch as typeof globalThis.fetch });
    const alice = `liu_session=${await createSession(db, 'alice', 60000)}`;
    const bob = `liu_session=${await createSession(db, 'bob', 60000)}`;
    db.$client.options.max = 1;
    const request = (path: string, cookie: string, body: unknown, csrf = true) =>
      app.request(`http://localhost/api/opening-training${path}`, {
        method: 'POST',
        headers: {
          Cookie: cookie,
          'Content-Type': 'application/json',
          ...(csrf ? { 'X-Requested-With': 'fetch' } : {}),
        },
        body: JSON.stringify(body),
      });
    expect((await request('/next', '', { color: 'white' })).status).toBe(401);
    expect((await request('/next', alice, { color: 'white' }, false)).status).toBe(403);
    const next = await request('/next', alice, { color: 'white' });
    expect(next.status).toBe(200);
    const task = ((await next.json()) as OpeningNext).task!;
    expect(JSON.stringify(task)).not.toContain('Private note');
    expect((await request(`/${task.attemptId}/attempt`, bob, { uci: 'e2e4' })).status).toBe(400);
    comment = 'Edited note';
    expect(
      (await request(`/${task.attemptId}/attempt`, alice, { uci: 'e2e4', result: 'solved' })).status,
    ).toBe(409);
    expect((await db.execute('SELECT * FROM repertoire_progress')).rows).toHaveLength(0);
    const fresh = (await (await request('/next', alice, { color: 'white' })).json()) as OpeningNext;
    const graded = await request(`/${fresh.task!.attemptId}/attempt`, alice, {
      uci: 'd2d4',
      result: 'solved',
    });
    expect(((await graded.json()) as { outcome: string }).outcome).toBe('off-repertoire');
    expect((await db.execute('SELECT repetitions FROM repertoire_progress')).rows[0]!.repetitions).toBe(0);
    await db.execute("DELETE FROM repertoire_progress WHERE user_id='alice'");
    const again = (await (await request('/next', alice, { color: 'white' })).json()) as OpeningNext;
    const [left, right] = await Promise.all([
      request(`/${again.task!.attemptId}/attempt`, alice, { uci: 'e2e4' }),
      request(`/${again.task!.attemptId}/attempt`, alice, { uci: 'e2e4' }),
    ]);
    expect(await left.json()).toEqual(await right.json());
    expect((await db.execute('SELECT repetitions FROM repertoire_progress')).rows[0]!.repetitions).toBe(1);
  });
});
