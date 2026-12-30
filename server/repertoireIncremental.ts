import { Chess } from 'chess.js';
import { annotateGeneratedMove, annotateMoves, incompleteNoteMessage } from './repertoireNotes.ts';

import type { RepertoireColor, RepertoireNode, RepertoireStudy } from '../shared/repertoire.ts';
import type { Config } from './config.ts';
import type { Db, Tx } from './db.ts';
import { gameColor, validatedOccurrences, verifiedRepair, type AnalyzedGame } from './repertoireEvidence.ts';
import { digest, parsePgn, positionKey, writePgn } from './repertoirePgn.ts';
import { RepertoireExplorer } from './repertoireExplorer.ts';
import { annotationOnlyUndoOperations, StudyService } from './repertoireStudies.ts';
import { StudyRemote } from './repertoireRemote.ts';
import { getLichessToken } from './lichess.ts';

class IncompleteNotesError extends Error {}

type Executor = Pick<Tx, 'execute'>;
type Kind = 'mistake' | 'off_repertoire' | 'missing_opponent_branch';

const unidentifiedReason = 'Cannot identify your side of this game; check your username in Settings.';

async function withIncrementalStudyService<T>(
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  run: (service: StudyService) => Promise<T>,
  prepare?: (lockedDb: Db) => Promise<boolean>,
): Promise<T | null> {
  const client = await db.$client.connect();
  let locked = false;
  try {
    locked = (
      await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(197, hashtext($1)) AS locked', [
        userId,
      ])
    ).rows[0]!.locked;
    if (!locked) return null;
    const lockedDb = Object.create(db) as Db;
    lockedDb.execute = async (stmt, argsMaybe) => {
      const sql = typeof stmt === 'string' ? stmt : stmt.sql;
      let i = 0;
      const result = await client.query(
        sql.replace(/\?/g, () => `$${++i}`),
        typeof stmt === 'string' ? argsMaybe : stmt.args,
      );
      return { rows: result.rows, rowsAffected: result.rowCount ?? 0, lastInsertRowid: undefined };
    };
    if (prepare && !(await prepare(lockedDb))) return null;
    const token = await getLichessToken(lockedDb, config, userId);
    const remote = new StudyRemote(lockedDb, config, token, fetchImpl);
    await remote.consent(userId);
    return await run(new StudyService(lockedDb, remote, userId));
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock(197, hashtext($1))', [userId]).catch(() => {});
    client.release();
  }
}

interface Occurrence {
  decisionKey: string;
  color: RepertoireColor;
  positionKey: string;
  ply: number;
  gameId: string;
  platform: 'lichess' | 'chesscom';
  kind: Kind;
  evidence: string;
  studyId: string | null;
  chapterId: string | null;
  revision: string | null;
  analysisVersion?: string;
}

export interface OpeningOccurrence extends Occurrence {
  analysisVersion: string;
}

/** Call inside the same transaction that stores the analysis. */
export async function queueAnalysisReceipt(
  db: Executor,
  userId: string,
  gameId: string,
  analysisVersion: string,
): Promise<void> {
  await db.execute({
    sql: `UPDATE repertoire_analysis_receipts SET state = 'superseded'
          WHERE user_id = ? AND game_id = ? AND state IN ('pending', 'processed', 'ineligible')`,
    args: [userId, gameId],
  });
  await db.execute({
    sql: `INSERT INTO repertoire_analysis_receipts
          (user_id, game_id, analysis_version, state, created_at, error)
          VALUES (?, ?, ?, 'pending', ?, NULL)
          ON CONFLICT (user_id, game_id, analysis_version)
          DO UPDATE SET state = 'pending', created_at = excluded.created_at, error = NULL`,
    args: [userId, gameId, analysisVersion, Date.now()],
  });
}

