import { randomUUID } from 'node:crypto';
import type { DailyPlanOpeningReference, DailyPlanOpeningRun } from '../../shared/dailyPlan.ts';
import type { OpeningPriority } from '../../shared/repertoireTraining.ts';
import type { Config } from '../config.ts';
import type { Db } from '../db.ts';
import { StudyError } from '../repertoireRemote.ts';
import {
  acknowledgedSourceIdentities,
  partitionOccurrences,
  type TrainingOccurrence,
} from '../repertoireTrainingSources.ts';
import { processPendingOpeningGames, readOpeningOccurrences } from '../repertoireIncremental.ts';
import { startOpeningTask } from '../repertoireTraining.ts';
import { trainingDecisions, trainingQueue, type TrainingDecision } from '../repertoireTrainingCore.ts';
import { withStudyService, type StudyService } from '../repertoireStudies.ts';

interface DailyOpeningCandidate {
  reference: DailyPlanOpeningReference;
  decision: TrainingDecision;
  sources: TrainingOccurrence[];
  dueAt: number;
}

const priorityOrder: Record<OpeningPriority, number> = { mistake: 0, review: 1, game: 2, new: 3 };

async function candidatesFor(
  service: StudyService,
  userId: string,
  now: number,
  excluded: ReadonlySet<string> = new Set(),
): Promise<{ candidates: DailyOpeningCandidate[]; errors: string[] }> {
  const errors: string[] = [];
  const studies = [];
  for (const color of ['white', 'black'] as const) {
    try {
      studies.push(await service.read(color));
    } catch (error) {
      errors.push(
        `${color === 'white' ? 'White' : 'Black'} repertoire unavailable: ${
          error instanceof Error ? error.message : 'study read failed'
        }`,
      );
    }
  }
  if (!studies.length) return { candidates: [], errors };

  const occurrences = await readOpeningOccurrences(service.db, userId);
  const acknowledged = await acknowledgedSourceIdentities(service.db, userId);
  const progressRows = await service.db.execute<{
    decision_key: string;
    revision: string;
    due_at: string | number;
    repetitions: number;
    interval_days: number;
    ease: number;
  }>({
    sql: 'SELECT * FROM repertoire_progress WHERE user_id = ?',
    args: [userId],
  });
  const progress = progressRows.rows.map(row => ({
    decisionKey: row.decision_key,
    revision: row.revision,
    dueAt: Number(row.due_at),
    repetitions: Number(row.repetitions),
    intervalDays: Number(row.interval_days),
    ease: Number(row.ease),
  }));
  const candidates: DailyOpeningCandidate[] = [];
  for (const study of studies) {
    const decisions = trainingDecisions([study]);
    const sourceGroups = partitionOccurrences(
      occurrences.filter(row => row.color === study.color),
      new Set(decisions.map(decision => decision.key)),
      acknowledged,
    );
    const queue = trainingQueue(decisions, progress, sourceGroups.mistakeKeys, now, excluded).filter(
      item => item.priority !== 'game',
    );
    for (const queued of queue) {
      const decision = queued.decision;
      const progressRow = progress.find(record => record.decisionKey === decision.key);
      candidates.push({
        reference: {
          decisionKey: decision.key,
          color: decision.color,
          studyId: decision.studyId,
          chapterId: decision.chapterId,
          studyRevision: decision.studyRevision,
          decisionSignature: decision.signature,
          priority: queued.priority,
        },
        decision,
        sources: sourceGroups.byDecision.get(decision.key) ?? [],
        dueAt: progressRow?.dueAt ?? 0,
      });
    }
  }
  candidates.sort(
    (a, b) =>
      priorityOrder[a.reference.priority] - priorityOrder[b.reference.priority] ||
      (a.reference.priority === 'review' ? a.dueAt - b.dueAt : 0) ||
      a.reference.color.localeCompare(b.reference.color) ||
      a.reference.decisionKey.localeCompare(b.reference.decisionKey),
  );
  return { candidates, errors };
}

