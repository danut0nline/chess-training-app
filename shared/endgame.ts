import { Chess, validateFen, type Square } from 'chess.js';

export const ENDGAME_MAX_PIECES = 7;
// Generous safety bound for submitted/replayed lines (plies). No product-facing move cap.
export const ENDGAME_MAX_ATTEMPT_MOVES = 512;
export type MaterialFamily = string;
export type GeneratedMaterialFamily = MaterialFamily;

const MATERIAL_PIECE_ORDER = 'QRBNP';

function generatedMaterialFamilies(): string[] {
  const families: string[] = [];
  const counts = Array.from({ length: MATERIAL_PIECE_ORDER.length * 2 }, () => 0);

  const addDistributions = (slot: number, remaining: number) => {
    if (slot === counts.length) {
      if (remaining !== 0) return;
      const white = `K${MATERIAL_PIECE_ORDER.split('')
        .map((piece, index) => piece.repeat(counts[index]!))
        .join('')}`;
      const black = `K${MATERIAL_PIECE_ORDER.split('')
        .map((piece, index) => piece.repeat(counts[index + MATERIAL_PIECE_ORDER.length]!))
        .join('')}`;
      families.push(`${white}v${black}`);
      return;
    }

    for (let count = 0; count <= remaining; count++) {
      counts[slot] = count;
      addDistributions(slot + 1, remaining - count);
    }
  };

  for (let extraPieces = 1; extraPieces <= ENDGAME_MAX_PIECES - 2; extraPieces++) {
    addDistributions(0, extraPieces);
  }

  return ['KPvK', 'KvKP', ...families.filter(family => family !== 'KPvK' && family !== 'KvKP')];
}

export const ENDGAME_GENERATED_MATERIAL_FAMILIES: readonly string[] =
  Object.freeze(generatedMaterialFamilies());
const generatedMaterialFamilySet = new Set(ENDGAME_GENERATED_MATERIAL_FAMILIES);

export function isGeneratedMaterialFamily(value: unknown): value is GeneratedMaterialFamily {
  return typeof value === 'string' && generatedMaterialFamilySet.has(value);
}

export function formatEndgameMaterialFamily(family: MaterialFamily): string {
  const [white, black] = family.split('v');
  const describeSide = (side: string): string => {
    const extras = MATERIAL_PIECE_ORDER.split('').flatMap(piece => {
      const count = [...side].filter(value => value === piece).length;
      if (count === 0) return [];
      const names: Record<string, [string, string]> = {
        Q: ['Queen', 'Queens'],
        R: ['Rook', 'Rooks'],
        B: ['Bishop', 'Bishops'],
        N: ['Knight', 'Knights'],
        P: ['Pawn', 'Pawns'],
      };
      return [count === 1 ? names[piece]![0] : `${count} ${names[piece]![1]}`];
    });
    return ['King', ...extras].join(' + ');
  };
  const pieces = family.replace('v', '').length;
  return `${family} — ${describeSide(white ?? '')} vs ${describeSide(black ?? '')} (${pieces} pieces)`;
}

const MAX_FEN_LENGTH = 128;

export type EndgameSide = 'white' | 'black';
export type EndgameObjective = 'win' | 'draw';
export type SyzygyWdl = -2 | -1 | 0 | 1 | 2;

/** Syzygy values are from the position's side-to-move perspective. */
export interface SyzygyResult {
  source: 'syzygy';
  wdl: SyzygyWdl;
  /** Signed distance to the next zeroing move, in plies. */
  dtz: number;
}

export interface EndgameSyzygyMove {
  uci: string;
  san: string;
  wdl: SyzygyWdl;
  dtz: number;
}

export interface EndgamePositionEvaluation extends SyzygyResult {
  bestMove: EndgameSyzygyMove | null;
  moves: EndgameSyzygyMove[];
}

