import { Chess } from 'chess.js';
import type {
  RepertoireColor,
  RepertoireCoverage,
  RepertoireGeneration,
  RepertoireNode,
  RepertoireSettings,
} from '../shared/repertoire.ts';
import {
  gameColor,
  latestAnalyzedGames,
  validatedOccurrences,
  verifiedRepair,
} from './repertoireEvidence.ts';
import type { ValidatedOccurrence } from './repertoireEvidence.ts';
import { RepertoireExplorer } from './repertoireExplorer.ts';
import type { ExplorerPosition } from './repertoireExplorer.ts';
import { parsePgn, positionKey, writePgn } from './repertoirePgn.ts';
import { annotateGeneratedMove, annotateMoves, incompleteNoteMessage } from './repertoireNotes.ts';
import { StudyError } from './repertoireRemote.ts';
import { annotationOnlyUndoOperations, getStudyReceipt, type StudyService } from './repertoireStudies.ts';
import { saveGeneratedPgn } from './repertoireDownloads.ts';

const MAX_NODES = 400;
const MAX_LOOKUPS = 40;
const MAX_CHILDREN = 8;
const MIN_SAMPLE = 20;
const MAX_TIME_MS = 25000;

export interface GeneratedTree {
  root: RepertoireNode;
  coverage: RepertoireCoverage;
  occurrences: ValidatedOccurrence[];
}

function node(fen: string, path: string, ply: number): RepertoireNode {
  return {
    fen,
    path,
    ply,
    positionKey: positionKey(fen),
    comments: [],
    leadingComments: [],
    nags: [],
    children: [],
  };
}

function add(parent: RepertoireNode, uci: string, comment: string): RepertoireNode | null {
  try {
    const board = new Chess(parent.fen);
    const move = board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    const child = node(
      board.fen(),
      parent.path ? `${parent.path}.${parent.children.length}` : `${parent.children.length}`,
      parent.ply + 1,
    );
    child.uci = move.from + move.to + (move.promotion ?? '');
    child.san = move.san;
    annotateGeneratedMove(parent, child);
    if (comment) child.comments.push(comment);
    parent.children.push(child);
    return child;
  } catch {
    return null;
  }
}

