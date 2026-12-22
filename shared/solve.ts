// DTOs shared between the Hono backend and the Snabbdom frontend for the
// standalone puzzle-solving section.

import type { PuzzleAttemptInput, PuzzleResult, PuzzleRunItem, SectionCount } from './puzzle';

export type SolveSelection = 'random' | 'weakness';
// Plan-level choice: one mode for the whole session, or half normal and half
// complete calculation.
export type SolveMode = 'mixed' | 'normal' | 'completeCalculation';
export type SolvePuzzleMode = 'normal' | 'completeCalculation';
export type SolveKind = 'normal' | 'calculation';
export type SolveResult = PuzzleResult;

export type SolveSectionCount = SectionCount;

export interface SolveCounts extends SectionCount {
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

export interface SolveRunPuzzle extends PuzzleRunItem {
  kind: SolveKind;
  mode: SolvePuzzleMode;
  position: number;
  index: number;
  total: number;
}

export interface SolvePuzzleGame {
  pgn: string;
}

export interface SolveNext {
  done: boolean;
  session: SolveSessionSummary;
  puzzle?: SolveRunPuzzle;
}

export type SolveAttemptInput = PuzzleAttemptInput;

export interface SolveCreateInput {
  selection: SolveSelection;
  mode: SolveMode;
}

export interface SolveOption<T extends string> {
  id: T;
  label: string;
  description: string;
}

export const SOLVE_BAND = 100;

export const SOLVE_SELECTIONS: SolveOption<SolveSelection>[] = [
  {
    id: 'random',
    label: 'Random',
    description: 'Random puzzles from your rating band.',
  },
  {
    id: 'weakness',
    label: 'Weakness training',
    description: 'Puzzles from the themes you miss most, inside your rating band.',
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

// Which puzzle kind to serve at a given 0-based position in the session.
export const solveKindForPosition = (mode: SolveMode, position: number): SolveKind => {
  if (mode === 'normal') return 'normal';
  if (mode === 'completeCalculation') return 'calculation';
  return position % 2 === 0 ? 'normal' : 'calculation';
};