async function prepareCandidates(
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  excluded: ReadonlySet<string> = new Set(),
): Promise<{ candidates: DailyOpeningCandidate[]; errors: string[] }> {
  const errors: string[] = [];
  try {
    const processing = await processPendingOpeningGames(db, config, fetchImpl, userId);
    if (processing.failed) errors.push('Some opening game processing failed and will be retried.');
  } catch {
    errors.push('Opening game processing could not run. Check access or reconciliation and retry.');
  }
  const result = await withStudyService(db, config, fetchImpl, userId, service =>
    candidatesFor(service, userId, Date.now(), excluded),
  );
  return { candidates: result.candidates, errors: [...errors, ...result.errors] };
}

export async function ensureDailyPlanOpenings(
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  planDate: string,
): Promise<string | undefined> {
  const planResult = await db.execute<{
    opening_enabled: number;
    opening_count: number;
    opening_ready: number;
    opening_error: string | null;
  }>({
    sql: `SELECT opening_enabled, opening_count, opening_ready, opening_error
          FROM daily_plans WHERE user_id = ? AND plan_date = ?`,
    args: [userId, planDate],
  });
  const plan = planResult.rows[0];
  if (!plan || Number(plan.opening_ready) !== 0) return plan?.opening_error ?? undefined;
  const claim = await db.execute({
    sql: `UPDATE daily_plans SET opening_ready = -1
          WHERE user_id = ? AND plan_date = ? AND opening_ready = 0`,
    args: [userId, planDate],
  });
  if (!claim.rowsAffected) return undefined;
  if (Number(plan.opening_enabled) === 0) {
    await db.execute({
      sql: `UPDATE daily_plans SET opening_ready = 1, opening_error = NULL
            WHERE user_id = ? AND plan_date = ? AND opening_ready = -1`,
      args: [userId, planDate],
    });
    return undefined;
  }
  try {
    const result = await prepareCandidates(db, config, fetchImpl, userId);
    const selected = result.candidates.slice(0, Math.max(0, Math.min(50, Number(plan.opening_count))));
    const countResult = await db.execute({
      sql: 'SELECT COUNT(*) AS n FROM daily_plan_items WHERE user_id = ? AND plan_date = ?',
      args: [userId, planDate],
    });
    const start = Number(countResult.rows[0]?.n ?? 0);
    const statements = selected.flatMap(({ reference }, index) => {
      const position = start + index;
      return [
        {
          sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
                VALUES (?, ?, ?, 'opening', ?) ON CONFLICT DO NOTHING`,
          args: [userId, planDate, position, `opening:${reference.decisionKey}`],
        },
        {
          sql: `INSERT INTO daily_plan_openings
                (user_id, plan_date, position, decision_key, color, study_id, chapter_id,
                 study_revision, decision_signature, priority)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
          args: [
            userId,
            planDate,
            position,
            reference.decisionKey,
            reference.color,
            reference.studyId,
            reference.chapterId,
            reference.studyRevision,
            reference.decisionSignature,
            reference.priority,
          ],
        },
      ];
    });
    if (statements.length) await db.batch(statements, 'write');
    const openingError = result.errors.length ? result.errors.join(' ') : null;
    await db.execute({
      sql: `UPDATE daily_plans SET opening_ready = 1, opening_error = ?, updated_at = ?
            WHERE user_id = ? AND plan_date = ? AND opening_ready = -1`,
      args: [openingError, Date.now(), userId, planDate],
    });
    return openingError ?? undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Opening repertoire is unavailable.';
    await db.execute({
      sql: `UPDATE daily_plans SET opening_ready = 1, opening_error = ?, updated_at = ?
            WHERE user_id = ? AND plan_date = ? AND opening_ready = -1`,
      args: [message, Date.now(), userId, planDate],
    });
    return message;
  }
}

