export type RepertoireColor = 'white' | 'black';
export type PublicationState = 'pending' | 'verified' | 'conflict' | 'failed';

export interface RepertoireSettings {
  depthFullMoves: number;
  opponentFrequencyPercent: number;
  initialGameCount: number;
  dailyEnabled: boolean;
  dailyTaskCount: number;
}

export const DEFAULT_REPERTOIRE_SETTINGS: RepertoireSettings = {
  depthFullMoves: 15,
  opponentFrequencyPercent: 5,
  initialGameCount: 100,
  dailyEnabled: false,
  dailyTaskCount: 10,
};

/** Transient only: never persist this tree as an active repertoire mirror. */
export interface RepertoireNode {
  path: string;
  ply: number;
  fen: string;
  positionKey: string;
  san?: string;
  uci?: string;
  comments: string[];
  leadingComments: string[];
  nags: number[];
  children: RepertoireNode[];
}

export interface RepertoireChapter {
  id: string;
  name: string;
  revision: string;
  treeRevision: string;
  tags: Record<string, string>;
  pgn: string;
  root: RepertoireNode;
}

export interface RepertoireStudy {
  color: RepertoireColor;
  id: string;
  name: string;
  revision: string;
  chapters: RepertoireChapter[];
}

export interface RepertoireDecision {
  studyId: string;
  chapterId: string;
  revision: string;
  positionKey: string;
  path: string;
  acceptedUci: string[];
}

/** A source-game decision; position identity includes side, castling and en passant. */
export interface RepertoireOccurrence {
  gameId: string;
  gameUrl: string;
  color: RepertoireColor;
  ply: number;
  positionKey: string;
  playedUci: string;
}

export interface RepertoireProgress {
  decisionKey: string;
  revision: string;
  dueAt: number;
  repetitions: number;
  intervalDays: number;
  ease: number;
}

export interface RepertoireReceipt {
  id: string;
  color: RepertoireColor;
  kind: 'create' | 'import' | 'update' | 'undo';
  state: PublicationState;
  chapterId: string | null;
  error: string | null;
}

/** Transient maintenance result; move comments remain in the study. */
export interface RepertoireNoteMaintenance {
  complete: boolean;
  moves: number;
  annotated: number;
  remainingChapters: number;
  receipts: RepertoireReceipt[];
  errors: string[];
}

export interface RepertoireDisplay {
  settings: RepertoireSettings;
  studies: RepertoireStudy[];
  receipts: RepertoireReceipt[];
}

export interface RepertoireCoverage {
  color: RepertoireColor;
  games: number;
  nodes: number;
  explorerLookups: number;
  repairs: number;
  unresolved: string[];
  publication: RepertoireReceipt | null;
}

export interface RepertoireGeneration {
  selectedGames: number;
  unidentifiedGames: number;
  coverage: RepertoireCoverage[];
}

export interface RepertoireGeneratedPgn {
  color: RepertoireColor;
  complete: boolean;
  createdAt: number;
}

export const REPERTOIRE_MAX_CHAPTERS = 64;
export const REPERTOIRE_MAX_PGN_BYTES = 512 * 1024;
