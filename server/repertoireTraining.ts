import { randomUUID } from 'node:crypto';
import { Chess } from 'chess.js';
import { Hono } from 'hono';
import type { RepertoireColor, RepertoireStudy } from '../shared/repertoire.ts';
import type { OpeningHint, OpeningResult, OpeningTask } from '../shared/repertoireTraining.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { requireUser, type Env } from './middleware.ts';
import { processPendingOpeningGames, readOpeningOccurrences } from './repertoireIncremental.ts';
import { visibleNote } from './repertoireNotes.ts';
import { StudyError } from './repertoireRemote.ts';
import { withStudyService, type StudyService } from './repertoireStudies.ts';
import { nextSchedule } from './review.ts';
import { trainingDecisions, trainingQueue, type TrainingDecision } from './repertoireTrainingCore.ts';
import {
  acknowledgedSourceIdentities,
  analyzedMistakes,
  partitionOccurrences,
  sourceIdentity,
  sourceOf,
  type TrainingOccurrence,
} from './repertoireTrainingSources.ts';

interface AttemptRow {
  id: string;
  decision_key: string;
  color: RepertoireColor;
  study_id: string;
  study_revision: string;
  decision_signature: string;
  hinted: number;
  superseded: number;
  submitted_uci: string | null;
  outcome: OpeningResult['outcome'] | null;
  due_at: string | number | null;
}

const invalid = (message: string) => new StudyError(message, 'invalid', 400);
const stale = () =>
  new StudyError('The study changed. Refresh this decision before continuing.', 'conflict', 409);

function hint(decision: TrainingDecision): OpeningHint {
  return {
    moves: decision.choices.map(choice => ({
      san: choice.san ?? '',
      notes: [...choice.leadingComments, ...choice.comments].map(visibleNote),
    })),
  };
}

async function attempt(service: StudyService, id: string): Promise<AttemptRow> {
  const rows = await service.db.execute<AttemptRow>({
    sql: 'SELECT * FROM repertoire_training_attempts WHERE user_id = ? AND id = ?',
    args: [service.userId, id],
  });
  if (!rows.rows[0]) throw invalid('Opening attempt not found.');
  if (rows.rows[0].superseded) throw stale();
  return rows.rows[0];
}

async function currentDecision(service: StudyService, row: AttemptRow): Promise<TrainingDecision> {
  let study;
  try {
    study = await service.read(row.color);
  } catch (error) {
    if (
      (error instanceof StudyError && error.code === 'invalid') ||
      (error instanceof Error && error.message === 'PGN contains no games')
    )
      throw stale();
    throw error;
  }
  if (study.id !== row.study_id || study.revision !== row.study_revision) throw stale();
  const decision = trainingDecisions([study]).find(item => item.key === row.decision_key);
  if (!decision || decision.signature !== row.decision_signature) throw stale();
  return decision;
}

function result(decision: TrainingDecision, row: AttemptRow): OpeningResult {
  const chosen = decision.choices.find(choice => choice.uci === row.submitted_uci);
  const reply = chosen?.children[0];
  return {
    moves: row.outcome === 'correct' && !row.hinted ? [] : hint(decision).moves,
    outcome: row.outcome!,
    usedHint: !!row.hinted,
    dueAt: Number(row.due_at),
    fen: reply?.fen ?? chosen?.fen ?? decision.node.fen,
    opponentSan: reply?.san ?? null,
  };
}