/** Builds only from legal source occurrences and public position-local aggregates. */
export async function buildRepertoire(
  color: RepertoireColor,
  games: ValidatedOccurrence[][],
  settings: RepertoireSettings,
  lookup: (fen: string, deadline: number) => Promise<ExplorerPosition>,
  applyRepairs = true,
  deadline = Date.now() + MAX_TIME_MS,
  lookupLimit = MAX_LOOKUPS,
): Promise<GeneratedTree> {
  const root = node(new Chess().fen(), '', 0);
  const coverage: RepertoireCoverage = {
    color,
    games: games.length,
    nodes: 0,
    explorerLookups: 0,
    repairs: 0,
    unresolved: [],
    publication: null,
  };
  const occurrences = games.flat();
  const byPosition = new Map<string, ValidatedOccurrence[]>();
  for (const occurrence of occurrences) {
    const list = byPosition.get(occurrence.positionKey) ?? [];
    list.push(occurrence);
    byPosition.set(occurrence.positionKey, list);
  }
  const queue = [root];
  const unresolved = (message: string) => {
    if (coverage.unresolved.length < 100 && !coverage.unresolved.includes(message))
      coverage.unresolved.push(message);
    else if (coverage.unresolved.length === 100)
      coverage.unresolved.push('Additional unresolved positions omitted.');
  };
  if (!games.length) {
    unresolved('No identified analyzed games for this color.');
    return { root, coverage, occurrences };
  }
  const unusable = games.filter(game => game.length === 0).length;
  if (unusable) unresolved(`${unusable} identified games contained no validated opening evidence.`);
  if (!occurrences.length) return { root, coverage, occurrences };
  while (queue.length) {
    const parent = queue.shift()!;
    if (parent.ply >= settings.depthFullMoves * 2) continue;
    if (coverage.nodes >= MAX_NODES || Date.now() >= deadline) {
      unresolved('Generation stopped at its node or time limit; coverage is incomplete.');
      break;
    }
    const playerTurn = (parent.ply % 2 === 0) === (color === 'white');
    const evidence = byPosition.get(parent.positionKey) ?? [];
    const choices = new Map<
      string,
      { count: number; repair: number; unverified: boolean; comment: string }
    >();
    for (const occurrence of evidence) {
      const replacement = playerTurn && applyRepairs ? verifiedRepair(occurrence) : null;
      if (
        applyRepairs &&
        playerTurn &&
        !replacement &&
        ['mistake', 'blunder'].includes(occurrence.classification)
      ) {
        unresolved(
          `Ply ${parent.ply + 1}: stored mistake has no verified legal replacement (${parent.positionKey}).`,
        );
        continue;
      }
      const uci = replacement ?? occurrence.playedUci;
      const choice = choices.get(uci) ?? { count: 0, repair: 0, unverified: true, comment: '' };
      choice.count++;
      if (replacement) choice.repair++;
      if (replacement || !['inaccuracy', 'mistake', 'blunder'].includes(occurrence.classification))
        choice.unverified = false;
      choices.set(uci, choice);
    }
    // Explorer provides opponent coverage, and candidate moves where local player evidence is absent.
    if (!playerTurn || choices.size === 0) {
      if (coverage.explorerLookups < lookupLimit && Date.now() < deadline) {
        coverage.explorerLookups++;
        try {
          const stats = await lookup(parent.fen, deadline);
          if (stats.sample < MIN_SAMPLE)
            unresolved(
              `Ply ${parent.ply + 1}: sparse explorer sample ${stats.sample} (${parent.positionKey}).`,
            );
          if (stats.moves.length === 20 && settings.opponentFrequencyPercent < 5)
            unresolved(
              `Ply ${parent.ply + 1}: explorer response may omit replies below 5% (${parent.positionKey}).`,
            );
          if (stats.sample > 0) {
            const qualified = stats.moves.filter(
              m => m.games * 100 >= stats.sample * settings.opponentFrequencyPercent,
            );
            if (!playerTurn) {
              const accepted = new Set(qualified.map(move => move.uci));
              for (const uci of choices.keys()) if (!accepted.has(uci)) choices.delete(uci);
            }
            for (const move of playerTurn ? qualified.slice(0, 1) : qualified) {
              const prior = choices.get(move.uci);
              const comment = `Explorer: ${move.games} of ${stats.sample} games at this position; popularity is not engine analysis.`;
              if (prior) prior.comment = comment;
              else choices.set(move.uci, { count: 0, repair: 0, unverified: true, comment });
            }
            if (!qualified.length)
              unresolved(
                `Ply ${parent.ply + 1}: no explorer move meets the frequency threshold (${parent.positionKey}).`,
              );
          }
        } catch {
          unresolved(`Ply ${parent.ply + 1}: explorer unavailable (${parent.positionKey}).`);
        }
      } else unresolved('Explorer lookup limit reached; coverage is incomplete.');
    }
    const ordered = [...choices].sort(
      (a, b) =>
        (playerTurn ? Number(a[1].unverified) - Number(b[1].unverified) : 0) ||
        b[1].count - a[1].count ||
        a[0].localeCompare(b[0]),
    );
    if (ordered.length > MAX_CHILDREN)
      unresolved(`Ply ${parent.ply + 1}: branch limit reached (${parent.positionKey}).`);
    if (!ordered.length)
      unresolved(`Ply ${parent.ply + 1}: no verified continuation (${parent.positionKey}).`);
    for (const [uci, choice] of ordered.slice(0, MAX_CHILDREN)) {
      if (coverage.nodes >= MAX_NODES) {
        unresolved('Generation stopped at its node limit; coverage is incomplete.');
        break;
      }
      if (choice.unverified && playerTurn)
        unresolved(`Ply ${parent.ply + 1}: choice is not verified as sound (${parent.positionKey}).`);
      const repair = choice.repair
        ? `Stored analysis recommended ${uci} instead of a verified mistake or blunder in ${choice.repair} game(s).`
        : '';
      const child = add(parent, uci, [repair, choice.comment].filter(Boolean).join(' '));
      if (!child) {
        unresolved(`Ply ${parent.ply + 1}: illegal continuation omitted (${parent.positionKey}).`);
        continue;
      }
      coverage.nodes++;
      if (repair) coverage.repairs++;
      queue.push(child);
    }
  }
  const noteWarning = incompleteNoteMessage(annotateMoves(root, true));
  if (noteWarning) coverage.unresolved.push(noteWarning);
  return { root, coverage, occurrences };
}

