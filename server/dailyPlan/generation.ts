import { randomUUID } from 'node:crypto';
import { Chess } from 'chess.js';
import type { Config } from '../config.ts';
import type { Db } from '../db.ts';
import { fetchPuzzleRating } from '../lichess.ts';
import { encodePuzzlePayload, fetchPuzzleBatch, type PuzzlePayload } from '../lichessPuzzleBatch.ts';
import { shuffle } from '../internal.ts';
import type { SqlStatement } from '../review.ts';
import { generateExerciseFromPuzzles } from '../hangingExercises.ts';
import { createSyzygyClient } from '../syzygy.ts';
import { DAILY_PLAN_BAND } from '../../shared/dailyPlan.ts';
import { HANG_PATTERN, type HangingExerciseType } from '../../shared/hanging.ts';
import { getPlan, getSettings } from './store.ts';
import { ensureDailyPlanEndgame } from './endgame.ts';
import { lockDailyPlanItems, nextDailyPlanPosition } from './itemPositions.ts';
import { selectPlanReviews } from './reviews.ts';
import type { EnsureOutcome, PickedBand, PlanError } from './types.ts';

const MAX_RATING = 4000;
const MAX_BATCH_PUZZLES = 50;
const MAX_PARALLEL_BATCH_FETCHES = 2;

interface BatchOutcome {
  payloads: PuzzlePayload[];
  error?: unknown;
}

interface SectionNeeds {
  regular: number;
  blind: number;
  hanging: number;
}

interface SectionOutcomes {
  regular?: BatchOutcome;
  blind?: BatchOutcome;
  hanging?: BatchOutcome;
}

type BatchPlan =
  | { kind: 'pool'; needs: SectionNeeds; outcome: Promise<BatchOutcome> }
  | { kind: 'parallel'; needs: SectionNeeds; outcomes: Promise<SectionOutcomes> };

const failedOutcome = (error: unknown): BatchOutcome => ({ payloads: [], error });

const assertLegalHangingExercise = (
  exercise:
    | NonNullable<ReturnType<typeof generateExerciseFromPuzzles>>
    | {
        type: HangingExerciseType;
        fen: string;
        payload: any;
        answer: any;
        sourcePuzzleId?: string;
      },
): void => {
  if (exercise.type === 'analyzedBlunder') {
    if (exercise.payload.kind !== 'analyzedBlunder' || exercise.answer.kind !== 'choice') {
      throw new Error('Invalid analyzed blunder exercise payload.');
    }
    if (!Array.isArray(exercise.payload.choices) || exercise.payload.choices.length !== 2) {
      throw new Error('Analyzed blunder exercise must have two choices.');
    }
    const fensOk = (() => {
      try {
        new Chess(exercise.fen);
        return true;
      } catch {
        return false;
      }
    })();
    if (!fensOk) throw new Error('Analyzed blunder exercise FEN is invalid.');
    return;
  }
  if (exercise.type === 'oneMoveBlunder') {
    if (exercise.payload.kind !== 'oneMoveBlunder' || exercise.answer.kind !== 'moves') {
      throw new Error('Invalid one-move hanging exercise payload.');
    }
    let game: Chess;
    try {
      game = new Chess(exercise.fen);
    } catch {
      throw new Error('Hanging exercise FEN is invalid.');
    }
    let blunder;
    try {
      blunder = game.move(exercise.payload.san);
    } catch {
      throw new Error('Hanging prompt move is illegal for its FEN.');
    }
    if (!blunder) throw new Error('Hanging prompt move is illegal for its FEN.');
    const uci = blunder.from + blunder.to + (blunder.promotion ?? '');
    if (exercise.answer.moves[0] !== uci) throw new Error('Hanging prompt answer does not match its FEN.');
    let refutation;
    try {
      refutation = game.move({
        from: exercise.answer.moves[1].slice(0, 2),
        to: exercise.answer.moves[1].slice(2, 4),
        ...(exercise.answer.moves[1][4] ? { promotion: exercise.answer.moves[1][4] } : {}),
      });
    } catch {
      throw new Error('Hanging refutation move is illegal for its FEN.');
    }
    if (!refutation) throw new Error('Hanging refutation move is illegal for its FEN.');
  }
};

const fetchOutcome = (promise: Promise<PuzzlePayload[]>): Promise<BatchOutcome> =>
  promise.then(
    payloads => ({ payloads }),
    (error: unknown) => failedOutcome(error),
  );

