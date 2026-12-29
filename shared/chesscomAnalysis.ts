import { Chess } from 'chess.js';

export type MoveClassification =
  | 'brilliant'
  | 'sharp'
  | 'best'
  | 'good'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder';

export interface EngineEval {
  /** Centipawns from side-to-move perspective. */
  cp: number | null;
  /** Mate in N from side-to-move perspective (positive = side to move mates). */
  mate: number | null;
  /** Engine best move in UCI, or null when unavailable. */
  bestUci: string | null;
}

export interface MoveAnalysis {
  ply: number;
  san: string;
  uci: string;
  fenBefore: string;
  fenAfter: string;
  /** Evaluation after played move, white perspective (centipawns). */
  evalCp: number | null;
  /** Mate after played move, white perspective (+ means white mates). */
  mate: number | null;
  bestUci: string | null;
  /** Evaluation of engine best move, white perspective. */
  bestEvalCp: number | null;
  bestMate: number | null;
  classification: MoveClassification;
  /** Mover's win% loss (0..100). */
  winLoss: number;
  keyMoment: boolean;
}

export interface SideSummary {
  brilliant: number;
  sharp: number;
  best: number;
  good: number;
  inaccuracy: number;
  mistake: number;
  blunder: number;
}

export interface GameAnalysisSummary {
  accuracyWhite: number;
  accuracyBlack: number;
  white: SideSummary;
  black: SideSummary;
}

export interface ChessComGameAnalysis {
  gameId: string;
  engine: string;
  depth: number;
  analyzedAt: number;
  summary: GameAnalysisSummary;
  moves: MoveAnalysis[];
}

export interface ChessComAnalysisResponse {
  analysis: ChessComGameAnalysis | null;
}

export interface SaveChessComAnalysisRequest {
  engine: string;
  depth: number;
  moves: MoveAnalysis[];
  summary: GameAnalysisSummary;
}

export interface ChessComTrainerPosition {
  gameId: string;
  ply: number;
  fen: string;
  sideToMove: 'w' | 'b';
}

export interface ChessComTrainerPositionResponse {
  position: ChessComTrainerPosition | null;
}

export interface ChessComTrainerAnswerRequest {
  gameId: string;
  ply: number;
  move: string;
}

export interface ChessComTrainerAnswerResponse {
  correct: boolean;
}

export interface ChessComTrainerRevealResponse {
  san: string;
  uci: string;
}

export interface ChessComGameDetail {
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

// Lichess win% formula: https://lichess.org/page/accuracy
export const winPercentFromCp = (cp: number): number => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);

export const winPercentWhite = (cpWhite: number | null, mateWhite: number | null): number => {
  if (mateWhite !== null) {
    if (mateWhite > 0) return 100;
    if (mateWhite < 0) return 0;
    return 50;
  }
  return winPercentFromCp(cpWhite ?? 0);
};

export const toWhitePerspective = (
  evalSide: EngineEval,
  sideToMove: 'w' | 'b',
): { cp: number | null; mate: number | null } => {
  const sign = sideToMove === 'w' ? 1 : -1;
  return {
    cp: evalSide.cp === null ? null : evalSide.cp * sign,
    mate: evalSide.mate === null ? null : evalSide.mate * sign,
  };
};

export const classifyWinLoss = (winLoss: number): MoveClassification => {
  // Win% loss thresholds (Lichess-style): inaccuracy 2, mistake 5, blunder 10.
  if (winLoss >= 10) return 'blunder';
  if (winLoss >= 5) return 'mistake';
  if (winLoss >= 2) return 'inaccuracy';
  return 'good';
};

export const isKeyMoment = (classification: MoveClassification, winLoss: number): boolean =>
  classification === 'brilliant' ||
  classification === 'blunder' ||
  classification === 'mistake' ||
  winLoss >= 15;

const emptySide = (): SideSummary => ({
  brilliant: 0,
  sharp: 0,
  best: 0,
  good: 0,
  inaccuracy: 0,
  mistake: 0,
  blunder: 0,
});

const PIECE_VALUES: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 99 };

const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v));

export const computeAccuracy = (winLosses: number[]): number => {
  if (winLosses.length === 0) return 100;
  // Lichess-style accuracy approximation:
  // accuracy = 103.1668 * exp(-0.04354 * avgWinLoss) - 3.1669, clamped to [0, 100].
  // We use per-move mean of win% loss.
  const avg = winLosses.reduce((a, b) => a + b, 0) / winLosses.length;
  const raw = 103.1668 * Math.exp(-0.04354 * avg) - 3.1669;
  return Math.round(clamp(raw, 0, 100) * 10) / 10;
};

const isSameUci = (a: string | null, b: string): boolean => a !== null && a.toLowerCase() === b.toLowerCase();

