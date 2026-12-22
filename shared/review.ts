// DTOs shared between the Hono backend and the Snabbdom frontend.

import type { PuzzleAttemptInput, PuzzleResult, PuzzleRunItem } from './puzzle';

export type ReviewResult = PuzzleResult;

export interface ReviewCard {
  puzzleId: string;
  rating: number;
  themes: string[];
  dueAt: number;
  intervalDays: number;
  ease: number;
  reps: number;
  lapses: number;
  lastResult?: ReviewResult;
  lastReviewedAt?: number;
}

export interface ReviewOverview {
  due: number;
  total: number;
  nextDueAt?: number;
  cards: ReviewCard[];
}

export type ReviewPuzzle = PuzzleRunItem;

export interface ReviewNext {
  done: boolean;
  due: number;
  total: number;
  nextDueAt?: number;
  puzzle?: ReviewPuzzle;
}

export type ReviewAttemptInput = PuzzleAttemptInput;

export interface ReviewAttemptResult {
  due: number;
  total: number;
  nextDueAt?: number;
  dueAt: number;
  intervalDays: number;
}