async function markUnidentifiedReceipt(
  db: Executor,
  userId: string,
  gameId: string,
  version: string,
): Promise<boolean> {
  await db.execute('BEGIN');
  try {
    await db.execute({
      sql: 'SELECT id FROM chesscom_games WHERE user_id = ? AND id = ? FOR UPDATE',
      args: [userId, gameId],
    });
    const row = (
      await db.execute<{
        game_url: string;
        white_username: string;
        black_username: string;
        username: string;
        chess_com_username: string | null;
      }>({
        sql: `SELECT g.game_url, g.white_username, g.black_username, u.username, u.chess_com_username
              FROM chesscom_games g JOIN users u ON u.id = g.user_id
              JOIN repertoire_analysis_receipts r ON r.user_id = g.user_id AND r.game_id = g.id
              WHERE g.user_id = ? AND g.id = ? AND r.analysis_version = ? AND r.state = 'pending'
              FOR SHARE OF u`,
        args: [userId, gameId, version],
      })
    ).rows[0];
    let marked = false;
    if (
      row &&
      !gameColor(
        { url: row.game_url, white: row.white_username, black: row.black_username },
        row.username,
        row.chess_com_username,
      )
    ) {
      const updated = await db.execute({
        sql: `UPDATE repertoire_analysis_receipts r SET state = 'ineligible', error = ?
              WHERE r.user_id = ? AND r.game_id = ? AND r.analysis_version = ? AND r.state = 'pending'
                AND NOT EXISTS (SELECT 1 FROM repertoire_analysis_repairs m
                  WHERE m.user_id = r.user_id AND m.game_id = r.game_id AND m.state = 'applying')
                AND NOT EXISTS (
                  SELECT 1 FROM repertoire_analysis_repairs m
                  JOIN repertoire_analysis_receipts old ON old.user_id = m.user_id AND old.game_id = m.game_id
                    AND old.analysis_version = m.analysis_version
                  WHERE m.user_id = r.user_id AND m.state = 'applying' AND old.state = 'superseded')`,
        args: [unidentifiedReason, userId, gameId, version],
      });
      marked = updated.rowsAffected > 0;
    }
    await db.execute('COMMIT');
    return marked;
  } catch (error) {
    await db.execute('ROLLBACK');
    throw error;
  }
}

export async function readOpeningOccurrences(
  db: Executor,
  userId: string,
  gameId?: string,
): Promise<OpeningOccurrence[]> {
  const rows = await db.execute<{
    decision_key: string;
    color: RepertoireColor;
    position_key: string;
    ply: number;
    game_id: string;
    analysis_version: string;
    platform: 'lichess' | 'chesscom';
    kind: Kind;
    evidence: string;
    study_id: string | null;
    chapter_id: string | null;
    revision: string | null;
  }>({
    sql: `SELECT o.decision_key, o.color, o.position_key, o.ply, o.game_id, o.analysis_version, o.platform, o.kind,
                 o.evidence, o.study_id, o.chapter_id, o.revision
          FROM repertoire_occurrences o JOIN repertoire_analysis_receipts r
            ON r.user_id = o.user_id AND r.game_id = o.game_id AND r.analysis_version = o.analysis_version
          WHERE o.user_id = ? AND r.state IN ('pending', 'processed') ${gameId ? 'AND o.game_id = ?' : ''} ORDER BY o.game_id, o.ply, o.kind`,
    args: gameId ? [userId, gameId] : [userId],
  });
  return rows.rows.map(row => ({
    decisionKey: row.decision_key,
    color: row.color,
    positionKey: row.position_key,
    ply: row.ply,
    gameId: row.game_id,
    platform: row.platform,
    kind: row.kind,
    evidence: row.evidence,
    studyId: row.study_id,
    chapterId: row.chapter_id,
    revision: row.revision,
    analysisVersion: row.analysis_version,
  }));
}

