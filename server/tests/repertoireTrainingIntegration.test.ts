// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { encrypt } from '../crypto.ts';
import { parsePgn } from '../repertoirePgn.ts';
import { createSession } from '../sessions.ts';
import { createTestDb } from './helpers/testDb.ts';
import type { OpeningNext, OpeningResult } from '../../shared/repertoireTraining.ts';

describe('opening training incremental integration', () => {
  it('uses active user occurrences, preserves unresolved positions and acknowledges only captured sources', async () => {
    const db = await createTestDb();
    const config = loadConfig({ COOKIE_SECURE: 'false' });
    for (const id of ['alice', 'bob'])
      await db.execute({
        sql: 'INSERT INTO users (id,username,access_token,created_at,updated_at) VALUES (?,?,?,?,?)',
        args: [id, id, encrypt(`token-${id}`, config.tokenEncryptionKey), 1, 1],
      });
    await db.execute(
      "INSERT INTO repertoire_studies (user_id,color,study_id,name) VALUES ('alice','white','study001','Training')",
    );
    const pgn =
      '[Event "Training"]\n[Result "*"]\n[ChapterURL "https://lichess.org/study/study001/chapter1"]\n\n1. e4 e5 2. Nf3 *';
    const chapter = parsePgn(pgn)[0]!;
    const root = chapter.root.positionKey;
    const opponent = chapter.root.children[0]!.positionKey;
    const occurrence = async (
      user: string,
      game: string,
      state: string,
      position: string,
      kind: string,
      version = 'v1',
    ) => {
      await db.execute({
        sql: `INSERT INTO repertoire_analysis_receipts (user_id,game_id,analysis_version,state,created_at)
              VALUES (?,?,?,?,1)`,
        args: [user, game, version, state],
      });
      await db.execute({
        sql: `INSERT INTO repertoire_occurrences
          (user_id,game_id,analysis_version,decision_key,color,position_key,ply,platform,kind,evidence)
          VALUES (?,?,?,?,'white',?,1,'lichess',?,?)`,
        args: [
          user,
          game,
          version,
          `white|${position}`,
          position,
          kind,
          JSON.stringify({
            gameUrl: `https://lichess.org/${game}`,
            playedUci: 'g1f3',
            classification: 'mistake',
          }),
        ],
      });
    };
    await occurrence('alice', 'active', 'processed', root, 'mistake');
    await occurrence('alice', 'old', 'superseded', root, 'mistake');
    await occurrence('alice', 'unresolved', 'processed', opponent, 'missing_opponent_branch');
    await occurrence('bob', 'private', 'processed', root, 'mistake');
    await db.execute(
      `INSERT INTO chesscom_games
       (id,user_id,game_url,pgn,end_time,time_class,white_username,white_result,black_username,black_result,imported_at)
       VALUES ('unknown','alice','https://lichess.org/unknown','1. e4 *',1,'rapid','other','draw','someone','draw',1)`,
    );
    await db.execute(
      `INSERT INTO repertoire_analysis_receipts (user_id,game_id,analysis_version,state,created_at)
       VALUES ('alice','unknown','v1','pending',1)`,
    );
    const fetchMock = async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/token/test') {
        const token = String(init?.body);
        return Response.json({
          [token]: { userId: token.replace('token-', ''), scopes: 'study:read,study:write' },
        });
      }
      if (path === '/api/study/study001.pgn') return new Response(pgn);
      throw new Error(`Unexpected remote path: ${path}`);
    };
    const app = createApp({ db, config, fetch: fetchMock as typeof fetch });
    const alice = `liu_session=${await createSession(db, 'alice', 60000)}`;
    const bob = `liu_session=${await createSession(db, 'bob', 60000)}`;
    const post = (path: string, body: unknown, cookie = alice) =>
      app.request(path, {
        method: 'POST',
        headers: { Cookie: cookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const firstResponse = await post('/api/opening-training/next', { color: 'white' });
    expect(firstResponse.status).toBe(200);
    const first = (await firstResponse.json()) as OpeningNext;
    expect(first.task).toMatchObject({ decisionKey: `white|${root}`, priority: 'mistake' });
    expect(first.task!.sources.map(item => item.gameId)).toEqual(['active']);
    expect(first.unresolved.map(item => item.gameId)).toEqual(['unresolved']);
    const statusAfterFirst = await app.request('/api/repertoire-incremental/status', {
      headers: { Cookie: alice },
    });
    expect(await statusAfterFirst.json()).toMatchObject({
      pending: 0,
      ineligible: 1,
      ineligibleGames: [{ game_id: 'unknown', error: expect.stringContaining('Cannot identify your side') }],
    });

    await occurrence('alice', 'later', 'processed', root, 'mistake', 'v2');
    await db.execute(
      `INSERT INTO repertoire_occurrences
         (user_id,game_id,analysis_version,decision_key,color,position_key,ply,platform,kind,evidence)
       SELECT user_id,game_id,analysis_version,decision_key,color,position_key,3,platform,kind,evidence
         FROM repertoire_occurrences WHERE user_id='alice' AND game_id='active' AND ply=1 AND kind='mistake'`,
    );
    await db.execute(
      `INSERT INTO repertoire_occurrences
         (user_id,game_id,analysis_version,decision_key,color,position_key,ply,platform,kind,evidence)
       SELECT user_id,game_id,analysis_version,decision_key,color,position_key,ply,platform,'off_repertoire',evidence
         FROM repertoire_occurrences WHERE user_id='alice' AND game_id='active' AND ply=1 AND kind='mistake'`,
    );
    const pending = (await (
      await post('/api/opening-training/next', { color: 'white' })
    ).json()) as OpeningNext;
    expect(pending.task!.attemptId).toBe(first.task!.attemptId);
    expect(pending.task!.sources.map(item => [item.gameId, item.ply, item.kind])).toEqual([
      ['active', 1, 'mistake'],
    ]);
    await db.execute(
      `INSERT INTO chesscom_games
       (id,user_id,game_url,pgn,end_time,time_class,white_username,white_result,black_username,black_result,imported_at)
       VALUES ('failed','alice','https://lichess.org/failed','1. e4 *',1,'rapid','alice','draw','bob','draw',1)`,
    );
    await db.execute(
      `INSERT INTO chesscom_analyses (user_id,game_id,analysis_json,engine,depth,analyzed_at)
       VALUES ('alice','failed','{','test',1,1)`,
    );
    await db.execute(
      `INSERT INTO repertoire_analysis_receipts (user_id,game_id,analysis_version,state,created_at)
       VALUES ('alice','failed','v1','pending',1)`,
    );
    expect(
      (await post(`/api/opening-training/${first.task!.attemptId}/attempt`, { uci: 'g1f3' }, bob)).status,
    ).toBe(400);
    const gradeResponse = await post(`/api/opening-training/${first.task!.attemptId}/attempt`, {
      uci: 'g1f3',
      outcome: 'correct',
    });
    expect(gradeResponse.status).toBe(200);
    const grade = (await gradeResponse.json()) as OpeningResult;
    expect(grade.outcome).toBe('game-mistake');
    const repeated = await post(`/api/opening-training/${first.task!.attemptId}/attempt`, { uci: 'g1f3' });
    expect(await repeated.json()).toEqual(grade);
    const acknowledged = await db.execute(
      'SELECT game_id FROM repertoire_training_attempt_sources WHERE user_id = ? ORDER BY game_id',
      ['alice'],
    );
    expect(acknowledged.rows.map(row => row.game_id)).toEqual(['active']);

    const next = (await (await post('/api/opening-training/next', { color: 'white' })).json()) as OpeningNext;
    expect(next.task).toMatchObject({ decisionKey: `white|${root}`, priority: 'mistake' });
    expect(next.task!.sources.map(item => [item.gameId, item.ply, item.kind])).toEqual([
      ['active', 1, 'off_repertoire'],
      ['active', 3, 'mistake'],
      ['later', 1, 'mistake'],
    ]);
    expect(next.unresolved.map(item => item.gameId)).toEqual(['unresolved']);
    expect(next.processingWarning).toContain('processing failed');
    const statusAfterFailure = await app.request('/api/repertoire-incremental/status', {
      headers: { Cookie: alice },
    });
    expect(await statusAfterFailure.json()).toMatchObject({
      pending: 1,
      games: [{ game_id: 'failed', error: expect.stringContaining('processing needs') }],
      ineligible: 1,
    });
    expect(
      (await db.execute('SELECT repetitions FROM repertoire_progress WHERE user_id = ?', ['alice'])).rows,
    ).toHaveLength(1);
  });
});
