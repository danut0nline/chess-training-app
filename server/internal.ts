// Internal helpers shared by several server modules. This module is not part
// of the HTTP surface: it only collapses copies that used to live in each
// feature module so behaviour stays identical everywhere.
import type { Context } from 'hono';
import type { Db } from './db.ts';
import type { Env } from './middleware.ts';
import { rankUserWeaknesses } from './weaknesses.ts';
import type { HangingAnswer, HangingExerciseType } from '../shared/hanging.ts';

// Coerces a JSON value to a non-negative (or `min`-bounded) integer. Strings
// are accepted because query parameters always arrive as strings.
export const toInt = (value: unknown, min: number): number | undefined => {
  const n =
    typeof value === 'number' ? Math.floor(value) : typeof value === 'string' ? parseInt(value, 10) : NaN;
  return Number.isFinite(n) && n >= min ? n : undefined;
};

// Fisher-Yates over a copy, so callers keep their input array untouched.
export const shuffle = <T>(items: T[]): T[] => {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};

export const parseHangType = (value: unknown): HangingExerciseType =>
  value === 'variationBlunder' || value === 'loosePieces' || value === 'analyzedBlunder'
    ? value
    : 'oneMoveBlunder';

// The single answer matcher used by the hanging drill and the daily plan.
// Moves must match exactly and in order; squares are a set, so order is
// irrelevant. Mismatched answer kinds never match.
export const answersMatch = (expected: HangingAnswer, actual: HangingAnswer): boolean => {
  if (expected.kind !== actual.kind) return false;
  if (expected.kind === 'moves' && actual.kind === 'moves')
    return (
      expected.moves.length === actual.moves.length &&
      expected.moves.every((move, index) => move === actual.moves[index])
    );
  if (expected.kind === 'squares' && actual.kind === 'squares') {
    const left = [...expected.squares].sort();
    const right = [...actual.squares].sort();
    return left.length === right.length && left.every((square, index) => square === right[index]);
  }
  if (expected.kind === 'choice' && actual.kind === 'choice') return expected.uci === actual.uci;
  return false;
};

// How many of the weakest themes a weakness-training session targets.
const WEAKNESS_THEME_LIMIT = 5;

export const topWeakThemes = async (db: Db, userId: string): Promise<string[]> =>
  (await rankUserWeaknesses(db, userId)).slice(0, WEAKNESS_THEME_LIMIT).map(weakness => weakness.theme);

export type JsonBody = { body: unknown } | { response: Response };

// Reads a JSON request body, turning the parse failure into the same 400
// response every endpoint used to build by hand.
export const readJsonBody = async (c: Context<Env>): Promise<JsonBody> => {
  try {
    return { body: await c.req.json() };
  } catch {
    return { response: c.json({ error: 'Invalid JSON body' }, 400) };
  }
};
