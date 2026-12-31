import { randomUUID } from 'node:crypto';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { getLichessToken, ReconnectError } from './lichess.ts';
import {
  DEFAULT_REPERTOIRE_SETTINGS,
  REPERTOIRE_MAX_CHAPTERS,
  type RepertoireChapter,
  type RepertoireColor,
  type RepertoireDisplay,
  type RepertoireReceipt,
  type RepertoireSettings,
  type RepertoireStudy,
  REPERTOIRE_MAX_PGN_BYTES,
} from '../shared/repertoire.ts';
import { digest, moveTreeDigest, parsePgn, writePgn } from './repertoirePgn.ts';
import { StudyError, StudyRemote } from './repertoireRemote.ts';

const studyExportSeparator = '\n\n\n';
const chapterExportMetadataReserveBytes = 1024;

interface Operation {
  id: string;
  color: RepertoireColor;
  kind: RepertoireReceipt['kind'];
  state: RepertoireReceipt['state'];
  study_id: string | null;
  chapter_id: string | null;
  marker: string;
  expected_revision: string | null;
  target_revision: string | null;
  target_tag_keys: string | null;
  target_tag_revision: string | null;
  published_revision: string | null;
  dispatched_at: number | null;
  before_pgn: string | null;
  undo_of: string | null;
  error: string | null;
}

const receipt = (op: Operation): RepertoireReceipt => ({
  id: op.id,
  color: op.color,
  kind: op.kind,
  state: op.state,
  chapterId: op.chapter_id,
  error: op.error,
});
const validId = (id: string) => /^[A-Za-z0-9]{8}$/.test(id);
const exportQuery = '?comments=true&variations=true&clocks=true&orientation=true';
const tagDigest = (tags: Record<string, string>, keys = Object.keys(tags).sort()) =>
  digest(keys.map(key => [key, tags[key] ?? null]));

function projectedStudyExportBytes(study: RepertoireStudy, pgn: string, chapterId?: string): number {
  const chapters = study.chapters.map(chapter => (chapter.id === chapterId ? pgn : chapter.pgn));
  if (!chapterId) chapters.push(pgn);
  return Buffer.byteLength(chapters.join(studyExportSeparator), 'utf8') + chapterExportMetadataReserveBytes;
}

function importExportPgn(study: RepertoireStudy, color: RepertoireColor, name: string, pgn: string): string {
  const game = parsePgn(pgn)[0]!;
  const exported = writePgn({
    ...game,
    tags: {
      ...game.tags,
      ChapterName: name,
      ChapterURL: `https://lichess.org/study/${study.id}/xxxxxxxx`,
      StudyName: study.name,
      Orientation: color,
    },
  });
  return Buffer.byteLength(pgn, 'utf8') > Buffer.byteLength(exported, 'utf8') ? pgn : exported;
}

export async function annotationOnlyUndoOperations(
  db: Db,
  userId: string,
  color: RepertoireColor,
  chapterId: string,
): Promise<Set<string>> {
  const rows = await db.execute<{
    id: string;
    undo_of: string | null;
    before_pgn: string | null;
    original_before_pgn: string | null;
  }>({
    sql: `SELECT undone.id, undone.undo_of, undone.before_pgn, original.before_pgn AS original_before_pgn
      FROM repertoire_operations undone
      LEFT JOIN repertoire_operations original
        ON original.user_id = undone.user_id AND original.id = undone.undo_of AND original.kind = 'update'
      WHERE undone.user_id = ? AND undone.color = ? AND undone.chapter_id = ?
        AND undone.kind = 'undo' AND undone.state = 'verified'`,
    args: [userId, color, chapterId],
  });
  const annotationOnly = new Set<string>();
  for (const row of rows.rows) {
    if (
      row.undo_of &&
      row.before_pgn &&
      row.original_before_pgn &&
      moveTreeDigest(parsePgn(row.before_pgn)[0]!.root) ===
        moveTreeDigest(parsePgn(row.original_before_pgn)[0]!.root)
    ) {
      annotationOnly.add(row.id);
      annotationOnly.add(row.undo_of);
    }
  }
  return annotationOnly;
}

export async function listStudyReceipts(db: Db, userId: string): Promise<RepertoireReceipt[]> {
  return (
    await db.execute<Operation>({
      sql: 'SELECT id, color, kind, state, chapter_id, error FROM repertoire_operations WHERE user_id = ? ORDER BY created_at DESC LIMIT 100',
      args: [userId],
    })
  ).rows.map(receipt);
}