/** Merge only additions; existing moves, comments, variations and their order remain authoritative. */
export function mergeGenerated(existing: RepertoireNode, generated: RepertoireNode): boolean {
  let changed = false;
  for (const incoming of generated.children) {
    const current = existing.children.find(child => child.uci === incoming.uci);
    if (current) changed = mergeGenerated(current, incoming) || changed;
    else {
      existing.children.push(incoming);
      changed = true;
    }
  }
  return changed;
}

function repairExisting(
  root: RepertoireNode,
  occurrences: ValidatedOccurrence[],
  pristine: boolean,
): { changed: boolean; blocked: boolean; conflicting: boolean } {
  const grouped = new Map<string, ValidatedOccurrence[]>();
  for (const occurrence of occurrences) {
    const key = `${occurrence.positionKey}|${occurrence.playedUci}`;
    const values = grouped.get(key) ?? [];
    values.push(occurrence);
    grouped.set(key, values);
  }
  let changed = false;
  let blocked = false;
  let conflicting = false;
  const visit = (parent: RepertoireNode) => {
    for (const child of [...parent.children]) {
      const evidence = grouped.get(`${parent.positionKey}|${child.uci}`);
      const recommendations = evidence?.map(verifiedRepair) ?? [];
      const replacement = recommendations[0];
      if (
        recommendations.some(Boolean) &&
        (!replacement || !recommendations.every(value => value === replacement))
      )
        conflicting = true;
      if (replacement && recommendations.every(value => value === replacement)) {
        if (!pristine) {
          blocked = true;
        } else {
          const index = parent.children.indexOf(child);
          parent.children.splice(index, 1);
          if (!parent.children.some(other => other.uci === replacement)) {
            const added = add(
              parent,
              replacement,
              `Stored analysis recommended ${replacement} instead of a verified mistake or blunder.`,
            );
            if (added) {
              parent.children.pop();
              parent.children.splice(index, 0, added);
            } else {
              parent.children.splice(index, 0, child);
              continue;
            }
          }
          changed = true;
          continue;
        }
      }
      visit(child);
    }
  };
  visit(root);
  return { changed, blocked, conflicting };
}

async function chapterIsPristine(
  service: StudyService,
  color: RepertoireColor,
  chapterId: string,
  revision: string,
): Promise<boolean> {
  const history = await service.db.execute<{
    id: string;
    kind: string;
    before_pgn: string | null;
    published_revision: string | null;
  }>({
    sql: `SELECT id, kind, before_pgn, published_revision FROM repertoire_operations
      WHERE user_id = ? AND color = ? AND chapter_id = ? AND state = 'verified'
        AND kind IN ('import', 'update', 'undo')
      ORDER BY created_at, id`,
    args: [service.userId, color, chapterId],
  });
  let last: string | null = null;
  const annotationOnly = await annotationOnlyUndoOperations(service.db, service.userId, color, chapterId);
  for (const operation of history.rows.filter(row => !annotationOnly.has(row.id))) {
    if (!last) {
      if (operation.kind !== 'import') return false;
    } else {
      if (!operation.before_pgn || parsePgn(operation.before_pgn)[0]?.revision !== last) return false;
    }
    last = operation.published_revision;
    if (!last) return false;
  }
  return last === revision;
}

