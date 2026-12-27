// DTOs shared between the Hono backend and the Snabbdom frontend.

import type { PuzzleAttemptInput, PuzzleRunItem } from './puzzle';

export type WoodpeckerMode = 'normal' | 'completeCalculation';

export type WoodpeckerDifficulty = 'easiest' | 'easier' | 'normal' | 'harder' | 'hardest';

export interface WoodpeckerDifficultyOption {
  id: WoodpeckerDifficulty;
  label: string;
}

export const WOODPECKER_DIFFICULTIES: WoodpeckerDifficultyOption[] = [
  { id: 'easiest', label: 'Easiest' },
  { id: 'easier', label: 'Easier' },
  { id: 'normal', label: 'Normal' },
  { id: 'harder', label: 'Harder' },
  { id: 'hardest', label: 'Hardest' },
];

export const isWoodpeckerDifficulty = (value: unknown): value is WoodpeckerDifficulty =>
  WOODPECKER_DIFFICULTIES.some(option => option.id === value);

export interface WoodpeckerModeOption {
  id: WoodpeckerMode;
  label: string;
  description: string;
}

export const WOODPECKER_MODES: WoodpeckerModeOption[] = [
  {
    id: 'normal',
    label: 'Normal',
    description: 'No per-move time limit.',
  },
  {
    id: 'completeCalculation',
    label: 'Complete calculation',
    description: 'Unlimited time before the first move, then 3 seconds per move.',
  },
];

export const COMPLETE_CALCULATION_MOVE_MS = 3000;

export interface WoodpeckerSet {
  id: string;
  name: string;
  themes: string[];
  difficulty: WoodpeckerDifficulty;
  puzzleCount: number;
  repetitions: number;
  mode: WoodpeckerMode;
  createdAt: number;
}

export interface WoodpeckerSetProgress {
  puzzlesCompleted: number;
  totalPuzzles: number;
  // Accuracy over the latest run's attempts. Kept under the historical name so
  // existing clients keep working; the UI labels it "Accuracy".
  performance?: number;
  cyclesCompleted: number;
  totalCycles: number;
  lastPlayedAt?: number;
  // Active (in-progress) cycle, its progress and its accuracy/time. The active
  // cycle is the first cycle that is not complete, capped at totalCycles.
  activeCycle?: number;
  activeCycleCompleted?: number;
  activeCycleAccuracy?: number;
  activeCycleAvgMs?: number;
  // Accuracy of the most recent cycle with attempts; the next cycle's target.
  lastCycleAccuracy?: number;
}

export interface WoodpeckerSetListItem extends WoodpeckerSet {
  progress: WoodpeckerSetProgress;
}

export interface CreateSetInput {
  name: string;
  themes: string[];
  difficulty: WoodpeckerDifficulty;
  puzzleCount: number;
  repetitions: number;
  mode: WoodpeckerMode;
}

export interface Run {
  id: string;
  setId: string;
  setName: string;
  mode: WoodpeckerMode;
  status: 'active' | 'finished';
  startedAt: number;
  finishedAt?: number;
  rounds: number;
  round: number;
  solved: number;
  failed: number;
  total: number;
  setSize: number;
  // Per-round (cycle) stats ordered by round, so the set details page can
  // show each cycle separately and summarize the latest one.
  roundStats: RoundStat[];
}

export interface RunPuzzle extends PuzzleRunItem {
  round: number;
  index: number;
  roundTotal: number;
}

export interface NextPuzzle {
  done: boolean;
  run: Run;
  puzzle?: RunPuzzle;
}

export interface AttemptInput extends PuzzleAttemptInput {
  round: number;
}

export interface ThemeStat {
  theme: string;
  attempts: number;
  solved: number;
  failed: number;
  accuracy: number; // 0..1
  avgMs: number;
  avgSolvedMs: number;
}

export interface RoundStat {
  round: number;
  attempts: number;
  solved: number;
  failed: number;
  accuracy: number;
  avgMs: number;
  // Total time spent on the cycle, and therefore also summed for the whole run.
  totalMs: number;
}

