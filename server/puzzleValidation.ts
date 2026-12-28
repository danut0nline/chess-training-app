// SEC-16: server-side verification that a client-reported puzzle result is
// consistent with the puzzle's solution. The client transmits the UCI moves it
// actually played, and the server checks them against the stored solution
// before persisting or submitting the attempt to Lichess.

// A Lichess puzzle's move list starts with the opponent's setup move, then
// alternates user move / opponent reply and ends with the user's move. The
// user's moves are therefore the odd-indexed entries.
// A single-move list means "player moves first" (game-mistake puzzle).
export const userMovesOfSolution = (solutionMoves: string): string[] => {
  const all = solutionMoves.split(' ').filter(Boolean);
  if (all.length === 1) return [all[0]];
  const moves: string[] = [];
  for (let i = 1; i < all.length; i += 2) moves.push(all[i]);
  return moves;
};

const MISMATCH = 'Attempt does not match the puzzle solution';

// Parses the client-reported `moves` field: a list of UCI move strings
// (4 characters, or 5 for a promotion). Returns undefined when invalid.
export const parsePlayedMoves = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const moves: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(entry)) return undefined;
    moves.push(entry);
  }
  return moves;
};

// Returns an error message when the claim is inconsistent with the solution,
// or undefined when the played moves are a valid prefix of the solution.
export const validatePlayedMoves = (
  solutionMoves: string,
  result: 'solved' | 'failed',
  playedMoves: string[],
  failedAtMove?: number,
): string | undefined => {
  const expected = userMovesOfSolution(solutionMoves);
  if (result === 'solved') {
    if (playedMoves.length !== expected.length) return MISMATCH;
    for (let i = 0; i < expected.length; i++) {
      if (playedMoves[i] !== expected[i]) return MISMATCH;
    }
    return undefined;
  }
  // A failure is a strict prefix of the solution followed by one wrong move.
  if (playedMoves.length >= expected.length) return MISMATCH;
  for (let i = 0; i < playedMoves.length; i++) {
    if (playedMoves[i] !== expected[i]) return MISMATCH;
  }
  if (failedAtMove !== undefined && failedAtMove !== playedMoves.length + 1) return MISMATCH;
  return undefined;
};
