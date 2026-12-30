// @vitest-environment node
import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import type { MoveAnalysis } from '../../shared/chesscomAnalysis.ts';
import {
  gameColor,
  latestAnalyzedGames,
  validatedOccurrences,
  verifiedRepair,
  type AnalyzedGame,
} from '../repertoireEvidence.ts';
import { createTestDb } from './helpers/testDb.ts';
import { positionKey } from '../repertoirePgn.ts';

function game(): AnalyzedGame {
  const chess = new Chess();
  const moves = ['e4', 'e5', 'Nf3', 'Nc6'].map((san, i) => {
    const fenBefore = chess.fen();
    const move = chess.move(san);
    return {
      ply: i + 1,
      san: move.san,
      uci: move.from + move.to,
      fenBefore,
      fenAfter: chess.fen(),
      classification: i === 0 ? 'mistake' : 'good',
      bestUci: i === 0 ? 'd2d4' : null,
    } as MoveAnalysis;
  });
  return {
    id: 'game',
    url: 'https://lichess.org/abcdefgh',
    endTime: 123,
    pgn: '1. e4 e5 2. Nf3 Nc6 *',
    white: 'Alice',
    black: 'Bob',
    analysis: { moves },
  };
}

describe('repertoire evidence', () => {
  it('selects only the latest 100 analyzed user games with a deterministic tie breaker', async () => {
    const db = await createTestDb();
    await db.execute(
      "INSERT INTO users (id, username, created_at, updated_at) VALUES ('alice', 'Alice', 1, 1), ('bob', 'Bob', 1, 1)",
    );
    await db.execute(`INSERT INTO chesscom_games
      (id, user_id, game_url, pgn, end_time, time_class, white_username, white_result, black_username, black_result, imported_at, analyzed_at)
      SELECT 'g' || lpad(i::text, 3, '0'), 'alice', 'https://lichess.org/' || i, '*',
        CASE WHEN i = 1 THEN 1 ELSE 2 END, 'rapid', 'Alice', 'draw', 'Bob', 'draw', 1, 1
      FROM generate_series(1, 101) i`);
    await db.execute(`INSERT INTO chesscom_analyses
      (user_id, game_id, analysis_json, engine, depth, analyzed_at)
      SELECT 'alice', id, '{"moves":[]}', 'test', 1, 1 FROM chesscom_games`);
    await db.execute(`INSERT INTO chesscom_games
      (id, user_id, game_url, pgn, end_time, time_class, white_username, white_result, black_username, black_result, imported_at, analyzed_at)
      VALUES ('foreign', 'bob', 'https://lichess.org/foreign', '*', 99, 'rapid', 'Bob', 'draw', 'Alice', 'draw', 1, 1)`);
    await db.execute(`INSERT INTO chesscom_analyses
      (user_id, game_id, analysis_json, engine, depth, analyzed_at)
      VALUES ('bob', 'foreign', '{"moves":[]}', 'test', 1, 1)`);
    const games = await latestAnalyzedGames(db, 'alice');
    expect(games).toHaveLength(100);
    expect(games[0]!.id).toBe('g002');
    expect(games[99]!.id).toBe('g101');
    expect((await latestAnalyzedGames(db, 'bob')).map(g => g.id)).toEqual(['foreign']);
  });

  it('uses platform-specific identities and rejects ambiguous players', () => {
    const source = game();
    expect(gameColor(source, 'alice', 'bob')).toBe('white');
    expect(gameColor({ ...source, url: 'https://www.chess.com/game/1' }, 'alice', 'bob')).toBe('black');
    expect(gameColor({ ...source, black: 'alice' }, 'alice', null)).toBeNull();
    expect(gameColor({ ...source, url: 'https://example.org/game/1' }, 'alice', null)).toBeNull();
  });

  it('verifies legal analysis and retains exactly two plies per full move', () => {
    const source = game();
    const occurrences = validatedOccurrences(source, 'white', 1);
    expect(occurrences).toHaveLength(2);
    expect(verifiedRepair(occurrences[0]!)).toBe('d2d4');
    expect(verifiedRepair(occurrences[1]!)).toBeNull();
    expect(validatedOccurrences(source, 'white', 2)).toHaveLength(4);
  });

  it('never repairs mismatched, illegal, unverified, or opponent moves', () => {
    const source = game();
    const analysis = source.analysis as { moves: MoveAnalysis[] };
    analysis.moves[0]!.fenAfter = new Chess().fen();
    expect(validatedOccurrences(source, 'white', 1).map(o => o.ply)).toEqual([2]);
    analysis.moves[0]!.fenAfter = new Chess().move('e4').after;
    analysis.moves[0]!.bestUci = 'a1a8';
    expect(verifiedRepair(validatedOccurrences(source, 'white', 1)[0]!)).toBeNull();
    analysis.moves[0]!.bestUci = 'd2d4';
    expect(verifiedRepair(validatedOccurrences(source, 'black', 1)[0]!)).toBeNull();
    analysis.moves[0]!.classification = 'inaccuracy';
    expect(verifiedRepair(validatedOccurrences(source, 'white', 1)[0]!)).toBeNull();
  });

  it('identifies transpositions but retains castling and en passant rights', () => {
    const first = new Chess();
    const second = new Chess();
    for (const move of ['Nf3', 'Nf6', 'g3', 'g6']) first.move(move);
    for (const move of ['g3', 'g6', 'Nf3', 'Nf6']) second.move(move);
    expect(positionKey(first.fen())).toBe(positionKey(second.fen()));
    const fen = first.fen();
    expect(positionKey(fen.replace('KQkq', 'KQ'))).not.toBe(positionKey(fen));
    const ep = new Chess('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1');
    expect(positionKey(ep.fen())).not.toBe(positionKey(ep.fen().replace(' d6 ', ' - ')));
  });
});