export interface Weakness {
  theme: string;
  score: number;
}

export interface Report {
  runId: string;
  setId: string;
  setName: string;
  rounds: RoundStat[];
  themes: ThemeStat[];
  weaknesses: Weakness[];
  attempts: number;
  solved: number;
  failed: number;
  accuracy: number;
  totalMs: number;
  generatedAt: number;
}

// Per-cycle statistics for the latest run of a set.
export interface WoodpeckerCycleStats {
  round: number;
  attempts: number;
  solved: number;
  failed: number;
  accuracy: number;
  // Accuracy change from the previous cycle with attempts.
  accuracyDelta?: number;
  avgMs: number;
  totalMs: number;
  // Average seconds spent per attempted puzzle in this cycle.
  secPerPuzzle: number;
  // Cycle 1 sec/puzzle divided by this cycle's sec/puzzle (>1 = faster).
  speedup?: number;
  // Attempts whose puzzle was seen for the first time in this cycle.
  firstTryAttempts: number;
  firstTrySolved: number;
}

// A puzzle failed in two or more cycles (same run cycle or across runs).
export interface WoodpeckerLeech {
  puzzleId: string;
  rating?: number;
  themes: string[];
  failedCycles: number;
  failedAttempts: number;
  lastFailedAt: number;
  // Review card due time, when the puzzle is queued for spaced repetition.
  dueAt?: number;
}

// A theme's accuracy compared with the set's overall (baseline) accuracy.
export interface WoodpeckerThemeDelta {
  theme: string;
  attempts: number;
  accuracy: number;
  delta: number;
}

export interface WoodpeckerActivityStats {
  streak: number;
  days14: number;
  days30: number;
}

export interface WoodpeckerSetStats {
  setId: string;
  runId?: string;
  setSize: number;
  rounds: number;
  cycles: WoodpeckerCycleStats[];
  // Solved on first exposure / puzzles attempted at least once.
  firstTryRate?: number;
  activeCycle?: number;
  activeCycleAttempts: number;
  // Active-cycle result metrics, distinct from aggregate set progress.
  activeCycleAccuracy?: number;
  activeCycleAvgMs?: number;
  activeCycleTotalMs?: number;
  activeCycleSecPerPuzzle?: number;
  activeCycleStats?: WoodpeckerCycleStats;
  cyclesCompleted: number;
  // Latest cycle's speedup over cycle 1.
  speedup?: number;
  baselineAccuracy?: number;
  // Underlying puzzle skill attribution for this source module.
  skillType?: string;
  puzzleType?: string;
  themes: WoodpeckerThemeDelta[];
  leeches: WoodpeckerLeech[];
  overdueReviews: number;
  activity: WoodpeckerActivityStats;
}

export interface LibraryInfo {
  puzzles: number;
  themes: string[];
  importedAt?: number;
}

// Ranked weakness list used when creating a weakness-focused set, plus the
// Lichess puzzle rating used to explain relative difficulty when available.
export interface WeaknessList {
  weaknesses: Weakness[];
  rating?: number;
  ratingMin?: number;
  ratingMax?: number;
  needsReconnect?: boolean;
  ratingError?: string;
}

