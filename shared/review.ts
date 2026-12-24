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

export interface ReviewStats {
  totalCards: number;
  due: number;
  overdue: number;
  overdueCount: number;
  totalReviews: number;
  solved: number;
  failed: number;
  retentionRate: number | null;
  lapseRate: number | null;
  lapses: number;
  successAfterFailure: number;
  successAfterPriorFailure: number;
  successAfterFailureRate: number | null;
  intervalAtSuccess: number | null;
  medianIntervalAtSuccessDays: number | null;
  firstTimeSuccess: number;
  firstTimeSuccessRate: number | null;
  retentionSuccess: number;
  retentionSuccessRate: number | null;
  // Underlying puzzle skill attribution for this source module.
  skillType: string;
  puzzleType: string;
  sourceModule: string;
}

export interface ReviewOverview {
  due: number;
  total: number;
  nextDueAt?: number;
  cards: ReviewCard[];
  // Retention and due/overdue metrics.
  overdue?: number;
  overdueCount?: number;
  retentionRate?: number | null;
  lapseRate?: number | null;
  successAfterFailure?: number;
  successAfterPriorFailure?: number;
  successAfterFailureRate?: number | null;
  intervalAtSuccess?: number | null;
  medianIntervalAtSuccessDays?: number | null;
  firstTimeSuccess?: number;
  firstTimeSuccessRate?: number | null;
  retentionSuccess?: number;
  retentionSuccessRate?: number | null;
  stats?: ReviewStats;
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