export async function getStudyReceipt(
  db: Db,
  userId: string,
  id: string,
): Promise<RepertoireReceipt | undefined> {
  const rows = await db.execute<Operation>({
    sql: 'SELECT id, color, kind, state, chapter_id, error FROM repertoire_operations WHERE user_id = ? AND id = ?',
    args: [userId, id],
  });
  return rows.rows[0] ? receipt(rows.rows[0]) : undefined;
}

/** Every entry point holds a user advisory lock on a dedicated connection.
 * Receipts commit before HTTP; never hold a SQL transaction across remote writes. */
export async function withStudyService<T>(
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  run: (service: StudyService) => Promise<T>,
): Promise<T> {
  const client = await db.$client.connect();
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
  try {
    await client.query('SELECT pg_advisory_lock(197, hashtext($1))', [userId]);
    let token: string;
    try {
      token = await getLichessToken(lockedDb, config, userId);
    } catch (error) {
      if (error instanceof ReconnectError)
        throw new StudyError('Reconnect Lichess and grant study:read and study:write.', 'reconnect', 403);
      throw error;
    }
    const remote = new StudyRemote(lockedDb, config, token, fetchImpl);
    await remote.consent(userId);
    return await run(new StudyService(lockedDb, remote, userId));
  } finally {
    await client.query('SELECT pg_advisory_unlock(197, hashtext($1))', [userId]).catch(() => {});
    client.release();
  }
}

export class StudyService {
  readonly db: Db;
  readonly remote: StudyRemote;
  readonly userId: string;

  constructor(db: Db, remote: StudyRemote, userId: string) {
    this.db = db;
    this.remote = remote;
    this.userId = userId;
  }

  async settings(): Promise<RepertoireSettings> {
    const rows = await this.db.execute({
      sql: 'SELECT settings FROM repertoire_settings WHERE user_id = ?',
      args: [this.userId],
    });
    return { ...DEFAULT_REPERTOIRE_SETTINGS, ...JSON.parse(rows.rows[0]?.settings ?? '{}') };
  }

  async saveSettings(settings: RepertoireSettings): Promise<RepertoireSettings> {
    if (
      !settings ||
      !Number.isInteger(settings.depthFullMoves) ||
      settings.depthFullMoves < 1 ||
      settings.depthFullMoves > 30 ||
      !Number.isFinite(settings.opponentFrequencyPercent) ||
      settings.opponentFrequencyPercent < 1 ||
      settings.opponentFrequencyPercent > 100 ||
      settings.initialGameCount !== 100 ||
      typeof settings.dailyEnabled !== 'boolean' ||
      !Number.isInteger(settings.dailyTaskCount) ||
      settings.dailyTaskCount < 1 ||
      settings.dailyTaskCount > 50
    )
      throw new StudyError('Invalid repertoire settings.', 'invalid', 400);
    const value = {
      depthFullMoves: settings.depthFullMoves,
      opponentFrequencyPercent: settings.opponentFrequencyPercent,
      initialGameCount: 100,
      dailyEnabled: settings.dailyEnabled,
      dailyTaskCount: settings.dailyTaskCount,
    };
    await this.db.execute({
      sql: 'INSERT INTO repertoire_settings (user_id, settings) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET settings = excluded.settings',
      args: [this.userId, JSON.stringify(value)],
    });
    return value;
  }

  private async operation(id: string): Promise<Operation | undefined> {
    return (
      await this.db.execute<Operation>({
        sql: 'SELECT * FROM repertoire_operations WHERE user_id = ? AND id = ?',
        args: [this.userId, id],
      })
    ).rows[0];
  }

  private async state(
    id: string,
    state: Operation['state'],
    error: string | null = null,
  ): Promise<RepertoireReceipt> {
    await this.db.execute({
      sql: 'UPDATE repertoire_operations SET state = ?, error = ? WHERE user_id = ? AND id = ?',
      args: [state, error, this.userId, id],
    });
    return receipt((await this.operation(id))!);
  }

  private async managed(color: RepertoireColor): Promise<{ study_id: string; name: string }> {
    const result = await this.db.execute<{ study_id: string; name: string }>({
      sql: 'SELECT study_id, name FROM repertoire_studies WHERE user_id = ? AND color = ?',
      args: [this.userId, color],
    });
    if (!result.rows[0])
      throw new StudyError('Create your dedicated repertoire study first.', 'invalid', 400);
    return result.rows[0];
  }