/** Canonical, validated challenge data suitable for persistence and attempt checks. */
export interface EndgameChallenge {
  challengeId: string;
  materialFamily: MaterialFamily;
  normalizedFen: string;
  objective: EndgameObjective;
  sideToTrain: EndgameSide;
  tablebase: SyzygyResult;
}

export interface EndgameGenerationRequest {
  materialFamily: GeneratedMaterialFamily;
  objective: EndgameObjective;
  sideToTrain: EndgameSide;
}

export interface EndgameGenerationResponse {
  challenge: EndgameChallenge;
}

export type EndgameAttemptResult = 'solved' | 'failed' | 'abandoned';

export interface EndgameAttemptSubmission {
  id: string;
  challengeId: string;
  moves: string[];
  durationMs: number;
  abandoned: boolean;
}

export interface EndgameAttemptResponse {
  attemptId: string;
  result: EndgameAttemptResult;
  optimal: boolean;
  duplicate: boolean;
}

export interface EndgameFamilyProgress {
  materialFamily: GeneratedMaterialFamily;
  positionsAttempted: number;
  positionsSolved: number;
  attempts: number;
  solved: number;
}

export interface EndgameProgressBreakdown {
  materialFamily: GeneratedMaterialFamily;
  objective: EndgameObjective;
  positionsAttempted: number;
  positionsSolved: number;
  attempts: number;
  solved: number;
  solveRate: number;
  retainedAttempts: number;
  abandoned: number;
  abandonRate?: number;
  medianSolvedDurationMs?: number;
  solvedDurationSampleSize: number;
  medianSolvedTrainingMoveCount?: number;
  medianSolvedOptimalMoveCount?: number;
  moveComparisonSampleSize: number;
}

export interface EndgamePositionProgress {
  challenge: EndgameChallenge;
  attempts: number;
  solved: number;
  firstAttemptedAt: number;
  lastAttemptedAt: number;
  lastResult: EndgameAttemptResult;
}

export interface EndgameRecentAttempt {
  id: string;
  challenge: EndgameChallenge;
  result: EndgameAttemptResult;
  startedAt: number;
  durationMs: number;
  trainingMoveCount: number;
  optimalMoveCount?: number;
  moves: string[];
}

export interface EndgameProgressResponse {
  families: EndgameFamilyProgress[];
  breakdowns: EndgameProgressBreakdown[];
  positions: EndgamePositionProgress[];
  recentAttempts: EndgameRecentAttempt[];
}

export interface EndgameChallengeInput {
  materialFamily: MaterialFamily;
  fen: string;
  objective: EndgameObjective;
  sideToTrain: EndgameSide;
  tablebase: SyzygyResult;
}

export type EndgameValidationErrorCode =
  | 'invalid-input'
  | 'invalid-objective'
  | 'invalid-side'
  | 'invalid-fen'
  | 'illegal-position'
  | 'too-many-pieces'
  | 'material-family-mismatch'
  | 'invalid-tablebase-result'
  | 'objective-not-met';

export type EndgameValidationResult =
  | { ok: true; value: EndgameChallenge }
  | { ok: false; error: { code: EndgameValidationErrorCode; message: string } };

const PIECE_ORDER = 'QRBNP';
const WDL_VALUES = new Set<number>([-2, -1, 0, 1, 2]);