export async function openDailyPlanOpening(
  service: StudyService,
  userId: string,
  reference: DailyPlanOpeningReference,
  position: number,
  total: number,
  now = Date.now(),
): Promise<Omit<DailyPlanOpeningRun, 'taskId'>> {
  const study = await service.read(reference.color);
  if (study.id !== reference.studyId || study.revision !== reference.studyRevision)
    throw new StudyError(
      'The study changed. Refresh this daily-plan opening before continuing.',
      'conflict',
      409,
    );
  const decision = trainingDecisions([study]).find(item => item.key === reference.decisionKey);
  if (
    !decision ||
    decision.chapterId !== reference.chapterId ||
    decision.signature !== reference.decisionSignature
  )
    throw new StudyError(
      'This opening decision changed or was removed. Refresh it before continuing.',
      'conflict',
      409,
    );
  const occurrences = (await readOpeningOccurrences(service.db, userId)).filter(
    row => row.color === reference.color,
  );
  const sources =
    partitionOccurrences(
      occurrences,
      new Set([decision.key]),
      await acknowledgedSourceIdentities(service.db, userId),
    ).byDecision.get(decision.key) ?? [];
  const task = await startOpeningTask(service, decision, reference.priority, total, sources, now);
  return { ...task, position, index: position + 1, total };
}

export async function refreshDailyPlanOpening(
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  planDate: string,
  position: number,
  taskId: string,
): Promise<{ refreshed: boolean; skipped: boolean; error?: string }> {
  const currentRows = await db.execute<{
    decision_key: string;
    attempt_id: string | null;
  }>({
    sql: `SELECT o.decision_key, o.attempt_id
          FROM daily_plan_openings o
          JOIN daily_plan_items i ON i.user_id=o.user_id AND i.plan_date=o.plan_date AND i.position=o.position
          WHERE o.user_id=? AND o.plan_date=? AND o.position=? AND o.task_id=? AND i.kind='opening' AND i.completed_at IS NULL`,
    args: [userId, planDate, position, taskId],
  });
  const current = currentRows.rows[0];
  if (!current) return { refreshed: false, skipped: false, error: 'This opening task is no longer pending.' };
  const excludedRows = await db.execute<{ decision_key: string }>({
    sql: 'SELECT decision_key FROM daily_plan_openings WHERE user_id=? AND plan_date=? AND position<>?',
    args: [userId, planDate, position],
  });
  const excluded = new Set(excludedRows.rows.map(row => row.decision_key));
  const result = await prepareCandidates(db, config, fetchImpl, userId, excluded);
  const next = result.candidates[0];
  const now = Date.now();
  if (!next) {
    if (result.errors.length) throw new StudyError(result.errors.join(' '), 'remote', 502);
    const changed = await db.transaction('write', async tx => {
      await tx.execute({ sql: 'SELECT pg_advisory_xact_lock(197, hashtext(?))', args: [userId] });
      const locked = await tx.execute({
        sql: `SELECT o.attempt_id FROM daily_plan_items i JOIN daily_plan_openings o
              ON i.user_id=o.user_id AND i.plan_date=o.plan_date AND i.position=o.position
              WHERE o.user_id=? AND o.plan_date=? AND o.position=? AND o.task_id=? AND i.completed_at IS NULL
              FOR UPDATE OF i, o`,
        args: [userId, planDate, position, taskId],
      });
      if (!locked.rows.length) return false;
      if (locked.rows[0].attempt_id)
        await tx.execute({
          sql: `UPDATE repertoire_training_attempts SET superseded=1
                WHERE user_id=? AND id=? AND outcome IS NULL`,
          args: [userId, locked.rows[0].attempt_id],
        });
      await tx.execute({
        sql: `UPDATE daily_plan_items SET completed_at=?, result='skipped'
              WHERE user_id=? AND plan_date=? AND position=? AND kind='opening' AND completed_at IS NULL`,
        args: [now, userId, planDate, position],
      });
      return true;
    });
    if (!changed)
      return { refreshed: false, skipped: false, error: 'This opening task is no longer pending.' };
    return {
      refreshed: false,
      skipped: true,
      error: result.errors.length
        ? result.errors.join(' ')
        : 'No current opening decisions are available; task skipped.',
    };
  }
  const changed = await db.transaction('write', async tx => {
    await tx.execute({ sql: 'SELECT pg_advisory_xact_lock(197, hashtext(?))', args: [userId] });
    const locked = await tx.execute({
      sql: `SELECT o.attempt_id FROM daily_plan_items i JOIN daily_plan_openings o
            ON i.user_id=o.user_id AND i.plan_date=o.plan_date AND i.position=o.position
            WHERE o.user_id=? AND o.plan_date=? AND o.position=? AND o.task_id=? AND i.completed_at IS NULL
            FOR UPDATE OF i, o`,
      args: [userId, planDate, position, taskId],
    });
    if (!locked.rows.length) return false;
    if (locked.rows[0].attempt_id)
      await tx.execute({
        sql: `UPDATE repertoire_training_attempts SET superseded=1
              WHERE user_id=? AND id=? AND outcome IS NULL`,
        args: [userId, locked.rows[0].attempt_id],
      });
    await tx.execute({
      sql: `UPDATE daily_plan_items SET puzzle_id=?
            WHERE user_id=? AND plan_date=? AND position=? AND kind='opening' AND completed_at IS NULL`,
      args: [`opening:${next.reference.decisionKey}`, userId, planDate, position],
    });
    await tx.execute({
      sql: `UPDATE daily_plan_openings SET decision_key=?, color=?, study_id=?, chapter_id=?,
              study_revision=?, decision_signature=?, priority=?, attempt_id=NULL, task_id=?
            WHERE user_id=? AND plan_date=? AND position=?`,
      args: [
        next.reference.decisionKey,
        next.reference.color,
        next.reference.studyId,
        next.reference.chapterId,
        next.reference.studyRevision,
        next.reference.decisionSignature,
        next.reference.priority,
        randomUUID(),
        userId,
        planDate,
        position,
      ],
    });
    return true;
  });
  if (!changed) return { refreshed: false, skipped: false, error: 'This opening task is no longer pending.' };
  return { refreshed: true, skipped: false };
}

