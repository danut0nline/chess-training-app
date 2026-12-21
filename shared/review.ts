// DTOs shared between the Hono backend and the Snabbdom frontend.

export type ReviewResult = 'solved' | 'failed';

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

export interface ReviewPuzzle {
  id: string;
  fen: string;
  moves: string;
  rating: number;
  themes: string[];
}

export interface ReviewNext {
  done: boolean;
  due: number;
  total: number;
  nextDueAt?: number;
  puzzle?: ReviewPuzzle;
}

export interface ReviewAttemptInput {
  puzzleId: string;
  durationMs: number;
  result: ReviewResult;
  movesPlayed: number;
  failedAtMove?: number;
  /** UCI moves the user actually played (SEC-16). */
  moves: string[];
}

export interface ReviewAttemptResult {
  due: number;
  total: number;
  nextDueAt?: number;
  dueAt: number;
  intervalDays: number;
}