/** Server-side contract for #200: source occurrences remain distinct even at transpositions. */
export async function generateRepertoire(
  service: StudyService,
  operationId: string,
): Promise<RepertoireGeneration> {
  if (!/^[A-Za-z0-9_-]{8,50}$/.test(operationId))
    throw new StudyError('Invalid operation ID.', 'invalid', 400);
  const user = (
    await service.db.execute<{ username: string; chess_com_username: string | null }>({
      sql: 'SELECT username, chess_com_username FROM users WHERE id = ?',
      args: [service.userId],
    })
  ).rows[0];
  if (!user) throw new StudyError('User not found.', 'invalid', 400);
  const settings = await service.settings();
  const games = await latestAnalyzedGames(service.db, service.userId);
  const groups: Record<RepertoireColor, ValidatedOccurrence[][]> = { white: [], black: [] };
  let unidentifiedGames = 0;
  for (const game of games) {
    const color = gameColor(game, user.username, user.chess_com_username);
    if (!color) {
      unidentifiedGames++;
      continue;
    }
    groups[color].push(validatedOccurrences(game, color, settings.depthFullMoves));
  }
  const explorer = new RepertoireExplorer(service.db, service.remote.token, service.remote.fetchImpl);
  const result: RepertoireGeneration = { selectedGames: games.length, unidentifiedGames, coverage: [] };
  for (const color of ['white', 'black'] as const) {
    const deadline = Date.now() + MAX_TIME_MS;
    const built = await buildRepertoire(
      color,
      groups[color],
      settings,
      (fen, limit) => explorer.lookup(fen, limit),
      true,
      deadline,
    );
    result.coverage.push(built.coverage);
    if (!built.root.children.length) continue;
    try {
      await saveGeneratedPgn(
        service.db,
        service.userId,
        color,
        [built.root],
        built.coverage.unresolved.length === 0,
      );
    } catch (error) {
      if (!(error instanceof StudyError)) throw error;
      built.coverage.unresolved.push(error.message);
    }
    try {
      const study = await service.read(color);
      const prior = await service.db.execute<{ id: string; chapter_id: string | null; state: string }>({
        sql: `SELECT id, chapter_id, state FROM repertoire_operations WHERE user_id = ? AND color = ? AND kind = 'import' AND id LIKE 'gen\\_%' ESCAPE '\\' ORDER BY created_at DESC LIMIT 1`,
        args: [service.userId, color],
      });
      const chapterId = prior.rows[0]?.chapter_id;
      if (prior.rows[0] && !['verified', 'failed'].includes(prior.rows[0].state)) {
        built.coverage.publication =
          (await getStudyReceipt(service.db, service.userId, prior.rows[0].id)) ?? null;
        built.coverage.unresolved.push(
          'A previous unverified publication prevented this run; reconcile it and regenerate.',
        );
        continue;
      }
      const id = `gen_${operationId}_${color}`;
      if (!chapterId) {
        const baseline = built.coverage.repairs
          ? await buildRepertoire(
              color,
              groups[color],
              settings,
              (fen, limit) => explorer.lookup(fen, limit),
              false,
              deadline,
              MAX_LOOKUPS - built.coverage.explorerLookups,
            )
          : built;
        if (baseline !== built) {
          built.coverage.explorerLookups += baseline.coverage.explorerLookups;
          const noteWarning = incompleteNoteMessage(annotateMoves(baseline.root, true));
          if (noteWarning) built.coverage.unresolved.push(`Undo baseline: ${noteWarning}`);
          if (baseline.coverage.unresolved.length)
            built.coverage.unresolved.push('The original-move undo baseline has incomplete coverage.');
          if (!baseline.root.children.length) {
            built.coverage.unresolved.push(
              'No safe original-move undo baseline was available; nothing was published.',
            );
            continue;
          }
        }
        const pgn = writePgn({
          tags: { Event: `Generated ${color} repertoire`, Result: '*' },
          root: baseline.root,
        });
        built.coverage.publication = await service.importChapter(color, id, study.revision, pgn);
        if (baseline !== built && built.coverage.publication.state === 'verified') {
          const current = await service.read(color);
          const imported = current.chapters.find(c => c.id === built.coverage.publication!.chapterId);
          if (!imported) {
            built.coverage.unresolved.push('Imported chapter could not be read for the guarded repair.');
            continue;
          }
          const initial = parsePgn(imported.pgn)[0]!;
          const pristine = await chapterIsPristine(service, color, imported.id, imported.revision);
          const repairs = repairExisting(initial.root, built.occurrences, pristine);
          if (repairs.blocked)
            built.coverage.unresolved.push(
              'A verified repair affects a manually edited chapter; the existing move was preserved for review.',
            );
          if (repairs.conflicting)
            built.coverage.unresolved.push('Conflicting stored analysis prevented an automatic replacement.');
          const additions = mergeGenerated(initial.root, built.root);
          const notes = annotateMoves(initial.root);
          const noteWarning = incompleteNoteMessage(notes);
          if (noteWarning) built.coverage.unresolved.push(noteWarning);
          if (repairs.changed || additions || notes.changed)
            built.coverage.publication = await service.updateChapter(
              color,
              `${id}_repair`,
              imported.id,
              imported.revision,
              writePgn(initial),
            );
        } else if (baseline !== built) {
          built.coverage.unresolved.push(
            'Initial publication is unverified; reconcile and regenerate before applying repairs.',
          );
        }
        continue;
      }
      const chapter = study.chapters.find(c => c.id === chapterId);
      if (!chapter) {
        built.coverage.unresolved.push('Generated chapter was removed; no replacement was created.');
        continue;
      }
      const annotationOnly = await annotationOnlyUndoOperations(service.db, service.userId, color, chapterId);
      const undone = await service.db.execute<{ id: string }>({
        sql: `SELECT id FROM repertoire_operations WHERE user_id = ? AND color = ? AND kind = 'undo' AND state = 'verified' AND chapter_id = ?`,
        args: [service.userId, color, chapterId],
      });
      if (undone.rows.some(row => !annotationOnly.has(row.id))) {
        built.coverage.unresolved.push(
          'A generation update was undone; automatic regeneration is paused to respect that decision.',
        );
        continue;
      }
      const game = parsePgn(chapter.pgn)[0]!;
      const pristine = await chapterIsPristine(service, color, chapter.id, chapter.revision);
      const repairs = repairExisting(game.root, built.occurrences, pristine);
      if (repairs.conflicting)
        built.coverage.unresolved.push('Conflicting stored analysis prevented an automatic replacement.');
      if (repairs.blocked)
        built.coverage.unresolved.push(
          'A verified repair affects a manually edited chapter; the existing move was preserved for review.',
        );
      const additions = mergeGenerated(game.root, built.root);
      const notes = annotateMoves(game.root);
      const noteWarning = incompleteNoteMessage(notes);
      if (noteWarning) built.coverage.unresolved.push(noteWarning);
      if (repairs.changed || additions || notes.changed)
        built.coverage.publication = await service.updateChapter(
          color,
          id,
          chapter.id,
          chapter.revision,
          writePgn(game),
        );
    } catch (error) {
      built.coverage.unresolved.push(
        error instanceof StudyError
          ? error.message
          : 'Study publication unavailable; inspect operation history before retrying.',
      );
    }
  }
  await service.db.execute({
    sql: `INSERT INTO repertoire_generation_receipts (user_id, summary, created_at) VALUES (?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET summary = excluded.summary, created_at = excluded.created_at`,
    args: [service.userId, JSON.stringify(result), Date.now()],
  });
  return result;
}
