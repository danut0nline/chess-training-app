import { Chess, type Move, type Square } from 'chess.js';

export type MoveResult = 'illegal' | 'wrong' | 'correct' | 'solved';

export interface UciMove {
  from: string;
  to: string;
  promotion?: string;
}

export const parseUci = (uci: string): UciMove => ({
  from: uci.slice(0, 2),
  to: uci.slice(2, 4),
  ...(uci[4] ? { promotion: uci[4] } : {}),
});

const isCaptureMove = (game: Chess, from: string, to: string): boolean => {
  const target = game.get(to as Square);
  if (target) return true;
  const piece = game.get(from as Square);
  return piece?.type === 'p' && from[0] !== to[0];
};

// A Lichess puzzle's move list starts with the opponent's setup move, then
// alternates user move / opponent reply, and ends with the user's move.
export class PuzzleSession {
  readonly game: Chess;
  private readonly moves: string[];
  private readonly initialFen: string;
  private next = 0;
  userMovesPlayed = 0;
  lastMove?: { orig: string; dest: string; capture: boolean };
  lastUserMove?: { orig: string; dest: string; capture: boolean };

  constructor(fen: string, moves: string) {
    this.game = new Chess(fen);
    this.initialFen = fen;
    this.moves = moves.split(' ').filter(Boolean);
    this.applyOpponentMove();
  }

  private applyOpponentMove() {
    const uci = this.moves[this.next];
    if (!uci) return;
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const capture = isCaptureMove(this.game, from, to);
    try {
      this.game.move(parseUci(uci));
    } catch {
      return;
    }
    this.lastMove = { orig: from, dest: to, capture };
    this.next++;
  }

  fen = () => this.game.fen();

  orientation = (): 'white' | 'black' => (this.game.turn() === 'w' ? 'white' : 'black');

  turn = () => this.game.turn();

  dests = (): Map<string, string[]> => {
    const map = new Map<string, string[]>();
    for (const move of this.game.moves({ verbose: true }) as Move[]) {
      const dests = map.get(move.from) ?? [];
      if (!dests.includes(move.to)) dests.push(move.to);
      map.set(move.from, dests);
    }
    return map;
  };

  play = (from: string, to: string, promotion?: string): MoveResult => {
    const expected = this.moves[this.next];
    if (!expected) return 'solved';
    const capture = isCaptureMove(this.game, from, to);
    try {
      this.game.move({ from, to, ...(promotion ? { promotion } : {}) });
    } catch {
      return 'illegal';
    }
    const uci = from + to + (promotion ?? '');
    if (uci !== expected) {
      this.game.undo();
      return 'wrong';
    }
    this.userMovesPlayed++;
    this.lastUserMove = { orig: from, dest: to, capture };
    this.lastMove = this.lastUserMove;
    this.next++;
    if (this.next >= this.moves.length) return 'solved';
    this.applyOpponentMove();
    return this.next >= this.moves.length ? 'solved' : 'correct';
  };

  needsPromotion = (from: string, to: string): boolean => {
    const piece = this.game.get(from as Square);
    return piece?.type === 'p' && (to[1] === '1' || to[1] === '8');
  };

  // The UCI moves the user has played so far (odd-indexed solution moves up to
  // the current position). Sent to the server so the result can be verified
  // against the puzzle solution (SEC-16).
  playedUserMoves = (): string[] => {
    const played: string[] = [];
    for (let i = 1; i < this.next; i += 2) played.push(this.moves[i]);
    return played;
  };

  // SAN of the user's moves in the solution, for the "show solution" option.
  solutionSan = (): string[] => {
    const game = new Chess(this.initialFen);
    const out: string[] = [];
    this.moves.forEach((uci, i) => {
      try {
        const move = game.move(parseUci(uci));
        if (i % 2 === 1) out.push(move.san);
      } catch {
        // stop at the first move that does not replay
      }
    });
    return out;
  };

  solutionFen = (): string => {
    const game = new Chess(this.initialFen);
    this.moves.forEach(uci => {
      try {
        game.move(parseUci(uci));
      } catch {
        // Stop at the first move that does not replay.
      }
    });
    return game.fen();
  };
}
