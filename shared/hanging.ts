// DTOs shared between the Hono backend and the Snabbdom frontend for the
// "Don't hang your pieces" drill.

export type HangingExerciseType = 'oneMoveBlunder' | 'variationBlunder' | 'loosePieces' | 'analyzedBlunder';
export type HangingMode = 'timed' | 'untimed';
export type HangingActivity = 'blunder-prevention';
export type HangingStatus = 'active' | 'finished';
export type HangingColor = 'white' | 'black';

/** Timed runs last five minutes, like the original drill. */
export const HANG_TIME_LIMIT_MS = 5 * 60 * 1000;

/** Points awarded for solving an exercise, by type. */
export const HANG_POINTS: Record<HangingExerciseType, number> = {
  oneMoveBlunder: 1,
  variationBlunder: 2,
  loosePieces: 1,
  analyzedBlunder: 1,
};

/** Wrong attempts allowed before the solution is revealed and the exercise is skipped. */
export const HANG_WRONG_LIMIT = 3;

/** Per-type wrong-attempt limit. Analyzed-game blunders reveal on the first wrong answer. */
export const hangWrongLimit = (type: HangingExerciseType): number =>
  type === 'analyzedBlunder' ? 1 : HANG_WRONG_LIMIT;

/** Exercises cycle through this pattern, repeating. */
export const HANG_PATTERN: HangingExerciseType[] = [
  'oneMoveBlunder',
  'variationBlunder',
  'oneMoveBlunder',
  'variationBlunder',
  'loosePieces',
];

export const HANG_EXERCISE_LABELS: Record<HangingExerciseType, string> = {
  oneMoveBlunder: 'Hanging piece after your move',
  variationBlunder: 'Hanging piece after a variation',
  loosePieces: 'Undefended pieces',
  analyzedBlunder: 'Game blunder',
};

export interface HangingModeOption {
  id: HangingMode;
  label: string;
  description: string;
}

export const HANG_MODES: HangingModeOption[] = [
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
export type HangingPrompt =
  // Play `san`, then the opponent's best reply.
  | { kind: 'oneMoveBlunder'; san: string }
  // The line `lineSan` was played; find the move that wins material for
  // `winningColor` by selecting its start and end square.
  | { kind: 'variationBlunder'; lineSan: string[]; winningColor: HangingColor }
  // Mark every undefended non-pawn piece of `color`.
  | { kind: 'loosePieces'; color: HangingColor }
  // Pick the correct move from two analyzed-game choices (played vs best).
  | {
      kind: 'analyzedBlunder';
      choices: { uci: string; san: string }[];
      playedUci: string;
      classification: 'mistake' | 'blunder';
    };

export interface HangingExercise {
  id: string;
  /** 1-based index of the exercise within the run. */
  position: number;
  type: HangingExerciseType;
  fen: string;
  orientation: HangingColor;
  prompt: HangingPrompt;
  /** Wrong attempts already recorded for this exercise. */
  wrongAttempts: number;
}

export interface HangingTypeStats {
  type: HangingExerciseType;
  /** Number of exercises served of this type. */
  attempts: number;
  solved: number;
  /** Wrong attempts recorded across exercises of this type. */
  wrong: number;
  /** Solved divided by served exercises; null when no exercises. */
  solveRate: number | null;
}

export interface HangingRun {
  id: string;
  mode: HangingMode;
  activity?: HangingActivity;
  status: HangingStatus;
  score: number;
  /** Number of exercises solved. */
  solved: number;
  byType: HangingTypeStats[];
  startedAt: number;
  finishedAt?: number;
}

/** A personal best entry, shown in the in-run leaderboard. */
export interface HangingBestEntry {
  runId: string;
  score: number;
  solved: number;
  finishedAt: number;
}

/** Response of `GET /api/hanging/runs`: personal bests and recent runs. */
export interface HangingOverview {
  best: HangingBestEntry[];
  recent: HangingRun[];
  /** Aggregate accuracy and speed metrics, kept separate by timed/untimed mode. */
  metrics?: HangingMetrics;
}

/** Response of `GET /api/hanging/runs/:id`. */
export interface HangingRunState {
  run: HangingRun;
  /** Missing when the run is finished. */
  exercise?: HangingExercise;
}

/** Response of `POST /api/hanging/runs`. */
export interface HangingStartResult {
  run: HangingRun;
  exercise: HangingExercise;
}

/**
 * A submitted solution.
 * - `moves`: T1 only, `[blunderUci, refutationUci]` in the order played.
 * - `squares`: T2 (exactly the start and end square) or T3 (every marked
 *   square) as an unordered set.
 * - `choice`: analyzed-game blunder prevention, selected move UCI.
 */
export type HangingAnswer =
  | { kind: 'moves'; moves: string[] }
  | { kind: 'squares'; squares: string[] }
  | { kind: 'choice'; uci: string };

export interface HangingAnswerInput {
  exerciseId: string;
  answer: HangingAnswer;
}

/** Response of `POST /api/hanging/runs/:id/answers`. */
export interface HangingAnswerResult {
  correct: boolean;
  run: HangingRun;
  /** Prefetched when the answer was correct, so the UI can advance instantly. */
  nextExercise?: HangingExercise;
  /** Wrong attempts recorded for this exercise after this submission. */
  wrongAttempts?: number;
  /** True when this wrong answer reached the limit and the solution must be shown. */
  reveal?: boolean;
  /** The correct answer, included when the solution is revealed. */
  answer?: HangingAnswer;
}

/** Response of `POST /api/hanging/runs/:id/give-up`. */
export interface HangingGiveUpResult {
  run: HangingRun;
  answer: HangingAnswer;
  /** Prefetched next exercise, when one could be generated. */
  nextExercise?: HangingExercise;
}

export interface HangingLineLengthMetrics {
  lineLength: number;
  attempts: number;
  solved: number;
  solveRate: number | null;
  wrongChoices: number;
  medianResponseTimeMs: number | null;
  responseTimeSampleSize: number;
}

export interface HangingTypeMetrics {
  type: HangingExerciseType;
  attempts: number;
  solved: number;
  solveRate: number | null;
  wrongAttempts: number;
  medianResponseTimeMs: number | null;
  responseTimeSampleSize: number;
  byLineLength: HangingLineLengthMetrics[];
  wrongStartEndChoices: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  falsePositives: number;
  missedPieces: number;
  selectionAttempts: number;
}

export interface HangingRunMetrics {
  runs: number;
  finishedRuns: number;
  score: number;
  bestScore: number;
  totalScore: number;
  solved: number;
  attempts: number;
  accuracy: number | null;
  correctAnswersPerMinute: number | null;
  correctPerMinute: number | null;
  medianResponseTimeMs: number | null;
  responseTime: number | null;
  responseTimeSampleSize: number;
  bestStreak: number;
  streak: number;
}

export interface HangingMetrics {
  timed: HangingRunMetrics;
  untimed: HangingRunMetrics;
  byType: HangingTypeMetrics[];
  variationByLength: HangingLineLengthMetrics[];
  undefended: {
    precision: number | null;
    recall: number | null;
    f1: number | null;
    falsePositives: number;
    missedPieces: number;
    sampleSize: number;
    selectionAttempts: number;
  };
  sampleCounts: {
    runs: number;
    exercises: number;
    attempts: number;
  };
}