function failure(code: EndgameValidationErrorCode, message: string): EndgameValidationResult {
  return { ok: false, error: { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeFen(chess: Chess): string {
  const fields = chess.fen().split(' ');
  // The fullmove counter does not affect the position or Syzygy result.
  fields[5] = '1';
  return fields.join(' ');
}

function materialFamily(chess: Chess): MaterialFamily {
  const board = chess.board().flat();
  const sideMaterial = (color: 'w' | 'b'): string => {
    const pieces = board.filter(piece => piece?.color === color).map(piece => piece!.type.toUpperCase());
    return `K${[...PIECE_ORDER]
      .map(type => type.repeat(pieces.filter(piece => piece === type).length))
      .join('')}`;
  };
  return `${sideMaterial('w')}v${sideMaterial('b')}`;
}

function validCastlingState(chess: Chess, rights: string): boolean {
  if (rights === '-') return true;
  const requiredPieces: Record<string, { king: Square; rook: Square; color: 'w' | 'b' }> = {
    K: { king: 'e1', rook: 'h1', color: 'w' },
    Q: { king: 'e1', rook: 'a1', color: 'w' },
    k: { king: 'e8', rook: 'h8', color: 'b' },
    q: { king: 'e8', rook: 'a8', color: 'b' },
  };
  return [...rights].every(right => {
    const required = requiredPieces[right];
    if (!required) return false;
    return (
      chess.get(required.king)?.type === 'k' &&
      chess.get(required.king)?.color === required.color &&
      chess.get(required.rook)?.type === 'r' &&
      chess.get(required.rook)?.color === required.color
    );
  });
}

function validEnPassantState(chess: Chess, square: string, turn: 'w' | 'b', halfmoveClock: number): boolean {
  if (square === '-') return true;
  const file = square[0]!;
  const target = square as Square;
  const pawnSquare = `${file}${turn === 'b' ? '4' : '5'}` as Square;
  const originSquare = `${file}${turn === 'b' ? '2' : '7'}` as Square;
  const pawnColor = turn === 'b' ? 'w' : 'b';
  const pawn = chess.get(pawnSquare);
  return (
    halfmoveClock === 0 &&
    chess.get(target) === undefined &&
    pawn?.type === 'p' &&
    pawn.color === pawnColor &&
    chess.get(originSquare) === undefined
  );
}

function isObjectiveMet(objective: EndgameObjective, wdl: SyzygyWdl): boolean {
  if (objective === 'win') return wdl === 2;
  // Syzygy WDL -1/0/+1 are draws under the 50-move rule.
  return wdl >= -1 && wdl <= 1;
}

function challengeId(
  family: MaterialFamily,
  fen: string,
  objective: EndgameObjective,
  side: EndgameSide,
): string {
  return `eg1:${encodeURIComponent(family)}:${objective}:${side}:${encodeURIComponent(fen)}`;
}

/**
 * Validate and canonicalize an endgame challenge contract.
 *
 * This validates chess position state, the seven-piece MVP limit and Syzygy
 * metadata. It does not generate positions or query a tablebase.
 */
export function validateEndgameChallenge(input: unknown): EndgameValidationResult {
  if (!isRecord(input)) {
    return failure('invalid-input', 'Challenge must be an object.');
  }

  const { materialFamily: family, fen, objective, sideToTrain, tablebase } = input;

  if (objective !== 'win' && objective !== 'draw') {
    return failure('invalid-objective', 'Objective must be "win" or "draw".');
  }
  if (sideToTrain !== 'white' && sideToTrain !== 'black') {
    return failure('invalid-side', 'Side to train must be "white" or "black".');
  }
  if (typeof fen !== 'string' || fen.length === 0) {
    return failure('invalid-fen', 'FEN must be a non-empty string.');
  }
  if (fen.length > MAX_FEN_LENGTH) {
    return failure('invalid-fen', `FEN must not exceed ${MAX_FEN_LENGTH} characters.`);
  }

  const fenValidation = validateFen(fen);
  if (!fenValidation.ok) {
    return failure('invalid-fen', fenValidation.error ?? 'FEN is invalid.');
  }
  const fenFields = fen.trim().split(/\s+/);
  const castlingRights = fenFields[2];
  const enPassantSquare = fenFields[3];
  const halfmoveField = fenFields[4];
  const fullmoveField = fenFields[5];
  if (
    fenFields.length !== 6 ||
    !/^(?:-|K?Q?k?q?)$/.test(castlingRights ?? '') ||
    castlingRights === '' ||
    !/^(?:0|[1-9]\d*)$/.test(halfmoveField ?? '') ||
    !/^[1-9]\d*$/.test(fullmoveField ?? '') ||
    !Number.isSafeInteger(Number(halfmoveField)) ||
    !Number.isSafeInteger(Number(fullmoveField))
  ) {
    return failure('invalid-fen', 'FEN fields must use canonical castling and move-counter syntax.');
  }

  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'FEN could not be parsed.';
    return failure('invalid-fen', message);
  }

  const board = chess.board();
  const whiteKings: Square[] = board.flatMap((rank, rankIndex) =>
    rank.flatMap((piece, fileIndex) =>
      piece?.type === 'k' && piece.color === 'w'
        ? [`${String.fromCharCode(97 + fileIndex)}${8 - rankIndex}` as Square]
        : [],
    ),
  );
  const blackKings: Square[] = board.flatMap((rank, rankIndex) =>
    rank.flatMap((piece, fileIndex) =>
      piece?.type === 'k' && piece.color === 'b'
        ? [`${String.fromCharCode(97 + fileIndex)}${8 - rankIndex}` as Square]
        : [],
    ),
  );
  if (whiteKings.length !== 1 || blackKings.length !== 1) {
    return failure('illegal-position', 'Position must contain exactly one king per side.');
  }

  const turn = chess.turn();
  if (!validCastlingState(chess, castlingRights!)) {
    return failure(
      'illegal-position',
      'FEN castling rights require the matching king and rook on their home squares.',
    );
  }
  if (!validEnPassantState(chess, enPassantSquare!, turn, Number(halfmoveField))) {
    return failure('illegal-position', 'FEN en-passant state must match the preceding two-square pawn move.');
  }
  const notToMoveKing = turn === 'w' ? blackKings[0]! : whiteKings[0]!;
  if (chess.isAttacked(notToMoveKing, turn)) {
    return failure('illegal-position', 'The side that is not to move cannot already be in check.');
  }

  const pieceCount = board.flat().filter(piece => piece !== null).length;
  if (pieceCount > ENDGAME_MAX_PIECES) {
    return failure(
      'too-many-pieces',
      `Position has ${pieceCount} pieces; the MVP limit is ${ENDGAME_MAX_PIECES}.`,
    );
  }

  const actualFamily = materialFamily(chess);
  if (typeof family !== 'string' || family !== actualFamily) {
    return failure(
      'material-family-mismatch',
      `Material family must match the position; expected "${actualFamily}".`,
    );
  }

  const fenSide = turn === 'w' ? 'white' : 'black';
  if (sideToTrain !== fenSide) {
    return failure('invalid-side', 'Side to train must match the side to move in the FEN.');
  }

  if (
    !isRecord(tablebase) ||
    tablebase.source !== 'syzygy' ||
    typeof tablebase.wdl !== 'number' ||
    !WDL_VALUES.has(tablebase.wdl) ||
    typeof tablebase.dtz !== 'number' ||
    !Number.isSafeInteger(tablebase.dtz)
  ) {
    return failure(
      'invalid-tablebase-result',
      'Tablebase result must contain source "syzygy", WDL -2 through 2, and an integer DTZ.',
    );
  }

  const wdl = tablebase.wdl as SyzygyWdl;
  if (!isObjectiveMet(objective, wdl)) {
    return failure('objective-not-met', `Syzygy WDL ${wdl} does not meet the "${objective}" objective.`);
  }

  const normalizedFen = normalizeFen(chess);
  return {
    ok: true,
    value: {
      challengeId: challengeId(actualFamily, normalizedFen, objective, sideToTrain),
      materialFamily: actualFamily,
      normalizedFen,
      objective,
      sideToTrain,
      tablebase: {
        source: 'syzygy',
        wdl,
        dtz: tablebase.dtz,
      },
    },
  };
}
