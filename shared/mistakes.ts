export type GameMistakeSource = 'chesscom' | 'lichess';

export interface GameMistakePuzzle {
  id: string;
  puzzleId: string;
  source: GameMistakeSource;
  sourceGameId: string;
  gameUrl: string | null;
  ply: number;
  classification: 'mistake' | 'blunder';
  playedSan: string;
  bestUci: string | null;
  fenBefore: string;
  createdAt: number;
}

export interface GameMistakeListResponse {
  items: GameMistakePuzzle[];
}

export interface GameMistakeReportArea {
  startMove: number;
  endMove: number;
  mistakes: number;
  blunders: number;
  games: number;
  example: Pick<GameMistakePuzzle, 'source' | 'gameUrl' | 'ply' | 'playedSan' | 'bestUci' | 'classification'>;
}

export interface GameMistakeReport {
  total: number;
  games: number;
  analyzedGames: number;
  areas: GameMistakeReportArea[];
}
