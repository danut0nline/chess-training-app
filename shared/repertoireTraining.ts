import type { RepertoireColor } from './repertoire';

export type OpeningPriority = 'mistake' | 'review' | 'game' | 'new';

export interface OpeningSource {
  gameId: string;
  gameUrl: string | null;
  ply: number | null;
  kind: 'mistake' | 'off_repertoire' | 'missing_opponent_branch';
  classification: string | null;
}

export interface OpeningNext {
  task: OpeningTask | null;
  unresolved: OpeningSource[];
  processingWarning: string | null;
}

export interface OpeningProcessingStatus {
  pending: number;
  games: { game_id: string; error: string | null }[];
  ineligible: number;
  ineligibleGames: { game_id: string; error: string | null }[];
}

export interface OpeningTask {
  attemptId: string;
  color: RepertoireColor;
  fen: string;
  studyId: string;
  chapterId: string;
  decisionKey: string;
  priority: OpeningPriority;
  remaining: number;
  sources: OpeningSource[];
}

export interface OpeningHint {
  moves: { san: string; notes: string[] }[];
}

export interface OpeningResult extends OpeningHint {
  outcome: 'correct' | 'off-repertoire' | 'game-mistake';
  usedHint: boolean;
  dueAt: number;
  fen: string;
  opponentSan: string | null;
}