export async function skipDailyPlanOpening(
  db: Db,
  userId: string,
  planDate: string,
  taskId: string,
): Promise<'skipped' | 'complete' | 'missing'> {
  return db.transaction('write', async tx => {
    await tx.execute({ sql: 'SELECT pg_advisory_xact_lock(197, hashtext(?))', args: [userId] });
    const row = await tx.execute<{ attempt_id: string | null; position: number; completed_at: unknown }>({
      sql: `SELECT o.attempt_id, i.position, i.completed_at FROM daily_plan_openings o
          JOIN daily_plan_items i ON i.user_id=o.user_id AND i.plan_date=o.plan_date AND i.position=o.position
          WHERE o.user_id=? AND o.plan_date=? AND o.task_id=? AND i.kind='opening'
          FOR UPDATE OF i, o`,
      args: [userId, planDate, taskId],
    });
    const item = row.rows[0];
    if (!item) return 'missing';
    if (item.completed_at != null) return 'complete';
    const attemptId = item.attempt_id;
    if (attemptId)
      await tx.execute({
        sql: `UPDATE repertoire_training_attempts SET superseded=1
              WHERE user_id=? AND id=? AND outcome IS NULL`,
        args: [userId, attemptId],
      });
    await tx.execute({
      sql: `UPDATE daily_plan_items SET completed_at=?, result='skipped'
            WHERE user_id=? AND plan_date=? AND position=? AND kind='opening' AND completed_at IS NULL`,
      args: [Date.now(), userId, planDate, item.position],
    });
    return 'skipped';
  });
}

export const openingReference = (row: Record<string, unknown>): DailyPlanOpeningReference => ({
  decisionKey: String(row.decision_key),
  color: row.color === 'black' ? 'black' : 'white',
  studyId: String(row.study_id),
  chapterId: String(row.chapter_id),
  studyRevision: String(row.study_revision),
  decisionSignature: String(row.decision_signature),
  priority: ['mistake', 'review', 'game', 'new'].includes(String(row.priority))
    ? (String(row.priority) as OpeningPriority)
    : 'new',
});

export const openingPosition = (row: Record<string, unknown>): number => Number(row.position);