async function saveOccurrences(
  db: Executor,
  userId: string,
  gameId: string,
  version: string,
  occurrences: Occurrence[],
  deferred: boolean,
  complete: boolean,
): Promise<boolean> {
  await db.execute('BEGIN');
  try {
    await db.execute({
      sql: 'SELECT id FROM chesscom_games WHERE user_id = ? AND id = ? FOR UPDATE',
      args: [userId, gameId],
    });
    const current = await db.execute({
      sql: `SELECT 1 FROM repertoire_analysis_receipts WHERE user_id = ? AND game_id = ? AND analysis_version = ? AND state = 'pending'`,
      args: [userId, gameId, version],
    });
    if (current.rows.length) {
      await db.execute({
        sql: 'DELETE FROM repertoire_occurrences WHERE user_id = ? AND game_id = ?',
        args: [userId, gameId],
      });
      for (const item of occurrences)
        await db.execute({
          sql: `INSERT INTO repertoire_occurrences (user_id,game_id,analysis_version,decision_key,color,position_key,ply,platform,kind,evidence,study_id,chapter_id,revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          args: [
            userId,
            item.gameId,
            version,
            item.decisionKey,
            item.color,
            item.positionKey,
            item.ply,
            item.platform,
            item.kind,
            item.evidence,
            item.studyId,
            item.chapterId,
            item.revision,
          ],
        });
      if (complete)
        await db.execute({
          sql: `UPDATE repertoire_analysis_receipts SET state = ?, error = ?, created_at = ?
                WHERE user_id = ? AND game_id = ? AND analysis_version = ?`,
          args: [
            deferred ? 'pending' : 'processed',
            deferred ? 'Additional opening coverage remains pending.' : null,
            Date.now(),
            userId,
            gameId,
            version,
          ],
        });
    }
    await db.execute('COMMIT');
    return current.rows.length > 0;
  } catch (error) {
    await db.execute('ROLLBACK');
    throw error;
  }
}

function positions(
  study: RepertoireStudy,
): Map<string, { node: RepertoireNode; chapterId: string; revision: string }[]> {
  const result = new Map<string, { node: RepertoireNode; chapterId: string; revision: string }[]>();
  for (const chapter of study.chapters) {
    const visit = (node: RepertoireNode) => {
      const entries = result.get(node.positionKey) ?? [];
      entries.push({ node, chapterId: chapter.id, revision: chapter.revision });
      result.set(node.positionKey, entries);
      node.children.forEach(visit);
    };
    visit(chapter.root);
  }
  return result;
}

async function finalizeRepair(
  service: StudyService,
  gameId: string,
  version: string,
  operationId: string,
): Promise<boolean> {
  await service.db.execute('BEGIN');
  try {
    await service.db.execute({
      sql: 'SELECT id FROM chesscom_games WHERE user_id = ? AND id = ? FOR UPDATE',
      args: [service.userId, gameId],
    });
    const current = await service.db.execute({
      sql: `SELECT 1 FROM repertoire_analysis_receipts
            WHERE user_id = ? AND game_id = ? AND analysis_version = ? AND state = 'pending'`,
      args: [service.userId, gameId, version],
    });
    if (current.rows.length)
      await service.db.execute({
        sql: `UPDATE repertoire_analysis_repairs SET state = 'finalized'
              WHERE user_id = ? AND operation_id = ?`,
        args: [service.userId, operationId],
      });
    await service.db.execute('COMMIT');
    return current.rows.length > 0;
  } catch (error) {
    await service.db.execute('ROLLBACK');
    throw error;
  }
}

/** Revert only an interrupted write whose source analysis was superseded mid-publication. */
async function reconcileSupersededRepair(service: StudyService): Promise<boolean> {
  const rows = await service.db.execute<{ operation_id: string }>({
    sql: `SELECT m.operation_id FROM repertoire_analysis_repairs m
          JOIN repertoire_analysis_receipts r ON r.user_id = m.user_id AND r.game_id = m.game_id
            AND r.analysis_version = m.analysis_version
          WHERE m.user_id = ? AND m.state = 'applying' AND r.state = 'superseded'
          ORDER BY m.operation_id LIMIT 1`,
    args: [service.userId],
  });
  const id = rows.rows[0]?.operation_id;
  if (!id) return false;
  let op = (
    await service.db.execute<{
      state: string;
      color: RepertoireColor;
      chapter_id: string | null;
      before_pgn: string | null;
      published_revision: string | null;
    }>({
      sql: `SELECT state,color,chapter_id,before_pgn,published_revision FROM repertoire_operations
          WHERE user_id = ? AND id = ?`,
      args: [service.userId, id],
    })
  ).rows[0];
  if (op?.state === 'pending') {
    await service.reconcile(id);
    op = (
      await service.db.execute<typeof op>({
        sql: `SELECT state,color,chapter_id,before_pgn,published_revision FROM repertoire_operations
            WHERE user_id = ? AND id = ?`,
        args: [service.userId, id],
      })
    ).rows[0];
  }
  if (op && (op.state === 'pending' || op.state === 'conflict'))
    throw new Error('Superseded study repair requires reconciliation.');
  if (op?.state === 'verified') {
    if (!op.chapter_id || !op.before_pgn || !op.published_revision)
      throw new Error('Superseded study repair has no safe recovery snapshot.');
    const prefix = `inc_rb_${digest(id).slice(0, 24)}_`;
    const attempts = await service.db.execute<{ id: string; state: string }>({
      sql: `SELECT id,state FROM repertoire_operations WHERE user_id = ? AND starts_with(id, ?) ORDER BY created_at,id`,
      args: [service.userId, prefix],
    });
    let restoredAlready = false;
    for (const attempt of attempts.rows) {
      const state = attempt.state === 'pending' ? (await service.reconcile(attempt.id)).state : attempt.state;
      if (state === 'pending' || state === 'conflict')
        throw new Error('Study recovery requires reconciliation.');
      if (state === 'verified') restoredAlready = true;
    }
    const study = await service.read(op.color);
    const chapter = study.chapters.find(value => value.id === op!.chapter_id);
    if (!chapter) throw new Error('Superseded study chapter was removed.');
    if (chapter.revision !== parsePgn(op.before_pgn)[0]?.revision) {
      if (restoredAlready || chapter.revision !== op.published_revision)
        throw new Error('Study changed after a superseded repair; manual reconciliation is required.');
      const restored = await service.updateChapter(
        op.color,
        `${prefix}${attempts.rows.length + 1}`,
        op.chapter_id,
        chapter.revision,
        op.before_pgn,
      );
      if (restored.state !== 'verified') throw new Error('Study recovery is unverified.');
    }
  }
  await service.db.execute({
    sql: `UPDATE repertoire_analysis_repairs SET state = 'reverted' WHERE user_id = ? AND operation_id = ?`,
    args: [service.userId, id],
  });
  return true;
}

async function settleUnidentifiedRepairs(
  service: StudyService,
  gameId: string,
  version: string,
): Promise<void> {
  const repairs = await service.db.execute<{ operation_id: string; state: string | null }>({
    sql: `SELECT m.operation_id, o.state FROM repertoire_analysis_repairs m
          LEFT JOIN repertoire_operations o ON o.user_id = m.user_id AND o.id = m.operation_id
          WHERE m.user_id = ? AND m.game_id = ? AND m.analysis_version = ? AND m.state = 'applying'`,
    args: [service.userId, gameId, version],
  });
  for (const repair of repairs.rows) {
    const state =
      repair.state === 'pending' ? (await service.reconcile(repair.operation_id)).state : repair.state;
    if (state === 'pending' || state === 'conflict') throw new Error('Study repair needs reconciliation.');
    if (state === 'verified') {
      if (!(await finalizeRepair(service, gameId, version, repair.operation_id)))
        throw new Error('Analysis was superseded during reconciliation.');
    } else {
      await service.db.execute({
        sql: `UPDATE repertoire_analysis_repairs SET state = 'reverted'
              WHERE user_id = ? AND operation_id = ? AND state = 'applying'`,
        args: [service.userId, repair.operation_id],
      });
    }
  }
}

export function detectOpeningOccurrences(
  game: AnalyzedGame,
  color: RepertoireColor,
  study: RepertoireStudy,
  depth: number,
): Occurrence[] {
  const indexed = positions(study);
  const platform = new URL(game.url).hostname.toLowerCase() === 'lichess.org' ? 'lichess' : 'chesscom';
  const result: Occurrence[] = [];
  for (const move of validatedOccurrences(game, color, depth)) {
    const nodes = indexed.get(move.positionKey) ?? [];
    const playerTurn = (move.ply % 2 === 1) === (color === 'white');
    const accepted = nodes.some(({ node }) => node.children.some(child => child.uci === move.playedUci));
    const kinds: Kind[] = [];
    if (playerTurn && ['mistake', 'blunder'].includes(move.classification)) kinds.push('mistake');
    if (nodes.length && !accepted) kinds.push(playerTurn ? 'off_repertoire' : 'missing_opponent_branch');
    for (const kind of kinds) {
      const ref = nodes[0];
      result.push({
        decisionKey: `${color}|${move.positionKey}`,
        color,
        positionKey: move.positionKey,
        ply: move.ply,
        gameId: game.id,
        platform,
        kind,
        evidence: JSON.stringify({
          gameUrl: game.url,
          playedUci: move.playedUci,
          san: move.san,
          classification: move.classification,
          bestUci: move.bestUci,
        }),
        studyId: ref ? study.id : null,
        chapterId: ref?.chapterId ?? null,
        revision: ref?.revision ?? null,
      });
    }
  }
  return result;
}

async function addKnownGapSources(
  db: Executor,
  userId: string,
  game: AnalyzedGame,
  color: RepertoireColor,
  study: RepertoireStudy,
  depth: number,
  found: Occurrence[],
): Promise<void> {
  const indexed = positions(study);
  for (const move of validatedOccurrences(game, color, depth)) {
    if (
      (move.ply % 2 === 1) === (color === 'white') ||
      found.some(item => item.ply === move.ply && item.kind === 'missing_opponent_branch')
    )
      continue;
    const after = positionKey(move.fenAfter);
    const known = await db.execute({
      sql: `SELECT 1 FROM repertoire_occurrences o JOIN repertoire_analysis_receipts r
              ON r.user_id = o.user_id AND r.game_id = o.game_id AND r.analysis_version = o.analysis_version
            WHERE o.user_id = ? AND o.kind = 'missing_opponent_branch'
              AND o.decision_key IN (?, ?) AND r.state IN ('pending', 'processed')
              AND COALESCE(jsonb_extract_path_text(o.evidence::jsonb, 'encounteredPositionKey'), o.position_key) = ?
              AND jsonb_extract_path_text(o.evidence::jsonb, 'playedUci') = ? LIMIT 1`,
      args: [userId, `${color}|${move.positionKey}`, `${color}|${after}`, move.positionKey, move.playedUci],
    });
    if (!known.rows.length) continue;
    const current = indexed.get(after)?.find(item => item.node.children.length > 0);
    const ref = current ?? indexed.get(move.positionKey)?.[0];
    found.push({
      decisionKey: `${color}|${current ? after : move.positionKey}`,
      color,
      positionKey: current ? after : move.positionKey,
      ply: move.ply,
      gameId: game.id,
      platform: new URL(game.url).hostname.toLowerCase() === 'lichess.org' ? 'lichess' : 'chesscom',
      kind: 'missing_opponent_branch',
      evidence: JSON.stringify({
        gameUrl: game.url,
        playedUci: move.playedUci,
        san: move.san,
        classification: move.classification,
        bestUci: move.bestUci,
        ...(current ? { encounteredPositionKey: move.positionKey } : {}),
      }),
      studyId: ref ? study.id : null,
      chapterId: ref?.chapterId ?? null,
      revision: ref?.revision ?? null,
    });
  }
}

async function repairEligible(
  service: StudyService,
  study: RepertoireStudy,
  game: AnalyzedGame,
  depth: number,
  version: string,
  frequency: number,
): Promise<boolean> {
  const evidence = validatedOccurrences(game, study.color, depth);
  const explorer = new RepertoireExplorer(service.db, service.remote.token, service.remote.fetchImpl);
  const deadline = Date.now() + 5000;
  let lookups = 0;
  let deferred = false;
  let writes = 0;
  for (const chapter of study.chapters) {
    const operationPrefix = `inc_${digest([service.userId, game.id, version, chapter.id]).slice(0, 24)}_`;
    const attempts = await service.db.execute<{ id: string; state: string }>({
      sql: `SELECT id, state FROM repertoire_operations WHERE user_id = ? AND starts_with(id, ?)
            ORDER BY created_at, id`,
      args: [service.userId, operationPrefix],
    });
    for (const attempt of attempts.rows) {
      const state = attempt.state === 'pending' ? (await service.reconcile(attempt.id)).state : attempt.state;
      if (state === 'pending' || state === 'conflict') throw new Error('Study repair needs reconciliation.');
      if (state === 'verified' && !(await finalizeRepair(service, game.id, version, attempt.id)))
        throw new Error('Analysis was superseded during publication.');
    }
    const operations = await service.db.execute<{
      id: string;
      kind: string;
      before_pgn: string | null;
      published_revision: string | null;
    }>({
      sql: `SELECT id, kind, before_pgn, published_revision FROM repertoire_operations
            WHERE user_id = ? AND color = ? AND chapter_id = ? AND state = 'verified'
              AND kind IN ('import', 'update', 'undo') ORDER BY created_at, id`,
      args: [service.userId, study.color, chapter.id],
    });
    const generated = await service.db.execute({
      sql: `SELECT id FROM repertoire_operations WHERE user_id = ? AND color = ? AND chapter_id = ?
            AND kind = 'import' AND state = 'verified' AND id LIKE 'gen\\_%' ESCAPE '\\' LIMIT 1`,
      args: [service.userId, study.color, chapter.id],
    });
    if (!generated.rows.length) continue;
    let revision: string | null = null;
    let pristine = operations.rows.length > 0;
    const annotationOnly = await annotationOnlyUndoOperations(
      service.db,
      service.userId,
      study.color,
      chapter.id,
    );
    for (const operation of operations.rows.filter(row => !annotationOnly.has(row.id))) {
      if (
        (operation.kind === 'undo' && !annotationOnly.has(operation.id)) ||
        (!revision && operation.kind !== 'import') ||
        (revision && (!operation.before_pgn || parsePgn(operation.before_pgn)[0]?.revision !== revision))
      ) {
        pristine = false;
        break;
      }
      revision = operation.published_revision;
      if (!revision) pristine = false;
    }
    if (!pristine || revision !== chapter.revision) continue;
    const parsed = parsePgn(chapter.pgn)[0]!;
    let changed = false;
    let incompleteGenerated = 0;
    const noteGenerated = (parent: RepertoireNode, child: RepertoireNode) => {
      const summary = annotateGeneratedMove(parent, child);
      incompleteGenerated += summary.moves - summary.annotated;
    };
    const visit = (node: RepertoireNode) => {
      if (node.ply >= depth * 2) return;
      for (const child of [...node.children]) {
        const matches = evidence.filter(
          value => value.positionKey === node.positionKey && value.playedUci === child.uci,
        );
        const replacements = matches.map(verifiedRepair);
        const replacement = replacements[0];
        if (replacement && replacements.every(value => value === replacement)) {
          const index = node.children.indexOf(child);
          if (node.children.some(other => other !== child && other.uci === replacement)) {
            node.children.splice(index, 1);
          } else {
            const board = new Chess(node.fen);
            const move = board.move({
              from: replacement.slice(0, 2),
              to: replacement.slice(2, 4),
              promotion: replacement[4],
            });
            node.children[index] = {
              path: child.path,
              ply: child.ply,
              fen: board.fen(),
              positionKey: board.fen().split(' ').slice(0, 4).join(' '),
              san: move.san,
              uci: replacement,
              comments: [],
              leadingComments: [],
              nags: [],
              children: [],
            };
            noteGenerated(node, node.children[index]!);
            node.children[index]!.comments.push(
              'Stored analysis recommended this move instead of a verified mistake or blunder.',
            );
          }
          changed = true;
        } else visit(child);
      }
    };
    visit(parsed.root);
    // Only public aggregate evidence may add an opponent reply. A stored legal
    // recommendation supplies the player's response; popularity is not proof.
    for (const opponent of evidence) {
      if ((opponent.ply % 2 === 1) === (study.color === 'white')) continue;
      const next = evidence.find(value => value.ply === opponent.ply + 1);
      if (!next?.bestUci || next.positionKey !== positionKey(opponent.fenAfter)) continue;
      const eligible: RepertoireNode[] = [];
      const find = (node: RepertoireNode) => {
        if (
          node.ply + 2 <= depth * 2 &&
          node.positionKey === opponent.positionKey &&
          !node.children.some(child => child.uci === opponent.playedUci)
        )
          eligible.push(node);
        node.children.forEach(find);
      };
      find(parsed.root);
      if (!eligible.length) continue;
      const checked = await service.db.execute({
        sql: `SELECT 1 FROM repertoire_analysis_checks
              WHERE user_id = ? AND game_id = ? AND analysis_version = ? AND position_key = ? AND played_uci = ? AND frequency = ?`,
        args: [service.userId, game.id, version, opponent.positionKey, opponent.playedUci, frequency],
      });
      if (checked.rows.length) continue;
      if (lookups >= 2 || Date.now() >= deadline) {
        deferred = true;
        continue;
      }
      lookups++;
      let qualified = false;
      const acquired = await service.db.execute<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(197, 0) AS locked',
      );
      if (!acquired.rows[0]?.locked) {
        deferred = true;
        continue;
      }
      try {
        const stats = await explorer.lookup(opponent.fenBefore, deadline);
        const reply = stats.moves.find(move => move.uci === opponent.playedUci);
        qualified = stats.sample >= 20 && !!reply && reply.games * 100 >= stats.sample * frequency;
      } catch {
        deferred = true;
        continue;
      } finally {
        await service.db.execute('SELECT pg_advisory_unlock(197, 0)');
      }
      if (!qualified) {
        await service.db.execute({
          sql: `INSERT INTO repertoire_analysis_checks (user_id, game_id, analysis_version, position_key, played_uci, frequency)
                VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
          args: [service.userId, game.id, version, opponent.positionKey, opponent.playedUci, frequency],
        });
        continue;
      }
      for (const parent of eligible) {
        const board = new Chess(parent.fen);
        const reply = board.move({
          from: opponent.playedUci.slice(0, 2),
          to: opponent.playedUci.slice(2, 4),
          promotion: opponent.playedUci[4],
        });
        const replyFen = board.fen();
        const answer = board.move({
          from: next.bestUci.slice(0, 2),
          to: next.bestUci.slice(2, 4),
          promotion: next.bestUci[4],
        });
        const response: RepertoireNode = {
          path: `${parent.path}.${parent.children.length}.0`,
          ply: parent.ply + 2,
          fen: board.fen(),
          positionKey: positionKey(board.fen()),
          san: answer.san,
          uci: next.bestUci,
          comments: [],
          leadingComments: [],
          nags: [],
          children: [],
        };
        const replyNode: RepertoireNode = {
          path: `${parent.path}.${parent.children.length}`,
          ply: parent.ply + 1,
          fen: replyFen,
          positionKey: positionKey(replyFen),
          san: reply.san,
          uci: opponent.playedUci,
          comments: [],
          leadingComments: [],
          nags: [],
          children: [response],
        };
        noteGenerated(parent, replyNode);
        replyNode.comments.push(
          'Explorer frequency met the configured threshold; popularity is not engine analysis.',
        );
        response.comments.push('Stored analysis recommended this response.');
        parent.children.push(replyNode);
        changed = true;
      }
    }
    if (changed) {
      const noteWarning =
        incompleteNoteMessage({ moves: incompleteGenerated, annotated: 0 }) ??
        incompleteNoteMessage(annotateMoves(parsed.root));
      if (noteWarning) throw new IncompleteNotesError(noteWarning);
      if (writes >= 1) {
        deferred = true;
        break;
      }
      const operationId = `${operationPrefix}${attempts.rows.length + 1}`;
      const current = await service.db.execute({
        sql: `SELECT 1 FROM repertoire_analysis_receipts
              WHERE user_id = ? AND game_id = ? AND analysis_version = ? AND state = 'pending'`,
        args: [service.userId, game.id, version],
      });
      if (!current.rows.length) throw new Error('Analysis was superseded before publication.');
      await service.db.execute({
        sql: `INSERT INTO repertoire_analysis_repairs (user_id,game_id,analysis_version,operation_id,state)
              VALUES (?, ?, ?, ?, 'applying') ON CONFLICT DO NOTHING`,
        args: [service.userId, game.id, version, operationId],
      });
      const receipt = await service.updateChapter(
        study.color,
        operationId,
        chapter.id,
        chapter.revision,
        writePgn(parsed),
      );
      if (receipt.state !== 'verified')
        throw new Error('Study repair is unverified; reconcile before retrying.');
      if (!(await finalizeRepair(service, game.id, version, operationId)))
        throw new Error('Analysis was superseded during publication.');
      writes++;
    }
  }
  return deferred;
}

