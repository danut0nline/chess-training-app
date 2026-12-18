// DTOs shared between the Hono backend and the Snabbdom frontend.

export interface WoodpeckerSet {
  id: string;
  name: string;
  themes: string[];
  ratingMin: number;
  ratingMax: number;
  puzzleCount: number;
  repetitions: number;
  createdAt: number;
}

export interface CreateSetInput {
  name: string;
  themes: string[];
  ratingMin: number;
  ratingMax: number;
  puzzleCount: number;
  repetitions: number;
}

export interface Run {
  id: string;
  setId: string;
  status: 'active' | 'finished';
  startedAt: number;
  finishedAt?: number;
  rounds: number;
  round: number;
  solved: number;
  failed: number;
  total: number;
  setSize: number;
}

export interface RunPuzzle {
  id: string;
  fen: string;
  moves: string;
  rating: number;
  themes: string[];
  round: number;
  index: number;
  roundTotal: number;
}

export interface NextPuzzle {
  done: boolean;
  run: Run;
  puzzle?: RunPuzzle;
}

export interface AttemptInput {
  puzzleId: string;
  round: number;
  durationMs: number;
  result: 'solved' | 'failed';
  movesPlayed: number;
  failedAtMove?: number;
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

export interface LibraryInfo {
  puzzles: number;
  themes: string[];
  importedAt?: number;
}

export const THEMES: { id: string; label: string }[] = [
  { id: 'advancedPawn', label: 'Advanced pawn' },
  { id: 'advantage', label: 'Advantage' },
  { id: 'anastasiaMate', label: "Anastasia's mate" },
  { id: 'arabianMate', label: 'Arabian mate' },
  { id: 'attraction', label: 'Attraction' },
  { id: 'backRankMate', label: 'Back rank mate' },
  { id: 'bishopEndgame', label: 'Bishop endgame' },
  { id: 'bodenMate', label: 'Boden mate' },
  { id: 'capturingDefender', label: 'Capturing defender' },
  { id: 'castling', label: 'Castling' },
  { id: 'clearance', label: 'Clearance' },
  { id: 'crushing', label: 'Crushing' },
  { id: 'defensiveMove', label: 'Defensive move' },
  { id: 'deflection', label: 'Deflection' },
  { id: 'discoveredAttack', label: 'Discovered attack' },
  { id: 'doubleBishopMate', label: 'Double bishop mate' },
  { id: 'doubleCheck', label: 'Double check' },
  { id: 'dovetailMate', label: 'Dovetail mate' },
  { id: 'enPassant', label: 'En passant' },
  { id: 'endgame', label: 'Endgame' },
  { id: 'equality', label: 'Equality' },
  { id: 'exposedKing', label: 'Exposed king' },
  { id: 'fork', label: 'Fork' },
  { id: 'hangingPiece', label: 'Hanging piece' },
  { id: 'hookMate', label: 'Hook mate' },
  { id: 'interference', label: 'Interference' },
  { id: 'intermezzo', label: 'Intermezzo' },
  { id: 'killBoxMate', label: 'Kill box mate' },
  { id: 'knightEndgame', label: 'Knight endgame' },
  { id: 'long', label: 'Long puzzle' },
  { id: 'mate', label: 'Mate' },
  { id: 'mateIn1', label: 'Mate in 1' },
  { id: 'mateIn2', label: 'Mate in 2' },
  { id: 'mateIn3', label: 'Mate in 3' },
  { id: 'mateIn4', label: 'Mate in 4' },
  { id: 'mateIn5', label: 'Mate in 5' },
  { id: 'matingNet', label: 'Mating net' },
  { id: 'middlegame', label: 'Middlegame' },
  { id: 'missedWin', label: 'Missed win' },
  { id: 'oneMove', label: 'One move' },
  { id: 'opening', label: 'Opening' },
  { id: 'operaMate', label: 'Opera mate' },
  { id: 'pawnEndgame', label: 'Pawn endgame' },
  { id: 'pin', label: 'Pin' },
  { id: 'promotion', label: 'Promotion' },
  { id: 'queenEndgame', label: 'Queen endgame' },
  { id: 'queenRookEndgame', label: 'Queen + rook endgame' },
  { id: 'quietMove', label: 'Quiet move' },
  { id: 'rookEndgame', label: 'Rook endgame' },
  { id: 'sacrifice', label: 'Sacrifice' },
  { id: 'short', label: 'Short puzzle' },
  { id: 'skewer', label: 'Skewer' },
  { id: 'smotheredMate', label: 'Smothered mate' },
  { id: 'stalemate', label: 'Stalemate' },
  { id: 'supportMate', label: 'Support mate' },
  { id: 'swallowtailMate', label: 'Swallowtail mate' },
  { id: 'triangulation', label: 'Triangulation' },
  { id: 'underPromotion', label: 'Under promotion' },
  { id: 'vukovicMate', label: 'Vukovic mate' },
  { id: 'winning', label: 'Winning' },
  { id: 'xRayAttack', label: 'X-ray attack' },
  { id: 'zugzwang', label: 'Zugzwang' },
];