export async function startOpeningTask(
  service: StudyService,
  decision: TrainingDecision,
  priority: OpeningTask['priority'],
  remaining: number,
  sources: TrainingOccurrence[],
  now = Date.now(),
): Promise<OpeningTask> {
  const pending = await service.db.execute<{ id: string }>({
    sql: `SELECT id FROM repertoire_training_attempts
      WHERE user_id=? AND decision_key=? AND study_revision=? AND decision_signature=? AND outcome IS NULL
      AND superseded=0
      ORDER BY created_at DESC LIMIT 1`,
    args: [service.userId, decision.key, decision.studyRevision, decision.signature],
  });
  const id = pending.rows[0]?.id ?? randomUUID();
  const previous = await service.db.execute<{ hinted: number | null }>({
    sql: `SELECT MAX(hinted) AS hinted FROM repertoire_training_attempts WHERE user_id=? AND decision_key=?
      AND outcome IS NULL AND superseded=0`,
    args: [service.userId, decision.key],
  });
  if (!pending.rows[0]) {
    const references = sources.map(source => ({
      game_id: source.gameId,
      analysis_version: source.analysisVersion,
      decision_key: source.decisionKey,
      ply: source.ply,
      kind: source.kind,
    }));
    await service.db.execute({
      sql: `WITH created AS (
        INSERT INTO repertoire_training_attempts
          (user_id,id,decision_key,color,study_id,study_revision,chapter_id,decision_signature,created_at,hinted)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING user_id,id
      )
      INSERT INTO repertoire_training_attempt_sources
        (user_id,attempt_id,game_id,analysis_version,decision_key,ply,kind)
      SELECT created.user_id,created.id,refs.game_id,refs.analysis_version,refs.decision_key,refs.ply,refs.kind
      FROM created CROSS JOIN jsonb_to_recordset(?::jsonb)
        AS refs(game_id text,analysis_version text,decision_key text,ply integer,kind text)
      ON CONFLICT DO NOTHING`,
      args: [
        service.userId,
        id,
        decision.key,
        decision.color,
        decision.studyId,
        decision.studyRevision,
        decision.chapterId,
        decision.signature,
        now,
        previous.rows[0]?.hinted ?? 0,
        JSON.stringify(references),
      ],
    });
  } else if (previous.rows[0]?.hinted) {
    await service.db.execute({
      sql: 'UPDATE repertoire_training_attempts SET hinted=1 WHERE user_id=? AND id=?',
      args: [service.userId, id],
    });
  }
  const capturedRows = await service.db.execute<{
    game_id: string;
    analysis_version: string;
    decision_key: string;
    ply: number;
    kind: TrainingOccurrence['kind'];
  }>({
    sql: `SELECT game_id,analysis_version,decision_key,ply,kind FROM repertoire_training_attempt_sources
      WHERE user_id=? AND attempt_id=?`,
    args: [service.userId, id],
  });
  const captured = new Set(
    capturedRows.rows.map(row =>
      sourceIdentity({
        gameId: row.game_id,
        analysisVersion: row.analysis_version,
        decisionKey: row.decision_key,
        ply: row.ply,
        kind: row.kind,
      }),
    ),
  );
  return {
    attemptId: id,
    decisionKey: decision.key,
    color: decision.color,
    fen: decision.node.fen,
    studyId: decision.studyId,
    chapterId: decision.chapterId,
    priority,
    remaining,
    sources: [
      ...new Map(
        sources
          .filter(source => captured.has(sourceIdentity(source)))
          .map(source => [sourceIdentity(source), sourceOf(source)]),
      ).values(),
    ],
  };
}

export async function nextOpeningTask(
  service: StudyService,
  color: RepertoireColor,
  excluded: ReadonlySet<string>,
  mistakeKeys: ReadonlySet<string> = new Set(),
  now = Date.now(),
  gameKeys: ReadonlySet<string> = new Set(),
  sourcesByDecision: ReadonlyMap<string, TrainingOccurrence[]> = new Map(),
  currentStudy?: RepertoireStudy,
): Promise<OpeningTask | null> {
  const study = currentStudy ?? (await service.read(color));
  const records = await service.db.execute<{
    decision_key: string;
    revision: string;
    due_at: string | number;
    repetitions: number;
    interval_days: number;
    ease: number;
  }>({
    sql: 'SELECT * FROM repertoire_progress WHERE user_id = ?',
    args: [service.userId],
  });
  const queue = trainingQueue(
    trainingDecisions([study]),
    records.rows.map(row => ({
      decisionKey: row.decision_key,
      revision: row.revision,
      dueAt: Number(row.due_at),
      repetitions: row.repetitions,
      intervalDays: row.interval_days,
      ease: row.ease,
    })),
    mistakeKeys,
    now,
    excluded,
    gameKeys,
  );
  const selected = queue[0];
  if (!selected) return null;
  return startOpeningTask(
    service,
    selected.decision,
    selected.priority,
    queue.length,
    sourcesByDecision.get(selected.decision.key) ?? [],
    now,
  );
}

export async function hintOpeningTask(service: StudyService, id: string): Promise<OpeningHint> {
  const row = await attempt(service, id);
  const decision = await currentDecision(service, row);
  if (row.outcome) return hint(decision);
  await service.db.execute({
    sql: 'UPDATE repertoire_training_attempts SET hinted = 1 WHERE user_id = ? AND id = ?',
    args: [service.userId, id],
  });
  return hint(decision);
}

