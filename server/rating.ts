import { Hono } from 'hono';
import type { Row } from '@libsql/client';
import type { Db } from './db.ts';
import { requireUser, type Env } from './middleware.ts';
import type { AppRatingOverview, RatingModule, RatingModuleSummary } from '../shared/rating.ts';

const DEFAULT_RATING = 1500;
const DEFAULT_DEVIATION = 350;
const DEFAULT_VOLATILITY = 0.06;
const SCALE = 173.7178;
const TAU = 0.5;
const EPSILON = 0.000001;
const MODULES: RatingModule[] = ['dailyPlan', 'solve', 'woodpecker', 'review', 'hanging'];

export interface GlickoState {
  rating: number;
  deviation: number;
  volatility: number;
}

export interface GlickoOpponent {
  rating: number;
  deviation: number;
  score: 0 | 1;
}

export const initialGlickoState = (): GlickoState => ({
  rating: DEFAULT_RATING,
  deviation: DEFAULT_DEVIATION,
  volatility: DEFAULT_VOLATILITY,
});

const g = (deviation: number): number => 1 / Math.sqrt(1 + (3 * deviation ** 2) / Math.PI ** 2);

const volatilityFunction = (x: number, delta: number, phi: number, variance: number, a: number): number => {
  const expX = Math.exp(x);
  const denominator = phi ** 2 + variance + expX;
  return (expX * (delta ** 2 - phi ** 2 - variance - expX)) / (2 * denominator ** 2) - (x - a) / TAU ** 2;
};

const nextVolatility = (phi: number, sigma: number, delta: number, variance: number): number => {
  const a = Math.log(sigma ** 2);
  let lower = a;
  let upper: number;
  if (delta ** 2 > phi ** 2 + variance) {
    upper = Math.log(delta ** 2 - phi ** 2 - variance);
  } else {
    let k = 1;
    while (volatilityFunction(a - k * TAU, delta, phi, variance, a) >= 0 && k < 100) k++;
    upper = a - k * TAU;
  }

  let lowerValue = volatilityFunction(lower, delta, phi, variance, a);
  let upperValue = volatilityFunction(upper, delta, phi, variance, a);
  for (let i = 0; i < 100 && Math.abs(upper - lower) > EPSILON; i++) {
    const candidate = lower + ((lower - upper) * lowerValue) / (upperValue - lowerValue);
    const candidateValue = volatilityFunction(candidate, delta, phi, variance, a);
    if (candidateValue * upperValue <= 0) {
      lower = upper;
      lowerValue = upperValue;
    } else {
      lowerValue /= 2;
    }
    upper = candidate;
    upperValue = candidateValue;
  }
  return Math.exp(lower / 2);
};

/** Apply one Lichess-style Glicko-2 rating period against a puzzle opponent. */
export const updateGlicko2 = (state: GlickoState, opponent: GlickoOpponent): GlickoState => {
  const mu = (state.rating - DEFAULT_RATING) / SCALE;
  const phi = state.deviation / SCALE;
  const opponentMu = (opponent.rating - DEFAULT_RATING) / SCALE;
  const opponentPhi = opponent.deviation / SCALE;
  const weight = g(opponentPhi);
  const expected = 1 / (1 + Math.exp(-weight * (mu - opponentMu)));
  const variance = 1 / (weight ** 2 * expected * (1 - expected));
  const delta = variance * weight * (opponent.score - expected);
  const volatility = nextVolatility(phi, state.volatility, delta, variance);
  const preRatingDeviation = Math.sqrt(phi ** 2 + volatility ** 2);
  const newPhi = 1 / Math.sqrt(1 / preRatingDeviation ** 2 + 1 / variance);
  const newMu = mu + newPhi ** 2 * weight * (opponent.score - expected);
  return {
    rating: newMu * SCALE + DEFAULT_RATING,
    deviation: newPhi * SCALE,
    volatility,
  };
};

export const ratingEventStatement = (
  attemptId: string,
  userId: string,
  module: RatingModule,
  puzzleRating: number,
  puzzleDeviation: number,
  solved: boolean,
  playedAt: number,
) => ({
  sql: `INSERT OR IGNORE INTO app_rating_events
          (id, user_id, module, puzzle_rating, puzzle_deviation, score, played_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
  args: [
    attemptId,
    userId,
    module,
    Math.max(0, Math.min(4000, Math.round(puzzleRating))),
    Math.max(0, Math.min(350, puzzleDeviation)),
    solved ? 1 : 0,
    playedAt,
  ],
});

const toNumber = (row: Row, key: string, fallback = 0): number => {
  const value = Number(row[key]);
  return Number.isFinite(value) ? value : fallback;
};

export const ratingOverview = async (db: Db, userId: string): Promise<AppRatingOverview> => {
  const res = await db.execute({
    sql: `SELECT id, module, puzzle_rating, puzzle_deviation, score, played_at
          FROM app_rating_events WHERE user_id = ? ORDER BY played_at, id`,
    args: [userId],
  });
  let state = initialGlickoState();
  let wins = 0;
  const counts = new Map<RatingModule, { games: number; wins: number }>(
    MODULES.map(module => [module, { games: 0, wins: 0 }]),
  );
  let updatedAt: number | undefined;
  for (const row of res.rows) {
    const module = String(row.module) as RatingModule;
    const score = toNumber(row, 'score') >= 0.5 ? 1 : 0;
    state = updateGlicko2(state, {
      rating: toNumber(row, 'puzzle_rating', DEFAULT_RATING),
      deviation: toNumber(row, 'puzzle_deviation'),
      score,
    });
    const count = counts.get(module);
    if (count) {
      count.games++;
      count.wins += score;
    }
    wins += score;
    updatedAt = toNumber(row, 'played_at');
  }
  const modules: RatingModuleSummary[] = MODULES.map(module => {
    const count = counts.get(module)!;
    return { module, games: count.games, wins: count.wins, losses: count.games - count.wins };
  });
  return {
    rating: Math.round(state.rating),
    ratingDeviation: Math.round(state.deviation),
    games: res.rows.length,
    wins,
    losses: res.rows.length - wins,
    modules,
    ...(updatedAt === undefined ? {} : { updatedAt }),
  };
};

export const ratingRoutes = (deps: { db: Db }): Hono<Env> => {
  const app = new Hono<Env>();
  app.use('*', requireUser(deps.db));
  app.get('/overview', async c => c.json(await ratingOverview(deps.db, c.get('user').id)));
  return app;
};
