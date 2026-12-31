// @vitest-environment node
import { Chess } from 'chess.js';
import { describe, expect, it, vi } from 'vitest';
import { createTestDb } from './helpers/testDb.ts';
import { loadConfig } from '../config.ts';
import { encrypt } from '../crypto.ts';
import { closeDb } from '../db.ts';
import { createSession } from '../sessions.ts';
import { createApp } from '../app.ts';
import { chesscomRoutes } from '../chesscom.ts';
import { repertoireIncrementalRoutes, resumeOpeningGames } from '../repertoireIncrementalRoutes.ts';
import { Hono } from 'hono';
import type { Env } from '../middleware.ts';
import { parsePgn, writePgn } from '../repertoirePgn.ts';
import * as notes from '../repertoireNotes.ts';
import { gameColor, type AnalyzedGame } from '../repertoireEvidence.ts';
import {
  detectOpeningOccurrences,
  processPendingOpeningGames,
  queueAnalysisReceipt,
  readOpeningOccurrences,
} from '../repertoireIncremental.ts';
import type { RepertoireStudy } from '../../shared/repertoire.ts';

function source(
  id: string,
  url: string,
  moves: string[],
  mistakes: Record<number, string | null>,
): AnalyzedGame {
  const chess = new Chess();
  const analysis = moves.map((san, index) => {
    const fenBefore = chess.fen();
    const move = chess.move(san);
    return {
      ply: index + 1,
      san: move.san,
      uci: move.from + move.to + (move.promotion ?? ''),
      fenBefore,
      fenAfter: chess.fen(),
      classification: Object.hasOwn(mistakes, index + 1) ? 'mistake' : 'good',
      bestUci: mistakes[index + 1] ?? null,
    };
  });
  return {
    id,
    url,
    pgn: chess.pgn(),
    endTime: 1,
    white: 'alice',
    black: 'bob',
    analysis: { moves: analysis },
  };
}

const pgn = `[Event "Repertoire"]
[Result "*"]
[ChapterName "Main"]
[ChapterURL "https://lichess.org/study/study001/chapter1"]

1. e4 e5 2. Nf3 *`;
const chapter = parsePgn(pgn)[0]!;
const study: RepertoireStudy = {
  id: 'study001',
  name: 'White',
  color: 'white',
  revision: 'study-revision',
  chapters: [{ ...chapter, id: 'chapter1', name: 'Main' }],
};