  async read(color: RepertoireColor): Promise<RepertoireStudy> {
    const managed = await this.managed(color);
    return this.readRemote(managed.study_id, managed.name, color);
  }

  private async readRemote(id: string, name: string, color: RepertoireColor): Promise<RepertoireStudy> {
    if (!validId(id)) throw new StudyError('Invalid managed study ID.', 'invalid', 400);
    const text = await this.remote.request(`/api/study/${id}.pgn${exportQuery}`, {
      headers: { Accept: 'application/x-chess-pgn' },
    });
    let games: ReturnType<typeof parsePgn>;
    try {
      games = parsePgn(text);
    } catch {
      throw new StudyError(
        'Lichess export is not supported standard-chess PGN. Inspect the study on Lichess before retrying.',
        'remote',
        502,
      );
    }
    const chapters: RepertoireChapter[] = games.map(game => {
      // Older official exports put the chapter URL in Site, not ChapterURL.
      const url = game.tags.ChapterURL ?? game.tags.Site;
      const match = url && /^https?:\/\/([^/]+)\/study\/([A-Za-z0-9]{8})\/([A-Za-z0-9]{8})$/.exec(url);
      if (!match || match[1] !== new URL(this.remote.config.lichessHost).host || match[2] !== id)
        throw new StudyError(
          'Export is missing matching chapter identities. Inspect the study on Lichess; do not recreate it.',
          'remote',
          502,
        );
      return { ...game, id: match[3]!, name: game.tags.ChapterName ?? game.tags.Event ?? 'Chapter' };
    });
    if (new Set(chapters.map(c => c.id)).size !== chapters.length)
      throw new StudyError('Duplicate exported chapter IDs.', 'remote', 502);
    return { id, name, color, chapters, revision: digest(chapters.map(c => [c.id, c.revision])) };
  }

  private async remember(study: RepertoireStudy): Promise<void> {
    await this.db.execute({
      sql: 'INSERT INTO repertoire_studies (user_id, color, study_id, name, revision) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, color) DO UPDATE SET revision = excluded.revision',
      args: [this.userId, study.color, study.id, study.name, study.revision],
    });
    for (const chapter of study.chapters)
      await this.db.execute({
        sql: 'INSERT INTO repertoire_chapters (user_id, study_id, chapter_id, revision) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, study_id, chapter_id) DO UPDATE SET revision = excluded.revision',
        args: [this.userId, study.id, chapter.id, chapter.revision],
      });
    // Stale IDs may remain as historical references, never as content.
  }

  async display(): Promise<RepertoireDisplay> {
    const managed = await this.db.execute<{ color: RepertoireColor }>({
      sql: 'SELECT color FROM repertoire_studies WHERE user_id = ? ORDER BY color',
      args: [this.userId],
    });
    const studies: RepertoireStudy[] = [];
    for (const { color } of managed.rows) {
      const study = await this.read(color);
      await this.remember(study);
      studies.push(study);
    }
    return {
      settings: await this.settings(),
      studies,
      receipts: await listStudyReceipts(this.db, this.userId),
    };
  }