export async function submitOpeningTask(
  service: StudyService,
  id: string,
  uci: string,
  now = Date.now(),
  verifiedMistakes: ReadonlySet<string> = new Set(),
): Promise<OpeningResult> {
  const row = await attempt(service, id);
  const decision = await currentDecision(service, row);
  if (row.outcome) {
    if (row.submitted_uci !== uci) throw new StudyError('Attempt already completed.', 'conflict', 409);
    return result(decision, row);
  }
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw invalid('Choose a legal move.');
  const chess = new Chess(decision.node.fen);
  try {
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    throw invalid('Choose a legal move.');
  }
  const outcome = decision.choices.some(choice => choice.uci === uci)
    ? 'correct'
    : verifiedMistakes.has(uci)
      ? 'game-mistake'
      : 'off-repertoire';
  const existing = await service.db.execute<{
    revision: string;
    repetitions: number;
    interval_days: number;
    ease: number;
  }>({
    sql: 'SELECT revision,repetitions,interval_days,ease FROM repertoire_progress WHERE user_id = ? AND decision_key = ?',
    args: [service.userId, decision.key],
  });
  const saved = existing.rows[0]?.revision === decision.signature ? existing.rows[0] : undefined;
  const pendingHints = await service.db.execute<{ hinted: number | null }>({
    sql: `SELECT MAX(hinted) AS hinted FROM repertoire_training_attempts
      WHERE user_id=? AND decision_key=? AND outcome IS NULL AND superseded=0`,
    args: [service.userId, decision.key],
  });
  const usedHint = !!pendingHints.rows[0]?.hinted;
  const schedule = nextSchedule(
    {
      ease: saved?.ease ?? 2.5,
      intervalDays: saved?.interval_days ?? 0,
      reps: saved?.repetitions ?? 0,
      lapses: 0,
    },
    outcome === 'correct' && !usedHint ? 'solved' : 'failed',
    now,
  );
  // Keep the grade atomic on the study lock's dedicated connection, even with a one-connection pool.
  await service.db.execute({
    sql: `WITH progress AS (
        INSERT INTO repertoire_progress (user_id,decision_key,revision,due_at,repetitions,interval_days,ease)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id,decision_key) DO UPDATE SET
        revision=excluded.revision,due_at=excluded.due_at,repetitions=excluded.repetitions,
        interval_days=excluded.interval_days,ease=excluded.ease RETURNING 1
      ), obsolete AS (
        UPDATE repertoire_training_attempts SET superseded=1
        WHERE user_id=? AND decision_key=? AND id<>? AND outcome IS NULL RETURNING 1
      )
      UPDATE repertoire_training_attempts
      SET submitted_uci=?,outcome=?,due_at=?,completed_at=?,hinted=?
      WHERE user_id=? AND id=? AND EXISTS (SELECT 1 FROM progress)`,
    args: [
      service.userId,
      decision.key,
      decision.signature,
      schedule.dueAt,
      schedule.reps,
      schedule.intervalDays,
      schedule.ease,
      service.userId,
      decision.key,
      id,
      uci,
      outcome,
      schedule.dueAt,
      now,
      usedHint ? 1 : 0,
      service.userId,
      id,
    ],
  });
  return result(decision, {
    ...row,
    hinted: usedHint ? 1 : 0,
    outcome,
    submitted_uci: uci,
    due_at: schedule.dueAt,
  });
}

export function repertoireTrainingRoutes({
  db,
  config,
  fetch,
}: {
  db: Db;
  config: Config;
  fetch: typeof globalThis.fetch;
}): Hono<Env> {
  const app = new Hono<Env>();
  app.use('*', requireUser(db));
  app.onError((error, c) => {
    if (error instanceof StudyError) return c.json({ error: error.message, code: error.code }, error.status);
    return c.json({ error: 'Opening training unavailable.', code: 'remote' }, 502);
  });
  app.post('/next', async c => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || (body.color !== 'white' && body.color !== 'black')) throw invalid('Choose White or Black.');
    const excluded = body.excluded ?? [];
    if (
      !Array.isArray(excluded) ||
      excluded.length > 10000 ||
      excluded.some(value => typeof value !== 'string' || value.length > 150)
    )
      throw invalid('Invalid completed decisions.');
    const userId = c.get('user').id;
    let processingWarning: string | null = null;
    try {
      const processing = await processPendingOpeningGames(db, config, fetch, userId);
      if (processing.failed) processingWarning = 'Some game processing failed and will be retried.';
    } catch {
      processingWarning = 'Game processing could not run. Check access or reconciliation and retry.';
    }
    return withStudyService(db, config, fetch, userId, async service => {
      const color = body.color as RepertoireColor;
      const study = await service.read(color);
      const occurrences = (await readOpeningOccurrences(service.db, userId)).filter(
        row => row.color === color,
      );
      const acknowledged = await acknowledgedSourceIdentities(service.db, userId);
      const sources = partitionOccurrences(
        occurrences,
        new Set(trainingDecisions([study]).map(decision => decision.key)),
        acknowledged,
      );
      return c.json({
        task: await nextOpeningTask(
          service,
          color,
          new Set(excluded as string[]),
          sources.mistakeKeys,
          Date.now(),
          sources.gameKeys,
          sources.byDecision,
          study,
        ),
        unresolved: sources.unresolved.map(sourceOf),
        processingWarning,
      });
    });
  });
  app.post('/:id/hint', c =>
    withStudyService(db, config, fetch, c.get('user').id, async service =>
      c.json(await hintOpeningTask(service, c.req.param('id'))),
    ),
  );
  app.post('/:id/attempt', async c => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body.uci !== 'string') throw invalid('Choose a legal move.');
    const userId = c.get('user').id;
    return withStudyService(db, config, fetch, userId, async service => {
      const row = await attempt(service, c.req.param('id'));
      const occurrences = await readOpeningOccurrences(service.db, userId);
      return c.json(
        await submitOpeningTask(
          service,
          row.id,
          body.uci as string,
          Date.now(),
          analyzedMistakes(occurrences, row.decision_key),
        ),
      );
    });
  });
  return app;
}
