// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parsePgn, writePgn } from '../repertoirePgn.ts';

const annotated = `[Event "Annotations \\"quoted\\""]
[Result "*"]

{ Opening plans } 1. e4! { Control the center [%eval 0.2] }
( { Queen-pawn plan } 1. d4 { Keep this note on d4 } d5
  (1... Nf6 { Indian defense } 2. c4) 2. c4 $14)
1... e5 { Black's response } 2. Nf3 (2. Bc4 { Develop bishop }) Nc6 *`;

describe('full study PGN', () => {
  it('round-trips root comments, nested variations, branch-leading notes, glyphs, and directives', () => {
    const game = parsePgn(annotated)[0]!;
    const roundtrip = parsePgn(writePgn(game))[0]!;
    expect(roundtrip.root).toEqual(game.root);
    expect(roundtrip.revision).toBe(game.revision);
    expect(game.root.children[1]!.san).toBe('d4');
    expect(game.root.children[1]!.leadingComments).toEqual(['Queen-pawn plan']);
    expect(game.root.children[1]!.children[1]!.comments).toEqual(['Indian defense']);
    expect(game.root.children[0]!.nags).toEqual([1]);
  });

  it('includes comment-only and variation-only edits in revisions', () => {
    const original = parsePgn(annotated)[0]!;
    expect(parsePgn(annotated.replace('Control the center', 'Different advice'))[0]!.treeRevision).not.toBe(
      original.treeRevision,
    );
    expect(parsePgn(annotated.replace('2. Bc4', '2. Nc3'))[0]!.revision).not.toBe(original.revision);
  });

  it('validates legal moves in every variation, balanced syntax, supported variants, and limits', () => {
    expect(() => parsePgn('1. e4 (1. d5) *')).toThrow();
    expect(() => parsePgn('1. e4 (1. d4 *')).toThrow('Unclosed');
    expect(() => parsePgn('1. e4 ) *')).toThrow('Unexpected');
    expect(() => parsePgn('[Variant "Atomic"]\n\n*')).toThrow('standard');
    expect(() => parsePgn('{'.repeat(512 * 1024 + 1))).toThrow('512 KiB');
    expect(() => parsePgn(Array(65).fill('[Result "*"]\n\n*').join('\n\n'))).toThrow('64 chapters');
  });

  it('supports setup FEN, Black to move, promotions, escaped tags, and multiple chapters', () => {
    const pgn = `[SetUp "1"]
[FEN "7k/8/8/8/8/8/p7/7K b - - 0 20"]
[Result "*"]

20... a1=Q+ { Promotion } *`;
    const game = parsePgn(pgn)[0]!;
    expect(game.root.children[0]!.uci).toBe('a2a1q');
    expect(parsePgn(writePgn(game))[0]!.root).toEqual(game.root);
    expect(parsePgn(`${annotated}\n\n${pgn}`)).toHaveLength(2);
  });

  it('normalizes SAN and whitespace without losing comments or position semantics', () => {
    expect(parsePgn('1.e4 e5 2.Nf3 *')[0]!.treeRevision).toBe(
      parsePgn('1. e4 1... e5 2. Nf3 *')[0]!.treeRevision,
    );
    expect(parsePgn('1. e4 ; A line note\n e5 *')[0]!.root.children[0]!.comments).toEqual(['A line note']);
  });
});