  private async start(op: Operation): Promise<RepertoireReceipt | undefined> {
    if (!/^[a-zA-Z0-9_-]{8,80}$/.test(op.id)) throw new StudyError('Invalid operation ID.', 'invalid', 400);
    const previous = await this.operation(op.id);
    if (previous) {
      if (
        previous.kind !== op.kind ||
        previous.color !== op.color ||
        previous.target_revision !== op.target_revision ||
        previous.target_tag_revision !== op.target_tag_revision ||
        previous.expected_revision !== op.expected_revision ||
        previous.undo_of !== op.undo_of ||
        (previous.chapter_id !== op.chapter_id && ['update', 'undo'].includes(op.kind))
      )
        throw new StudyError('Operation ID already belongs to another request.', 'conflict');
      return previous.state === 'pending' ? this.reconcile(previous.id) : receipt(previous);
    }
    const pending = (
      await this.db.execute<Operation>({
        sql: "SELECT id FROM repertoire_operations WHERE user_id = ? AND color = ? AND state = 'pending' LIMIT 1",
        args: [this.userId, op.color],
      })
    ).rows[0];
    if (pending)
      throw new StudyError(`Reconcile pending operation ${pending.id} before another write.`, 'pending');
    await this.db.execute({
      sql: `INSERT INTO repertoire_operations (id, user_id, color, kind, state, study_id, chapter_id, marker, expected_revision, target_revision, target_tag_keys, target_tag_revision, before_pgn, undo_of, created_at)
        VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        op.id,
        this.userId,
        op.color,
        op.kind,
        op.study_id,
        op.chapter_id,
        op.marker,
        op.expected_revision,
        op.target_revision,
        op.target_tag_keys,
        op.target_tag_revision,
        op.before_pgn,
        op.undo_of,
        Date.now(),
      ],
    });
  }

  private blank(id: string, color: RepertoireColor, kind: Operation['kind']): Operation {
    return {
      id,
      color,
      kind,
      state: 'pending',
      study_id: null,
      chapter_id: null,
      marker: `Chess Training ${color === 'white' ? 'White' : 'Black'} ${randomUUID()}`,
      expected_revision: null,
      target_revision: null,
      published_revision: null,
      target_tag_keys: null,
      target_tag_revision: null,
      dispatched_at: null,
      before_pgn: null,
      undo_of: null,
      error: null,
    };
  }

  private async dispatched(id: string): Promise<void> {
    await this.db.execute({
      sql: 'UPDATE repertoire_operations SET dispatched_at = ? WHERE user_id = ? AND id = ?',
      args: [Date.now(), this.userId, id],
    });
  }

  private async failedRemote(op: Operation, error: unknown): Promise<RepertoireReceipt> {
    const definite = error instanceof StudyError && ['invalid', 'reconnect', 'cooldown'].includes(error.code);
    return this.state(
      op.id,
      definite ? 'failed' : 'pending',
      definite ? error.message : 'Remote outcome unconfirmed. Reconcile; do not repeat the mutation.',
    );
  }

  async create(color: RepertoireColor, id: string): Promise<RepertoireReceipt> {
    const op = this.blank(id, color, 'create');
    const existing = await this.start(op);
    if (existing) return existing;
    const managed = await this.db.execute({
      sql: 'SELECT study_id FROM repertoire_studies WHERE user_id = ? AND color = ?',
      args: [this.userId, color],
    });
    if (managed.rows.length)
      return this.state(id, 'failed', 'Dedicated study already exists; reconnect instead.');
    await this.dispatched(id);
    try {
      const response = JSON.parse(
        await this.remote.post('/api/study', {
          name: op.marker,
          visibility: 'private',
          computer: 'owner',
          explorer: 'owner',
          cloneable: 'nobody',
          shareable: 'owner',
          chat: 'owner',
          sticky: 'false',
        }),
      ) as { id: string };
      if (!validId(response.id)) throw new StudyError('Creation returned no study ID.', 'remote', 502);
      await this.db.execute({
        sql: 'UPDATE repertoire_operations SET study_id = ? WHERE user_id = ? AND id = ?',
        args: [response.id, this.userId, id],
      });
    } catch (error) {
      return this.failedRemote(op, error);
    }
    return this.reconcile(id);
  }

  async importChapter(
    color: RepertoireColor,
    id: string,
    expectedRevision: string,
    pgn: string,
  ): Promise<RepertoireReceipt> {
    const games = parsePgn(pgn);
    if (games.length !== 1) throw new StudyError('Import exactly one chapter per operation.', 'invalid', 400);
    const op = this.blank(id, color, 'import');
    op.expected_revision = expectedRevision;
    op.target_revision = games[0]!.treeRevision;
    const keys = Object.keys(games[0]!.tags)
      .filter(key => !['ChapterName', 'ChapterURL', 'StudyName', 'Annotator', 'Orientation'].includes(key))
      .sort();
    op.target_tag_keys = JSON.stringify(keys);
    op.target_tag_revision = tagDigest(games[0]!.tags, keys);
    const existing = await this.start(op);
    if (existing) return existing;
    let study: RepertoireStudy;
    try {
      study = await this.read(color);
    } catch (error) {
      await this.state(id, 'failed', 'Preflight read failed; no import was sent.');
      throw error;
    }
    if (study.revision !== expectedRevision)
      return this.state(id, 'conflict', 'Study changed. Read it again before importing.');
    if (study.chapters.length >= REPERTOIRE_MAX_CHAPTERS)
      return this.state(id, 'failed', 'Study has reached its 64-chapter limit.');
    const candidate = importExportPgn(study, color, op.marker, games[0]!.pgn);
    const projectedBytes = projectedStudyExportBytes(study, candidate);
    if (projectedBytes > REPERTOIRE_MAX_PGN_BYTES)
      return this.state(
        id,
        'failed',
        `Projected whole-study export (${projectedBytes} bytes including metadata reserve) exceeds 512 KiB; no remote write was sent.`,
      );
    op.study_id = study.id;
    await this.db.execute({
      sql: 'UPDATE repertoire_operations SET study_id = ? WHERE user_id = ? AND id = ?',
      args: [study.id, this.userId, id],
    });
    await this.dispatched(id);
    try {
      const response = JSON.parse(
        await this.remote.post(`/api/study/${study.id}/import-pgn`, {
          pgn: games[0]!.pgn,
          name: op.marker,
          orientation: color,
          variant: 'standard',
        }),
      ) as { chapters?: Array<{ id: string }>; error?: string };
      if (Array.isArray(response.chapters) && response.chapters.length === 0)
        return this.state(
          id,
          'failed',
          'Lichess reported that no chapter was imported. Review the input before starting a new operation.',
        );
      if (response.chapters?.length === 1 && validId(response.chapters[0]!.id))
        await this.db.execute({
          sql: 'UPDATE repertoire_operations SET chapter_id = ? WHERE user_id = ? AND id = ?',
          args: [response.chapters[0]!.id, this.userId, id],
        });
      else if (response.chapters && response.chapters.length > 1)
        return this.state(
          id,
          'conflict',
          'Remote import created unexpected extra chapters. Inspect the study directly.',
        );
    } catch (error) {
      return this.failedRemote(op, error);
    }
    return this.reconcile(id);
  }

  async updateChapter(
    color: RepertoireColor,
    id: string,
    chapterId: string,
    expectedRevision: string,
    pgn: string,
    undoOf: string | null = null,
  ): Promise<RepertoireReceipt> {
    const games = parsePgn(pgn);
    if (games.length !== 1) throw new StudyError('Update exactly one chapter.', 'invalid', 400);
    const op = this.blank(id, color, undoOf ? 'undo' : 'update');
    op.chapter_id = chapterId;
    op.expected_revision = expectedRevision;
    op.target_revision = games[0]!.treeRevision;
    op.undo_of = undoOf;
    op.target_tag_keys = JSON.stringify(Object.keys(games[0]!.tags).sort());
    op.target_tag_revision = tagDigest(games[0]!.tags);
    const existing = await this.start(op);
    if (existing) return existing;
    let study: RepertoireStudy;
    try {
      study = await this.read(color);
    } catch (error) {
      await this.state(id, 'failed', 'Preflight read failed; no update was sent.');
      throw error;
    }
    const chapter = study.chapters.find(c => c.id === chapterId);
    if (!chapter || chapter.revision !== expectedRevision)
      return this.state(id, 'conflict', 'Chapter changed or was removed. Recompute before writing.');
    // The documented moves endpoint cannot update tags or the initial position.
    if (chapter.root.fen !== games[0]!.root.fen || tagDigest(chapter.tags) !== tagDigest(games[0]!.tags))
      return this.state(
        id,
        'failed',
        'Move replacement must preserve all chapter tags and starting position.',
      );
    const projectedBytes = projectedStudyExportBytes(study, pgn, chapterId);
    if (projectedBytes > REPERTOIRE_MAX_PGN_BYTES)
      return this.state(
        id,
        'failed',
        `Projected whole-study export (${projectedBytes} bytes including metadata reserve) exceeds 512 KiB; no remote write was sent.`,
      );
    op.study_id = study.id;
    op.before_pgn = chapter.pgn;
    await this.db.execute({
      sql: 'UPDATE repertoire_operations SET study_id = ?, before_pgn = ? WHERE user_id = ? AND id = ?',
      args: [study.id, chapter.pgn, this.userId, id],
    });
    await this.dispatched(id);
    try {
      await this.remote.post(`/api/study/${study.id}/${chapterId}/moves`, { pgn: games[0]!.pgn });
    } catch (error) {
      return this.failedRemote(op, error);
    }
    return this.reconcile(id);
  }

  async undo(operationId: string, id: string): Promise<RepertoireReceipt> {
    const op = await this.operation(operationId);
    if (
      !op ||
      op.kind !== 'update' ||
      op.state !== 'verified' ||
      !op.before_pgn ||
      !op.chapter_id ||
      !op.published_revision
    )
      throw new StudyError('No verified repair snapshot available for undo.', 'invalid', 400);
    return this.updateChapter(op.color, id, op.chapter_id, op.published_revision, op.before_pgn, op.id);
  }

  async reconcile(id: string): Promise<RepertoireReceipt> {
    const op = await this.operation(id);
    if (!op) throw new StudyError('Unknown user-owned operation.', 'invalid', 400);
    if (op.state !== 'pending') return receipt(op);
    if (!op.dispatched_at)
      return this.state(
        id,
        'failed',
        'Interrupted before dispatch. No remote mutation was sent; use a new operation ID.',
      );
    let readbackComplete = false;
    try {
      if (op.kind === 'create' && !op.study_id) {
        const user = await this.db.execute({
          sql: 'SELECT username FROM users WHERE id = ?',
          args: [this.userId],
        });
        const text = await this.remote.request(
          `/api/study/by/${encodeURIComponent(String(user.rows[0]?.username))}`,
          { headers: { Accept: 'application/x-ndjson' } },
        );
        const matches = text
          .split(/\r?\n/)
          .filter(Boolean)
          .map(line => JSON.parse(line) as { id: string; name: string })
          .filter(s => s.name === op.marker);
        if (matches.length > 1)
          return this.state(id, 'conflict', 'Multiple matching studies. Manual reconciliation required.');
        if (!matches[0])
          return this.state(id, 'pending', 'Creation is still unconfirmed. No automatic repeat is safe.');
        if (!validId(matches[0].id)) throw new StudyError('Invalid study metadata.', 'remote', 502);
        op.study_id = matches[0].id;
        await this.db.execute({
          sql: 'UPDATE repertoire_operations SET study_id = ? WHERE user_id = ? AND id = ?',
          args: [op.study_id, this.userId, id],
        });
      }
      if (!op.study_id)
        return this.state(id, 'pending', 'Preflight was interrupted. No remote mutation has been confirmed.');
      const study = await this.readRemote(op.study_id, op.marker, op.color);
      readbackComplete = true;
      if (op.kind === 'create') {
        const managed = await this.db.execute<{ study_id: string }>({
          sql: 'SELECT study_id FROM repertoire_studies WHERE user_id = ? AND color = ?',
          args: [this.userId, op.color],
        });
        if (managed.rows[0] && managed.rows[0].study_id !== study.id)
          return this.state(
            id,
            'conflict',
            'Another dedicated study already exists. No replacement is safe.',
          );
        await this.remember(study);
        return this.state(id, 'verified');
      }
      let chapter: RepertoireChapter | undefined;
      if (op.kind === 'import') {
        const matches = study.chapters.filter(c =>
          op.chapter_id ? c.id === op.chapter_id : c.name === op.marker,
        );
        if (matches.length > 1) return this.state(id, 'conflict', 'Multiple matching imported chapters.');
        chapter = matches[0];
      } else chapter = study.chapters.find(c => c.id === op.chapter_id);
      if (!chapter)
        return this.state(
          id,
          op.chapter_id ? 'conflict' : 'pending',
          op.chapter_id
            ? 'Chapter was removed. No overwrite or replacement is safe.'
            : 'Chapter publication is unconfirmed. Inspect the study on Lichess; no automatic repeat is safe.',
        );
      if (chapter.treeRevision !== op.target_revision)
        return this.state(
          id,
          op.kind !== 'import' && chapter.revision === op.expected_revision ? 'pending' : 'conflict',
          'Readback does not match the requested move tree and annotations. Recompute; do not overwrite.',
        );
      if (
        op.target_tag_keys &&
        tagDigest(chapter.tags, JSON.parse(op.target_tag_keys)) !== op.target_tag_revision
      )
        return this.state(
          id,
          'conflict',
          'Imported PGN tags did not round-trip. Inspect the study directly.',
        );
      if (op.before_pgn && tagDigest(parsePgn(op.before_pgn)[0]!.tags) !== tagDigest(chapter.tags))
        return this.state(id, 'conflict', 'Chapter tags changed during publication.');
      await this.remember(study);
      await this.db.execute({
        sql: 'UPDATE repertoire_operations SET chapter_id = ?, published_revision = ? WHERE user_id = ? AND id = ?',
        args: [chapter.id, chapter.revision, this.userId, id],
      });
      return this.state(id, 'verified');
    } catch (error) {
      return this.state(
        id,
        'pending',
        `${
          readbackComplete
            ? 'Readback succeeded but local recovery is unavailable. Retry reconciliation later.'
            : error instanceof StudyError
              ? `Readback unavailable: ${error.message}`
              : 'Readback unavailable: study metadata could not be read. Retry reconciliation later.'
        } Mutation will not be repeated.`,
      );
    }
  }
}
