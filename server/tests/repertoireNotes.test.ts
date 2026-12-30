// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import { annotateMoves, maintainNotes, visibleNote } from '../repertoireNotes.ts';
import { parsePgn, writePgn } from '../repertoirePgn.ts';
import type { StudyService } from '../repertoireStudies.ts';
import type { RepertoireStudy } from '../../shared/repertoire.ts';

describe('study move notes', () => {
  it('fills both colors and nested variations, preserving human prose and directives idempotently', () => {
    const game = parsePgn('1. e4 { human note } (1. d4 { [%clk 0:05:00] } d5 2. c4) e5 2. Nf3 *')[0]!;
    const first = annotateMoves(game.root);
    expect(first).toEqual({ changed: true, moves: 6, annotated: 6 });
    expect(game.root.children[0]!.comments).toEqual(['human note']);
    const variation = game.root.children[1]!;
    expect(variation.comments[0]).toBe('[%clk 0:05:00]');
    expect(visibleNote(variation.comments[1]!)).toContain('places a pawn on the central square d4');
    expect(visibleNote(variation.children[0]!.comments[0]!)).toContain(
      'places a pawn on the central square d5',
    );
    const roundtrip = parsePgn(writePgn(game))[0]!;
    expect(annotateMoves(roundtrip.root)).toEqual({ changed: false, moves: 6, annotated: 6 });
  });

  it('explains developing moves and central control for both colors, including a variation', () => {
    const game = parsePgn('1. e4 e5 2. Nf3 Nc6 (2... Nf6) *')[0]!;
    annotateMoves(game.root);
    const whiteKnight = game.root.children[0]!.children[0]!.children[0]!;
    const blackKnight = whiteKnight.children[0]!;
    const blackVariation = whiteKnight.children[1]!;
    expect(visibleNote(whiteKnight.comments[0]!)).toContain(
      'develops the knight from its original g1 square to f3',
    );
    expect(visibleNote(whiteKnight.comments[0]!)).toContain('attacks central squares d4, e5');
    expect(visibleNote(blackKnight.comments[0]!)).toContain(
      'develops the knight from its original b8 square to c6',
    );
    expect(visibleNote(blackKnight.comments[0]!)).toContain('attacks central squares d4, e5');
    expect(visibleNote(blackVariation.comments[0]!)).toContain(
      'develops the knight from its original g8 square to f6',
    );
    expect(visibleNote(blackVariation.comments[0]!)).toContain('attacks central squares e4, d5');
  });

  it('explains quiet edge pawns for both colors in main lines and variations', () => {
    const game = parsePgn('1. a3 (1. h3 h6) a6 (1... h6) *')[0]!;
    expect(annotateMoves(game.root)).toEqual({ changed: true, moves: 5, annotated: 5 });
    const a3 = game.root.children[0]!;
    const h3 = game.root.children[1]!;
    expect(visibleNote(a3.comments[0]!)).toContain('controls square b4 with the pawn');
    expect(visibleNote(a3.children[0]!.comments[0]!)).toContain('controls square b5 with the pawn');
    expect(visibleNote(a3.children[1]!.comments[0]!)).toContain('controls square g5 with the pawn');
    expect(visibleNote(h3.comments[0]!)).toContain('controls square g4 with the pawn');
    expect(visibleNote(h3.children[0]!.comments[0]!)).toContain('controls square g5 with the pawn');
  });

  it('refreshes intact generated notes for a changed move but not edited prose', () => {
    const old = parsePgn('1. e4 *')[0]!;
    annotateMoves(old.root);
    const changed = parsePgn('1. d4 *')[0]!;
    changed.root.children[0]!.comments = [...old.root.children[0]!.comments];
    annotateMoves(changed.root);
    expect(visibleNote(changed.root.children[0]!.comments[0]!)).toContain(
      'places a pawn on the central square d4',
    );
    const human = `${changed.root.children[0]!.comments[0]!} My own edit`;
    changed.root.children[0]!.comments = [human];
    expect(annotateMoves(changed.root).changed).toBe(false);
    expect(changed.root.children[0]!.comments).toEqual([human]);
  });

  it('describes captures, castling, promotion and equivalent transposed positions', () => {
    const capture = parsePgn('1. e4 d5 2. exd5 Qxd5 *')[0]!;
    annotateMoves(capture.root);
    expect(visibleNote(capture.root.children[0]!.children[0]!.children[0]!.comments[0]!)).toContain(
      'captures a pawn',
    );
    const castle = parsePgn(
      '[SetUp "1"]\n[FEN "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"]\n\n1. O-O O-O-O *',
    )[0]!;
    annotateMoves(castle.root);
    expect(visibleNote(castle.root.children[0]!.comments[0]!)).toContain('castles kingside');
    expect(visibleNote(castle.root.children[0]!.children[0]!.comments[0]!)).toContain('castles queenside');
    const promotion = parsePgn('[SetUp "1"]\n[FEN "7k/P7/8/8/8/8/8/7K w - - 0 1"]\n\n1. a8=Q+ *')[0]!;
    annotateMoves(promotion.root);
    expect(visibleNote(promotion.root.children[0]!.comments[0]!)).toContain('promotes to a queen');
    expect(visibleNote(promotion.root.children[0]!.comments[0]!)).toContain('gives check');
    const first = parsePgn('1. Nf3 Nf6 2. g3 g6 3. Bg2 *')[0]!;
    const second = parsePgn('1. g3 g6 2. Nf3 Nf6 3. Bg2 *')[0]!;
    annotateMoves(first.root);
    annotateMoves(second.root);
    const last = (node: typeof first.root): string => {
      while (node.children.length) node = node.children[0]!;
      return node.comments[0]!;
    };
    expect(last(first.root)).toBe(last(second.root));
  });

  it('reports unverified publications and enforces a two-chapter write budget', async () => {
    const chapters = ['chapter1', 'chapter2', 'chapter3'].map(id => ({
      ...parsePgn('1. e4 e5 *')[0]!,
      id,
      name: id,
    }));
    const study = {
      id: 'study001',
      name: 'Test',
      color: 'white',
      chapters,
      revision: 'r',
    } as RepertoireStudy;
    const updateChapter = vi.fn(async () => ({
      id: 'pending01',
      color: 'white' as const,
      kind: 'update' as const,
      state: 'pending' as const,
      chapterId: 'chapter1',
      error: 'Reconcile before retry.',
    }));
    const service = {
      display: async () => ({ studies: [study] }),
      db: { execute: async () => ({ rows: [] }) },
      userId: 'alice',
      updateChapter,
    } as unknown as StudyService;
    const result = await maintainNotes(service);
    expect(result.complete).toBe(false);
    expect(result.remainingChapters).toBe(3);
    expect(result.errors).toContain('Reconcile before retry.');
    expect(updateChapter).toHaveBeenCalledTimes(1);
  });

  it('does not claim completion while a publication remains pending even if notes are visible', async () => {
    const game = parsePgn('1. e4 *')[0]!;
    annotateMoves(game.root);
    const study = {
      id: 'study001',
      name: 'Test',
      color: 'white',
      revision: 'r',
      chapters: [{ ...game, pgn: writePgn(game), id: 'chapter1', name: 'Test' }],
    } as RepertoireStudy;
    const updateChapter = vi.fn();
    const service = {
      display: async () => ({ studies: [study] }),
      db: { execute: async () => ({ rows: [{ id: 'pending01' }] }) },
      userId: 'alice',
      updateChapter,
    } as unknown as StudyService;
    const result = await maintainNotes(service);
    expect(result.complete).toBe(false);
    expect(result.errors.join(' ')).toContain('pending01');
    expect(updateChapter).not.toHaveBeenCalled();
  });

  it('reports incomplete maintenance when no useful grounded explanation is available', async () => {
    const attackers = vi.spyOn(Chess.prototype, 'attackers').mockReturnValue([]);
    try {
      const game = parsePgn('1. a3 *')[0]!;
      expect(annotateMoves(game.root)).toEqual({ changed: false, moves: 1, annotated: 0 });
      const study = {
        id: 'study001',
        name: 'Test',
        color: 'white',
        revision: 'r',
        chapters: [{ ...game, pgn: writePgn(game), id: 'chapter1', name: 'Test' }],
      } as RepertoireStudy;
      const updateChapter = vi.fn();
      const service = {
        display: async () => ({ studies: [study] }),
        db: { execute: async () => ({ rows: [] }) },
        userId: 'alice',
        updateChapter,
      } as unknown as StudyService;
      const result = await maintainNotes(service);
      expect(result.complete).toBe(false);
      expect(result.errors.join(' ')).toContain('No useful grounded explanation is available for 1 move');
      expect(updateChapter).not.toHaveBeenCalled();
    } finally {
      attackers.mockRestore();
    }
  });
});