const runBounded = async <T>(
  tasks: Array<() => Promise<T>>,
  limit: number,
): Promise<PromiseSettledResult<T>[]> => {
  const results: PromiseSettledResult<T>[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const index = next++;
      if (index >= tasks.length) return;
      try {
        results[index] = { status: 'fulfilled', value: await tasks[index]!() };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  };
  const workers = Math.min(limit, tasks.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
};

const hangingBatchSize = (count: number): number => Math.min(MAX_BATCH_PUZZLES, Math.max(count * 3, count));

const startBatchPlan = (
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  needs: SectionNeeds,
): BatchPlan => {
  const total = needs.regular + needs.blind + needs.hanging;
  if (total <= 0) return { kind: 'parallel', needs, outcomes: Promise.resolve({}) };
  if (total <= MAX_BATCH_PUZZLES) {
    return {
      kind: 'pool',
      needs,
      outcome: fetchOutcome(
        fetchPuzzleBatch(db, config, userId, fetchImpl, {
          angle: 'mix',
          nb: total,
          difficulty: 'normal',
        }),
      ),
    };
  }

  const tasks: Array<{ section: keyof SectionNeeds; run: () => Promise<PuzzlePayload[]> }> = [];
  if (needs.regular > 0) {
    tasks.push({
      section: 'regular',
      run: () =>
        fetchPuzzleBatch(db, config, userId, fetchImpl, {
          angle: 'mix',
          nb: needs.regular,
          difficulty: 'normal',
        }),
    });
  }
  if (needs.blind > 0) {
    tasks.push({
      section: 'blind',
      run: () =>
        fetchPuzzleBatch(db, config, userId, fetchImpl, {
          angle: 'mix',
          nb: needs.blind,
          difficulty: 'normal',
        }),
    });
  }
  if (needs.hanging > 0) {
    tasks.push({
      section: 'hanging',
      run: () =>
        fetchPuzzleBatch(db, config, userId, fetchImpl, {
          angle: 'mix',
          nb: hangingBatchSize(needs.hanging),
          difficulty: 'normal',
        }),
    });
  }
  return {
    kind: 'parallel',
    needs,
    outcomes: runBounded(
      tasks.map(task => task.run),
      MAX_PARALLEL_BATCH_FETCHES,
    ).then(results => {
      const outcomes: SectionOutcomes = {};
      for (const [index, task] of tasks.entries()) {
        const result = results[index]!;
        outcomes[task.section] =
          result.status === 'fulfilled' ? { payloads: result.value } : failedOutcome(result.reason);
      }
      return outcomes;
    }),
  };
};

const reviewedPuzzleIds = async (db: Db, userId: string, puzzleIds: string[]): Promise<Set<string>> => {
  const reviewed = new Set<string>();
  if (!puzzleIds.length) return reviewed;
  const res = await db.execute({
    sql: `SELECT puzzle_id FROM review_cards WHERE user_id = ? AND puzzle_id IN (${puzzleIds.map(() => '?').join(',')})`,
    args: [userId, ...puzzleIds],
  });
  for (const row of res.rows) reviewed.add(String(row.puzzle_id));
  return reviewed;
};

const allocatePool = async (
  db: Db,
  userId: string,
  planDate: string,
  candidates: PuzzlePayload[],
  needs: SectionNeeds,
): Promise<{ regular: PuzzlePayload[]; blind: PuzzlePayload[]; hanging: PuzzlePayload[] }> => {
  const pool = uniquePayloads(candidates, new Set());
  const reviewed =
    needs.regular > 0 || needs.blind > 0
      ? await reviewedPuzzleIds(
          db,
          userId,
          pool.map(payload => payload.id),
        )
      : new Set<string>();
  const existingItemIds = new Set<string>();
  if (needs.blind > 0) {
    const res = await db.execute({
      sql: 'SELECT puzzle_id FROM daily_plan_items WHERE user_id = ? AND plan_date = ?',
      args: [userId, planDate],
    });
    for (const row of res.rows) existingItemIds.add(String(row.puzzle_id));
  }
  const remaining = [...pool];
  const take = (count: number, predicate: (payload: PuzzlePayload) => boolean) => {
    const picked: PuzzlePayload[] = [];
    for (let index = 0; index < remaining.length && picked.length < count; ) {
      const payload = remaining[index]!;
      if (predicate(payload)) {
        picked.push(payload);
        remaining.splice(index, 1);
      } else {
        index++;
      }
    }
    return picked;
  };
  const regular = take(needs.regular, payload => !reviewed.has(payload.id));
  const blind = take(
    needs.blind,
    payload => !!payload.gameUrl && !existingItemIds.has(payload.id) && !reviewed.has(payload.id),
  );
  const hanging = take(needs.hanging, () => true);
  return { regular, blind, hanging };
};

const awaitSectionOutcomes = async (
  db: Db,
  userId: string,
  planDate: string,
  batchPlan: BatchPlan,
  allocationNeeds: SectionNeeds,
): Promise<SectionOutcomes> => {
  if (batchPlan.kind === 'parallel') return batchPlan.outcomes;
  const outcome = await batchPlan.outcome;
  if (outcome.error !== undefined) {
    const failed = failedOutcome(outcome.error);
    return { regular: failed, blind: failed, hanging: failed };
  }
  const allocated = await allocatePool(db, userId, planDate, outcome.payloads, allocationNeeds);
  return {
    regular: { payloads: allocated.regular },
    blind: { payloads: allocated.blind },
    hanging: { payloads: allocated.hanging },
  };
};

const awaitHangingOutcome = async (
  db: Db,
  userId: string,
  planDate: string,
  batchPlan: BatchPlan,
  hangingCount: number,
): Promise<BatchOutcome | undefined> => {
  if (batchPlan.kind === 'parallel') return (await batchPlan.outcomes).hanging;
  const outcome = await batchPlan.outcome;
  if (outcome.error !== undefined) return failedOutcome(outcome.error);
  const allocated = await allocatePool(db, userId, planDate, outcome.payloads, {
    regular: 0,
    blind: 0,
    hanging: hangingCount,
  });
  return { payloads: allocated.hanging };
};

const servePriority = (lastResult: unknown): number => {
  if (lastResult === 'failed' || lastResult === 'gave_up') return 0; // missed
  if (lastResult === 'solved') return 2;
  return 1; // new / never attempted
};

const itemPriorityKey = (row: { kind?: unknown; puzzle_id?: unknown }): string =>
  `${String(row.kind)}\u0000${String(row.puzzle_id)}`;

const loadMixedItemPriorities = async (
  tx: { execute: (stmt: { sql: string; args: (string | number | null)[] }) => Promise<{ rows: any[] }> },
  userId: string,
  items: any[],
): Promise<Map<string, number>> => {
  const out = new Map<string, number>();
  const puzzleIds = [
    ...new Set(
      items.filter(row => row.kind !== 'hanging' && row.kind !== 'endgame').map(row => String(row.puzzle_id)),
    ),
  ];
  if (puzzleIds.length) {
    const placeholders = puzzleIds.map(() => '?').join(', ');
    // SM-2 state (review_cards) is authoritative when present; otherwise use the most
    // recent completed daily-plan attempt result for that puzzle in the same type context.
    const [cards, attempts] = await Promise.all([
      tx.execute({
        sql: `SELECT puzzle_id, last_result FROM review_cards WHERE user_id = ? AND puzzle_id IN (${placeholders})`,
        args: [userId, ...puzzleIds],
      }),
      tx.execute({
        sql: `SELECT puzzle_id, kind, result
              FROM (
                SELECT puzzle_id, kind, result, completed_at,
                       ROW_NUMBER() OVER (PARTITION BY kind, puzzle_id ORDER BY completed_at DESC) AS rn
                FROM daily_plan_items
                WHERE user_id = ? AND completed_at IS NOT NULL AND puzzle_id IN (${placeholders})
              ) WHERE rn = 1`,
        args: [userId, ...puzzleIds],
      }),
    ]);
    const cardPriority = new Map<string, number>();
    for (const row of cards.rows) cardPriority.set(String(row.puzzle_id), servePriority(row.last_result));
    const attemptPriority = new Map<string, number>();
    for (const row of attempts.rows) {
      attemptPriority.set(`${String(row.kind)}\u0000${String(row.puzzle_id)}`, servePriority(row.result));
    }
    for (const item of items) {
      if (item.kind === 'hanging' || item.kind === 'endgame') {
        out.set(itemPriorityKey(item), 1); // generated fresh / no stable history
        continue;
      }
      const puzzleId = String(item.puzzle_id);
      const key = itemPriorityKey(item);
      out.set(key, attemptPriority.get(key) ?? cardPriority.get(puzzleId) ?? 1);
    }
  } else {
    for (const item of items) out.set(itemPriorityKey(item), 1);
  }
  return out;
};

const randomizeHangingPositions = async (db: Db, userId: string, planDate: string) => {
  await db.transaction('write', async tx => {
    await lockDailyPlanItems(tx, userId, planDate);
    const res = await tx.execute({
      sql: `SELECT position, kind, puzzle_id FROM daily_plan_items
            WHERE user_id = ? AND plan_date = ? ORDER BY position`,
      args: [userId, planDate],
    });
    const reviews = res.rows.filter(row => row.kind === 'review' || row.kind === 'reviewMistake');
    const regular = res.rows.filter(
      row => row.kind !== 'review' && row.kind !== 'reviewMistake' && row.kind !== 'hanging',
    );
    const hanging = shuffle(res.rows.filter(row => row.kind === 'hanging'));
    if (!regular.length && !hanging.length) return;

    const total = regular.length + hanging.length;
    const hangingPositions = new Set(
      shuffle(Array.from({ length: total }, (_, index) => index)).slice(0, hanging.length),
    );
    const mixed: typeof res.rows = [];
    let regularIndex = 0;
    let hangingIndex = 0;
    for (let position = 0; position < total; position++) {
      mixed.push(hangingPositions.has(position) ? hanging[hangingIndex++] : regular[regularIndex++]);
    }
    // Serve missed -> new -> solved (SM-2-like pass/fail signal). Keep random
    // interleaving as tie-breaker by preserving the mixed order within buckets.
    const priorities = await loadMixedItemPriorities(tx, userId, mixed);
    const stable = mixed.map((row, index) => ({
      row,
      index,
      priority: priorities.get(itemPriorityKey(row)) ?? 1,
    }));
    stable.sort((a, b) => a.priority - b.priority || a.index - b.index);
    const orderedMixed = stable.map(entry => entry.row);

    const orderedIds = [...reviews, ...orderedMixed].map(row => String(row.puzzle_id));
    // (user_id, plan_date, position) is the primary key, so a permutation has to
    // move every row out of the way first. After that single shift, one CASE
    // statement assigns all final positions; the targets (0..N-1) are all free
    // because every row is temporarily negative.
    const cases = orderedIds.map(() => 'WHEN ? THEN ?').join(' ');
    await tx.batch(
      [
        {
          sql: `UPDATE daily_plan_items SET position = -position - 1
                WHERE user_id = ? AND plan_date = ?`,
          args: [userId, planDate],
        },
        {
          sql: `UPDATE daily_plan_items SET position = CASE puzzle_id ${cases} ELSE position END
                WHERE user_id = ? AND plan_date = ?`,
          args: [...orderedIds.flatMap((id, position) => [id, position]), userId, planDate],
        },
      ],
      'write',
    );
  });
};

const uniquePayloads = (payloads: PuzzlePayload[], excludeIds: Set<string>): PuzzlePayload[] => {
  const seen = new Set<string>();
  const out: PuzzlePayload[] = [];
  for (const payload of payloads) {
    if (seen.has(payload.id) || excludeIds.has(payload.id)) continue;
    seen.add(payload.id);
    out.push(payload);
  }
  return out;
};

const ensureHangingExercises = async (
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  planDate: string,
  count: number,
  analyzedBlundersCount: number,
  prefetched?: BatchOutcome,
): Promise<EnsureOutcome> => {
  const claimed = await db.execute({
    sql: `UPDATE daily_plans SET hanging_ready = -1
          WHERE user_id = ? AND plan_date = ? AND hanging_ready = 0`,
    args: [userId, planDate],
  });
  if (!claimed.rowsAffected) return { changed: false };

  try {
    const totalCount = Math.max(0, count) + Math.max(0, analyzedBlundersCount);
    if (totalCount <= 0) {
      await db.execute({
        sql: `UPDATE daily_plans SET hanging_ready = 1, updated_at = ? WHERE user_id = ? AND plan_date = ? AND hanging_ready = -1`,
        args: [Date.now(), userId, planDate],
      });
      return { changed: true };
    }

    let batch: PuzzlePayload[] = [];
    if (count > 0) {
      if (prefetched) {
        if (prefetched.error !== undefined) throw prefetched.error;
        batch = prefetched.payloads;
        if (batch.length < count) {
          const extra = await fetchPuzzleBatch(db, config, userId, fetchImpl, {
            angle: 'mix',
            nb: hangingBatchSize(count),
            difficulty: 'normal',
            ...(batch.length ? { excludeIds: batch.map(payload => payload.id) } : {}),
          });
          batch = [...batch, ...extra];
        }
      } else {
        batch = await fetchPuzzleBatch(db, config, userId, fetchImpl, {
          angle: 'mix',
          nb: hangingBatchSize(count),
          difficulty: 'normal',
        });
      }
    }
    const payloads = uniquePayloads(batch, new Set());
    const typeOrder = shuffle([
      ...Array.from(
        { length: Math.max(0, analyzedBlundersCount) },
        () => 'analyzedBlunder' as HangingExerciseType,
      ),
      ...Array.from({ length: Math.max(0, count) }, (_, index) => HANG_PATTERN[index % HANG_PATTERN.length]),
    ]);
    const analyzedRes = await db.execute({
      sql: `SELECT * FROM (
              SELECT gmp.puzzle_id, gmp.fen_before, gmp.played_san, gmp.played_uci, gmp.best_uci, gmp.classification,
                COALESCE((
                  SELECT MAX(ts) FROM (
                    SELECT COALESCE(e.gave_up_at, e.solved_at, e.served_at) AS ts
                    FROM hanging_exercises e JOIN hanging_runs r ON r.id = e.run_id
                    WHERE r.user_id = ? AND e.source_puzzle_id = gmp.puzzle_id
                      AND (e.gave_up_at IS NOT NULL OR e.wrong_attempts > 0)
                    UNION ALL
                    SELECT i.completed_at AS ts
                    FROM daily_plan_hanging_exercises d
                    JOIN daily_plan_items i ON i.user_id = d.user_id AND i.plan_date = d.plan_date AND i.puzzle_id = d.id AND i.kind = 'hanging'
                    WHERE d.user_id = ? AND d.source_puzzle_id = gmp.puzzle_id
                      AND i.completed_at IS NOT NULL AND i.result = 'failed'
                  ) missed
                ), 0) AS last_missed_at,
                COALESCE((
                  SELECT MAX(ts) FROM (
                    SELECT COALESCE(e.solved_at, e.served_at) AS ts
                    FROM hanging_exercises e JOIN hanging_runs r ON r.id = e.run_id
                    WHERE r.user_id = ? AND e.source_puzzle_id = gmp.puzzle_id
                      AND e.solved_at IS NOT NULL AND e.gave_up_at IS NULL AND e.wrong_attempts = 0
                    UNION ALL
                    SELECT i.completed_at AS ts
                    FROM daily_plan_hanging_exercises d
                    JOIN daily_plan_items i ON i.user_id = d.user_id AND i.plan_date = d.plan_date AND i.puzzle_id = d.id AND i.kind = 'hanging'
                    WHERE d.user_id = ? AND d.source_puzzle_id = gmp.puzzle_id
                      AND i.completed_at IS NOT NULL AND i.result = 'solved'
                  ) solved
                ), 0) AS last_correct_at
              FROM game_mistake_puzzles gmp
              WHERE gmp.user_id = ?
                AND gmp.classification IN ('mistake', 'blunder')
                AND gmp.best_uci IS NOT NULL
                AND gmp.played_uci IS NOT NULL
                AND gmp.fen_before IS NOT NULL
                AND gmp.played_uci <> gmp.best_uci
            ) ranked
            ORDER BY
              CASE WHEN last_missed_at > 0 THEN 0 WHEN last_correct_at = 0 THEN 1 ELSE 2 END,
              CASE WHEN last_missed_at > 0 THEN last_missed_at ELSE 0 END DESC,
              RANDOM()
            LIMIT ?`,
      args: [userId, userId, userId, userId, userId, Math.max(10, count * 3)],
    });
    const analyzedCandidates = analyzedRes.rows
      .map(row => {
        const fen = String(row.fen_before);
        const playedUci = String(row.played_uci);
        const bestUci = String(row.best_uci);
        const playedSan = String(row.played_san);
        const classification = String(row.classification) === 'mistake' ? 'mistake' : 'blunder';
        try {
          const best = new Chess(fen).move({
            from: bestUci.slice(0, 2),
            to: bestUci.slice(2, 4),
            ...(bestUci.length > 4 ? { promotion: bestUci[4] } : {}),
          });
          const played = new Chess(fen).move({
            from: playedUci.slice(0, 2),
            to: playedUci.slice(2, 4),
            ...(playedUci.length > 4 ? { promotion: playedUci[4] } : {}),
          });
          if (!best || !played) return undefined;
          const choices = [
            { uci: playedUci, san: playedSan || played.san },
            { uci: bestUci, san: best.san },
          ];
          if (Math.random() < 0.5) choices.reverse();
          return {
            id: randomUUID(),
            type: 'analyzedBlunder' as HangingExerciseType,
            exercise: {
              type: 'analyzedBlunder' as HangingExerciseType,
              fen,
              payload: {
                kind: 'analyzedBlunder' as const,
                choices,
                playedUci,
                classification,
              },
              answer: { kind: 'choice' as const, uci: bestUci },
              puzzleRating: 1500,
              puzzleDeviation: 0,
              sourcePuzzleId: String(row.puzzle_id),
              sourcePuzzlePayload: undefined,
            },
          };
        } catch {
          return undefined;
        }
      })
      .filter((v): v is NonNullable<typeof v> => Boolean(v));

    const generated: Array<{
      id: string;
      type: HangingExerciseType;
      exercise: {
        type: HangingExerciseType;
        fen: string;
        payload: any;
        answer: any;
        puzzleRating?: number;
        puzzleDeviation?: number;
        sourcePuzzleId: string;
        sourcePuzzlePayload?: any;
      };
    }> = [];
    const usedFens = new Set<string>();
    const usedPuzzleIds = new Set<string>();
    for (const type of typeOrder) {
      if (type === 'analyzedBlunder') {
        const analyzed = analyzedCandidates.find(
          candidate =>
            !usedPuzzleIds.has(candidate.exercise.sourcePuzzleId) && !usedFens.has(candidate.exercise.fen),
        );
        if (analyzed) {
          usedFens.add(analyzed.exercise.fen);
          usedPuzzleIds.add(analyzed.exercise.sourcePuzzleId);
          generated.push(analyzed);
          continue;
        }
        // No analyzed-game blunder available for this slot: skip rather than inventing one.
        continue;
      }
      // Prefer analyzed-game blunder/mistake choices for blunder-style slots.
      if (type === 'oneMoveBlunder') {
        const analyzed = analyzedCandidates.find(
          candidate =>
            !usedPuzzleIds.has(candidate.exercise.sourcePuzzleId) && !usedFens.has(candidate.exercise.fen),
        );
        if (analyzed) {
          usedFens.add(analyzed.exercise.fen);
          usedPuzzleIds.add(analyzed.exercise.sourcePuzzleId);
          generated.push(analyzed);
          continue;
        }
      }
      // Prefer the requested type from unused payloads, then any hanging type.
      const pickExercise = (allowDuplicateFen: boolean): (typeof generated)[number] | undefined => {
        for (const types of [[type], HANG_PATTERN]) {
          for (const payload of payloads) {
            if (usedPuzzleIds.has(payload.id)) continue;
            for (const candidateType of types) {
              const candidate = generateExerciseFromPuzzles([payload], candidateType);
              if (!candidate) continue;
              if (!allowDuplicateFen && usedFens.has(candidate.fen)) continue;
              return { id: randomUUID(), type: candidateType, exercise: candidate };
            }
          }
        }
        return undefined;
      };
      // Last resort: allow a repeated FEN rather than fabricating an invalid exercise.
      const picked = pickExercise(false) ?? pickExercise(true);
      if (!picked) {
        throw new Error('Not enough suitable puzzles to build the hanging-piece section.');
      }
      assertLegalHangingExercise(picked.exercise);
      usedFens.add(picked.exercise.fen);
      usedPuzzleIds.add(picked.exercise.sourcePuzzleId);
      generated.push(picked);
    }

    await db.transaction('write', async tx => {
      await lockDailyPlanItems(tx, userId, planDate);
      const startPosition = await nextDailyPlanPosition(tx, userId, planDate);
      const statements: SqlStatement[] = [];
      for (const [index, item] of generated.entries()) {
        statements.push(
          {
            sql: `INSERT INTO daily_plan_hanging_exercises
                  (id, user_id, plan_date, type, fen, payload, answer, puzzle_rating, puzzle_deviation, source_puzzle_id, source_puzzle_payload)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            args: [
              item.id,
              userId,
              planDate,
              item.type,
              item.exercise.fen,
              JSON.stringify(item.exercise.payload),
              JSON.stringify(item.exercise.answer),
              item.exercise.puzzleRating ?? 1500,
              item.exercise.puzzleDeviation ?? 0,
              item.exercise.sourcePuzzleId,
              encodePuzzlePayload(item.exercise.sourcePuzzlePayload),
            ],
          },
          {
            sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
                  VALUES (?, ?, ?, 'hanging', ?)`,
            args: [userId, planDate, startPosition + index, item.id],
          },
        );
      }
      statements.push({
        sql: `UPDATE daily_plans SET hanging_ready = 1, updated_at = ?
              WHERE user_id = ? AND plan_date = ? AND hanging_ready = -1`,
        args: [Date.now(), userId, planDate],
      });
      await tx.batch(statements, 'write');
    });
    return { changed: true };
  } catch (err) {
    await db.execute({
      sql: `UPDATE daily_plans SET hanging_ready = 0 WHERE user_id = ? AND plan_date = ? AND hanging_ready = -1`,
      args: [userId, planDate],
    });
    console.warn('Failed to build daily hanging-piece exercises', err);
    return {
      error: err instanceof Error ? err.message : 'Failed to build hanging-piece exercises',
      changed: false,
    };
  }
};

const selectBandFromBatch = async (
  db: Db,
  userId: string,
  rating: number,
  count: number,
  candidates: PuzzlePayload[],
  options: { excludeIds?: string[]; requireGameUrl?: boolean } = {},
): Promise<PickedBand & { payloads: PuzzlePayload[] }> => {
  const center = Math.min(MAX_RATING, Math.max(0, rating));
  const ratingMin = Math.max(0, center - DAILY_PLAN_BAND);
  const ratingMax = Math.min(MAX_RATING, center + DAILY_PLAN_BAND);
  const excludeIds = new Set(options.excludeIds ?? []);
  let payloads = uniquePayloads(candidates, excludeIds);
  // Exclude puzzles already reviewed by this user (local check, no API call).
  if (payloads.length) {
    const reviewed = await reviewedPuzzleIds(
      db,
      userId,
      payloads.map(payload => payload.id),
    );
    for (const id of reviewed) excludeIds.add(id);
  }
  payloads = payloads.filter(payload => !excludeIds.has(payload.id));
  if (options.requireGameUrl) payloads = payloads.filter(payload => !!payload.gameUrl);
  payloads = payloads.slice(0, count);
  return { ids: payloads.map(p => p.id), ratingMin, ratingMax, payloads };
};

const pickBandFromBatch = async (
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: typeof fetch,
  rating: number,
  count: number,
  options: { excludeIds?: string[]; requireGameUrl?: boolean } = {},
): Promise<PickedBand & { payloads: PuzzlePayload[] }> => {
  // One batch request for the page of candidates; local filters run afterwards.
  const batch = await fetchPuzzleBatch(db, config, userId, fetchImpl, {
    angle: 'mix',
    nb: count,
    difficulty: 'normal',
    ...(options.excludeIds?.length ? { excludeIds: options.excludeIds } : {}),
  });
  return selectBandFromBatch(db, userId, rating, count, batch, options);
};

const mergePickedPayloads = (
  picked: PickedBand & { payloads: PuzzlePayload[] },
  extra: PickedBand & { payloads: PuzzlePayload[] },
  count: number,
): PickedBand & { payloads: PuzzlePayload[] } => {
  const payloads = uniquePayloads([...picked.payloads, ...extra.payloads], new Set()).slice(0, count);
  return {
    ids: payloads.map(payload => payload.id),
    ratingMin: picked.ratingMin,
    ratingMax: picked.ratingMax,
    payloads,
  };
};

const resolveRegularSelection = async (
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: typeof fetch,
  rating: number,
  count: number,
  prefetched?: BatchOutcome,
): Promise<PickedBand & { payloads: PuzzlePayload[] }> => {
  let picked: PickedBand & { payloads: PuzzlePayload[] };
  if (prefetched) {
    if (prefetched.error !== undefined) throw prefetched.error;
    picked = await selectBandFromBatch(db, userId, rating, count, prefetched.payloads);
  } else {
    picked = await pickBandFromBatch(db, config, userId, fetchImpl, rating, count);
  }
  if (picked.payloads.length < count) {
    const extra = await pickBandFromBatch(db, config, userId, fetchImpl, rating, count, {
      excludeIds: picked.ids,
    });
    picked = mergePickedPayloads(picked, extra, count);
  }
  return picked;
};

const ensureBlindPuzzles = async (
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  planDate: string,
  prefetched?: BatchOutcome,
): Promise<EnsureOutcome> => {
  const plan = await getPlan(db, userId, planDate);
  if (!plan) return { changed: false };
  const settings = await getSettings(db, userId);
  if (settings.blind === 0) {
    await db.execute({
      sql: `UPDATE daily_plans SET blind_ready = 1 WHERE user_id = ? AND plan_date = ? AND blind_ready = 0`,
      args: [userId, planDate],
    });
    return { changed: false };
  }
  if (plan.puzzle_rating == null) return { changed: false };
  const claimed = await db.execute({
    sql: `UPDATE daily_plans SET blind_ready = -1
          WHERE user_id = ? AND plan_date = ? AND blind_ready = 0`,
    args: [userId, planDate],
  });
  if (!claimed.rowsAffected) return { changed: false };

  try {
    const existing = await db.execute({
      sql: `SELECT puzzle_id FROM daily_plan_items WHERE user_id = ? AND plan_date = ?`,
      args: [userId, planDate],
    });
    const excludeIds = existing.rows.map(row => String(row.puzzle_id));
    const center = Math.min(MAX_RATING, Math.max(0, Number(plan.puzzle_rating)));
    let picked: PickedBand & { payloads: PuzzlePayload[] };
    if (prefetched) {
      if (prefetched.error !== undefined) throw prefetched.error;
      picked = await selectBandFromBatch(db, userId, center, settings.blind, prefetched.payloads, {
        excludeIds,
        requireGameUrl: true,
      });
    } else {
      picked = await pickBandFromBatch(db, config, userId, fetchImpl, center, settings.blind, {
        excludeIds,
        requireGameUrl: true,
      });
    }
    if (picked.payloads.length < settings.blind) {
      const extra = await pickBandFromBatch(db, config, userId, fetchImpl, center, settings.blind, {
        excludeIds: [...excludeIds, ...picked.ids],
        requireGameUrl: true,
      });
      picked = mergePickedPayloads(picked, extra, settings.blind);
    }
    if (picked.payloads.length < settings.blind) {
      await db.execute({
        sql: `UPDATE daily_plans SET blind_ready = 0 WHERE user_id = ? AND plan_date = ? AND blind_ready = -1`,
        args: [userId, planDate],
      });
      return {
        error: `Not enough weakness-list Lichess game-backed puzzles to build the blind-tactics section (found ${picked.payloads.length}, need ${settings.blind}).`,
        changed: false,
      };
    }

    await db.transaction('write', async tx => {
      await lockDailyPlanItems(tx, userId, planDate);
      // Another section may have inserted one of these puzzles while we were
      // fetching; skip those rather than violating the per-plan puzzle index.
      const existingNow = await tx.execute({
        sql: `SELECT puzzle_id FROM daily_plan_items WHERE user_id = ? AND plan_date = ?`,
        args: [userId, planDate],
      });
      const taken = new Set(existingNow.rows.map(row => String(row.puzzle_id)));
      const items = picked.payloads.filter(payload => !taken.has(payload.id));
      const startPosition = await nextDailyPlanPosition(tx, userId, planDate);
      await tx.batch(
        [
          ...items.map((payload, index) => ({
            sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id, puzzle_payload)
                  VALUES (?, ?, ?, 'blind', ?, ?)`,
            args: [userId, planDate, startPosition + index, payload.id, encodePuzzlePayload(payload)],
          })),
          {
            sql: `UPDATE daily_plans
                  SET blind_ready = 1, rating_min = LEAST(rating_min, ?), rating_max = GREATEST(rating_max, ?),
                      updated_at = ?
                  WHERE user_id = ? AND plan_date = ? AND blind_ready = -1`,
            args: [picked.ratingMin, picked.ratingMax, Date.now(), userId, planDate],
          },
        ],
        'write',
      );
    });
    return { changed: true };
  } catch (err) {
    await db.execute({
      sql: `UPDATE daily_plans SET blind_ready = 0 WHERE user_id = ? AND plan_date = ? AND blind_ready = -1`,
      args: [userId, planDate],
    });
    console.warn('Failed to build daily blind-tactics puzzles', err);
    return {
      error: err instanceof Error ? err.message : 'Failed to build blind-tactics puzzles',
      changed: false,
    };
  }
};

const runEnsurePlan = async (
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  planDate: string,
): Promise<PlanError> => {
  let changed = false;
  let endgameError: string | undefined;
  const now = Date.now();
  const settings = await getSettings(db, userId);
  const querySyzygy = createSyzygyClient(fetchImpl);
  const existing = await getPlan(db, userId, planDate);
  if (!existing) {
    const reviews = await selectPlanReviews(db, userId, planDate, now, settings);
    await db.transaction('write', async tx => {
      const inserted = await tx.execute({
        sql: `INSERT INTO daily_plans
                (user_id, plan_date, created_at, updated_at, mistake_explanation)
              VALUES (?, ?, ?, ?, ?)
              ON CONFLICT (user_id, plan_date) DO NOTHING`,
        args: [userId, planDate, now, now, JSON.stringify(reviews.explanation)],
      });
      if (inserted.rowsAffected > 0 && reviews.statements.length) {
        await tx.batch(reviews.statements, 'write');
      }
    });
  }

  const plan = await getPlan(db, userId, planDate);
  if (!plan) return { needsReconnect: false, randomError: 'Failed to create the daily plan' };

  const endgameSettled = ensureDailyPlanEndgame(db, userId, planDate, settings, querySyzygy).then(
    endgame => ({ ok: true as const, endgame }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  let endgameFinalized: Promise<void> | undefined;
  const finishEndgame = () =>
    (endgameFinalized ??= (async () => {
      const settled = await endgameSettled;
      if (!settled.ok) throw settled.error;
      changed = settled.endgame.changed || changed;
      endgameError = settled.endgame.error;
    })());

  const regularTotal = settings.rating + settings.calculation;
  const randomTotal = regularTotal + settings.blind;
  const needHanging =
    Number(plan.hanging_ready ?? 0) === 0 && (settings.hanging > 0 || settings.analyzedBlunders > 0);
  const needBlind = Number(plan.blind_ready ?? 0) === 0 && settings.blind > 0;

  let result: PlanError;
  try {
    result = await (async (): Promise<PlanError> => {
      if (plan.puzzle_rating != null) {
        const needs: SectionNeeds = {
          regular: 0,
          blind: needBlind ? settings.blind : 0,
          hanging: needHanging ? settings.hanging : 0,
        };
        const batchPlan = startBatchPlan(db, config, fetchImpl, userId, needs);
        await finishEndgame();
        const outcomes = await awaitSectionOutcomes(db, userId, planDate, batchPlan, needs);
        const hanging = await ensureHangingExercises(
          db,
          config,
          fetchImpl,
          userId,
          planDate,
          settings.hanging,
          settings.analyzedBlunders ?? 5,
          needHanging ? outcomes.hanging : undefined,
        );
        changed = hanging.changed || changed;
        const blind = await ensureBlindPuzzles(
          db,
          config,
          fetchImpl,
          userId,
          planDate,
          needBlind ? outcomes.blind : undefined,
        );
        changed = blind.changed || changed;
        const errors = [hanging.error, blind.error].filter(Boolean);
        return { needsReconnect: false, ...(errors.length ? { randomError: errors.join(' ') } : {}) };
      }

      if (!randomTotal) {
        const needs: SectionNeeds = {
          regular: 0,
          blind: 0,
          hanging: needHanging ? settings.hanging : 0,
        };
        const batchPlan = startBatchPlan(db, config, fetchImpl, userId, needs);
        await finishEndgame();
        const outcomes = await awaitSectionOutcomes(db, userId, planDate, batchPlan, needs);
        const hanging = await ensureHangingExercises(
          db,
          config,
          fetchImpl,
          userId,
          planDate,
          settings.hanging,
          settings.analyzedBlunders ?? 5,
          needHanging ? outcomes.hanging : undefined,
        );
        changed = hanging.changed || changed;
        return { needsReconnect: false, ...(hanging.error ? { randomError: hanging.error } : {}) };
      }

      const ratingOutcome = fetchPuzzleRating(db, config, userId, fetchImpl).then(
        rating => ({ ok: true as const, rating }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      const needs: SectionNeeds = {
        regular: regularTotal,
        blind: needBlind ? settings.blind : 0,
        hanging: needHanging ? settings.hanging : 0,
      };
      const batchPlan = startBatchPlan(db, config, fetchImpl, userId, needs);
      const ratingResult = await ratingOutcome;
      await finishEndgame();

      if (!ratingResult.ok) {
        console.error('Failed to fetch the Lichess rating for the daily plan', ratingResult.error);
        const hangingOutcome = needHanging
          ? await awaitHangingOutcome(db, userId, planDate, batchPlan, settings.hanging)
          : undefined;
        const hanging = await ensureHangingExercises(
          db,
          config,
          fetchImpl,
          userId,
          planDate,
          settings.hanging,
          settings.analyzedBlunders ?? 5,
          hangingOutcome,
        );
        changed = hanging.changed || changed;
        return {
          needsReconnect: true,
          randomError: hanging.error
            ? `Failed to load your Lichess puzzle rating. ${hanging.error}`
            : 'Failed to load your Lichess puzzle rating',
        };
      }
      if (ratingResult.rating === undefined) {
        const hangingOutcome = needHanging
          ? await awaitHangingOutcome(db, userId, planDate, batchPlan, settings.hanging)
          : undefined;
        const hanging = await ensureHangingExercises(
          db,
          config,
          fetchImpl,
          userId,
          planDate,
          settings.hanging,
          settings.analyzedBlunders ?? 5,
          hangingOutcome,
        );
        changed = hanging.changed || changed;
        return {
          needsReconnect: true,
          randomError: hanging.error
            ? `Your Lichess account has no puzzle rating yet. ${hanging.error}`
            : 'Your Lichess account has no puzzle rating yet. Solve a rated puzzle to unlock the random sections.',
        };
      }

      const rating = ratingResult.rating;
      const outcomes = await awaitSectionOutcomes(db, userId, planDate, batchPlan, needs);
      let picked: PickedBand & { payloads: PuzzlePayload[] } = {
        ids: [],
        payloads: [],
        ratingMin: Math.max(0, rating - DAILY_PLAN_BAND),
        ratingMax: Math.min(MAX_RATING, rating + DAILY_PLAN_BAND),
      };
      if (regularTotal) {
        picked = await resolveRegularSelection(
          db,
          config,
          userId,
          fetchImpl,
          rating,
          regularTotal,
          outcomes.regular,
        );
        if (picked.payloads.length < regularTotal) {
          const hanging = await ensureHangingExercises(
            db,
            config,
            fetchImpl,
            userId,
            planDate,
            settings.hanging,
            settings.analyzedBlunders ?? 5,
            needHanging ? outcomes.hanging : undefined,
          );
          changed = hanging.changed || changed;
          return {
            needsReconnect: false,
            randomError: [
              `Not enough puzzles in your weakness themes to build the daily plan (found ${picked.payloads.length}, need ${regularTotal}).`,
              hanging.error,
            ]
              .filter(Boolean)
              .join(' '),
          };
        }
      }

      const insertedRegular = await db.transaction('write', async tx => {
        await lockDailyPlanItems(tx, userId, planDate);
        const current = await tx.execute({
          sql: 'SELECT puzzle_rating FROM daily_plans WHERE user_id = ? AND plan_date = ?',
          args: [userId, planDate],
        });
        if (current.rows[0]?.puzzle_rating != null) return false;
        const startPosition = await nextDailyPlanPosition(tx, userId, planDate);
        const statements: SqlStatement[] = picked.payloads.map((payload, i) => ({
          sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id, puzzle_payload)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT DO NOTHING`,
          args: [
            userId,
            planDate,
            startPosition + i,
            i < settings.rating ? 'rating' : 'calculation',
            payload.id,
            encodePuzzlePayload(payload),
          ],
        }));
        statements.push({
          sql: `UPDATE daily_plans
                SET puzzle_rating = ?, rating_min = ?, rating_max = ?, updated_at = ?
                WHERE user_id = ? AND plan_date = ? AND puzzle_rating IS NULL`,
          args: [rating, picked.ratingMin, picked.ratingMax, Date.now(), userId, planDate],
        });
        const results = await tx.batch(statements, 'write');
        return results.slice(0, picked.payloads.length).some(result => result.rowsAffected > 0);
      });
      if (insertedRegular) changed = true;
      const hanging = await ensureHangingExercises(
        db,
        config,
        fetchImpl,
        userId,
        planDate,
        settings.hanging,
        settings.analyzedBlunders ?? 5,
        needHanging ? outcomes.hanging : undefined,
      );
      changed = hanging.changed || changed;
      const blind = await ensureBlindPuzzles(
        db,
        config,
        fetchImpl,
        userId,
        planDate,
        needBlind ? outcomes.blind : undefined,
      );
      changed = blind.changed || changed;
      const errors = [hanging.error, blind.error].filter(Boolean);
      return { needsReconnect: false, ...(errors.length ? { randomError: errors.join(' ') } : {}) };
    })();
    await finishEndgame();
  } catch (error) {
    await finishEndgame().catch(() => {});
    throw error;
  }
  if (endgameError) {
    result.randomError = [result.randomError, endgameError].filter(Boolean).join(' ');
  }
  // Reordering only matters when item rows changed; otherwise the persisted
  // order is already final, so repeated loads stay stable.
  if (changed) await randomizeHangingPositions(db, userId, planDate);
  return result;
};

const inFlightPlans = new WeakMap<Db, Map<string, Promise<PlanError>>>();

const planKey = (userId: string, planDate: string): string => `${userId}\u0000${planDate}`;

export const isPlanGenerationInFlight = (db: Db, userId: string, planDate: string): boolean =>
  inFlightPlans.get(db)?.has(planKey(userId, planDate)) ?? false;

const withPlanGeneration = (
  db: Db,
  userId: string,
  planDate: string,
  generate: () => Promise<PlanError>,
): Promise<PlanError> => {
  let byPlan = inFlightPlans.get(db);
  if (!byPlan) {
    byPlan = new Map();
    inFlightPlans.set(db, byPlan);
  }
  const key = planKey(userId, planDate);
  const running = byPlan.get(key);
  if (running) return running;
  let promise: Promise<PlanError>;
  promise = generate().finally(() => {
    if (byPlan.get(key) === promise) byPlan.delete(key);
  });
  byPlan.set(key, promise);
  return promise;
};

export const ensurePlan = (
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  planDate: string,
): Promise<PlanError> =>
  withPlanGeneration(db, userId, planDate, () => runEnsurePlan(db, config, fetchImpl, userId, planDate));

export const regeneratePlan = (
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  planDate: string,
  reset: () => Promise<boolean>,
): Promise<PlanError> =>
  withPlanGeneration(db, userId, planDate, async () => {
    if (!(await reset())) return { needsReconnect: false };
    return runEnsurePlan(db, config, fetchImpl, userId, planDate);
  });
