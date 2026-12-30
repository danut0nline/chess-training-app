// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.ts';
import type { Db } from '../db.ts';
import { loadFor } from '../dailyPlan/serving.ts';
import { getGameMistakeReport } from '../mistakes.ts';
import { createTestDb } from './helpers/testDb.ts';

const config = loadConfig({ NODE_ENV: 'test' });
const noFetch: typeof fetch = async () => {
  throw new Error('Unexpected network request');
};
const date = '2026-12-30';

async function setup(limit = 2) {
  const db = await createTestDb();
  await db.execute(
    "INSERT INTO users (id, username, created_at, updated_at) VALUES ('alice', 'Alice', 1, 1), ('bob', 'Bob', 1, 1)",
  );
  for (const user of ['alice', 'bob']) {
    await db.execute({
      sql: `INSERT INTO daily_plan_settings (user_id, review_count, review_mistakes_count, rating_count,
            calculation_count, blind_count, hanging_count, endgame_enabled) VALUES (?, 0, ?, 0, 0, 0, 0, 0)`,
      args: [user, limit],
    });
  }
  return db;
}

async function add(
  db: Db,
  user: string,
  id: string,
  game: string,
  ply: number,
  due: number,
  classification = 'mistake',
) {
  await db.execute({
    sql: `INSERT INTO chesscom_games
          (id, user_id, game_url, pgn, end_time, time_class, white_username, white_result, black_username, black_result, imported_at, analyzed_at)
          VALUES (?, ?, ?, '', ?, 'rapid', ?, 'win', 'Opponent', 'resigned', 1, 1)
          ON CONFLICT DO NOTHING`,
    args: [`${user}-${game}`, user, `https://lichess.org/${game}`, Date.now(), user],
  });
  await db.execute({
    sql: "INSERT INTO puzzles (id, fen, moves, rating) VALUES (?, 'fen', 'a1a2', 1500)",
    args: [id],
  });
  await db.execute({
    sql: `INSERT INTO game_mistake_puzzles (id, user_id, source, source_game_id, ply, classification,
          played_san, played_uci, best_uci, fen_before, puzzle_id, created_at)
          VALUES (?, ?, 'lichess', ?, ?, ?, 'e4', 'e2e4', 'd2d4', 'fen', ?, ?)`,
    args: [id, user, game, ply, classification, id, due],
  });
  await db.execute({
    sql: 'INSERT INTO review_cards (user_id, puzzle_id, due_at, created_at) VALUES (?, ?, ?, 1)',
    args: [user, id, due],
  });
}

