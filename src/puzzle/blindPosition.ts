import { Chess } from 'chess.js';
import { parseUci } from './session';

export interface BlindPosition {
  fen: string;
  history: string[];
  turn: 'w' | 'b';
  moveNumber: number;
}

const positionKey = (fen: string): string => fen.split(' ').slice(0, 4).join(' ');

export const blindPositionFromPgn = (
  pgn: string,
  puzzleFen: string,
  setupMoveUci: string,
  hiddenPlies: number,
): BlindPosition => {
  const game = new Chess();
  game.loadPgn(pgn);
  const history = game.history({ verbose: true });
  const setupMove = parseUci(setupMoveUci);
  const isSetupMove = (move: (typeof history)[number]) =>
    move.from === setupMove.from &&
    move.to === setupMove.to &&
    (move.promotion ?? '') === (setupMove.promotion ?? '');
  let setupIndex = history.findIndex(move => move.before === puzzleFen && isSetupMove(move));
  if (setupIndex < 0) {
    const candidates = history.flatMap((move, index) =>
      positionKey(move.before) === positionKey(puzzleFen) && isSetupMove(move) ? [index] : [],
    );
    if (candidates.length === 1) setupIndex = candidates[0];
    else if (candidates.length > 1) throw new Error('The puzzle position is ambiguous in its Lichess game.');
  }
  if (setupIndex < 0) throw new Error('The puzzle position was not found in its Lichess game.');

  const puzzlePly = setupIndex + 1;
  const hidden = Number.isFinite(hiddenPlies) ? Math.max(0, Math.floor(hiddenPlies)) : 4;
  const visiblePly = Math.max(0, puzzlePly - hidden);
  const fen = visiblePly === 0 ? history[0]?.before : history[visiblePly - 1]?.after;
  if (!fen) throw new Error('The Lichess game has no position before this puzzle.');

  const fields = fen.split(' ');
  return {
    fen,
    history: history.slice(visiblePly, puzzlePly).map(move => move.san),
    turn: fields[1] === 'b' ? 'b' : 'w',
    moveNumber: Number(fields[5]) || 1,
  };
};
