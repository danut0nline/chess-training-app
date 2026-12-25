// DTOs shared between the Hono backend and the Snabbdom frontend for the
// "Attacked pieces" drill.

export type AttackedMode = 'timed' | 'untimed';
export type AttackedStatus = 'active' | 'finished';
export type AttackedColor = 'white' | 'black';

/** Timed runs last five minutes, like the hanging-pieces drill. */
export const ATTACKED_TIME_LIMIT_MS = 5 * 60 * 1000;

/** Base score for completing a position; 1 point deducted per wrong click, floored at 0. */
export const ATTACKED_BASE_SCORE = 10;
export const ATTACKED_WRONG_PENALTY = 1;

export const ATTACKED_SCORE = (wrongClicks: number): number =>
  Math.max(0, ATTACKED_BASE_SCORE - wrongClicks * ATTACKED_WRONG_PENALTY);

export interface AttackedModeOption {
  id: AttackedMode;
  label: string;
  description: string;
}

export const ATTACKED_MODES: AttackedModeOption[] = [
  {
    id: 'timed',
    label: 'Timed',
    description: 'Five minute run. Solved positions count toward your best scores.',
  },
  {
    id: 'untimed',
    label: 'Untimed',
    description: 'No clock. Train at your own pace; untimed runs stay off your best scores.',
  },
];

/** Public exercise payload (never includes the solution). */
export interface AttackedExercise {
  id: string;
  /** 1-based index of the exercise within the run. */
  position: number;
  fen: string;
  /** Board orientation / side to evaluate. */
  orientation: AttackedColor;
}

/** Current level progress for an active exercise. */
export interface AttackedLevelState {
  /** Current attack-count level (1 = attacked once, etc.). */
  level: number;
  /** Correct squares already selected for the current level. */
  found: string[];
  /** Total target squares in the current level. */
  targetCount: number;
}

export interface AttackedRun {
  id: string;
  mode: AttackedMode;
  status: AttackedStatus;
  score: number;
  /** Number of positions completed (solved). */
  solved: number;
  /** Wrong clicks recorded across the run. */
  wrong: number;
  startedAt: number;
  finishedAt?: number;
}

export interface AttackedBestEntry {
  runId: string;
  score: number;
  solved: number;
  finishedAt: number;
}

export interface AttackedOverview {
  best: AttackedBestEntry[];
  recent: AttackedRun[];
}

export interface AttackedRunState {
  run: AttackedRun;
  /** Missing when the run is finished. */
  exercise?: AttackedExercise;
  /** Missing when the run is finished. */
  progress?: AttackedLevelState;
}

export interface AttackedStartResult {
  run: AttackedRun;
  exercise: AttackedExercise;
  progress: AttackedLevelState;
}

export interface AttackedClickInput {
  exerciseId: string;
  square: string;
}

/** Per-level solution revealed on give-up. */
export interface AttackedLevelSolution {
  level: number;
  squares: string[];
}

export interface AttackedClickResult {
  correct: boolean;
  /** The level the click was evaluated against. */
  level: number;
  /** True when this click completed the current level. */
  levelComplete: boolean;
  /** True when this click completed the whole exercise. */
  exerciseComplete: boolean;
  /** Updated level state (next level when levelComplete, same level otherwise). */
  progress?: AttackedLevelState;
  run: AttackedRun;
  /** Present when the exercise completed and a next exercise was served. */
  nextExercise?: AttackedExercise;
  nextProgress?: AttackedLevelState;
  /** Present when the run was finished by time expiry. */
  finished?: boolean;
}

export interface AttackedGiveUpResult {
  run: AttackedRun;
  solution: AttackedLevelSolution[];
  /** Present when the run is still active and a next exercise was served. */
  nextExercise?: AttackedExercise;
  nextProgress?: AttackedLevelState;
}
