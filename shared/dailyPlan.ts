// DTOs shared between the Hono backend and the Snabbdom frontend.

import type { HangExercise, HangExerciseType } from './hanging';

export type DailyPlanKind = 'review' | 'rating' | 'calculation' | 'blind' | 'hanging';
export type DailyPlanResult = 'solved' | 'failed';
export type DailyPlanMode = 'normal' | 'completeCalculation';

export interface DailyPlanSectionCount {
  total: number;
  completed: number;
  solved: number;
  failed: number;
}

export interface DailyPlanCounts {
  total: number;
  completed: number;
  solved: number;
  failed: number;
  review: DailyPlanSectionCount;
  rating: DailyPlanSectionCount;
  calculation: DailyPlanSectionCount;
  blind: DailyPlanSectionCount;
  hanging: DailyPlanSectionCount;
}

export interface DailyPlanSettings {
  review: number;
  rating: number;
  calculation: number;
  blind: number;
  hanging: number;
}

export interface DailyPlanSummary {
  date: string;
  createdAt: number;
  puzzleRating?: number;
  ratingMin?: number;
  ratingMax?: number;
  randomError?: string;
  needsReconnect: boolean;
  counts: DailyPlanCounts;
}

export interface DailyPlanItem {
  position: number;
  kind: DailyPlanKind;
  hangingType?: HangExerciseType;
  puzzleId: string;
  rating: number;
  themes: string[];
  completed: boolean;
  result?: DailyPlanResult;
  completedAt?: number;
}

export interface DailyPlan extends DailyPlanSummary {
  settings: DailyPlanSettings;
  settingsAppliedToCurrentPlan: boolean;
  items: DailyPlanItem[];
}

export interface DailyPlanRunPuzzle {
  id: string;
  fen: string;
  moves: string;
  rating: number;
  themes: string[];
  kind: DailyPlanKind;
  mode: DailyPlanMode;
  position: number;
  index: number;
  total: number;
  hanging?: HangExercise;
}

export interface DailyPlanNext {
  done: boolean;
  plan: DailyPlanSummary;
  puzzle?: DailyPlanRunPuzzle;
}

export interface DailyPlanAttemptInput {
  date: string;
  puzzleId: string;
  durationMs: number;
  result: DailyPlanResult;
  movesPlayed: number;
  failedAtMove?: number;
  /** UCI moves the user actually played (SEC-16). */
  moves: string[];
}

export const DAILY_PLAN_RANDOM_COUNT = 5;
export const DEFAULT_DAILY_PLAN_SETTINGS: DailyPlanSettings = {
  review: 50,
  rating: DAILY_PLAN_RANDOM_COUNT,
  calculation: DAILY_PLAN_RANDOM_COUNT,
  blind: DAILY_PLAN_RANDOM_COUNT,
  hanging: DAILY_PLAN_RANDOM_COUNT,
};
export const DAILY_PLAN_SETTING_MAX = 50;
export const DAILY_PLAN_BAND = 100;

export const localPlanDate = (date = new Date()): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export const isValidPlanDate = (value: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};
