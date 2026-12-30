import { randomUUID } from 'node:crypto';
import { Chess, type Square } from 'chess.js';
import type { RepertoireNode, RepertoireNoteMaintenance } from '../shared/repertoire.ts';
import { digest, parsePgn, writePgn } from './repertoirePgn.ts';
import type { StudyService } from './repertoireStudies.ts';

const marker = / \[ChessTrainingNote v1 ([a-f0-9]{64})\]$/;

function owned(comment: string): boolean {
  const match = marker.exec(comment);
  return !!match && digest(comment.slice(0, match.index)) === match[1];
}

function explanatory(comment: string): boolean {
  return /\p{L}/u.test(comment.replace(/\[%[^\]]*\]/g, ''));
}

export function visibleNote(comment: string): string {
  return owned(comment) ? comment.replace(marker, '') : comment;
}

const centralSquares: Square[] = ['d4', 'e4', 'd5', 'e5'];
const squares = [...'abcdefgh'].flatMap(file => [...'12345678'].map(rank => `${file}${rank}` as Square));
const initialFen = new Chess().fen();
const homeMinorPieceSquares = {
  w: { n: ['b1', 'g1'], b: ['c1', 'f1'] },
  b: { n: ['b8', 'g8'], b: ['c8', 'f8'] },
} as const;

function describe(rootFen: string, parent: RepertoireNode, child: RepertoireNode): string | undefined {
  const board = new Chess(parent.fen);
  const uci = child.uci!;
  const move = board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  const pieces: Record<string, string> = {
    p: 'pawn',
    n: 'knight',
    b: 'bishop',
    r: 'rook',
    q: 'queen',
    k: 'king',
  };
  const side = move.color === 'w' ? 'White' : 'Black';
  const facts: string[] = [];
  if (
    rootFen === initialFen &&
    (move.piece === 'n' || move.piece === 'b') &&
    homeMinorPieceSquares[move.color][move.piece].some(square => square === move.from)
  )
    facts.push(`develops the ${pieces[move.piece]} from its original ${move.from} square to ${move.to}`);
  if (move.captured)
    facts.push(`captures a ${pieces[move.captured]}${move.flags.includes('e') ? ' en passant' : ''}`);
  if (move.san.startsWith('O-O'))
    facts.push(move.san.startsWith('O-O-O') ? 'castles queenside' : 'castles kingside');
  if (move.promotion) facts.push(`promotes to a ${pieces[move.promotion]}`);
  if (move.san.endsWith('#')) facts.push('gives checkmate');
  else if (move.san.endsWith('+')) facts.push('gives check');
  if (move.piece === 'p' && centralSquares.includes(move.to as Square))
    facts.push(`places a pawn on the central square ${move.to}`);
  const attackedCentral = centralSquares.filter(square =>
    board.attackers(square, move.color).includes(move.to as Square),
  );
  if (attackedCentral.length)
    facts.push(
      `the moved piece attacks central ${attackedCentral.length === 1 ? 'square' : 'squares'} ${attackedCentral.join(', ')}`,
    );
  else {
    const attackedEnemyPieces = board
      .board()
      .flat()
      .filter(
        entry =>
          entry &&
          entry.color !== move.color &&
          board.attackers(entry.square, move.color).includes(move.to as Square),
      )
      .map(entry => `${pieces[entry!.type]} on ${entry!.square}`);
    if (attackedEnemyPieces.length)
      facts.push(`the moved piece attacks the opposing ${attackedEnemyPieces.join(' and ')}`);
  }
  if (!facts.length) {
    const controlled = squares.filter(square =>
      board.attackers(square, move.color).includes(move.to as Square),
    );
    if (controlled.length)
      facts.push(
        `controls ${controlled.length === 1 ? 'square' : 'squares'} ${controlled.slice(0, 4).join(', ')} with the ${pieces[move.piece]}`,
      );
  }
  return facts.length
    ? `Best-effort strategic observations: ${side} ${facts.join('; ')}. These position facts do not prove this is the best move.`
    : undefined;
}

