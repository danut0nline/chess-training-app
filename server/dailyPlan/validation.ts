// Request-body validation for the daily-plan endpoints.

import {
  DAILY_PLAN_SETTING_MAX,
  DEFAULT_DAILY_PLAN_SETTINGS,
  isValidPlanDate,
  type DailyPlanAttemptInput,
  type DailyPlanSettings,
} from '../../shared/dailyPlan.ts';
import { isGeneratedMaterialFamily } from '../../shared/endgame.ts';
import type { HangingAnswer } from '../../shared/hanging.ts';
import { toInt } from '../internal.ts';
import { parsePlayedMoves } from '../puzzleValidation.ts';

const MAX_ATTEMPT_MS = 60 * 60 * 1000;
const MAX_PLAN_PUZZLES = DAILY_PLAN_SETTING_MAX;

export interface DailyPlanSettingsUpdate {
  date: string;
  settings: DailyPlanSettings;
}

export interface DailyHangingAttemptInput {
  date: string;
  exerciseId: string;
  giveUp?: boolean;
  answer?: HangingAnswer;
}

export const validateSettingsUpdate = (body: unknown): DailyPlanSettingsUpdate | { error: string } => {
  if (typeof body !== 'object' || body === null) return { error: 'Expected an object' };
  const b = body as Record<string, unknown>;
  if (typeof b.date !== 'string' || !isValidPlanDate(b.date)) return { error: 'date must be YYYY-MM-DD' };
  if (typeof b.settings !== 'object' || b.settings === null) return { error: 'settings are required' };
  const raw = b.settings as Record<string, unknown>;
  const values = {
    review: toInt(raw.review, 0),
    reviewMistakes: toInt(raw.reviewMistakes, 0) ?? DEFAULT_DAILY_PLAN_SETTINGS.reviewMistakes,
    rating: toInt(raw.rating, 0),
    calculation: toInt(raw.calculation, 0),
    blind: toInt(raw.blind, 0),
    hanging: toInt(raw.hanging, 0),
    analyzedBlunders: toInt(raw.analyzedBlunders, 0) ?? DEFAULT_DAILY_PLAN_SETTINGS.analyzedBlunders,
  };
  if (Object.values(values).some(value => value === undefined || value > MAX_PLAN_PUZZLES))
    return { error: `Puzzle counts must be between 0 and ${MAX_PLAN_PUZZLES}` };
  const endgameEnabled = raw.endgameEnabled ?? DEFAULT_DAILY_PLAN_SETTINGS.endgameEnabled;
  const endgameMaterialFamily =
    raw.endgameMaterialFamily ?? DEFAULT_DAILY_PLAN_SETTINGS.endgameMaterialFamily;
  const endgameSide = raw.endgameSide ?? DEFAULT_DAILY_PLAN_SETTINGS.endgameSide;
  const endgameObjective = raw.endgameObjective ?? DEFAULT_DAILY_PLAN_SETTINGS.endgameObjective;
  if (typeof endgameEnabled !== 'boolean') return { error: 'endgameEnabled must be a boolean' };
  if (!isGeneratedMaterialFamily(endgameMaterialFamily))
    return { error: 'Choose a supported endgame material family' };
  if (endgameSide !== 'white' && endgameSide !== 'black')
    return { error: 'endgameSide must be white or black' };
  if (endgameObjective !== 'win' && endgameObjective !== 'draw')
    return { error: 'endgameObjective must be win or draw' };
  return {
    date: b.date,
    settings: {
      ...values,
      endgameEnabled,
      endgameMaterialFamily,
      endgameSide,
      endgameObjective,
    } as DailyPlanSettings,
  };
};

export const validateAttempt = (body: unknown): DailyPlanAttemptInput | { error: string } => {
  if (typeof body !== 'object' || body === null) return { error: 'Expected an object' };
  const b = body as Record<string, unknown>;
  const date = typeof b.date === 'string' ? b.date : '';
  if (!isValidPlanDate(date)) return { error: 'date must be YYYY-MM-DD' };
  if (typeof b.puzzleId !== 'string' || !b.puzzleId) return { error: 'puzzleId is required' };
  const durationMs = toInt(b.durationMs, 0);
  if (durationMs === undefined || durationMs > MAX_ATTEMPT_MS) return { error: 'Invalid duration' };
  if (b.result !== 'solved' && b.result !== 'failed') return { error: 'result must be solved or failed' };
  const movesPlayed = toInt(b.movesPlayed, 0);
  if (movesPlayed === undefined) return { error: 'Invalid movesPlayed' };
  let failedAtMove: number | undefined;
  if (b.failedAtMove !== undefined) {
    failedAtMove = toInt(b.failedAtMove, 0);
    if (failedAtMove === undefined) return { error: 'Invalid failedAtMove' };
  }
  const moves = parsePlayedMoves(b.moves);
  if (moves === undefined) return { error: 'moves must be a list of UCI moves' };
  if (
    b.retryId !== undefined &&
    (typeof b.retryId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(b.retryId))
  )
    return { error: 'Invalid retryId' };
  return {
    date,
    puzzleId: b.puzzleId,
    durationMs,
    result: b.result,
    movesPlayed,
    ...(failedAtMove === undefined ? {} : { failedAtMove }),
    moves,
    ...(typeof b.retryId === 'string' ? { retryId: b.retryId.toLowerCase() } : {}),
  };
};

export const validateHangingAttempt = (body: unknown): DailyHangingAttemptInput | { error: string } => {
  if (typeof body !== 'object' || body === null) return { error: 'Expected an object' };
  const b = body as Record<string, unknown>;
  if (typeof b.date !== 'string' || !isValidPlanDate(b.date)) return { error: 'date must be YYYY-MM-DD' };
  if (typeof b.exerciseId !== 'string' || !b.exerciseId) return { error: 'exerciseId is required' };
  if (b.giveUp === true) return { date: b.date, exerciseId: b.exerciseId, giveUp: true };
  if (typeof b.answer !== 'object' || b.answer === null) return { error: 'answer is required' };
  const answer = b.answer as Record<string, unknown>;
  if (answer.kind === 'moves') {
    if (
      !Array.isArray(answer.moves) ||
      answer.moves.length !== 2 ||
      !answer.moves.every(move => typeof move === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move))
    )
      return { error: 'moves must be exactly 2 UCI moves' };
    return {
      date: b.date,
      exerciseId: b.exerciseId,
      answer: { kind: 'moves', moves: answer.moves as string[] },
    };
  }
  if (answer.kind === 'squares') {
    if (
      !Array.isArray(answer.squares) ||
      answer.squares.length < 1 ||
      answer.squares.length > 8 ||
      !answer.squares.every(square => typeof square === 'string' && /^[a-h][1-8]$/.test(square))
    )
      return { error: 'squares must be 1-8 square strings' };
    if (new Set(answer.squares).size !== answer.squares.length) return { error: 'squares must be unique' };
    return {
      date: b.date,
      exerciseId: b.exerciseId,
      answer: { kind: 'squares', squares: answer.squares as string[] },
    };
  }
  if (answer.kind === 'choice') {
    if (typeof answer.uci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(answer.uci))
      return { error: 'choice must be a UCI move' };
    return {
      date: b.date,
      exerciseId: b.exerciseId,
      answer: { kind: 'choice', uci: answer.uci },
    };
  }
  return { error: 'answer must be moves, squares, or choice' };
};
