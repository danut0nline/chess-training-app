import { Chess, type Move, type Square } from 'chess.js';

export type MoveResult = 'illegal' | 'wrong' | 'correct' | 'solved';

export interface UciMove {
  from: string;
  to: string;
  promotion?: string;
}

export interface PuzzleSolutionPly {
  color: 'w' | 'b';
  from: string;
  to: string;
  san: string;
  fen: string;
  moveNumber: number;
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
// A single-move list means "player moves first" (no setup move), used for
// game-mistake puzzles where the position is already the player's turn.
export class PuzzleSession {
  readonly game: Chess;
  private readonly moves: string[];
  readonly initialFen: string;
  readonly setupMove?: { orig: string; dest: string; capture: boolean };
  private readonly solutionStartPly: number;
  private readonly playerFirst: boolean;
  private next = 0;
  private legalMovesCache?: { moveIndex: number; moves: Move[] };
  private solutionCache?: {
    fens: string[];
    sanByIndex: (string | undefined)[];
    plies: (PuzzleSolutionPly | undefined)[];
  };
  userMovesPlayed = 0;
  lastMove?: { orig: string; dest: string; capture: boolean };
  lastUserMove?: { orig: string; dest: string; capture: boolean };
  lastUserFen?: string;
  lastOpponentMove?: { orig: string; dest: string; capture: boolean };
  lastOpponentFen?: string;
  lastWrongMove?: { orig: string; dest: string; capture: boolean };
  lastWrongFen?: string;

  constructor(fen: string, moves: string) {
    this.game = new Chess(fen);
    this.initialFen = fen;
    this.moves = moves.split(' ').filter(Boolean);
    this.playerFirst = this.moves.length === 1;
    if (!this.playerFirst) {
      this.applyOpponentMove();
      if (this.lastMove) this.setupMove = { ...this.lastMove };
    }
    this.solutionStartPly = this.next;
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

  nextUserMove = (): UciMove | undefined => {
    const uci = this.moves[this.next];
    return uci ? parseUci(uci) : undefined;
  };

  dests = (): Map<string, string[]> => {
    const map = new Map<string, string[]>();
    for (const move of this.legalMoves()) {
      const dests = map.get(move.from) ?? [];
      if (!dests.includes(move.to)) dests.push(move.to);
      map.set(move.from, dests);
    }
    return map;
  };

  // The legal moves only change when a move is applied (or undone), which
  // always leaves the session at a different move index, so the index is a
  // safe cache key. Recomputing the verbose list on every render is costly.
  legalMoves = (): Move[] => {
    if (this.legalMovesCache?.moveIndex !== this.next) {
      this.legalMovesCache = {
        moveIndex: this.next,
        moves: this.game.moves({ verbose: true }) as Move[],
      };
    }
    return this.legalMovesCache.moves;
  };

  play = (from: string, to: string, promotion?: string): MoveResult => {
    this.lastUserFen = undefined;
    this.lastOpponentMove = undefined;
    this.lastOpponentFen = undefined;
    this.lastWrongMove = undefined;
    this.lastWrongFen = undefined;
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
      this.lastWrongMove = { orig: from, dest: to, capture };
      this.lastWrongFen = this.game.fen();
      this.game.undo();
      return 'wrong';
    }
    this.userMovesPlayed++;
    this.lastUserMove = { orig: from, dest: to, capture };
    this.lastMove = this.lastUserMove;
    this.lastUserFen = this.game.fen();
    this.next++;
    if (this.next >= this.moves.length) return 'solved';
    this.applyOpponentMove();
    if (this.lastMove) this.lastOpponentMove = { ...this.lastMove };
    this.lastOpponentFen = this.game.fen();
    return this.next >= this.moves.length ? 'solved' : 'correct';
  };

  needsPromotion = (from: string, to: string): boolean => {
    const piece = this.game.get(from as Square);
    return piece?.type === 'p' && (to[1] === '1' || to[1] === '8');
  };

  // The UCI moves the user has played so far. Sent to the server so the result
  // can be verified against the puzzle solution (SEC-16).
  playedUserMoves = (): string[] => {
    const played: string[] = [];
    const start = this.playerFirst ? 0 : 1;
    for (let i = start; i < this.next; i += 2) played.push(this.moves[i]);
    return played;
  };

  // Replays the solution once per session (the move list never changes) and
  // records the FEN after every ply plus the SAN of the user's moves.
  private replaySolution = (): {
    fens: string[];
    sanByIndex: (string | undefined)[];
    plies: (PuzzleSolutionPly | undefined)[];
  } => {
    if (this.solutionCache) return this.solutionCache;
    const game = new Chess(this.initialFen);
    const fens = [game.fen()];
    const sanByIndex: (string | undefined)[] = [];
    const plies: (PuzzleSolutionPly | undefined)[] = [];
    const [, initialTurn, , , , fullmoveField] = this.initialFen.split(' ');
    const initialMoveNumber = Number(fullmoveField) || 1;
    this.moves.forEach((uci, i) => {
      try {
        const move = game.move(parseUci(uci));
        const isUserMove = this.playerFirst ? i % 2 === 0 : i % 2 === 1;
        if (isUserMove) sanByIndex[i] = move.san;
        plies.push({
          color: move.color,
          from: move.from,
          to: move.to,
          san: move.san,
          fen: game.fen(),
          moveNumber: initialMoveNumber + Math.floor((i + (initialTurn === 'b' ? 1 : 0)) / 2),
        });
      } catch {
        // Keep replaying from the last valid position.
        plies.push(undefined);
      }
      fens.push(game.fen());
    });
    this.solutionCache = { fens, sanByIndex, plies };
    return this.solutionCache;
  };

  // SAN of the user's moves in the solution, for the "show solution" option.
  solutionSan = (): string[] =>
    this.replaySolution().sanByIndex.filter((san): san is string => san !== undefined);

  // The first puzzle move is the opponent's setup move, already applied by the
  // constructor. Return the line from the displayed puzzle position onward.
  solutionLine = (): PuzzleSolutionPly[] =>
    this.replaySolution()
      .plies.slice(this.solutionStartPly)
      .filter((ply): ply is PuzzleSolutionPly => ply !== undefined);

  solutionStartFen = (): string => this.solutionFen(this.solutionStartPly);

  // FEN of the solution, optionally at a given move index (0 is the start).
  solutionFen = (moveIndex = this.moves.length): string => {
    const { fens } = this.replaySolution();
    return fens[Math.max(0, Math.min(moveIndex, fens.length - 1))];
  };
}
