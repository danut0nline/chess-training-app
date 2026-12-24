// @ts-nocheck
import type { Db } from './db.ts';
import type {
  TacticsMetrics,
  NormalTacticsMetrics,
  FullCalculationMetrics,
  BlindTacticsMetrics,
  TacticsThemeMetric,
  TacticsDifficultyBandMetric,
  TacticsSolutionLengthMetric,
  TacticsHiddenPlyMetric,
  TacticsTimingMetric,
} from '../shared/tacticsMetrics.ts';
import {
  emptyTacticsMetrics,
  emptyNormalTacticsMetrics,
  emptyFullCalculationMetrics,
  emptyBlindTacticsMetrics,
  emptyTiming,
  TACTICS_METRIC_MIN_SAMPLE,
  BLIND_RELIABLE_MIN_SAMPLE,
} from '../shared/tacticsMetrics.ts';

const toNumber = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
};

const median = (values: number[]): number | null => {
  const valid = values.filter(v => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (!valid.length) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 0 ? Math.round((valid[mid - 1]! + valid[mid]!) / 2) : valid[mid]!;
};

const validDuration = (value: unknown): number | null => {
  const n = toNumber(value);
  if (n === null || n <= 0) return null;
  if (n > 60 * 60 * 1000) return null;
  return n;
};

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const firstOf = (record: Record<string, unknown>, keys: string[]): unknown => {
  for (const key of keys) if (record[key] !== undefined && record[key] !== null) return record[key];
  return undefined;
};

const normalizeType = (attempt: Record<string, unknown>): 'normal' | 'calculation' | 'blind' | null => {
  const raw = String(
    firstOf(attempt, ['type', 'kind', 'mode', 'exerciseType', 'tacticsType', 'skillType', 'skill']) ?? '',
  ).toLowerCase();
  if (raw.includes('blind')) return 'blind';
  if (raw.includes('calc') || raw.includes('full')) return 'calculation';
  if (raw.includes('normal') || raw.includes('tactic') || raw.includes('rating') || raw.includes('review'))
    return 'normal';
  if (attempt.blind === true || attempt.isBlind === true) return 'blind';
  if (attempt.calculation === true || attempt.fullCalculation === true) return 'calculation';
  return null;
};

const isSolved = (attempt: Record<string, unknown>): boolean => {
  const result = firstOf(attempt, ['result', 'outcome', 'status']);
  if (typeof result === 'string')
    return result.toLowerCase() === 'solved' || result.toLowerCase() === 'success';
  if (typeof result === 'boolean') return result;
  if (toNumber(result) !== null) return Number(result) >= 0.5;
  return attempt.solved === true;
};

const hiddenPlyOf = (attempt: Record<string, unknown>): number | null => {
  const value = firstOf(attempt, [
    'hiddenPly',
    'hiddenPlyCount',
    'hiddenPlies',
    'hidden_ply',
    'hidden_ply_count',
    'hiddenPlyLevel',
  ]);
  const n = toNumber(value);
  return n === null ? null : Math.max(0, Math.round(n));
};

const solutionLengthOf = (attempt: Record<string, unknown>): number | null => {
  const direct = firstOf(attempt, ['solutionLength', 'solution_length', 'solutionMoves', 'solution_moves']);
  const n = toNumber(direct);
  if (n !== null) {
    const rounded = Math.round(n);
    return rounded > 0 ? rounded : null;
  }
  const moves = firstOf(attempt, ['solution', 'moves']);
  if (Array.isArray(moves)) return moves.length > 0 ? moves.length : null;
  if (typeof moves === 'string' && moves.trim()) {
    const len = moves.trim().split(/\s+/).length;
    return len > 0 ? len : null;
  }
  return null;
};

const themesOf = (attempt: Record<string, unknown>): string[] => {
  const direct = firstOf(attempt, ['themes', 'theme']);
  if (Array.isArray(direct)) return direct.map(String);
  if (typeof direct === 'string' && direct.trim()) return [direct.trim()];
  return [];
};

const difficultyOf = (attempt: Record<string, unknown>): number | null => {
  const value = firstOf(attempt, ['difficulty', 'rating', 'puzzleRating', 'difficultyBand']);
  return toNumber(value);
};

const timeToFirstMoveOf = (attempt: Record<string, unknown>): number | null =>
  validDuration(
    firstOf(attempt, [
      'timeToFirstMoveMs',
      'time_to_first_move_ms',
      'firstMoveMs',
      'first_move_ms',
      'firstMoveTimeMs',
      'calculationMs',
      'preFirstMoveMs',
    ]),
  );

const preFirstMoveOf = (attempt: Record<string, unknown>): number | null =>
  validDuration(
    firstOf(attempt, [
      'preFirstMoveMs',
      'pre_first_move_ms',
      'preFirstMoveCalculationTimeMs',
      'calculationMs',
      'calculationTimeMs',
      'thinkingTimeMs',
      'timeToFirstMoveMs',
      'time_to_first_move_ms',
    ]),
  );

const totalDurationOf = (attempt: Record<string, unknown>): number | null =>
  validDuration(firstOf(attempt, ['durationMs', 'duration_ms', 'duration', 'totalMs', 'totalTimeMs']));

const isTimeLimitViolation = (attempt: Record<string, unknown>): boolean => {
  const direct = firstOf(attempt, ['timeLimitViolated', 'time_limit_violated', 'timedOut', 'timeout']);
  if (typeof direct === 'boolean') return direct;
  if (toNumber(direct) !== null) return Number(direct) !== 0;
  const result = String(firstOf(attempt, ['result', 'outcome', 'status']) ?? '').toLowerCase();
  return result.includes('timeout');
};

const isWrongMove = (attempt: Record<string, unknown>): boolean => {
  const direct = firstOf(attempt, ['wrongMove', 'wrong_move']);
  if (typeof direct === 'boolean') return direct;
  if (toNumber(direct) !== null) return Number(direct) !== 0;
  const result = String(firstOf(attempt, ['result', 'outcome', 'status']) ?? '').toLowerCase();
  return result.includes('wrong');
};

const isGiveUp = (attempt: Record<string, unknown>): boolean => {
  const direct = firstOf(attempt, ['giveUp', 'gaveUp', 'give_up']);
  if (typeof direct === 'boolean') return direct;
  if (toNumber(direct) !== null) return Number(direct) !== 0;
  const result = String(firstOf(attempt, ['result', 'outcome', 'status']) ?? '').toLowerCase();
  return result.includes('give') || result.includes('abandon');
};

const isReveal = (attempt: Record<string, unknown>): boolean => {
  const direct = firstOf(attempt, ['reveal', 'revealed']);
  if (typeof direct === 'boolean') return direct;
  if (toNumber(direct) !== null) return Number(direct) !== 0;
  return false;
};

export function aggregateTacticsMetrics(input: unknown): TacticsMetrics {
  const attempts = Array.isArray(input)
    ? input
    : Array.isArray((input as any)?.attempts)
      ? (input as any).attempts
      : Array.isArray((input as any)?.results)
        ? (input as any).results
        : [];

  const normalAttempts: Record<string, unknown>[] = [];
  const calculationAttempts: Record<string, unknown>[] = [];
  const blindAttempts: Record<string, unknown>[] = [];

  for (const raw of attempts) {
    if (!raw || typeof raw !== 'object') continue;
    const attempt = raw as Record<string, unknown>;
    const type = normalizeType(attempt);
    if (type === 'blind') blindAttempts.push(attempt);
    else if (type === 'calculation') calculationAttempts.push(attempt);
    else if (type === 'normal') normalAttempts.push(attempt);
  }

  // Normal tactics
  const normal = emptyNormalTacticsMetrics();
  normal.attempts = normalAttempts.length;
  normal.solved = normalAttempts.filter(isSolved).length;
  normal.failed = normal.attempts - normal.solved;
  normal.firstTrySampleSize = normal.attempts;
  normal.firstTrySolveRate = normal.attempts ? normal.solved / normal.attempts : null;
  normal.solutionRate = normal.firstTrySolveRate;
  const normalFirstMoves = normalAttempts.map(timeToFirstMoveOf).filter((v): v is number => v !== null);
  normal.timeToFirstMove.medianMs = median(normalFirstMoves);
  normal.timeToFirstMove.sampleSize = normalFirstMoves.length;
  normal.timeToFirstMoveMedianMs = normal.timeToFirstMove.medianMs;
  normal.timeToFirstMoveSampleSize = normal.timeToFirstMove.sampleSize;
  const normalTotals = normalAttempts.map(totalDurationOf).filter((v): v is number => v !== null);
  normal.totalSolveTime.medianMs = median(normalTotals);
  normal.totalSolveTime.sampleSize = normalTotals.length;
  normal.totalSolveTimeMedianMs = normal.totalSolveTime.medianMs;
  normal.totalSolveTimeSampleSize = normal.totalSolveTime.sampleSize;
  normal.giveUpRate = normal.attempts ? normalAttempts.filter(isGiveUp).length / normal.attempts : null;
  normal.solutionGiveUpRate = normal.giveUpRate;

  const themeMap = new Map<string, { attempts: number; solved: number }>();
  for (const attempt of normalAttempts) {
    for (const theme of themesOf(attempt)) {
      const entry = themeMap.get(theme) ?? { attempts: 0, solved: 0 };
      entry.attempts++;
      if (isSolved(attempt)) entry.solved++;
      themeMap.set(theme, entry);
    }
  }
  normal.byTheme = [...themeMap.entries()].map(([theme, value]) => ({
    theme,
    attempts: value.attempts,
    solved: value.solved,
    solveRate: value.attempts ? value.solved / value.attempts : null,
  }));
  normal.themes = normal.byTheme;
  normal.themePerformance = normal.byTheme;

  const bandMap = new Map<string, { min: number; max: number; attempts: number; solved: number }>();
  for (const attempt of normalAttempts) {
    const difficulty = difficultyOf(attempt);
    if (difficulty === null) continue;
    const bandMin = Math.floor(difficulty / 100) * 100;
    const bandMax = bandMin + 99;
    const key = `${bandMin}-${bandMax}`;
    const entry = bandMap.get(key) ?? { min: bandMin, max: bandMax, attempts: 0, solved: 0 };
    entry.attempts++;
    if (isSolved(attempt)) entry.solved++;
    bandMap.set(key, entry);
  }
  normal.byDifficultyBand = [...bandMap.values()].map(entry => ({
    min: entry.min,
    max: entry.max,
    attempts: entry.attempts,
    solved: entry.solved,
    solveRate: entry.attempts ? entry.solved / entry.attempts : null,
  }));
  normal.difficultyBands = normal.byDifficultyBand;

  // Full calculation
  const full = emptyFullCalculationMetrics();
  full.attempts = calculationAttempts.length;
  full.solved = calculationAttempts.filter(isSolved).length;
  full.failed = full.attempts - full.solved;
  full.cleanFullLineSolveRate = full.attempts
    ? calculationAttempts.filter(a => isSolved(a) && !isTimeLimitViolation(a)).length / full.attempts
    : null;
  full.fullLineSolveRate = full.cleanFullLineSolveRate;
  full.postFirstMoveTimeLimitViolations = calculationAttempts.filter(isTimeLimitViolation).length;
  full.timeLimitViolations = full.postFirstMoveTimeLimitViolations;
  full.postMoveTimeLimitViolationRate = full.attempts
    ? full.postFirstMoveTimeLimitViolations / full.attempts
    : null;
  const preFirstMoves = calculationAttempts.map(preFirstMoveOf).filter((v): v is number => v !== null);
  full.preFirstMoveCalculationTime.medianMs = median(preFirstMoves);
  full.preFirstMoveCalculationTime.sampleSize = preFirstMoves.length;
  full.preFirstMoveMedianMs = full.preFirstMoveCalculationTime.medianMs;
  full.preFirstMoveSampleSize = full.preFirstMoveCalculationTime.sampleSize;
  const fullTotals = calculationAttempts.map(totalDurationOf).filter((v): v is number => v !== null);
  full.totalSolveTime.medianMs = median(fullTotals);
  full.totalSolveTime.sampleSize = fullTotals.length;
  full.totalSolveTimeMedianMs = full.totalSolveTime.medianMs;

  const lengthMap = new Map<number, { attempts: number; solved: number }>();
  for (const attempt of calculationAttempts) {
    const length = solutionLengthOf(attempt);
    if (length === null) continue;
    const entry = lengthMap.get(length) ?? { attempts: 0, solved: 0 };
    entry.attempts++;
    if (isSolved(attempt)) entry.solved++;
    lengthMap.set(length, entry);
  }
  full.accuracyBySolutionLength = [...lengthMap.entries()]
    .sort(([a], [b]) => a - b)
    .map(([solutionLength, value]) => ({
      solutionLength,
      attempts: value.attempts,
      solved: value.solved,
      solveRate: value.attempts ? value.solved / value.attempts : null,
    }));
  full.solutionLengths = full.accuracyBySolutionLength;

  // Blind tactics
  const blind = emptyBlindTacticsMetrics();
  blind.attempts = blindAttempts.length;
  blind.solved = blindAttempts.filter(isSolved).length;
  blind.failed = blind.attempts - blind.solved;
  blind.solveRate = blind.attempts ? blind.solved / blind.attempts : null;
  blind.wrongMoves = blindAttempts.filter(isWrongMove).length;
  blind.giveUps = blindAttempts.filter(isGiveUp).length;
  blind.reveals = blindAttempts.filter(isReveal).length;
  blind.wrongMoveRate = blind.attempts ? blind.wrongMoves / blind.attempts : null;
  blind.giveUpRate = blind.attempts ? blind.giveUps / blind.attempts : null;
  blind.revealRate = blind.attempts ? blind.reveals / blind.attempts : null;
  const blindTimes = blindAttempts.map(totalDurationOf).filter((v): v is number => v !== null);
  blind.medianTimeMs = median(blindTimes);
  blind.medianTimeSampleSize = blindTimes.length;

  const hiddenMap = new Map<number, { attempts: number; solved: number; times: number[] }>();
  for (const attempt of blindAttempts) {
    const hiddenPly = hiddenPlyOf(attempt);
    if (hiddenPly === null) continue;
    const entry = hiddenMap.get(hiddenPly) ?? { attempts: 0, solved: 0, times: [] };
    entry.attempts++;
    if (isSolved(attempt)) entry.solved++;
    const duration = totalDurationOf(attempt);
    if (duration !== null) entry.times.push(duration);
    hiddenMap.set(hiddenPly, entry);
  }
  blind.byHiddenPly = [...hiddenMap.entries()]
    .sort(([a], [b]) => a - b)
    .map(([hiddenPly, value]) => ({
      hiddenPly,
      attempts: value.attempts,
      solved: value.solved,
      solveRate: value.attempts ? value.solved / value.attempts : null,
      medianTimeMs: median(value.times),
      timeSampleSize: value.times.length,
    }));
  blind.hiddenPlyMetrics = blind.byHiddenPly;
  blind.resultsByHiddenPly = blind.byHiddenPly;

  // Reliable highest hidden ply: require minimum sample size and at least
  // one successful solve; prefer the highest level with enough observations.
  const reliableLevels = blind.byHiddenPly.filter(
    entry => entry.attempts >= BLIND_RELIABLE_MIN_SAMPLE && entry.solved > 0,
  );
  const reliableHighest = reliableLevels.length
    ? Math.max(...reliableLevels.map(entry => entry.hiddenPly))
    : null;
  blind.reliableHighestHiddenPly = reliableHighest;
  blind.reliableHighestHiddenPlyLevel = reliableHighest;
  blind.highestReliableHiddenPly = reliableHighest;

  const metrics: TacticsMetrics = {
    normal,
    fullCalculation: full,
    blind,
    normalTactics: normal,
    fullCalc: full,
    blindTactics: blind,
  };
  return metrics;
}

export const computeTacticsMetrics = aggregateTacticsMetrics;
export const calculateTacticsMetrics = aggregateTacticsMetrics;
export const summarizeTacticsMetrics = aggregateTacticsMetrics;
export const tacticsMetrics = aggregateTacticsMetrics;

export async function getTacticsMetrics(db: Db, userId: string): Promise<TacticsMetrics> {
  // Best-effort aggregation from existing attempt tables. The base tables do not
  // yet store every optional timing field, so metrics degrade gracefully.
  const attempts: Record<string, unknown>[] = [];

  const dailyRes = await db.execute({
    sql: `SELECT id, kind, duration_ms, result, moves_played, failed_at_move,
             COALESCE(first_move_ms, first_move_time_ms, time_to_first_move_ms) AS first_move_ms,
             COALESCE(pre_first_move_ms, pre_first_move_time_ms, calculation_ms, calculation_time_ms) AS pre_first_move_ms,
             COALESCE(hidden_ply, hidden_ply_count, hidden_plies) AS hidden_ply,
             COALESCE(time_limit_violated, timed_out) AS time_limit_violated,
             solution_length
          FROM daily_plan_attempts WHERE user_id = ?`,
    args: [userId],
  });
  for (const row of dailyRes.rows) {
    const kind = String(row.kind ?? '').toLowerCase();
    const type =
      kind === 'blind'
        ? 'blind'
        : kind === 'calculation'
          ? 'calculation'
          : kind === 'rating' || kind === 'review'
            ? 'normal'
            : null;
    if (!type) continue;
    attempts.push({
      id: row.id,
      type,
      result: row.result,
      durationMs: row.duration_ms,
      movesPlayed: row.moves_played,
      failedAtMove: row.failed_at_move,
      firstMoveMs: row.first_move_ms,
      preFirstMoveMs: row.pre_first_move_ms,
      hiddenPly: row.hidden_ply,
      timeLimitViolated: row.time_limit_violated,
      solutionLength: row.solution_length,
    });
  }

  const solveRes = await db.execute({
    sql: `SELECT a.id, a.duration_ms, a.result, a.moves_played, a.failed_at_move,
                 i.kind,
             COALESCE(a.first_move_ms, a.first_move_time_ms, a.time_to_first_move_ms) AS first_move_ms,
             COALESCE(a.pre_first_move_ms, a.pre_first_move_time_ms, a.calculation_ms, a.calculation_time_ms) AS pre_first_move_ms,
             COALESCE(a.hidden_ply, a.hidden_ply_count, a.hidden_plies) AS hidden_ply,
             COALESCE(a.time_limit_violated, a.timed_out) AS time_limit_violated,
             a.solution_length
          FROM solve_attempts a
          JOIN solve_session_items i ON i.session_id = a.session_id AND i.puzzle_id = a.puzzle_id
          WHERE a.user_id = ?`,
    args: [userId],
  });
  for (const row of solveRes.rows) {
    const kind = String(row.kind ?? '').toLowerCase();
    const type = kind === 'calculation' ? 'calculation' : 'normal';
    attempts.push({
      id: row.id,
      type,
      result: row.result,
      durationMs: row.duration_ms,
      movesPlayed: row.moves_played,
      failedAtMove: row.failed_at_move,
      firstMoveMs: row.first_move_ms,
      preFirstMoveMs: row.pre_first_move_ms,
      hiddenPly: row.hidden_ply,
      timeLimitViolated: row.time_limit_violated,
      solutionLength: row.solution_length,
    });
  }

  const woodpeckerRes = await db.execute({
    sql: `SELECT a.id, a.duration_ms, a.result, s.mode,
             COALESCE(a.first_move_ms, a.first_move_time_ms, a.time_to_first_move_ms) AS first_move_ms,
             COALESCE(a.pre_first_move_ms, a.pre_first_move_time_ms, a.calculation_ms, a.calculation_time_ms) AS pre_first_move_ms,
             COALESCE(a.hidden_ply, a.hidden_ply_count, a.hidden_plies) AS hidden_ply,
             COALESCE(a.time_limit_violated, a.timed_out) AS time_limit_violated,
             a.solution_length
          FROM attempts a
          JOIN runs r ON r.id = a.run_id
          JOIN sets s ON s.id = r.set_id
          WHERE r.user_id = ?`,
    args: [userId],
  });
  for (const row of woodpeckerRes.rows) {
    const mode = String(row.mode ?? '').toLowerCase();
    const type = mode.includes('calc') ? 'calculation' : 'normal';
    attempts.push({
      id: row.id,
      type,
      result: row.result,
      durationMs: row.duration_ms,
      firstMoveMs: row.first_move_ms,
      preFirstMoveMs: row.pre_first_move_ms,
      hiddenPly: row.hidden_ply,
      timeLimitViolated: row.time_limit_violated,
      solutionLength: row.solution_length,
    });
  }

  const reviewRes = await db.execute({
    sql: `SELECT id, duration_ms, result,
             COALESCE(first_move_ms, first_move_time_ms, time_to_first_move_ms) AS first_move_ms
          FROM review_attempts WHERE user_id = ?`,
    args: [userId],
  });
  for (const row of reviewRes.rows) {
    attempts.push({
      id: row.id,
      type: 'normal',
      result: row.result,
      durationMs: row.duration_ms,
      firstMoveMs: row.first_move_ms,
    });
  }

  return aggregateTacticsMetrics(attempts);
}

export const getTacticsPerformanceMetrics = getTacticsMetrics;
export const computeTacticsMetricsDb = getTacticsMetrics;
export const tacticsMetricsFromDb = getTacticsMetrics;
import { Hono } from 'hono';
import { requireUser, type Env } from './middleware.ts';

export const tacticsRoutes = (deps: { db: Db }): Hono<Env> => {
  const app = new Hono<Env>();
  app.use('*', requireUser(deps.db));
  app.get('/metrics', async c => c.json(await getTacticsMetrics(deps.db, c.get('user').id)));
  app.get('/', async c => c.json(await getTacticsMetrics(deps.db, c.get('user').id)));
  return app;
};

export const metricsRoutes = tacticsRoutes;
export const tacticsMetricsRoutes = tacticsRoutes;
export const performanceMetricsRoutes = tacticsRoutes;
