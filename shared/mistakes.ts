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
