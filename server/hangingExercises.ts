// Exercise generation for the "Don't hang your pieces" drill. Positions come
// from Lichess puzzle batches (fetched once per generation action) and the
// answers stay on the server so the client never receives them.
import { Chess, type Move, type PieceSymbol, type Square } from 'chess.js';
import type { HangingAnswer, HangingColor, HangingExerciseType, HangingPrompt } from '../shared/hanging.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { shuffle } from './internal.ts';
import { fetchPuzzleBatch, upsertPuzzlePayloads, type PuzzlePayload } from './lichessPuzzleBatch.ts';

export interface GeneratedExercise {
  type: HangingExerciseType;
  fen: string;
  payload: HangingPrompt;
  answer: HangingAnswer;
  puzzleRating?: number;
  puzzleDeviation?: number;
  sourcePuzzleId: string;
  sourcePuzzlePayload: PuzzlePayload;
}

interface PuzzleLike {
  id: string;
  fen: string;
  moves: string;
  rating: number;
  ratingDeviation: number;
}

const PIECE_VALUES: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

const parseFen = (fen: string): Chess | undefined => {
  try {
    return new Chess(fen);
  } catch {
    return undefined;
  }
};

const parseUci = (uci: string): { from: Square; to: Square; promotion?: string } | undefined => {
  const match = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(uci);
  if (!match) return undefined;
  return {
    from: match[1] as Square,
    to: match[2] as Square,
    ...(match[3] ? { promotion: match[3] } : {}),
  };
};

/**
 * Static exchange evaluation of one capture: the value of the captured piece
 * minus the opponent's best recapture continuation (they may decline, so the
 * continuation is never negative for them).
 */
export const seeCapture = (game: Chess, from: Square, to: Square, depth = 8): number => {
  const target = game.get(to);
  const capturedValue = target ? PIECE_VALUES[target.type] : 0;
  // A promotion capture (or any capture that leaves a pawn on the last rank)
  // needs a promotion piece; the exact piece barely matters for SEE.
  game.move({ from, to, promotion: 'q' });
  let bestReply = 0;
  if (depth > 0) {
    for (const reply of game.moves({ verbose: true })) {
      if (reply.to !== to) continue;
      bestReply = Math.max(bestReply, seeCapture(game, reply.from, reply.to, depth - 1));
    }
  }
  game.undo();
  return capturedValue - Math.max(0, bestReply);
};

interface BlunderCandidate {
  san: string;
  blunderUci: string;
  refutationUci: string;
  gain: number;
}

type BuiltExercise = Omit<GeneratedExercise, 'sourcePuzzleId' | 'sourcePuzzlePayload'>;

/**
 * Finds a quiet move that hangs a piece: after it the opponent has a unique
 * winning capture that was not available before the move.
 */
export const oneMoveBlunderFromFen = (fen: string): BuiltExercise | undefined => {
  const game = parseFen(fen);
  if (!game || game.isCheck() || game.isGameOver()) return undefined;
  if (game.moves().length < 5) return undefined;

  const candidates: BlunderCandidate[] = [];
  for (const move of game.moves({ verbose: true })) {
    if (move.promotion) continue;
    game.move({ from: move.from, to: move.to });
    // Avoid mate/stalemate and checking moves: the drill is about hanging
    // material, not about tactics.
    if (game.isGameOver() || game.isCheck()) {
      game.undo();
      continue;
    }
    const scored: { move: Move; see: number }[] = game
      .moves({ verbose: true })
      .filter(reply => reply.captured !== undefined)
      .map(reply => ({ move: reply, see: seeCapture(game, reply.from, reply.to) }))
      .sort((a, b) => b.see - a.see);
    const best = scored[0];
    const second = scored[1];
    const unique = !second || second.see < best.see;
    // A promoting refutation cannot be reproduced by the board UI without a
    // promotion picker, so only keep plain captures.
    if (best && best.see >= 1 && unique && !best.move.promotion) {
      const before = new Chess(fen);
      let legalBefore = true;
      try {
        before.move({ from: best.move.from, to: best.move.to });
      } catch {
        legalBefore = false;
      }
      if (!legalBefore) {
        candidates.push({
          san: move.san,
          blunderUci: move.from + move.to,
          refutationUci: best.move.from + best.move.to + (best.move.promotion ?? ''),
          gain: best.see,
        });
      }
    }
    game.undo();
  }

  const top = candidates.sort((a, b) => b.gain - a.gain).slice(0, 3);
  const picked = top[Math.floor(Math.random() * top.length)];
  if (!picked) return undefined;
  return {
    type: 'oneMoveBlunder',
    fen,
    payload: { kind: 'oneMoveBlunder', san: picked.san },
    answer: { kind: 'moves', moves: [picked.blunderUci, picked.refutationUci] },
  };
};

/**
 * Replays the shown part of a puzzle line and asks for its last move: the
 * winning capture (or mate) that punishes the hanging piece.
 */