export function incompleteNoteMessage(summary: { moves: number; annotated: number }): string | undefined {
  const missing = summary.moves - summary.annotated;
  return missing
    ? `No useful grounded explanation is available for ${missing} move${missing === 1 ? '' : 's'}.`
    : undefined;
}

/** Mutates only missing notes and intact app-owned notes, never human prose. */
export function annotateMoves(
  root: RepertoireNode,
  generatedTree = false,
): { changed: boolean; moves: number; annotated: number } {
  let changed = false;
  let moves = 0;
  let annotated = 0;
  const visit = (parent: RepertoireNode) => {
    for (const child of parent.children) {
      moves++;
      const human = [...child.leadingComments, ...child.comments].some(
        comment => !owned(comment) && explanatory(comment),
      );
      const text = describe(root.fen, parent, child);
      const generated = text ? `${text} [ChessTrainingNote v1 ${digest(text)}]` : undefined;
      const index = child.comments.findIndex(owned);
      if (index >= 0) {
        if (generated && child.comments[index] !== generated) {
          child.comments[index] = generated;
          changed = true;
        } else if (!generated) {
          child.comments.splice(index, 1);
          changed = true;
        }
      } else if (generated && (!human || generatedTree)) {
        child.comments.push(generated);
        changed = true;
      }
      if ((!generatedTree && human) || (generated && child.comments.includes(generated))) annotated++;
      visit(child);
    }
  };
  visit(root);
  return { changed, moves, annotated };
}

export function annotateGeneratedMove(
  parent: RepertoireNode,
  child: RepertoireNode,
): ReturnType<typeof annotateMoves> {
  return annotateMoves({ ...parent, children: [child] }, true);
}

/** Bounded explicit maintenance; publication remains governed by study receipts. */
export async function maintainNotes(service: StudyService): Promise<RepertoireNoteMaintenance> {
  const display = await service.display();
  const result: RepertoireNoteMaintenance = {
    complete: display.studies.length > 0,
    moves: 0,
    annotated: 0,
    remainingChapters: 0,
    receipts: [],
    errors: [],
  };
  let writes = 0;
  let unsupportedMoves = 0;
  const pending = await service.db.execute<{ id: string }>({
    sql: "SELECT id FROM repertoire_operations WHERE user_id = ? AND state = 'pending' LIMIT 1",
    args: [service.userId],
  });
  let blocked = pending.rows.length > 0;
  if (blocked)
    result.errors.push(`Reconcile pending operation ${pending.rows[0]!.id} before refreshing notes.`);
  for (const study of display.studies) {
    for (const chapter of study.chapters) {
      const parsed = parsePgn(chapter.pgn)[0]!;
      const summary = annotateMoves(parsed.root);
      result.moves += summary.moves;
      unsupportedMoves += summary.moves - summary.annotated;
      if (!summary.changed) {
        result.annotated += summary.annotated;
        continue;
      }
      if (writes >= 2 || blocked) {
        result.remainingChapters++;
        continue;
      }
      writes++;
      try {
        const receipt = await service.updateChapter(
          study.color,
          `notes_${randomUUID()}`,
          chapter.id,
          chapter.revision,
          writePgn(parsed),
        );
        result.receipts.push(receipt);
        if (receipt.state === 'verified') result.annotated += summary.annotated;
        else {
          blocked = true;
          result.remainingChapters++;
          result.errors.push(receipt.error ?? `Publication ${receipt.state}.`);
        }
      } catch (error) {
        blocked = true;
        result.remainingChapters++;
        result.errors.push(error instanceof Error ? error.message : 'Note publication failed.');
      }
    }
  }
  if (unsupportedMoves) result.errors.push(incompleteNoteMessage({ moves: unsupportedMoves, annotated: 0 })!);
  result.complete =
    display.studies.length > 0 && result.remainingChapters === 0 && !blocked && unsupportedMoves === 0;
  if (!display.studies.length) result.errors.push('No repertoire studies are connected.');
  return result;
}
