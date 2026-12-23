import { describe, expect, it } from 'vitest';
import { validateEndgameChallenge, type EndgameChallengeInput } from '../endgame';

const winFixture: EndgameChallengeInput = {
  materialFamily: 'KQvK',
  fen: '7k/8/5KQ1/8/8/8/8/8 w - - 0 1',
  objective: 'win',
  sideToTrain: 'white',
  tablebase: { source: 'syzygy', wdl: 2, dtz: 1 },
};

const drawFixture: EndgameChallengeInput = {
  materialFamily: 'KBvK',
  fen: '7k/8/5K2/8/8/8/8/6B1 w - - 0 1',
  objective: 'draw',
  sideToTrain: 'white',
  tablebase: { source: 'syzygy', wdl: 0, dtz: 0 },
};

describe('endgame challenge contract', () => {
  it('accepts a valid Syzygy-backed win challenge', () => {
    const result = validateEndgameChallenge(winFixture);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.materialFamily).toBe('KQvK');
    expect(result.value.objective).toBe('win');
    expect(result.value.tablebase.wdl).toBe(2);
  });

  it('accepts a valid Syzygy-backed draw challenge', () => {
    const result = validateEndgameChallenge(drawFixture);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.materialFamily).toBe('KBvK');
    expect(result.value.objective).toBe('draw');
    expect(result.value.tablebase.wdl).toBe(0);
  });

  it.each([-1, 0, 1] as const)('maps WDL %s to a draw under the 50-move rule', wdl => {
    const result = validateEndgameChallenge({
      ...drawFixture,
      tablebase: { source: 'syzygy', wdl, dtz: 0 },
    });

    expect(result.ok).toBe(true);
  });

  it.each([-2, 2] as const)('rejects WDL %s for a draw objective', wdl => {
    const result = validateEndgameChallenge({
      ...drawFixture,
      tablebase: { source: 'syzygy', wdl, dtz: 0 },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'objective-not-met' },
    });
  });

  it('rejects a win objective without a Syzygy win', () => {
    const result = validateEndgameChallenge({
      ...winFixture,
      tablebase: { source: 'syzygy', wdl: 1, dtz: 1 },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'objective-not-met' },
    });
  });

  it('rejects malformed FEN syntax with a useful error', () => {
    const result = validateEndgameChallenge({ ...winFixture, fen: 'not a fen' });

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'invalid-fen' },
    });
  });

  it('rejects an oversized FEN before parsing it', () => {
    const result = validateEndgameChallenge({
      ...winFixture,
      fen: 'x'.repeat(129),
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'invalid-fen' },
    });
  });

  it('rejects a position where the side not to move is in check', () => {
    const result = validateEndgameChallenge({
      materialFamily: 'KvKR',
      fen: 'k7/4r3/8/8/8/8/8/4K3 b - - 0 1',
      objective: 'draw',
      sideToTrain: 'black',
      tablebase: { source: 'syzygy', wdl: 0, dtz: 0 },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'illegal-position' },
    });
  });

  it('rejects castling rights unsupported by the board', () => {
    const result = validateEndgameChallenge({
      ...winFixture,
      fen: '7k/8/5KQ1/8/8/8/8/8 w K - 0 1',
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'illegal-position' },
    });
  });

  it('rejects an en-passant square without a preceding pawn double move', () => {
    const result = validateEndgameChallenge({
      ...drawFixture,
      fen: '7k/8/5K2/8/8/8/8/6B1 w - e6 0 1',
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'illegal-position' },
    });
  });

  it('accepts a consistent en-passant target after a pawn double move', () => {
    const result = validateEndgameChallenge({
      materialFamily: 'KBPvK',
      fen: '7k/8/5K2/8/4P3/8/8/6B1 b - e3 0 1',
      objective: 'draw',
      sideToTrain: 'black',
      tablebase: { source: 'syzygy', wdl: 0, dtz: 0 },
    });

    expect(result.ok).toBe(true);
  });

  it('rejects positions above the seven-piece MVP boundary', () => {
    const result = validateEndgameChallenge({
      materialFamily: 'KNNNNNNvK',
      fen: '4k3/8/8/8/8/8/NNNNNN2/4K3 w - - 0 1',
      objective: 'draw',
      sideToTrain: 'white',
      tablebase: { source: 'syzygy', wdl: 0, dtz: 0 },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'too-many-pieces' },
    });
  });

  it('accepts a position at the seven-piece MVP boundary', () => {
    const result = validateEndgameChallenge({
      materialFamily: 'KQNNNNvK',
      fen: '7k/8/5KQ1/8/8/8/8/NNNN4 w - - 0 1',
      objective: 'win',
      sideToTrain: 'white',
      tablebase: { source: 'syzygy', wdl: 2, dtz: 1 },
    });

    expect(result.ok).toBe(true);
  });

  it('rejects malformed goals and non-Syzygy evaluation sources', () => {
    const invalidGoal = validateEndgameChallenge({
      ...drawFixture,
      objective: 'mate',
    });
    const invalidSource = validateEndgameChallenge({
      ...drawFixture,
      tablebase: { source: 'stockfish', wdl: 0, dtz: 0 },
    });

    expect(invalidGoal).toMatchObject({
      ok: false,
      error: { code: 'invalid-objective' },
    });
    expect(invalidSource).toMatchObject({
      ok: false,
      error: { code: 'invalid-tablebase-result' },
    });
  });

  it('derives a stable ID from canonical position contract fields', () => {
    const first = validateEndgameChallenge(winFixture);
    const samePosition = validateEndgameChallenge({
      ...winFixture,
      fen: '7k/8/5KQ1/8/8/8/8/8 w - - 0 42',
    });
    const differentGoal = validateEndgameChallenge({
      ...winFixture,
      objective: 'draw',
      tablebase: { source: 'syzygy', wdl: 0, dtz: 0 },
    });

    expect(first.ok && samePosition.ok).toBe(true);
    if (first.ok && samePosition.ok && differentGoal.ok) {
      expect(samePosition.value.challengeId).toBe(first.value.challengeId);
      expect(differentGoal.value.challengeId).not.toBe(first.value.challengeId);
      expect(first.value.normalizedFen).toBe('7k/8/5KQ1/8/8/8/8/8 w - - 0 1');
    }
  });
});
