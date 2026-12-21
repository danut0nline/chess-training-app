// DTOs shared between the Hono backend and the Snabbdom frontend for the
// "Don't hang your pieces" drill.

export type HangExerciseType = 'oneMoveBlunder' | 'variationBlunder' | 'loosePieces';
export type HangMode = 'timed' | 'untimed';
export type HangStatus = 'active' | 'finished';
export type HangColor = 'white' | 'black';

/** Timed runs last five minutes, like the original drill. */
export const HANG_TIME_LIMIT_MS = 5 * 60 * 1000;

/** Points awarded for solving an exercise, by type. */
export const HANG_POINTS: Record<HangExerciseType, number> = {
  oneMoveBlunder: 1,
  variationBlunder: 2,
  loosePieces: 1,
};

/** Exercises cycle through this pattern, repeating. */
export const HANG_PATTERN: HangExerciseType[] = [
  'oneMoveBlunder',
  'variationBlunder',
  'oneMoveBlunder',
  'variationBlunder',
  'loosePieces',
];

export const HANG_EXERCISE_LABELS: Record<HangExerciseType, string> = {
  oneMoveBlunder: 'Hanging piece after your move',
  variationBlunder: 'Hanging piece after a variation',
  loosePieces: 'Undefended pieces',
};

export interface HangModeOption {
  id: HangMode;
  label: string;
  description: string;
}

export const HANG_MODES: HangModeOption[] = [
  {
    id: 'timed',
    label: 'Timed',
    description: 'Five minute run. Solved exercises count toward your best scores.',
  },
  {
    id: 'untimed',
    label: 'Untimed',
    description: 'No clock. Train at your own pace; untimed runs stay off your best scores.',
  },
];

/**
 * What the exercise asks, in a form the UI can render. Never contains the
 * solution.
 */
export type HangPrompt =
  // Play `san`, then the opponent's best reply.
  | { kind: 'oneMoveBlunder'; san: string }
  // The line `lineSan` was played; find the move that wins material for
  // `winningColor` by selecting its start and end square.
  | { kind: 'variationBlunder'; lineSan: string[]; winningColor: HangColor }
  // Mark every undefended non-pawn piece of `color`.
  | { kind: 'loosePieces'; color: HangColor };

export interface HangExercise {
  id: string;
  /** 1-based index of the exercise within the run. */
  position: number;
  type: HangExerciseType;
  fen: string;
  orientation: HangColor;
  prompt: HangPrompt;
}

export interface HangTypeStats {
  type: HangExerciseType;
  solved: number;
  /** Wrong attempts recorded across exercises of this type. */
  wrong: number;
}

export interface HangRun {
  id: string;
  mode: HangMode;
  status: HangStatus;
  score: number;
  /** Number of exercises solved. */
  solved: number;
  byType: HangTypeStats[];
  startedAt: number;
  finishedAt?: number;
}

/** A personal best entry, shown in the in-run leaderboard. */
export interface HangBestEntry {
  runId: string;
  score: number;
  solved: number;
  finishedAt: number;
}

/** Response of `GET /api/hanging/runs`: personal bests and recent runs. */
export interface HangOverview {
  best: HangBestEntry[];
  recent: HangRun[];
}

/** Response of `GET /api/hanging/runs/:id`. */
export interface HangRunState {
  run: HangRun;
  /** Missing when the run is finished. */
  exercise?: HangExercise;
}

/** Response of `POST /api/hanging/runs`. */
export interface HangStartResult {
  run: HangRun;
  exercise: HangExercise;
}

/**
 * A submitted solution.
 * - `moves`: T1 only, `[blunderUci, refutationUci]` in the order played.
 * - `squares`: T2 (exactly the start and end square) or T3 (every marked
 *   square) as an unordered set.
 */
export type HangAnswer = { kind: 'moves'; moves: string[] } | { kind: 'squares'; squares: string[] };

export interface HangAnswerInput {
  exerciseId: string;
  answer: HangAnswer;
}

/** Response of `POST /api/hanging/runs/:id/answers`. */
export interface HangAnswerResult {
  correct: boolean;
  run: HangRun;
  /** Prefetched when the answer was correct, so the UI can advance instantly. */
  nextExercise?: HangExercise;
}