export const variationBlunderFromFen = (
  fen: string,
  movesUci: string,
  _desiredPlies: number,
): BuiltExercise | undefined => {
  const tokens = movesUci.split(' ').filter(Boolean);
  // A Lichess puzzle move list starts with the opponent's setup move and ends
  // with the solver's move, so it has an even number of plies. The shown
  // prefix is therefore odd and ends with the opponent's reply.
  if (tokens.length < 4 || tokens.length > 8 || tokens.length % 2 !== 0) return undefined;
  const shown = tokens.slice(0, -1);
  const answerUci = tokens[tokens.length - 1];

  const game = parseFen(fen);
  if (!game) return undefined;

  const lineSan: string[] = [];
  for (let i = 0; i < shown.length; i++) {
    const parsed = parseUci(shown[i]);
    if (!parsed) return undefined;
    const moveNumber = game.moveNumber();
    const turn = game.turn();
    let move: Move;
    try {
      move = game.move(parsed);
    } catch {
      return undefined;
    }
    if (turn === 'w') lineSan.push(`${moveNumber}. ${move.san}`);
    else if (i === 0) lineSan.push(`${moveNumber}... ${move.san}`);
    else lineSan.push(move.san);
  }

  const answer = parseUci(answerUci);
  if (!answer) return undefined;
  const legal = game
    .moves({ verbose: true })
    .filter(reply => reply.from === answer.from && reply.to === answer.to);
  if (!legal.length) return undefined;
  const answerMove = legal.find(reply => reply.promotion === (answer.promotion ?? 'q')) ?? legal[0];

  const winningColor: HangingColor = game.turn() === 'w' ? 'white' : 'black';
  const see = answerMove.captured !== undefined ? seeCapture(game, answer.from, answer.to) : 0;
  try {
    game.move(
      answerMove.promotion
        ? { from: answer.from, to: answer.to, promotion: answerMove.promotion }
        : { from: answer.from, to: answer.to },
    );
  } catch {
    return undefined;
  }
  const mate = game.isCheckmate();
  if (!mate && !(answerMove.captured !== undefined && see > 0)) return undefined;

  return {
    type: 'variationBlunder',
    fen,
    payload: { kind: 'variationBlunder', lineSan, winningColor },
    answer: { kind: 'squares', squares: [answer.from, answer.to] },
  };
};

/**
 * Finds a color with 1-5 undefended non-pawn pieces (and at least one defended
 * one), so the drill is neither empty nor trivially "all pieces".
 */
export const loosePiecesFromFen = (fen: string): BuiltExercise | undefined => {
  const game = parseFen(fen);
  if (!game) return undefined;
  const colors: HangingColor[] = Math.random() < 0.5 ? ['white', 'black'] : ['black', 'white'];
  for (const color of colors) {
    const side = color === 'white' ? 'w' : 'b';
    const pieces: Square[] = [];
    for (const rank of game.board()) {
      for (const entry of rank) {
        if (entry && entry.color === side && entry.type !== 'p' && entry.type !== 'k')
          pieces.push(entry.square);
      }
    }
    if (!pieces.length) continue;
    const loose = pieces.filter(square => game.attackers(square, side).length === 0);
    if (loose.length >= 1 && loose.length <= 5 && loose.length < pieces.length) {
      return {
        type: 'loosePieces',
        fen,
        payload: { kind: 'loosePieces', color },
        answer: { kind: 'squares', squares: loose },
      };
    }
  }
  return undefined;
};

const buildExercise = (
  puzzle: PuzzleLike,
  type: HangingExerciseType,
  desiredPlies: number,
): BuiltExercise | undefined => {
  if (type === 'variationBlunder') return variationBlunderFromFen(puzzle.fen, puzzle.moves, desiredPlies);
  return type === 'oneMoveBlunder' ? oneMoveBlunderFromFen(puzzle.fen) : loosePiecesFromFen(puzzle.fen);
};

/**
 * Builds an exercise of the requested type from pre-fetched puzzle payloads.
 * No database reads and no network calls.
 */
export const generateExerciseFromPuzzles = (
  puzzles: PuzzlePayload[],
  type: HangingExerciseType,
  desiredPlies?: number,
): GeneratedExercise | undefined => {
  const wanted = desiredPlies ?? 3;
  let best: { exercise: GeneratedExercise; distance: number } | undefined;
  const shuffled = shuffle(puzzles);
  for (const puzzle of shuffled) {
    if (type === 'variationBlunder') {
      const exercise = variationBlunderFromFen(puzzle.fen, puzzle.moves, wanted);
      if (!exercise) continue;
      const ratedExercise: GeneratedExercise = {
        ...exercise,
        puzzleRating: puzzle.rating,
        puzzleDeviation: puzzle.ratingDeviation,
        sourcePuzzleId: puzzle.id,
        sourcePuzzlePayload: puzzle,
      };
      const shownLength = puzzle.moves.split(' ').filter(Boolean).length - 1;
      const distance = Math.abs(shownLength - wanted);
      if (!best || distance < best.distance) best = { exercise: ratedExercise, distance };
      if (distance === 0) return ratedExercise;
      continue;
    }
    const exercise = buildExercise(puzzle, type, wanted);
    if (exercise)
      return {
        ...exercise,
        puzzleRating: puzzle.rating,
        puzzleDeviation: puzzle.ratingDeviation,
        sourcePuzzleId: puzzle.id,
        sourcePuzzlePayload: puzzle,
      };
  }
  return best?.exercise;
};

/**
 * Fetches one Lichess batch (single request) and builds an exercise. The batch
 * is requested once per generation action; the full nb is requested in that
 * single call.
 */
export const generateExercise = async (
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: typeof fetch,
  type: HangingExerciseType,
  desiredPlies?: number,
  nb = 10,
): Promise<GeneratedExercise | undefined> => {
  const puzzles = await fetchPuzzleBatch(db, config, userId, fetchImpl, {
    angle: 'mix',
    nb: Math.max(1, Math.min(50, Math.floor(nb))),
    difficulty: 'normal',
  });
  if (!puzzles.length) return undefined;
  await upsertPuzzlePayloads(db, puzzles);
  return generateExerciseFromPuzzles(puzzles, type, desiredPlies);
};