export const THEMES: { id: string; label: string }[] = [
  { id: 'advancedPawn', label: 'Advanced pawn' },
  { id: 'advantage', label: 'Advantage' },
  { id: 'anastasiaMate', label: "Anastasia's mate" },
  { id: 'arabianMate', label: 'Arabian mate' },
  { id: 'attackingF2F7', label: 'Attacking f2/f7' },
  { id: 'attraction', label: 'Attraction' },
  { id: 'backRankMate', label: 'Back rank mate' },
  { id: 'balestraMate', label: 'Balestra mate' },
  { id: 'bishopEndgame', label: 'Bishop endgame' },
  { id: 'blindSwineMate', label: 'Blind swine mate' },
  { id: 'bodenMate', label: 'Boden mate' },
  { id: 'capturingDefender', label: 'Capturing defender' },
  { id: 'castling', label: 'Castling' },
  { id: 'clearance', label: 'Clearance' },
  { id: 'collinearMove', label: 'Collinear move' },
  { id: 'cornerMate', label: 'Corner mate' },
  { id: 'crushing', label: 'Crushing' },
  { id: 'defensiveMove', label: 'Defensive move' },
  { id: 'deflection', label: 'Deflection' },
  { id: 'discoveredAttack', label: 'Discovered attack' },
  { id: 'discoveredCheck', label: 'Discovered check' },
  { id: 'doubleBishopMate', label: 'Double bishop mate' },
  { id: 'doubleCheck', label: 'Double check' },
  { id: 'dovetailMate', label: 'Dovetail mate' },
  { id: 'enPassant', label: 'En passant' },
  { id: 'endgame', label: 'Endgame' },
  { id: 'epauletteMate', label: 'Epaulette mate' },
  { id: 'equality', label: 'Equality' },
  { id: 'exposedKing', label: 'Exposed king' },
  { id: 'fork', label: 'Fork' },
  { id: 'hangingPiece', label: 'Hanging piece' },
  { id: 'hookMate', label: 'Hook mate' },
  { id: 'interference', label: 'Interference' },
  { id: 'intermezzo', label: 'Intermezzo' },
  { id: 'killBoxMate', label: 'Kill box mate' },
  { id: 'kingsideAttack', label: 'Kingside attack' },
  { id: 'knightEndgame', label: 'Knight endgame' },
  { id: 'long', label: 'Long puzzle' },
  { id: 'master', label: 'Master' },
  { id: 'masterVsMaster', label: 'Master vs master' },
  { id: 'mate', label: 'Mate' },
  { id: 'mateIn1', label: 'Mate in 1' },
  { id: 'mateIn2', label: 'Mate in 2' },
  { id: 'mateIn3', label: 'Mate in 3' },
  { id: 'mateIn4', label: 'Mate in 4' },
  { id: 'mateIn5', label: 'Mate in 5' },
  { id: 'matingNet', label: 'Mating net' },
  { id: 'middlegame', label: 'Middlegame' },
  { id: 'missedWin', label: 'Missed win' },
  { id: 'morphysMate', label: "Morphy's mate" },
  { id: 'oneMove', label: 'One move' },
  { id: 'opening', label: 'Opening' },
  { id: 'operaMate', label: 'Opera mate' },
  { id: 'pawnEndgame', label: 'Pawn endgame' },
  { id: 'pillsburysMate', label: "Pillsbury's mate" },
  { id: 'pin', label: 'Pin' },
  { id: 'promotion', label: 'Promotion' },
  { id: 'queenEndgame', label: 'Queen endgame' },
  { id: 'queenRookEndgame', label: 'Queen + rook endgame' },
  { id: 'queensideAttack', label: 'Queenside attack' },
  { id: 'quietMove', label: 'Quiet move' },
  { id: 'rookEndgame', label: 'Rook endgame' },
  { id: 'sacrifice', label: 'Sacrifice' },
  { id: 'short', label: 'Short puzzle' },
  { id: 'skewer', label: 'Skewer' },
  { id: 'smotheredMate', label: 'Smothered mate' },
  { id: 'stalemate', label: 'Stalemate' },
  { id: 'superGM', label: 'Super GM' },
  { id: 'supportMate', label: 'Support mate' },
  { id: 'swallowstailMate', label: 'Swallowtail mate' },
  { id: 'swallowtailMate', label: 'Swallowtail mate' },
  { id: 'trappedPiece', label: 'Trapped piece' },
  { id: 'triangleMate', label: 'Triangle mate' },
  { id: 'triangulation', label: 'Triangulation' },
  { id: 'underPromotion', label: 'Under promotion' },
  { id: 'veryLong', label: 'Very long puzzle' },
  { id: 'vukovicMate', label: 'Vukovic mate' },
  { id: 'winning', label: 'Winning' },
  { id: 'xRayAttack', label: 'X-ray attack' },
  { id: 'zugzwang', label: 'Zugzwang' },
];
