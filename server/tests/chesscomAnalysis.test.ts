// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { chesscomRoutes } from '../chesscom.ts';
import { getGameMistakeReport } from '../mistakes.ts';
import { closeDb, type Db } from '../db.ts';
import { createSession } from '../sessions.ts';
import { createTestDb } from './helpers/testDb.ts';
import type { Env } from '../middleware.ts';
import type { ChessComAnalysisResponse } from '../../shared/chesscomAnalysis.ts';
import {
  analyzePgnMoves,
  classifyWinLoss,
  computeAccuracy,
  isKeyMoment,
  toWhitePerspective,
  winPercentWhite,
  type EngineEval,
} from '../../shared/chesscomAnalysis.ts';

const makeApp = (db: Db) => {
  const app = new Hono<Env>();
  app.route('/api/chesscom', chesscomRoutes({ db }));
  return app;
};

const loginAs = async (db: Db, userId: string, username: string) => {
  const now = Date.now();
  await db.execute({
    sql: `INSERT INTO users (id, username, access_token, refresh_token, token_expires_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [userId, username, 'enc:token', null, null, now, now],
  });
  const session = await createSession(db, userId, 60 * 60 * 1000);
  return { Cookie: `liu_session=${session}`, 'X-Requested-With': 'fetch' };
};

const sampleGame = {
  gameUrl: 'https://www.chess.com/game/live/123',
  pgn: '[Event "Live Chess"]\n[White "Alice"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0\n',
  endTime: 1_700_000_000,
  timeClass: 'rapid',
  rated: true,
  whiteUsername: 'Alice',
  whiteResult: 'win',
  blackUsername: 'Bob',
  blackResult: 'checkmated',
};

describe('chesscom analysis logic', () => {
  it('classifies win% loss thresholds', () => {
    expect(classifyWinLoss(0)).toBe('good');
    expect(classifyWinLoss(1.9)).toBe('good');
    expect(classifyWinLoss(2)).toBe('inaccuracy');
    expect(classifyWinLoss(5)).toBe('mistake');
    expect(classifyWinLoss(10)).toBe('blunder');
  });

  it('marks key moments for mistakes/blunders/big swings', () => {
    expect(isKeyMoment('good', 0)).toBe(false);
    expect(isKeyMoment('inaccuracy', 3)).toBe(false);
    expect(isKeyMoment('mistake', 6)).toBe(true);
    expect(isKeyMoment('blunder', 12)).toBe(true);
    expect(isKeyMoment('good', 15)).toBe(true);
  });

  it('computes accuracy from win losses', () => {
    expect(computeAccuracy([])).toBe(100);
    expect(computeAccuracy([0, 0, 0])).toBe(100);
    const good = computeAccuracy([1, 1, 2, 0]);
    const bad = computeAccuracy([20, 30, 10]);
    expect(good).toBeGreaterThan(bad);
    expect(good).toBeGreaterThan(90);
    expect(bad).toBeLessThan(60);
  });

  it('converts side-to-move eval to white perspective', () => {
    expect(toWhitePerspective({ cp: 50, mate: null, bestUci: 'e2e4' }, 'w')).toEqual({
      cp: 50,
      mate: null,
    });
    expect(toWhitePerspective({ cp: 50, mate: null, bestUci: 'e7e5' }, 'b')).toEqual({
      cp: -50,
      mate: null,
    });
    expect(toWhitePerspective({ cp: null, mate: 3, bestUci: 'a1a2' }, 'b')).toEqual({
      cp: null,
      mate: -3,
    });
  });

  it('treats mate scores as decisive win%', () => {
    expect(winPercentWhite(null, 2)).toBe(100);
    expect(winPercentWhite(null, -1)).toBe(0);
  });

  it('analyzes PGN moves into classifications and key moments', () => {
    const pgn = sampleGame.pgn;
    // Positions: start, after e4, after e5, after Qh5, after Nc6, after Bc4, after Nf6, after Qxf7#
    // Side-to-move evals before/after each position (rough, crafted for deterministic classifications).
    const evals: EngineEval[] = [
      { cp: 20, mate: null, bestUci: 'e2e4' }, // before 1.e4 (best)
      { cp: 30, mate: null, bestUci: 'e7e5' }, // after 1.e4, black to move (white +0.30)
      { cp: -25, mate: null, bestUci: 'g1f3' }, // after 1...e5
      { cp: -10, mate: null, bestUci: 'g1f3' }, // after 2.Qh5 (inaccuracy-ish vs best Nf3)
      { cp: -20, mate: null, bestUci: 'g8f6' }, // after 2...Nc6 (ok defense)
      { cp: -50, mate: null, bestUci: 'b1c3' }, // after 3.Bc4
      { cp: 500, mate: null, bestUci: 'g7g6' }, // after 3...Nf6?? blunder (allows mate)
      { cp: null, mate: -1, bestUci: null }, // after 4.Qxf7# (black is mated)
    ];

    const { moves, summary } = analyzePgnMoves(pgn, evals, 12);
    expect(moves).toHaveLength(7);
    expect(moves[0]!.classification).toBe('best');
    expect(moves[0]!.uci).toBe('e2e4');

    const nf6 = moves[5]!; // 3...Nf6
    expect(nf6.san).toBe('Nf6');
    expect(nf6.classification).toBe('blunder');
    expect(nf6.keyMoment).toBe(true);

    expect(summary.white.best).toBeGreaterThanOrEqual(1);
    expect(summary.black.blunder).toBe(1);
    expect(summary.accuracyWhite).toBeGreaterThan(0);
    expect(summary.accuracyBlack).toBeLessThan(summary.accuracyWhite);
  });

  it('analyzes games that start from a preconfigured position (SetUp/FEN)', () => {
    const pgn = [
      '[Event "Thematic"]',
      '[SetUp "1"]',
      '[FEN "rnbqkb1r/pppp1ppp/8/4p3/2B1n3/2N5/PPPP1PPP/R1BQK1NR w KQkq - 0 4"]',
      '[Result "1-0"]',
      '',
      '4. Qh5 Nd6 1-0',
      '',
    ].join('\n');
    const evals: EngineEval[] = [
      { cp: 30, mate: null, bestUci: 'd1h5' },
      { cp: 20, mate: null, bestUci: 'e4d6' },
      { cp: 25, mate: null, bestUci: 'g1f3' },
    ];

    const { moves } = analyzePgnMoves(pgn, evals, 12);
    expect(moves).toHaveLength(2);
    expect(moves[0]!.san).toBe('Qh5');
    expect(moves[0]!.uci).toBe('d1h5');
    expect(moves[0]!.fenBefore).toBe('rnbqkb1r/pppp1ppp/8/4p3/2B1n3/2N5/PPPP1PPP/R1BQK1NR w KQkq - 0 4');
    expect(moves[1]!.san).toBe('Nd6');
  });

  it('marks a winning sacrifice as brilliant and a forcing best move as sharp', () => {
    const pgn = '[Event "Tactics"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Nxe5 Nxe5 *\n';
    const evals: EngineEval[] = [
      { cp: 20, mate: null, bestUci: 'e2e4' }, // 1. e4
      { cp: -20, mate: null, bestUci: 'e7e5' }, // 1... e5
      { cp: 20, mate: null, bestUci: 'g1f3' }, // 2. Nf3
      { cp: -20, mate: null, bestUci: 'b8c6' }, // 2... Nc6
      { cp: 500, mate: null, bestUci: 'f3e5' }, // before 3. Nxe5
      { cp: -200, mate: null, bestUci: 'c6e5' }, // after 3. Nxe5 (white +2.0, knight en prise)
      { cp: 250, mate: null, bestUci: 'd2d4' }, // after 3... Nxe5
    ];

    const { moves, summary } = analyzePgnMoves(pgn, evals, 12);
    const sacrifice = moves[4]!; // 3. Nxe5
    expect(sacrifice.san).toBe('Nxe5');
    expect(sacrifice.classification).toBe('brilliant');
    expect(sacrifice.keyMoment).toBe(true);

    const recapture = moves[5]!; // 3... Nxe5 (capture of a piece by the best move)
    expect(recapture.san).toBe('Nxe5');
    expect(recapture.classification).toBe('sharp');
    expect(recapture.keyMoment).toBe(false);

    expect(summary.white.brilliant).toBe(1);
    expect(summary.black.sharp).toBe(1);
  });
});

describe('chesscom analysis persistence', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  it.each(['chesscom', 'lichess'] as const)(
    'reconciles %s reanalysis mistakes and retains progress for surviving puzzles',
    async source => {
      const db = await createTestDb();
      cleanups.push(() => closeDb(db));
      const app = makeApp(db);
      const alice = await loginAs(db, 'u1', 'alice');
      await db.execute({
        sql: 'UPDATE users SET chess_com_username = ? WHERE id = ?',
        args: ['Alice', 'u1'],
      });
      if (source === 'chesscom') {
        await app.request('/api/chesscom/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...alice },
          body: JSON.stringify({ games: [sampleGame] }),
        });
      } else {
        await db.execute({
          sql: `INSERT INTO chesscom_games
              (id, user_id, game_url, pgn, end_time, time_class, rated, white_username, white_result,
               black_username, black_result, imported_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [
            'local-id',
            'u1',
            'https://lichess.org/abc123',
            sampleGame.pgn,
            1,
            'rapid',
            1,
            'Alice',
            'win',
            'Bob',
            'lost',
            1,
          ],
        });
      }
      const list = (await (await app.request('/api/chesscom/games', { headers: alice })).json()) as {
        games: Array<{ id: string }>;
      };
      const gameId = list.games[0].id as string;
      const side = { brilliant: 0, sharp: 0, best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 };
      const move = (ply: number, classification: string, bestUci: string) => ({
        ply,
        san: 'e4',
        uci: 'e2e4',
        fenBefore: 'fen',
        fenAfter: 'fen',
        evalCp: 0,
        mate: null,
        bestUci,
        bestEvalCp: 0,
        bestMate: null,
        classification,
        winLoss: 5,
        keyMoment: true,
      });
      const save = (moves: ReturnType<typeof move>[]) =>
        app.request(`/api/chesscom/games/${gameId}/analysis`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...alice },
          body: JSON.stringify({
            engine: 'stockfish',
            depth: 12,
            moves,
            forceReanalysis: true,
            summary: { accuracyWhite: 90, accuracyBlack: 90, white: side, black: side },
          }),
        });
      expect((await save([move(1, 'mistake', 'd2d4'), move(3, 'blunder', 'g1f3')])).status).toBe(200);
      const sourceGameId = source === 'lichess' ? 'abc123' : gameId;
      const retained = `gm:${source}:${sourceGameId}:1`;
      const stale = `gm:${source}:${sourceGameId}:3`;
      await db.execute({
        sql: 'UPDATE review_cards SET reps = 4, due_at = 123 WHERE user_id = ? AND puzzle_id = ?',
        args: ['u1', retained],
      });
      expect((await save([move(1, 'blunder', 'c2c4'), move(5, 'mistake', 'e2e4')])).status).toBe(200);
      const rows = await db.execute({
        sql: 'SELECT ply, classification, best_uci FROM game_mistake_puzzles WHERE user_id = ? ORDER BY ply',
        args: ['u1'],
      });
      expect(rows.rows).toMatchObject([
        { ply: 1, classification: 'blunder', best_uci: 'c2c4' },
        { ply: 5, classification: 'mistake', best_uci: 'e2e4' },
      ]);
      const cards = await db.execute({
        sql: 'SELECT puzzle_id, reps, due_at FROM review_cards WHERE user_id = ? ORDER BY puzzle_id',
        args: ['u1'],
      });
      expect(cards.rows).toHaveLength(2);
      expect(cards.rows.find(r => r.puzzle_id === retained)).toMatchObject({ reps: 4, due_at: '123' });
      expect(cards.rows.some(r => r.puzzle_id === stale)).toBe(false);
      expect(await getGameMistakeReport(db, 'u1')).toMatchObject({ total: 2, games: 1 });
      expect(
        (await db.execute({ sql: 'SELECT moves FROM puzzles WHERE id = ?', args: [retained] })).rows[0],
      ).toMatchObject({ moves: 'c2c4' });
      expect(
        (
          await db.execute({
            sql: 'SELECT theme FROM puzzle_themes WHERE puzzle_id = ? ORDER BY theme',
            args: [retained],
          })
        ).rows,
      ).toEqual([{ theme: 'blunder' }, { theme: 'gameMistake' }]);
      await db.execute({
        sql:
          source === 'lichess'
            ? 'UPDATE users SET username = ? WHERE id = ?'
            : 'UPDATE users SET chess_com_username = ? WHERE id = ?',
        args: [source === 'lichess' ? 'unknown' : null, 'u1'],
      });
      expect((await save([])).status).toBe(400);
      expect(await getGameMistakeReport(db, 'u1')).toMatchObject({ total: 2, games: 1 });
      await db.execute({
        sql:
          source === 'lichess'
            ? 'UPDATE users SET username = ? WHERE id = ?'
            : 'UPDATE users SET chess_com_username = ? WHERE id = ?',
        args: ['Alice', 'u1'],
      });
      expect((await save([])).status).toBe(200);
      expect(await getGameMistakeReport(db, 'u1')).toMatchObject({ total: 0, games: 0, analyzedGames: 1 });
      expect(
        (await db.execute({ sql: 'SELECT * FROM review_cards WHERE user_id = ?', args: ['u1'] })).rows,
      ).toHaveLength(0);
    },
  );

  it('saves and returns analysis scoped to the owning user', async () => {
    const db = await createTestDb();
    cleanups.push(async () => {
      await closeDb(db);
    });
    const app = makeApp(db);
    const alice = await loginAs(db, 'u1', 'alice');
    const other = await loginAs(db, 'u2', 'other');

    const importRes = await app.request('http://localhost/api/chesscom/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...alice },
      body: JSON.stringify({ games: [sampleGame] }),
    });
    expect(importRes.status).toBe(200);

    const listRes = await app.request('http://localhost/api/chesscom/games', { headers: alice });
    const listBody = (await listRes.json()) as { games: Array<{ id: string; analyzedAt: number | null }> };
    const gameId = listBody.games[0]!.id;
    expect(listBody.games[0]!.analyzedAt).toBeNull();

    const analysisPayload = {
      engine: 'stockfish-16-nnue-single',
      depth: 12,
      summary: {
        accuracyWhite: 98.5,
        accuracyBlack: 40.1,
        white: { brilliant: 0, sharp: 0, best: 4, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 },
        black: { brilliant: 0, sharp: 0, best: 1, good: 1, inaccuracy: 0, mistake: 0, blunder: 1 },
      },
      moves: [
        {
          ply: 1,
          san: 'e4',
          uci: 'e2e4',
          fenBefore: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
          fenAfter: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
          evalCp: 30,
          mate: null,
          bestUci: 'e2e4',
          bestEvalCp: 30,
          bestMate: null,
          classification: 'best',
          winLoss: 0,
          keyMoment: false,
        },
      ],
    };

    const saveRes = await app.request(`http://localhost/api/chesscom/games/${gameId}/analysis`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...alice },
      body: JSON.stringify(analysisPayload),
    });
    expect(saveRes.status).toBe(200);
    const saveBody = (await saveRes.json()) as ChessComAnalysisResponse;
    expect(saveBody.analysis?.engine).toBe('stockfish-16-nnue-single');
    expect(saveBody.analysis?.summary.accuracyWhite).toBe(98.5);

    const getRes = await app.request(`http://localhost/api/chesscom/games/${gameId}/analysis`, {
      headers: alice,
    });
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as ChessComAnalysisResponse;
    expect(getBody.analysis?.moves).toHaveLength(1);
    expect(getBody.analysis?.moves[0]!.san).toBe('e4');

    const listAfter = await app.request('http://localhost/api/chesscom/games', { headers: alice });
    const listAfterBody = (await listAfter.json()) as {
      games: Array<{ id: string; analyzedAt: number | null }>;
    };
    expect(listAfterBody.games[0]!.analyzedAt).not.toBeNull();

    // Other user cannot read or write this game's analysis.
    const otherGet = await app.request(`http://localhost/api/chesscom/games/${gameId}/analysis`, {
      headers: other,
    });
    const otherBody = (await otherGet.json()) as ChessComAnalysisResponse;
    expect(otherBody.analysis).toBeNull();

    const otherSave = await app.request(`http://localhost/api/chesscom/games/${gameId}/analysis`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...other },
      body: JSON.stringify(analysisPayload),
    });
    expect(otherSave.status).toBe(404);
  });

  it('rejects invalid analysis payload', async () => {
    const db = await createTestDb();
    cleanups.push(async () => {
      await closeDb(db);
    });
    const app = makeApp(db);
    const alice = await loginAs(db, 'u1', 'alice');
    await app.request('http://localhost/api/chesscom/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...alice },
      body: JSON.stringify({ games: [sampleGame] }),
    });
    const listRes = await app.request('http://localhost/api/chesscom/games', { headers: alice });
    const listBody = (await listRes.json()) as { games: Array<{ id: string }> };
    const gameId = listBody.games[0]!.id;

    const bad = await app.request(`http://localhost/api/chesscom/games/${gameId}/analysis`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...alice },
      body: JSON.stringify({ engine: 'x', depth: 12, moves: [], summary: {} }),
    });
    expect(bad.status).toBe(400);
  });
});