describe('adaptive game mistake review', () => {
  it('leaves other enabled sections alone when there is no game evidence', async () => {
    const db = await setup();
    await db.execute("UPDATE daily_plan_settings SET review_count = 1 WHERE user_id = 'alice'");
    await db.execute("INSERT INTO puzzles (id, fen, moves, rating) VALUES ('ordinary', 'fen', 'a1a2', 1500)");
    await db.execute(
      "INSERT INTO review_cards (user_id, puzzle_id, due_at, created_at) VALUES ('alice', 'ordinary', 1, 1)",
    );
    const plan = await loadFor(db, config, noFetch, 'alice', date);
    expect(plan.items).toMatchObject([{ kind: 'review', puzzleId: 'ordinary' }]);
    expect(plan.mistakeExplanation).toMatchObject({ status: 'insufficient', selected: 0, areas: [] });
  });

  it('includes evidence beyond the list limit and falls back when a supported range runs out of due cards', async () => {
    const db = await setup(2);
    await add(db, 'alice', 'due-other', 'other', 1, 1);
    await add(db, 'alice', 'due-top', 'top', 41, 2);
    await db.execute(`INSERT INTO game_mistake_puzzles
      (id, user_id, source, source_game_id, ply, classification, played_san, played_uci, best_uci, fen_before, puzzle_id, created_at)
      SELECT 'saved' || i, 'alice', 'lichess', 'game' || i, 41, 'blunder',
             'e4', 'e2e4', 'd2d4', 'fen', 'saved-puzzle' || i, i
      FROM generate_series(1, 205) AS i`);
    await db.execute(`INSERT INTO chesscom_games
      (id, user_id, game_url, pgn, end_time, time_class, white_username, white_result, black_username, black_result, imported_at, analyzed_at)
      SELECT 'saved-game' || i, 'alice', 'https://lichess.org/game' || i, '', 0, 'rapid',
             'alice', 'win', 'Opponent', 'resigned', i, 1
      FROM generate_series(1, 205) AS i`);
    const plan = await loadFor(db, config, noFetch, 'alice', date);
    expect(plan.items.map(item => item.puzzleId)).toEqual(['due-top', 'due-other']);
    expect(plan.mistakeExplanation).toMatchObject({
      status: 'prioritized',
      selected: 2,
      prioritized: 1,
      areas: [{ startMove: 21, mistakes: 1, blunders: 98, games: 99, selected: 1 }],
    });
  });

  it('uses only the latest 100 analyzed games to prioritize daily-plan review areas', async () => {
    const db = await setup(1);
    await add(db, 'alice', 'old1', 'old1', 1, 1, 'blunder');
    await add(db, 'alice', 'old2', 'old2', 2, 2, 'blunder');
    await add(db, 'alice', 'recent1', 'recent1', 21, 3);
    await add(db, 'alice', 'recent2', 'recent2', 22, 4);
    await db.execute(`UPDATE chesscom_games SET end_time = CASE WHEN id LIKE 'alice-old%' THEN 1 ELSE 2 END`);
    await db.execute(`INSERT INTO chesscom_games
      (id, user_id, game_url, pgn, end_time, time_class, white_username, white_result, black_username, black_result, imported_at, analyzed_at)
      SELECT 'clean' || i, 'alice', 'https://lichess.org/clean' || i, '', 3, 'rapid',
             'alice', 'win', 'Opponent', 'resigned', i, 1
      FROM generate_series(1, 98) AS i`);
    const report = await getGameMistakeReport(db, 'alice');
    expect(report.analyzedGames).toBe(100);
    expect(report.total).toBe(2);
    const plan = await loadFor(db, config, noFetch, 'alice', date);
    expect(plan.items.map(item => item.puzzleId)).toEqual(['recent1']);
    expect(plan.mistakeExplanation?.areas).toMatchObject([{ startMove: 11, games: 2, selected: 1 }]);
  });

  it('uses the report tie breaks for supported ranges', async () => {
    const db = await setup(1);
    await add(db, 'alice', 'early1', 'e1', 1, 1);
    await add(db, 'alice', 'early2', 'e2', 2, 2);
    await add(db, 'alice', 'later1', 'l1', 21, 3, 'blunder');
    await add(db, 'alice', 'later2', 'l2', 22, 4);
    const report = await getGameMistakeReport(db, 'alice');
    const plan = await loadFor(db, config, noFetch, 'alice', date);
    expect(report.areas.map(area => area.startMove)).toEqual([11, 1]);
    expect(plan.items.map(item => item.puzzleId)).toEqual(['later1']);
    expect(plan.mistakeExplanation?.areas.map(area => [area.startMove, area.selected])).toEqual([
      [11, 1],
      [1, 0],
    ]);
  });

  it('uses the report ranking across all saved evidence, stays within the limit and snapshots the explanation', async () => {
    const db = await setup();
    await add(db, 'alice', 'old', 'a', 1, 1);
    await add(db, 'alice', 'top1', 'b', 21, 4, 'blunder');
    await add(db, 'alice', 'top2', 'c', 22, 5);
    await add(db, 'alice', 'top3', 'd', 23, Date.now() + 1_000_000);
    await add(db, 'bob', 'other1', 'x', 41, 1, 'blunder');
    await add(db, 'bob', 'other2', 'y', 42, 2, 'blunder');
    const report = await getGameMistakeReport(db, 'alice');
    const plan = await loadFor(db, config, noFetch, 'alice', date);
    expect(plan.items.map(item => item.puzzleId)).toEqual(['top1', 'top2']);
    expect(plan.mistakeExplanation).toMatchObject({
      status: 'prioritized',
      limit: 2,
      selected: 2,
      prioritized: 2,
      areas: [{ startMove: report.areas[0]!.startMove, mistakes: 2, blunders: 1, games: 3 }],
    });
    await add(db, 'alice', 'new1', 'e', 1, 0, 'blunder');
    await add(db, 'alice', 'new2', 'f', 2, 0, 'blunder');
    const reread = await loadFor(db, config, noFetch, 'alice', date);
    expect(reread.items).toEqual(plan.items);
    expect(reread.mistakeExplanation).toEqual(plan.mistakeExplanation);
    const bob = await loadFor(db, config, noFetch, 'bob', date);
    expect(bob.items.map(item => item.puzzleId)).toEqual(['other1', 'other2']);
    expect(bob.mistakeExplanation?.areas[0]?.startMove).toBe(21);
  });

  it('preserves due order with insufficient evidence and respects disabled settings', async () => {
    const db = await setup(1);
    await add(db, 'alice', 'first', 'one', 41, 1);
    await add(db, 'alice', 'second', 'one', 21, 2, 'blunder');
    const plan = await loadFor(db, config, noFetch, 'alice', date);
    expect(plan.items.map(item => item.puzzleId)).toEqual(['first']);
    expect(plan.mistakeExplanation).toMatchObject({ status: 'insufficient', selected: 1, prioritized: 0 });
    await db.execute("UPDATE daily_plan_settings SET review_mistakes_count = 0 WHERE user_id = 'alice'");
    const disabled = await loadFor(db, config, noFetch, 'alice', '2026-12-31');
    expect(disabled.items).toEqual([]);
    expect(disabled.mistakeExplanation).toMatchObject({ status: 'disabled', selected: 0, limit: 0 });
    expect((await loadFor(db, config, noFetch, 'alice', date)).mistakeExplanation).toEqual(
      plan.mistakeExplanation,
    );
  });

  it('falls back to due items when supported ranges have no eligible due cards and keeps legacy plans unchanged', async () => {
    const db = await setup();
    await add(db, 'alice', 'due', 'one', 1, 1);
    await add(db, 'alice', 'later1', 'two', 21, Date.now() + 1_000_000);
    await add(db, 'alice', 'later2', 'three', 22, Date.now() + 1_000_000);
    const plan = await loadFor(db, config, noFetch, 'alice', date);
    expect(plan.items.map(item => item.puzzleId)).toEqual(['due']);
    expect(plan.mistakeExplanation).toMatchObject({ status: 'no-matching-due', selected: 1, prioritized: 0 });
    await db.execute(
      "INSERT INTO daily_plans (user_id, plan_date, created_at, updated_at) VALUES ('alice', '2026-12-29', 1, 1)",
    );
    await db.execute(
      "INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id, completed_at, result) VALUES ('alice', '2026-12-29', 0, 'reviewMistake', 'due', 2, 'solved')",
    );
    const legacy = await loadFor(db, config, noFetch, 'alice', '2026-12-29');
    expect(legacy.items).toMatchObject([{ puzzleId: 'due', completed: true, result: 'solved' }]);
    expect(legacy.mistakeExplanation).toBeUndefined();
  });
});
