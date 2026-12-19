// DTOs for the Lichess puzzle dashboard and result submission sync.

export interface PuzzlePerformance {
  nb: number;
  firstWins: number;
  replayWins: number;
  puzzleRatingAvg: number;
  performance: number;
}

export interface PuzzleThemeDashboard {
  theme: string;
  results: PuzzlePerformance;
}

export interface PuzzleDashboard {
  days: number;
  global: PuzzlePerformance;
  themes: Record<string, PuzzleThemeDashboard>;
}

export interface StatsDashboard {
  dashboard: PuzzleDashboard;
  fetchedAt: number;
  cached: boolean;
}

export interface LichessSubmissionSummary {
  sent: number;
  pending: number;
  lastError?: string;
  needsReconnect: boolean;
}

export interface LichessPuzzleActivity {
  date: number;
  win: boolean;
  puzzleId: string;
  rating: number;
  themes: string[];
}

// Mirrors lila's PuzzleDashboard.dayChoices so invalid periods never reach Lichess.
export const LICHESS_DASHBOARD_DAYS = [1, 2, 3, 7, 10, 14, 21, 30, 60, 90] as const;