export const analyzePgnMoves = (
  pgn: string,
  evals: EngineEval[],
  _depth: number,
): { moves: MoveAnalysis[]; summary: GameAnalysisSummary } => {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const history = chess.history({ verbose: true });
  // Games can start from a custom position (SetUp/FEN headers).
  const startFen = chess.header().FEN;
  const replay = startFen ? new Chess(startFen) : new Chess();
  const fensBefore: string[] = [];
  const fensAfter: string[] = [];
  const sans: string[] = [];
  const ucis: string[] = [];
  const movers: Array<'w' | 'b'> = [];
  const givesCheck: boolean[] = [];
  const capturedValues: number[] = [];
  const movedValues: number[] = [];
  const capturableAfter: boolean[] = [];

  for (const move of history) {
    fensBefore.push(replay.fen());
    movers.push(replay.turn());
    const played = replay.move({ from: move.from, to: move.to, promotion: move.promotion });
    if (!played) throw new Error(`Invalid move in PGN at ply ${sans.length + 1}`);
    sans.push(played.san);
    ucis.push(played.from + played.to + (played.promotion ?? ''));
    fensAfter.push(replay.fen());

    // Features used for brilliant/sharp detection (Lichess-style heuristics).
    givesCheck.push(replay.isCheck());
    capturedValues.push(played.captured ? (PIECE_VALUES[played.captured] ?? 0) : 0);
    movedValues.push(PIECE_VALUES[played.promotion ?? played.piece] ?? 0);
    capturableAfter.push(
      replay.moves({ verbose: true }).some(reply => reply.to === played.to && Boolean(reply.captured)),
    );
  }

  const needed = history.length + 1;
  if (evals.length < needed) {
    throw new Error(`Expected ${needed} evaluations, got ${evals.length}`);
  }

  const whiteLosses: number[] = [];
  const blackLosses: number[] = [];
  const white = emptySide();
  const black = emptySide();
  const moves: MoveAnalysis[] = [];

  for (let i = 0; i < history.length; i++) {
    const mover = movers[i]!;
    const before = evals[i]!;
    const after = evals[i + 1]!;
    const bestWhite = toWhitePerspective(before, mover);
    const actualWhite = toWhitePerspective(after, mover === 'w' ? 'b' : 'w');

    // If played move is engine best move, treat as zero loss.
    const playedUci = ucis[i]!;
    const playedIsBest = isSameUci(before.bestUci, playedUci);
    let winLoss = 0;
    if (!playedIsBest) {
      const bestWin = winPercentWhite(bestWhite.cp, bestWhite.mate);
      const actualWin = winPercentWhite(actualWhite.cp, actualWhite.mate);
      winLoss = mover === 'w' ? bestWin - actualWin : actualWin - bestWin;
      winLoss = Math.max(0, Math.round(winLoss * 10) / 10);
    }

    let classification: MoveClassification;
    if (playedIsBest) {
      const moverWinning =
        mover === 'w'
          ? (actualWhite.mate !== null && actualWhite.mate > 0) ||
            (actualWhite.cp !== null && actualWhite.cp >= 150)
          : (actualWhite.mate !== null && actualWhite.mate < 0) ||
            (actualWhite.cp !== null && actualWhite.cp <= -150);
      const isSacrifice = capturableAfter[i] === true && (movedValues[i] ?? 0) >= 3;
      const isForcing = givesCheck[i] === true || (capturedValues[i] ?? 0) >= 3 || ucis[i]!.length > 4;
      if (isSacrifice && moverWinning) classification = 'brilliant';
      else if (isForcing) classification = 'sharp';
      else classification = 'best';
    } else {
      classification = classifyWinLoss(winLoss);
    }
    const key = isKeyMoment(classification, winLoss);

    const bucket = mover === 'w' ? white : black;
    bucket[classification]++;
    (mover === 'w' ? whiteLosses : blackLosses).push(winLoss);

    moves.push({
      ply: i + 1,
      san: sans[i]!,
      uci: playedUci,
      fenBefore: fensBefore[i]!,
      fenAfter: fensAfter[i]!,
      evalCp: actualWhite.cp === null ? null : Math.round(actualWhite.cp),
      mate: actualWhite.mate,
      bestUci: before.bestUci,
      bestEvalCp: bestWhite.cp === null ? null : Math.round(bestWhite.cp),
      bestMate: bestWhite.mate,
      classification,
      winLoss,
      keyMoment: key,
    });
  }

  return {
    moves,
    summary: {
      accuracyWhite: computeAccuracy(whiteLosses),
      accuracyBlack: computeAccuracy(blackLosses),
      white,
      black,
    },
  };
};
