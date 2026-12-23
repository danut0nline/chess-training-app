import { Chess } from 'chess.js';
import { ENDGAME_MAX_ATTEMPT_MOVES, type EndgameChallenge } from '../shared/endgame.ts';
import type { SyzygyQueryResult } from './syzygy.ts';

export type EndgameLineProbe = (fen: string) => Promise<SyzygyQueryResult>;

type LineChallenge = Pick<EndgameChallenge, 'normalizedFen' | 'sideToTrain' | 'objective'>;

/** Terminal outcome of the position for the trainee, matching attempt replay. */
export function terminalAttemptResult(
  chess: Chess,
  challenge: Pick<EndgameChallenge, 'sideToTrain' | 'objective'>,
): 'solved' | 'failed' | undefined {
  if (!chess.isGameOver()) return undefined;
  if (chess.isCheckmate()) {
    const winner = chess.turn() === 'w' ? 'black' : 'white';
    return winner === challenge.sideToTrain ? 'solved' : 'failed';
  }
  return chess.isDraw() && challenge.objective === 'draw' ? 'solved' : 'failed';
}

/**
 * Counts the trainee moves in the canonical Syzygy line, following the
 * tablebase's best move at every ply. Returns undefined unless that line
 * reaches a solved terminal within the attempt ply limit, so a stored value
 * always matches what an optimal attempt would record.
 */
export async function optimalTraineeMoveCount(
  challenge: LineChallenge,
  probe: EndgameLineProbe,
): Promise<number | undefined> {
  let game: Chess;
  try {
    game = new Chess(challenge.normalizedFen);
  } catch {
    return undefined;
  }
  const userTurn = challenge.sideToTrain === 'white' ? 'w' : 'b';
  let traineeMoves = 0;
  for (let ply = 0; ply < ENDGAME_MAX_ATTEMPT_MOVES; ply++) {
    const terminal = terminalAttemptResult(game, challenge);
    if (terminal) return terminal === 'solved' ? traineeMoves : undefined;
    const result = await probe(game.fen());
    if (result.kind !== 'supported' || !result.evaluation.bestMove) return undefined;
    if (game.turn() === userTurn) traineeMoves++;
    try {
      game.move(result.evaluation.bestMove.san);
    } catch {
      return undefined;
    }
  }
  return terminalAttemptResult(game, challenge) === 'solved' ? traineeMoves : undefined;
}