describe('incremental opening evidence', () => {
  it('resumes on same-origin repertoire reads but not daily plan reads', async () => {
    const db = await createTestDb();
    const config = loadConfig({ COOKIE_SECURE: 'false' });
    try {
      await db.execute({
        sql: `INSERT INTO users (id,username,access_token,created_at,updated_at) VALUES ('alice','alice',?,1,1)`,
        args: [encrypt('token', config.tokenEncryptionKey)],
      });
      await db.execute(
        `INSERT INTO repertoire_studies (user_id,color,study_id,name) VALUES ('alice','white','study001','White')`,
      );
      const game = source('first', 'https://lichess.org/first', ['e4'], { 1: null });
      await db.execute({
        sql: `INSERT INTO chesscom_games (id,user_id,game_url,pgn,end_time,time_class,white_username,white_result,black_username,black_result,imported_at,analyzed_at)
              VALUES ('first','alice',?,?,1,'rapid','alice','draw','bob','draw',1,1)`,
        args: [game.url, game.pgn],
      });
      await db.execute({
        sql: `INSERT INTO chesscom_analyses (user_id,game_id,analysis_json,engine,depth,analyzed_at) VALUES ('alice','first',?,'test',1,1)`,
        args: [JSON.stringify(game.analysis)],
      });
      const remote = async (input: string | URL | Request) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/token/test')
          return Response.json({ token: { userId: 'alice', scopes: 'study:read,study:write' } });
        if (path === '/api/study/study001.pgn') return new Response(pgn);
        throw new Error('Unexpected request');
      };
      const app = new Hono<Env>();
      app.use('/api/*', resumeOpeningGames({ db, config, fetch: remote as typeof fetch }));
      app.get('/api/repertoire', c => c.text('ok'));
      app.get('/api/daily-plan/overview', c => c.text('ok'));
      const cookie = `liu_session=${await createSession(db, 'alice', 60000)}`;
      const request = (path: string, header = true) =>
        app.request(path, {
          headers: { Cookie: cookie, ...(header ? { 'X-Requested-With': 'fetch' } : {}) },
        });
      await queueAnalysisReceipt(db, 'alice', game.id, 'v1');
      const lock = await db.$client.connect();
      try {
        await lock.query(`SELECT pg_advisory_lock(197, hashtext($1))`, ['alice']);
        expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
          processed: 0,
          failed: 0,
        });
      } finally {
        await lock.query(`SELECT pg_advisory_unlock(197, hashtext($1))`, ['alice']);
        lock.release();
      }
      expect((await request('/api/repertoire', false)).status).toBe(200);
      expect(await readOpeningOccurrences(db, 'alice')).toEqual([]);
      expect((await request('/api/daily-plan/overview')).status).toBe(200);
      expect(await readOpeningOccurrences(db, 'alice')).toEqual([]);
      expect((await request('/api/repertoire')).status).toBe(200);
      expect(await readOpeningOccurrences(db, 'alice')).toHaveLength(1);
      await db.execute({
        sql: `INSERT INTO repertoire_settings (user_id,settings) VALUES ('alice',?)`,
        args: [JSON.stringify({ dailyEnabled: true })],
      });
      await queueAnalysisReceipt(db, 'alice', game.id, 'v2');
      expect((await request('/api/daily-plan/overview')).status).toBe(200);
      expect(
        (
          await db.execute(
            "SELECT state FROM repertoire_analysis_receipts WHERE user_id='alice' AND analysis_version='v2'",
          )
        ).rows[0]!.state,
      ).toBe('pending');
      expect((await request('/api/repertoire')).status).toBe(200);
      expect((await readOpeningOccurrences(db, 'alice'))[0]!.analysisVersion).toBe('v2');
    } finally {
      await closeDb(db);
    }
  });

  it('queues stable analysis versions atomically on saves from both platforms', async () => {
    const db = await createTestDb();
    try {
      await db.execute(
        `INSERT INTO users (id,username,chess_com_username,created_at,updated_at) VALUES ('alice','alice','other-name',1,1)`,
      );
      for (const [id, url, white] of [
        ['lichess', 'https://lichess.org/abc123', 'alice'],
        ['chesscom', 'https://www.chess.com/game/123', 'other-name'],
      ]) {
        await db.execute({
          sql: `INSERT INTO chesscom_games (id,user_id,game_url,pgn,end_time,time_class,white_username,white_result,black_username,black_result,imported_at)
                VALUES (?, 'alice', ?, '1. e4 *',1,'rapid',?,'draw','bob','draw',1)`,
          args: [id, url, white],
        });
      }
      const app = new Hono<Env>();
      app.route('/api/chesscom', chesscomRoutes({ db }));
      const cookie = `liu_session=${await createSession(db, 'alice', 60000)}`;
      const side = { brilliant: 0, sharp: 0, best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 };
      const payload = {
        engine: 'test',
        depth: 12,
        moves: [],
        summary: { accuracyWhite: 100, accuracyBlack: 100, white: side, black: side },
      };
      const save = (id: string, engine: string) =>
        app.request(`/api/chesscom/games/${id}/analysis`, {
          method: 'POST',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, engine }),
        });
      expect((await save('lichess', 'test')).status).toBe(200);
      expect((await save('chesscom', 'test')).status).toBe(200);
      const before = (
        await db.execute<{ game_id: string; analysis_version: string }>({
          sql: `SELECT game_id,analysis_version FROM repertoire_analysis_receipts WHERE user_id = 'alice' AND state = 'pending' ORDER BY game_id`,
        })
      ).rows;
      expect(before).toHaveLength(2);
      expect((await save('lichess', 'test')).status).toBe(200);
      const repeated = (
        await db.execute<{ analysis_version: string }>({
          sql: `SELECT analysis_version FROM repertoire_analysis_receipts WHERE user_id = 'alice' AND game_id = 'lichess' AND state = 'pending'`,
        })
      ).rows;
      expect(repeated).toHaveLength(1);
      expect(repeated[0]!.analysis_version).toBe(
        before.find(row => row.game_id === 'lichess')!.analysis_version,
      );
      expect((await save('lichess', 'new-engine')).status).toBe(200);
      const versions = (
        await db.execute<{ state: string }>({
          sql: `SELECT state FROM repertoire_analysis_receipts WHERE user_id = 'alice' AND game_id = 'lichess' ORDER BY state`,
        })
      ).rows.map(row => row.state);
      expect(versions).toEqual(['pending', 'superseded']);
    } finally {
      await closeDb(db);
    }
  });

  it('marks unidentified new and existing receipts ineligible without remote access or endless retries', async () => {
    const db = await createTestDb();
    const config = loadConfig({ COOKIE_SECURE: 'false' });
    try {
      await db.execute(
        `INSERT INTO users (id,username,chess_com_username,created_at,updated_at) VALUES ('alice','alice','alice',1,1), ('bob','bob',NULL,1,1)`,
      );
      for (const [id, url, white, black] of [
        ['lichess', 'https://lichess.org/unknown', 'someone', 'other'],
        ['chesscom', 'https://www.chess.com/game/unknown', 'alice', 'alice'],
      ]) {
        await db.execute({
          sql: `INSERT INTO chesscom_games (id,user_id,game_url,pgn,end_time,time_class,white_username,white_result,black_username,black_result,imported_at)
                VALUES (?, 'alice', ?, '1. e4 *',1,'rapid',?,'draw',?,'draw',1)`,
          args: [id, url, white, black],
        });
      }
      let remoteCalls = 0;
      const remote = async () => {
        remoteCalls++;
        throw new Error('Remote access is unavailable');
      };
      const app = new Hono<Env>();
      app.route('/api/chesscom', chesscomRoutes({ db }));
      app.route(
        '/api/repertoire-incremental',
        repertoireIncrementalRoutes({ db, config, fetch: remote as typeof fetch }),
      );
      const cookie = `liu_session=${await createSession(db, 'alice', 60000)}`;
      const side = { brilliant: 0, sharp: 0, best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 };
      const save = (id: string) =>
        app.request(`/api/chesscom/games/${id}/analysis`, {
          method: 'POST',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            engine: 'test',
            depth: 12,
            moves: [],
            summary: { accuracyWhite: 100, accuracyBlack: 100, white: side, black: side },
          }),
        });
      expect((await save('lichess')).status).toBe(200);
      expect((await save('chesscom')).status).toBe(200);
      const saved = await db.execute({
        sql: `SELECT game_id FROM chesscom_analyses WHERE user_id = 'alice' ORDER BY game_id`,
      });
      expect(saved.rows).toHaveLength(2);
      for (let i = 0; i < 4; i++)
        expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
          processed: 0,
          failed: 0,
        });
      expect(remoteCalls).toBe(0);
      const response = await app.request('/api/repertoire-incremental/status', {
        headers: { Cookie: cookie },
      });
      expect(await response.json()).toMatchObject({
        pending: 0,
        ineligible: 2,
        ineligibleGames: [
          { game_id: expect.any(String), error: expect.stringContaining('Cannot identify your side') },
          { game_id: expect.any(String), error: expect.stringContaining('Cannot identify your side') },
        ],
      });
      const bobCookie = `liu_session=${await createSession(db, 'bob', 60000)}`;
      const bobStatus = await app.request('/api/repertoire-incremental/status', {
        headers: { Cookie: bobCookie },
      });
      expect(await bobStatus.json()).toMatchObject({ pending: 0, ineligible: 0, ineligibleGames: [] });
      await db.execute(`UPDATE users SET username = 'someone' WHERE id = 'alice'`);
      expect((await save('lichess')).status).toBe(200);
      const retried = await db.execute({
        sql: `SELECT state FROM repertoire_analysis_receipts WHERE user_id = 'alice' AND game_id = 'lichess'`,
      });
      expect(retried.rows).toEqual([{ state: 'pending' }]);
    } finally {
      await closeDb(db);
    }
  });

  it('settles an interrupted undispatched repair before marking its game ineligible', async () => {
    const db = await createTestDb();
    const config = loadConfig({ COOKIE_SECURE: 'false' });
    try {
      await db.execute({
        sql: `INSERT INTO users (id,username,access_token,created_at,updated_at) VALUES ('alice','alice',?,1,1)`,
        args: [encrypt('token', config.tokenEncryptionKey)],
      });
      await db.execute(
        `INSERT INTO chesscom_games (id,user_id,game_url,pgn,end_time,time_class,white_username,white_result,black_username,black_result,imported_at,analyzed_at)
         VALUES ('legacy','alice','https://lichess.org/legacy','1. e4 *',1,'rapid','other','draw','bob','draw',1,1)`,
      );
      await db.execute(
        `INSERT INTO chesscom_analyses (user_id,game_id,analysis_json,engine,depth,analyzed_at) VALUES ('alice','legacy','{}','test',1,1)`,
      );
      await queueAnalysisReceipt(db, 'alice', 'legacy', 'v1');
      await db.execute(
        `INSERT INTO repertoire_analysis_repairs (user_id,game_id,analysis_version,operation_id,state)
         VALUES ('alice','legacy','v1','never-dispatched','applying')`,
      );
      const remote = async (input: string | URL | Request) => {
        if (new URL(String(input)).pathname === '/api/token/test')
          return Response.json({ token: { userId: 'alice', scopes: 'study:read,study:write' } });
        throw new Error('Unexpected request');
      };
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 0,
        failed: 0,
      });
      const receipt = await db.execute(
        `SELECT state FROM repertoire_analysis_receipts WHERE game_id = 'legacy'`,
      );
      const repair = await db.execute(
        `SELECT state FROM repertoire_analysis_repairs WHERE game_id = 'legacy'`,
      );
      expect(receipt.rows).toEqual([{ state: 'ineligible' }]);
      expect(repair.rows).toEqual([{ state: 'reverted' }]);
    } finally {
      await closeDb(db);
    }
  });

  it('distinguishes mistakes, off-repertoire choices and missing replies, including absent recommendations', () => {
    const game = source('first', 'https://lichess.org/first', ['e4', 'c5', 'Nf3'], { 1: null, 3: null });
    const found = detectOpeningOccurrences(game, 'white', study, 15);
    expect(found.filter(item => item.kind === 'mistake').map(item => item.ply)).toEqual([1, 3]);
    expect(found.filter(item => item.kind === 'missing_opponent_branch').map(item => item.ply)).toEqual([2]);
    expect(JSON.parse(found[0]!.evidence).bestUci).toBeNull();
    const choice = source('second', 'https://lichess.org/second', ['d4'], {});
    expect(detectOpeningOccurrences(choice, 'white', study, 15).map(item => item.kind)).toEqual([
      'off_repertoire',
    ]);
    const another = source('third', 'https://lichess.org/third', ['d4'], {});
    const twoSources = [choice, another].flatMap(item => detectOpeningOccurrences(item, 'white', study, 15));
    expect(new Set(twoSources.map(item => item.decisionKey)).size).toBe(1);
    expect(new Set(twoSources.map(item => item.gameId)).size).toBe(2);
    expect(gameColor(game, 'ALICE', null)).toBe('white');
    expect(gameColor({ ...game, url: 'https://www.chess.com/game/1' }, 'other', 'BOB')).toBe('black');
  });

  it('resumes failed receipts outside the latest 100, deduplicates games and isolates users', async () => {
    const db = await createTestDb();
    const config = loadConfig({ COOKIE_SECURE: 'false' });
    try {
      for (const id of ['alice', 'bob']) {
        await db.execute({
          sql: `INSERT INTO users (id, username, access_token, created_at, updated_at) VALUES (?, ?, ?, 1, 1)`,
          args: [id, id, encrypt('token', config.tokenEncryptionKey)],
        });
      }
      await db.execute({
        sql: `INSERT INTO repertoire_studies (user_id,color,study_id,name) VALUES ('alice','white','study001','White')`,
      });
      let failed = true;
      const remote = async (input: string | URL | Request) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/token/test')
          return Response.json({ token: { userId: 'alice', scopes: 'study:read,study:write' } });
        if (path === '/api/study/study001.pgn') {
          if (failed) throw new Error('offline');
          return new Response(pgn);
        }
        throw new Error(`Unexpected remote path: ${path}`);
      };
      for (let i = 0; i < 101; i++) {
        const game = source(`game${i}`, `https://lichess.org/game${i}`, ['e4', 'c5', 'Nf3'], { 1: null });
        await db.execute({
          sql: `INSERT INTO chesscom_games (id,user_id,game_url,pgn,end_time,time_class,white_username,white_result,black_username,black_result,imported_at,analyzed_at)
                VALUES (?, 'alice', ?, ?, ?, 'rapid', 'alice', 'draw', 'bob', 'draw', 1, 1)`,
          args: [game.id, game.url, game.pgn, i],
        });
        await db.execute({
          sql: `INSERT INTO chesscom_analyses (user_id,game_id,analysis_json,engine,depth,analyzed_at) VALUES ('alice',?,?, 'test', 1, 1)`,
          args: [game.id, JSON.stringify(game.analysis)],
        });
      }
      await queueAnalysisReceipt(db, 'alice', 'game0', 'version1');
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 0,
        failed: 1,
      });
      expect(await readOpeningOccurrences(db, 'alice')).toEqual([]);
      failed = false;
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 1,
        failed: 0,
      });
      const first = await readOpeningOccurrences(db, 'alice');
      expect(first.map(item => item.kind)).toEqual(['mistake', 'missing_opponent_branch']);
      expect(first[0]!.analysisVersion).toBe('version1');
      expect(await readOpeningOccurrences(db, 'bob')).toEqual([]);
      const app = createApp({ db, config, fetch: remote as typeof fetch });
      expect((await app.request('/api/repertoire-incremental/occurrences')).status).toBe(401);
      const bobCookie = `liu_session=${await createSession(db, 'bob', 60000)}`;
      const bobResponse = await app.request('/api/repertoire-incremental/occurrences', {
        headers: { Cookie: bobCookie },
      });
      expect(await bobResponse.json()).toEqual([]);
      expect(
        (
          await app.request('/api/repertoire-incremental/process', {
            method: 'POST',
            headers: { Cookie: bobCookie },
          })
        ).status,
      ).toBe(403);
      await queueAnalysisReceipt(db, 'alice', 'game0', 'version2');
      expect(await readOpeningOccurrences(db, 'alice')).toEqual([]);
      await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice');
      const repeated = await readOpeningOccurrences(db, 'alice');
      expect(repeated).toHaveLength(2);
      expect(repeated.every(item => item.analysisVersion === 'version2')).toBe(true);
      const revised = source('game0', 'https://lichess.org/game0', ['d4'], {});
      await db.execute({
        sql: `UPDATE chesscom_games SET pgn = ? WHERE user_id = 'alice' AND id = 'game0'`,
        args: [revised.pgn],
      });
      await db.execute({
        sql: `UPDATE chesscom_analyses SET analysis_json = ? WHERE user_id = 'alice' AND game_id = 'game0'`,
        args: [JSON.stringify(revised.analysis)],
      });
      await queueAnalysisReceipt(db, 'alice', 'game0', 'version3');
      await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice');
      const refreshed = await readOpeningOccurrences(db, 'alice');
      expect(refreshed).toHaveLength(1);
      expect(refreshed[0]).toMatchObject({ kind: 'off_repertoire', analysisVersion: 'version3' });
    } finally {
      await closeDb(db);
    }
  });

  it('repairs a verified generated move, reconciles ambiguous writes, and respects undo', async () => {
    const db = await createTestDb();
    const config = loadConfig({ COOKIE_SECURE: 'false' });
    try {
      await db.execute({
        sql: `INSERT INTO users (id,username,access_token,created_at,updated_at) VALUES ('alice','alice',?,1,1)`,
        args: [encrypt('token', config.tokenEncryptionKey)],
      });
      await db.execute(`INSERT INTO repertoire_progress (user_id,decision_key,revision,due_at,repetitions,interval_days,ease)
                        VALUES ('alice','white|unaffected','revision',123,4,8,2.4)`);
      await db.execute(
        `INSERT INTO repertoire_studies (user_id,color,study_id,name) VALUES ('alice','white','study001','White')`,
      );
      await db.execute({
        sql: `INSERT INTO repertoire_operations (id,user_id,color,kind,state,study_id,chapter_id,marker,published_revision,created_at)
              VALUES ('gen_initial_white','alice','white','import','verified','study001','chapter1','generated',?,1)`,
        args: [chapter.revision],
      });
      const game = source('first', 'https://lichess.org/first', ['e4'], { 1: 'd2d4' });
      await db.execute({
        sql: `INSERT INTO chesscom_games (id,user_id,game_url,pgn,end_time,time_class,white_username,white_result,black_username,black_result,imported_at,analyzed_at)
              VALUES ('first','alice',?,?,1,'rapid','alice','draw','bob','draw',1,1)`,
        args: [game.url, game.pgn],
      });
      await db.execute({
        sql: `INSERT INTO chesscom_analyses (user_id,game_id,analysis_json,engine,depth,analyzed_at) VALUES ('alice','first',?,'test',1,1)`,
        args: [JSON.stringify(game.analysis)],
      });
      let remotePgn = pgn;
      let ambiguous = true;
      const remote = async (input: string | URL | Request, init: RequestInit = {}) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/token/test')
          return Response.json({ token: { userId: 'alice', scopes: 'study:read,study:write' } });
        if (path === '/api/study/study001.pgn') return new Response(remotePgn);
        if (path === '/api/study/study001/chapter1/moves') {
          const target = parsePgn(new URLSearchParams(String(init.body)).get('pgn')!)[0]!;
          remotePgn = writePgn(target);
          if (ambiguous) throw new Error('Remote accepted but response lost');
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected remote path: ${path}`);
      };
      ambiguous = false;
      const annotated = parsePgn(pgn)[0]!;
      annotated.root.children[0]!.comments.push('A human explanation for this move.');
      const { withStudyService } = await import('../repertoireStudies.ts');
      const annotationUpdate = await withStudyService(db, config, remote as typeof fetch, 'alice', service =>
        service.updateChapter('white', 'noteedit1', 'chapter1', chapter.revision, writePgn(annotated)),
      );
      expect(annotationUpdate.state).toBe('verified');
      expect(
        (
          await withStudyService(db, config, remote as typeof fetch, 'alice', service =>
            service.undo(annotationUpdate.id, 'noteundo1'),
          )
        ).state,
      ).toBe('verified');
      ambiguous = true;
      remotePgn = pgn.replace('1. e4 e5', '1. e4 { Human note } e5');
      await queueAnalysisReceipt(db, 'alice', 'first', 'manual-version');
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 1,
        failed: 0,
      });
      expect(remotePgn).toContain('Human note');
      expect(parsePgn(remotePgn)[0]!.root.children[0]!.san).toBe('e4');
      remotePgn = pgn;
      await queueAnalysisReceipt(db, 'alice', 'first', 'first-version');
      const missingNote = vi
        .spyOn(notes, 'annotateGeneratedMove')
        .mockReturnValue({ changed: false, moves: 1, annotated: 0 });
      try {
        expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
          processed: 0,
          failed: 1,
        });
        const status = await db.execute<{ error: string }>({
          sql: `SELECT error FROM repertoire_analysis_receipts
                WHERE user_id = 'alice' AND game_id = 'first' AND analysis_version = 'first-version'`,
        });
        expect(status.rows[0]!.error).toContain('No useful grounded explanation is available for 1 move');
        expect(parsePgn(remotePgn)[0]!.root.children[0]!.san).toBe('e4');
      } finally {
        missingNote.mockRestore();
      }
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 0,
        failed: 1,
      });
      expect(parsePgn(remotePgn)[0]!.root.children[0]!.san).toBe('d4');
      expect((await readOpeningOccurrences(db, 'alice')).some(item => item.kind === 'mistake')).toBe(true);
      ambiguous = false;
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 1,
        failed: 0,
      });
      const operation = (
        await db.execute<{ id: string; state: string }>({
          sql: `SELECT o.id,o.state FROM repertoire_operations o
                JOIN repertoire_analysis_repairs r ON r.user_id = o.user_id AND r.operation_id = o.id
                WHERE r.user_id = 'alice' AND r.game_id = 'first'
                  AND r.analysis_version = 'first-version'`,
        })
      ).rows[0]!;
      expect(operation.id).not.toBe(annotationUpdate.id);
      expect(operation.state).toBe('verified');
      expect(parsePgn(remotePgn)[0]!.root.children[0]!.san).toBe('d4');
      expect(
        (
          await withStudyService(db, config, remote as typeof fetch, 'alice', s =>
            s.undo(operation.id, 'undo00001'),
          )
        ).state,
      ).toBe('verified');
      await queueAnalysisReceipt(db, 'alice', 'first', 'second-version');
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 1,
        failed: 0,
      });
      expect(parsePgn(remotePgn)[0]!.root.children[0]!.san).toBe('e4');
      const progress = await db.execute({
        sql: `SELECT due_at,repetitions,interval_days FROM repertoire_progress
              WHERE user_id = 'alice' AND decision_key = 'white|unaffected'`,
      });
      expect(progress.rows[0]).toMatchObject({ due_at: '123', repetitions: 4, interval_days: 8 });
    } finally {
      await closeDb(db);
    }
  });

  it('turns an explorer-qualified missing reply into a trainable decision when analysis supplies a response', async () => {
    const db = await createTestDb();
    const config = loadConfig({ COOKIE_SECURE: 'false' });
    try {
      await db.execute({
        sql: `INSERT INTO users (id,username,access_token,created_at,updated_at) VALUES ('alice','alice',?,1,1)`,
        args: [encrypt('token', config.tokenEncryptionKey)],
      });
      await db.execute(
        `INSERT INTO repertoire_studies (user_id,color,study_id,name) VALUES ('alice','white','study001','White')`,
      );
      await db.execute({
        sql: `INSERT INTO repertoire_operations (id,user_id,color,kind,state,study_id,chapter_id,marker,published_revision,created_at)
              VALUES ('gen_initial_white','alice','white','import','verified','study001','chapter1','generated',?,1)`,
        args: [chapter.revision],
      });
      const game = source('first', 'https://lichess.org/first', ['e4', 'c5', 'Nf3'], {});
      await db.execute({
        sql: `INSERT INTO chesscom_games (id,user_id,game_url,pgn,end_time,time_class,white_username,white_result,black_username,black_result,imported_at,analyzed_at)
              VALUES ('first','alice',?,?,1,'rapid','alice','draw','bob','draw',1,1)`,
        args: [game.url, game.pgn],
      });
      await db.execute({
        sql: `INSERT INTO chesscom_analyses (user_id,game_id,analysis_json,engine,depth,analyzed_at) VALUES ('alice','first',?,'test',1,1)`,
        args: [JSON.stringify(game.analysis)],
      });
      let remotePgn = pgn;
      let explorerOffline = true;
      const remote = async (input: string | URL | Request, init: RequestInit = {}) => {
        const url = new URL(String(input));
        if (url.origin === 'https://explorer.lichess.org') {
          if (explorerOffline) throw new Error('Explorer temporarily unavailable');
          return Response.json({
            white: 20,
            draws: 0,
            black: 0,
            moves: [{ uci: 'c7c5', white: 2, draws: 0, black: 0 }],
          });
        }
        if (url.pathname === '/api/token/test')
          return Response.json({ token: { userId: 'alice', scopes: 'study:read,study:write' } });
        if (url.pathname === '/api/study/study001.pgn') return new Response(remotePgn);
        if (url.pathname === '/api/study/study001/chapter1/moves') {
          remotePgn = new URLSearchParams(String(init.body)).get('pgn')!;
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected remote path: ${url.pathname}`);
      };
      await queueAnalysisReceipt(db, 'alice', 'first', 'no-recommendation');
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 1,
        failed: 0,
      });
      expect(remotePgn).toBe(pgn);
      (game.analysis as { moves: { bestUci: string | null }[] }).moves[2]!.bestUci = 'g1f3';
      await db.execute({
        sql: `UPDATE chesscom_analyses SET analysis_json = ? WHERE user_id = 'alice' AND game_id = 'first'`,
        args: [JSON.stringify(game.analysis)],
      });
      await queueAnalysisReceipt(db, 'alice', 'first', 'version1');
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 0,
        failed: 1,
      });
      expect(
        (await readOpeningOccurrences(db, 'alice')).some(item => item.kind === 'missing_opponent_branch'),
      ).toBe(true);
      explorerOffline = false;
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 1,
        failed: 0,
      });
      const root = parsePgn(remotePgn)[0]!.root;
      const sicilian = root.children[0]!.children.find(child => child.san === 'c5');
      expect(sicilian?.children[0]!.san).toBe('Nf3');
      const missing = (await readOpeningOccurrences(db, 'alice')).find(
        item => item.kind === 'missing_opponent_branch',
      )!;
      expect(missing.positionKey).toBe(sicilian!.positionKey);
      expect(missing.decisionKey).toBe(`white|${sicilian!.positionKey}`);
      const another = source('second', 'https://lichess.org/second', ['e4', 'c5', 'Nf3'], {});
      await db.execute({
        sql: `INSERT INTO chesscom_games (id,user_id,game_url,pgn,end_time,time_class,white_username,white_result,black_username,black_result,imported_at,analyzed_at)
              VALUES ('second','alice',?,?,2,'rapid','alice','draw','bob','draw',1,1)`,
        args: [another.url, another.pgn],
      });
      await db.execute({
        sql: `INSERT INTO chesscom_analyses (user_id,game_id,analysis_json,engine,depth,analyzed_at) VALUES ('alice','second',?,'test',1,1)`,
        args: [JSON.stringify(another.analysis)],
      });
      await queueAnalysisReceipt(db, 'alice', 'second', 'version2');
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 1,
        failed: 0,
      });
      const sources = (await readOpeningOccurrences(db, 'alice')).filter(
        item => item.kind === 'missing_opponent_branch',
      );
      expect(sources.map(item => item.gameId)).toEqual(['first', 'second']);
      expect(new Set(sources.map(item => item.decisionKey)).size).toBe(1);
    } finally {
      await closeDb(db);
    }
  });

  it('does not repair a repeated position beyond the configured depth', async () => {
    const db = await createTestDb();
    const config = loadConfig({ COOKIE_SECURE: 'false' });
    try {
      await db.execute({
        sql: `INSERT INTO users (id,username,access_token,created_at,updated_at) VALUES ('alice','alice',?,1,1)`,
        args: [encrypt('token', config.tokenEncryptionKey)],
      });
      await db.execute(
        `INSERT INTO repertoire_studies (user_id,color,study_id,name) VALUES ('alice','white','study001','White')`,
      );
      await db.execute({
        sql: `INSERT INTO repertoire_settings (user_id,settings) VALUES ('alice',?)`,
        args: [JSON.stringify({ depthFullMoves: 1 })],
      });
      const latePgn = pgn.replace('1. e4 e5 2. Nf3 *', '1. Nf3 Nf6 2. Ng1 Ng8 3. e4 *');
      await db.execute({
        sql: `INSERT INTO repertoire_operations (id,user_id,color,kind,state,study_id,chapter_id,marker,published_revision,created_at)
              VALUES ('gen_initial_white','alice','white','import','verified','study001','chapter1','generated',?,1)`,
        args: [parsePgn(latePgn)[0]!.revision],
      });
      const game = source('first', 'https://lichess.org/first', ['e4'], { 1: 'd2d4' });
      await db.execute({
        sql: `INSERT INTO chesscom_games (id,user_id,game_url,pgn,end_time,time_class,white_username,white_result,black_username,black_result,imported_at,analyzed_at)
              VALUES ('first','alice',?,?,1,'rapid','alice','draw','bob','draw',1,1)`,
        args: [game.url, game.pgn],
      });
      await db.execute({
        sql: `INSERT INTO chesscom_analyses (user_id,game_id,analysis_json,engine,depth,analyzed_at) VALUES ('alice','first',?,'test',1,1)`,
        args: [JSON.stringify(game.analysis)],
      });
      let writes = 0;
      const remote = async (input: string | URL | Request) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/token/test')
          return Response.json({ token: { userId: 'alice', scopes: 'study:read,study:write' } });
        if (path === '/api/study/study001.pgn') return new Response(latePgn);
        writes++;
        return new Response(null, { status: 204 });
      };
      await queueAnalysisReceipt(db, 'alice', game.id, 'v1');
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 1,
        failed: 0,
      });
      expect(writes).toBe(0);
    } finally {
      await closeDb(db);
    }
  });

  it('recovers a repair superseded by reanalysis during remote publication', async () => {
    const db = await createTestDb();
    const config = loadConfig({ COOKIE_SECURE: 'false' });
    try {
      await db.execute({
        sql: `INSERT INTO users (id,username,access_token,created_at,updated_at) VALUES ('alice','alice',?,1,1)`,
        args: [encrypt('token', config.tokenEncryptionKey)],
      });
      await db.execute(
        `INSERT INTO repertoire_studies (user_id,color,study_id,name) VALUES ('alice','white','study001','White')`,
      );
      await db.execute({
        sql: `INSERT INTO repertoire_operations (id,user_id,color,kind,state,study_id,chapter_id,marker,published_revision,created_at)
              VALUES ('gen_initial_white','alice','white','import','verified','study001','chapter1','generated',?,1)`,
        args: [chapter.revision],
      });
      const oldGame = source('first', 'https://lichess.org/first', ['e4'], { 1: 'd2d4' });
      const newGame = source('first', 'https://lichess.org/first', ['e4'], { 1: 'c2c4' });
      await db.execute({
        sql: `INSERT INTO chesscom_games (id,user_id,game_url,pgn,end_time,time_class,white_username,white_result,black_username,black_result,imported_at,analyzed_at)
              VALUES ('first','alice',?,?,1,'rapid','alice','draw','bob','draw',1,1)`,
        args: [oldGame.url, oldGame.pgn],
      });
      await db.execute({
        sql: `INSERT INTO chesscom_analyses (user_id,game_id,analysis_json,engine,depth,analyzed_at) VALUES ('alice','first',?,'test',1,1)`,
        args: [JSON.stringify(oldGame.analysis)],
      });
      let remotePgn = pgn;
      let reanalyze = true;
      const remote = async (input: string | URL | Request, init: RequestInit = {}) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/token/test')
          return Response.json({ token: { userId: 'alice', scopes: 'study:read,study:write' } });
        if (path === '/api/study/study001.pgn') return new Response(remotePgn);
        if (path === '/api/study/study001/chapter1/moves') {
          remotePgn = new URLSearchParams(String(init.body)).get('pgn')!;
          if (reanalyze) {
            reanalyze = false;
            await db.transaction(async tx => {
              await tx.execute(
                `SELECT id FROM chesscom_games WHERE user_id = 'alice' AND id = 'first' FOR UPDATE`,
              );
              await tx.execute({
                sql: `UPDATE chesscom_analyses SET analysis_json = ? WHERE user_id = 'alice' AND game_id = 'first'`,
                args: [JSON.stringify(newGame.analysis)],
              });
              await queueAnalysisReceipt(tx, 'alice', 'first', 'new-version');
            });
          }
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected remote path: ${path}`);
      };
      await queueAnalysisReceipt(db, 'alice', 'first', 'old-version');
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 0,
        failed: 1,
      });
      expect(parsePgn(remotePgn)[0]!.root.children[0]!.san).toBe('d4');
      const stalePgn = remotePgn;
      const manuallyEdited = parsePgn(remotePgn)[0]!;
      manuallyEdited.root.children[0]!.comments.push('Human edit');
      remotePgn = writePgn(manuallyEdited);
      await expect(processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).rejects.toThrow(
        'manual reconciliation is required',
      );
      expect(remotePgn).toContain('Human edit');
      remotePgn = stalePgn;
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 0,
        failed: 1,
      });
      expect(parsePgn(remotePgn)[0]!.root.children[0]!.san).toBe('e4');
      expect(await processPendingOpeningGames(db, config, remote as typeof fetch, 'alice')).toEqual({
        processed: 1,
        failed: 0,
      });
      expect(parsePgn(remotePgn)[0]!.root.children[0]!.san).toBe('c4');
      expect(
        (await readOpeningOccurrences(db, 'alice')).every(item => item.analysisVersion === 'new-version'),
      ).toBe(true);
    } finally {
      await closeDb(db);
    }
  });
});