export async function processPendingOpeningGames(
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  bounded = 1,
): Promise<{ processed: number; failed: number }> {
  const limit = Number.isFinite(bounded) ? Math.max(1, Math.min(2, Math.floor(bounded))) : 1;
  let remaining = limit;
  const pendingExists = await db.execute({
    sql: `SELECT 1 FROM repertoire_analysis_receipts WHERE user_id = ? AND state = 'pending' LIMIT 1`,
    args: [userId],
  });
  if (!pendingExists.rows.length) return { processed: 0, failed: 0 };
  return (
    (await withIncrementalStudyService(
      db,
      config,
      fetchImpl,
      userId,
      async service => {
        const user = (
          await service.db.execute<{ username: string; chess_com_username: string | null }>({
            sql: 'SELECT username, chess_com_username FROM users WHERE id = ?',
            args: [userId],
          })
        ).rows[0];
        if (!user) return { processed: 0, failed: 0 };
        try {
          if (await reconcileSupersededRepair(service)) return { processed: 0, failed: 1 };
        } catch (error) {
          await service.db.execute({
            sql: `UPDATE repertoire_analysis_receipts SET error = ?
                WHERE user_id = ? AND state = 'pending'`,
            args: ['A superseded study repair requires reconciliation.', userId],
          });
          throw error;
        }
        const settings = await service.settings();
        const pending = await service.db.execute<{
          game_id: string;
          analysis_version: string;
          game_url: string;
          pgn: string;
          end_time: string;
          white_username: string;
          black_username: string;
          analysis_json: string;
        }>({
          sql: `SELECT r.game_id, r.analysis_version, g.game_url, g.pgn, g.end_time, g.white_username, g.black_username, a.analysis_json
            FROM repertoire_analysis_receipts r JOIN chesscom_games g ON g.user_id = r.user_id AND g.id = r.game_id
            JOIN chesscom_analyses a ON a.user_id = r.user_id AND a.game_id = r.game_id
            WHERE r.user_id = ? AND r.state = 'pending' ORDER BY r.created_at, r.game_id LIMIT ?`,
          args: [userId, remaining],
        });
        let processed = 0;
        let failed = 0;
        for (const row of pending.rows) {
          try {
            const game: AnalyzedGame = {
              id: row.game_id,
              url: row.game_url,
              pgn: row.pgn,
              endTime: Number(row.end_time),
              white: row.white_username,
              black: row.black_username,
              analysis: JSON.parse(row.analysis_json),
            };
            const color = gameColor(game, user.username, user.chess_com_username);
            if (!color) {
              await settleUnidentifiedRepairs(service, game.id, row.analysis_version);
              await markUnidentifiedReceipt(service.db, userId, game.id, row.analysis_version);
              continue;
            }
            const study = await service.read(color);
            const original = detectOpeningOccurrences(game, color, study, settings.depthFullMoves);
            const prior = (await readOpeningOccurrences(service.db, userId, game.id)).filter(
              item => item.analysisVersion === row.analysis_version,
            );
            for (const old of prior)
              if (!original.some(item => item.ply === old.ply && item.kind === old.kind)) original.push(old);
            if (
              !(await saveOccurrences(
                service.db,
                userId,
                game.id,
                row.analysis_version,
                original,
                false,
                false,
              ))
            )
              continue;
            const deferred = await repairEligible(
              service,
              study,
              game,
              settings.depthFullMoves,
              row.analysis_version,
              settings.opponentFrequencyPercent,
            );
            const currentStudy = await service.read(color);
            const found = detectOpeningOccurrences(game, color, currentStudy, settings.depthFullMoves);
            await addKnownGapSources(
              service.db,
              userId,
              game,
              color,
              currentStudy,
              settings.depthFullMoves,
              found,
            );
            const currentPositions = positions(currentStudy);
            for (const earlier of original) {
              if (found.some(item => item.ply === earlier.ply && item.kind === earlier.kind)) continue;
              if (earlier.kind !== 'missing_opponent_branch') {
                found.push(earlier);
                continue;
              }
              const move = validatedOccurrences(game, color, settings.depthFullMoves).find(
                item => item.ply === earlier.ply,
              );
              const after = move && positionKey(move.fenAfter);
              const ref = after && currentPositions.get(after)?.find(item => item.node.children.length > 0);
              if (after && ref) {
                const evidence = JSON.parse(earlier.evidence) as Record<string, unknown>;
                earlier.evidence = JSON.stringify({
                  ...evidence,
                  encounteredPositionKey: evidence.encounteredPositionKey ?? earlier.positionKey,
                });
                earlier.positionKey = after;
                earlier.decisionKey = `${color}|${after}`;
                earlier.chapterId = ref.chapterId;
                earlier.revision = ref.revision;
              }
              found.push(earlier);
            }
            if (
              !(await saveOccurrences(
                service.db,
                userId,
                game.id,
                row.analysis_version,
                found,
                deferred,
                true,
              ))
            )
              continue;
            if (deferred) failed++;
            else processed++;
          } catch (error) {
            failed++;
            await service.db.execute({
              sql: `UPDATE repertoire_analysis_receipts SET error = ?, created_at = ?
                WHERE user_id = ? AND game_id = ? AND analysis_version = ? AND state = 'pending'`,
              args: [
                error instanceof IncompleteNotesError
                  ? error.message
                  : 'Opening processing needs study access, identity, or reconciliation.',
                Date.now(),
                userId,
                row.game_id,
                row.analysis_version,
              ],
            });
          }
        }
        return { processed, failed };
      },
      async lockedDb => {
        const candidates = await lockedDb.execute<{ game_id: string; analysis_version: string }>({
          sql: `SELECT game_id, analysis_version FROM repertoire_analysis_receipts
              WHERE user_id = ? AND state = 'pending' ORDER BY created_at, game_id LIMIT ?`,
          args: [userId, limit],
        });
        for (const candidate of candidates.rows)
          if (await markUnidentifiedReceipt(lockedDb, userId, candidate.game_id, candidate.analysis_version))
            remaining--;
        return remaining > 0 && candidates.rows.length > limit - remaining;
      },
    )) ?? { processed: 0, failed: 0 }
  );
}
