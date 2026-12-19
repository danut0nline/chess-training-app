// DTOs shared between the Hono backend and the Snabbdom frontend for the
// standalone puzzle-solving section.

export type SolveSelection = 'random' | 'weakness';
// Plan-level choice: one mode for the whole session, or half normal and half
// complete calculation.
export type SolveMode = 'mixed' | 'normal' | 'completeCalculation';
export type SolvePuzzleMode = 'normal' | 'completeCalculation';
export type SolveKind = 'normal' | 'calculation';
export type SolveResult = 'solved' | 'failed';

export interface SolveSectionCount {
  total: number;
  completed: number;
  solved: number;
  failed: number;
}

export interface SolveCounts {
  total: number;
  completed: number;
  solved: number;
  failed: number;
  normal: SolveSectionCount;
  calculation: SolveSectionCount;
}

export interface SolveSessionSummary {
  id: string;
  selection: SolveSelection;
  mode: SolveMode;
  puzzleRating?: number;
  ratingMin?: number;
  ratingMax?: number;
  // Themes targeted by a weakness-training session, strongest weakness first.
  focusThemes?: string[];
  createdAt: number;
  finishedAt?: number;
  counts: SolveCounts;
}

export interface SolveItem {
  position: number;
  kind: SolveKind;
  puzzleId: string;
  rating: number;
  themes: string[];
  completed: boolean;
  result?: SolveResult;
  completedAt?: number;
}

export interface SolveSession extends SolveSessionSummary {
  items: SolveItem[];
}

export interface SolveOverview {
  puzzleRating?: number;
  ratingMin?: number;
  ratingMax?: number;
  needsReconnect: boolean;
  error?: string;
}

export interface SolveRunPuzzle {
  id: string;
  fen: string;
  moves: string;
  rating: number;
  themes: string[];
  kind: SolveKind;
  mode: SolvePuzzleMode;
  position: number;
  index: number;
  total: number;
}

export interface SolveNext {
  done: boolean;
  session: SolveSessionSummary;
  puzzle?: SolveRunPuzzle;
}

export interface SolveAttemptInput {
  puzzleId: string;
  durationMs: number;
  result: SolveResult;
  movesPlayed: number;
  failedAtMove?: number;
}

export interface SolveCreateInput {
  selection: SolveSelection;
  mode: SolveMode;
}

export interface SolveOption<T extends string> {
  id: T;
  label: string;
  description: string;
}

export const SOLVE_SESSION_SIZE = 10;
export const SOLVE_BAND = 100;

export const SOLVE_SELECTIONS: SolveOption<SolveSelection>[] = [
  {
    id: 'random',
    label: 'Random',
    description: 'Ten random puzzles from your rating band.',
  },
  {
    id: 'weakness',
    label: 'Weakness training',
    description: 'Ten puzzles from the themes you miss most, inside your rating band.',
  },
];

export const SOLVE_MODES: SolveOption<SolveMode>[] = [
  {
    id: 'mixed',
    label: 'Mixed',
    description: 'Half normal puzzles, half complete calculation.',
  },
  {
    id: 'normal',
    label: 'Normal',
    description: 'No per-move time limit.',
  },
  {
    id: 'completeCalculation',
    label: 'Full calculation',
    description: 'Unlimited time before the first move, then 3 seconds per move.',
  },
];

export const parseSolveSelection = (value: unknown): SolveSelection =>
  value === 'weakness' ? 'weakness' : 'random';

export const parseSolveMode = (value: unknown): SolveMode =>
  value === 'normal' || value === 'completeCalculation' ? value : 'mixed';

// How many normal and complete-calculation puzzles a session contains.
export const solveSectionCounts = (mode: SolveMode): { normal: number; calculation: number } => {
  if (mode === 'normal') return { normal: SOLVE_SESSION_SIZE, calculation: 0 };
  if (mode === 'completeCalculation') return { normal: 0, calculation: SOLVE_SESSION_SIZE };
  return { normal: SOLVE_SESSION_SIZE / 2, calculation: SOLVE_SESSION_SIZE / 2 };
};
