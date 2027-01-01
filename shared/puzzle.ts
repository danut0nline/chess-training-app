// Base DTOs shared by every puzzle surface (solve, daily plan, review and
// Woodpecker). Feature modules extend these so the server/client contract
// cannot silently diverge between sections.

export type PuzzleResult = 'solved' | 'failed';

/** Progress counters for one section of a session or plan. */
export interface SectionCount {
  total: number;
  completed: number;
  solved: number;
  failed: number;
}

/** Board and solution data served for one puzzle in a run. */
export interface PuzzleRunItem {
  id: string;
  fen: string;
  moves: string;
  rating: number;
  themes: string[];
  /** Short explanation for game-generated puzzles (from analyzed games). */
  comment?: string;
}

/** Fields submitted when an attempt is recorded for a served puzzle. */
export interface PuzzleAttemptInput {
  puzzleId: string;
  durationMs: number;
  result: PuzzleResult;
  movesPlayed: number;
  failedAtMove?: number;
  /** UCI moves the user actually played (SEC-16). */
  moves: string[];
}
