export interface ChessComImportPayload {
  gameUrl: string;
  pgn: string;
  endTime: number;
  timeClass: string;
  rated: boolean;
  whiteUsername: string;
  whiteResult: string;
  blackUsername: string;
  blackResult: string;
}

export interface ChessComImportRequest {
  games: ChessComImportPayload[];
}

export interface ChessComImportResponse {
  imported: number;
  skipped: number;
  total: number;
}

export interface ChessComImportedGame {
  id: string;
  gameUrl: string;
  endTime: number;
  timeClass: string;
  rated: boolean;
  whiteUsername: string;
  whiteResult: string;
  blackUsername: string;
  blackResult: string;
  pgn: string;
  importedAt: number;
  analyzedAt: number | null;
}

export interface ChessComListResponse {
  games: ChessComImportedGame[];
}
