// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createTestDb } from './helpers/testDb.ts';
import { parsePgn } from '../repertoirePgn.ts';
import { hintOpeningTask, nextOpeningTask, submitOpeningTask } from '../repertoireTraining.ts';
import { trainingDecisions } from '../repertoireTrainingCore.ts';
import { acknowledgedSourceIdentities, sourceIdentity } from '../repertoireTrainingSources.ts';
import type { StudyService } from '../repertoireStudies.ts';
import type { RepertoireStudy } from '../../shared/repertoire.ts';

async function setup() {
  const db = await createTestDb();
  await db.execute("INSERT INTO users (id,username,created_at,updated_at) VALUES ('alice','alice',1,1)");
  const makeStudy = (moves: string): RepertoireStudy => {
    const parsed = parsePgn(`[Event "Test"]\n[Result "*"]\n\n${moves} *`)[0]!;
    return {
      id: 'study001',
      name: 'Test',
      color: 'white',
      revision: parsed.revision,
      chapters: [{ ...parsed, id: 'chapter1', name: 'Test' }],
    };
  };
  let study = makeStudy('1. e4 { note } (1. d4 { alternative } d5) e5 2. Nf3');
  const service = { db, userId: 'alice', read: async () => study } as unknown as StudyService;
  return { db, service, change: (moves: string) => (study = makeStudy(moves)) };
}

describe('opening training grading', () => {
  it('accepts legal alternatives, plays opponent response and replays the same attempt without another schedule', async () => {
    const { db, service } = await setup();
    const task = (await nextOpeningTask(service, 'white', new Set(), new Set(), 100))!;
    expect(task.fen).toContain(' w ');
    expect(JSON.stringify(task)).not.toContain('note');
    const first = await submitOpeningTask(service, task.attemptId, 'd2d4', 1000);
    expect(first).toMatchObject({ outcome: 'correct', opponentSan: 'd5', dueAt: 86401000 });
    expect(first.moves).toEqual([]);
    expect(JSON.stringify(first)).not.toContain('note');
    expect(await submitOpeningTask(service, task.attemptId, 'd2d4', 2000)).toEqual(first);
    await expect(submitOpeningTask(service, task.attemptId, 'e2e4')).rejects.toThrow('already completed');
    const rows = await db.execute('SELECT repetitions FROM repertoire_progress');
    expect(rows.rows[0]!.repetitions).toBe(1);
    const review = (await nextOpeningTask(service, 'white', new Set(), new Set(), 86401001))!;
    expect(review.priority).toBe('review');
    const second = await submitOpeningTask(service, review.attemptId, 'e2e4', 86401001);
    expect(second.dueAt).toBe(86401001 + 6 * 86400000);
    expect((await db.execute('SELECT repetitions FROM repertoire_progress')).rows[0]!.repetitions).toBe(2);
    for (const table of ['review_cards', 'lichess_submissions', 'app_rating_events'])
      expect((await db.execute(`SELECT * FROM ${table}`)).rows).toHaveLength(0);
  });

  it('records hints on the server and rejects invalid moves without grading', async () => {
    const { db, service } = await setup();
    const task = (await nextOpeningTask(service, 'white', new Set(), new Set(), 100))!;
    await expect(submitOpeningTask(service, task.attemptId, 'e2e5')).rejects.toThrow('legal move');
    expect((await db.execute('SELECT * FROM repertoire_progress')).rows).toHaveLength(0);
    expect((await hintOpeningTask(service, task.attemptId)).moves[0]!.notes).toEqual(['note']);
    expect((await nextOpeningTask(service, 'white', new Set(), new Set(), 200))!.attemptId).toBe(
      task.attemptId,
    );
    const answer = await submitOpeningTask(service, task.attemptId, 'e2e4', 1000);
    expect(answer).toMatchObject({ outcome: 'correct', usedHint: true });
    expect(answer.moves[0]!.notes).toEqual(['note']);
    expect((await db.execute('SELECT repetitions FROM repertoire_progress')).rows[0]!.repetitions).toBe(0);
  });

  it('distinguishes off-repertoire legal moves and rejects stale note edits without altering progress', async () => {
    const { db, service, change } = await setup();
    const task = (await nextOpeningTask(service, 'white', new Set(), new Set(), 100))!;
    change('1. e4 { changed } (1. d4 d5) e5 2. Nf3');
    await expect(submitOpeningTask(service, task.attemptId, 'e2e4')).rejects.toThrow('study changed');
    await expect(hintOpeningTask(service, task.attemptId)).rejects.toThrow('study changed');
    expect((await db.execute('SELECT * FROM repertoire_progress')).rows).toHaveLength(0);
    change('1. d4 d5');
    await expect(submitOpeningTask(service, task.attemptId, 'e2e4')).rejects.toThrow('study changed');
    change('1. e4 { changed } (1. d4 d5) e5 2. Nf3');
    const fresh = (await nextOpeningTask(service, 'white', new Set(), new Set(), 100))!;
    expect((await submitOpeningTask(service, fresh.attemptId, 'g1f3', 1000)).outcome).toBe('off-repertoire');
  });

  it('retains a hint penalty when an edited study requires a fresh attempt', async () => {
    const { db, service, change } = await setup();
    const task = (await nextOpeningTask(service, 'white', new Set(), new Set(), 100))!;
    await hintOpeningTask(service, task.attemptId);
    change('1. e4 { changed } (1. d4 d5) e5 2. Nf3');
    const fresh = (await nextOpeningTask(service, 'white', new Set(), new Set(), 200))!;
    expect(fresh.attemptId).not.toBe(task.attemptId);
    expect((await submitOpeningTask(service, fresh.attemptId, 'e2e4', 1000)).usedHint).toBe(true);
    expect((await db.execute('SELECT repetitions FROM repertoire_progress')).rows[0]!.repetitions).toBe(0);
    change('1. e4 { note } (1. d4 { alternative } d5) e5 2. Nf3');
    await expect(submitOpeningTask(service, task.attemptId, 'e2e4')).rejects.toThrow('study changed');
    expect((await db.execute('SELECT repetitions FROM repertoire_progress')).rows[0]!.repetitions).toBe(0);
  });

  it('distinguishes a matching analyzed mistake from another legal deviation', async () => {
    const { service } = await setup();
    const task = (await nextOpeningTask(service, 'white', new Set(), new Set(), 100))!;
    const result = await submitOpeningTask(service, task.attemptId, 'g1f3', 1000, new Set(['g1f3']));
    expect(result.outcome).toBe('game-mistake');
  });

  it('cannot bypass a hint by reverting between two outstanding study revisions', async () => {
    const { service, change } = await setup();
    const original = '1. e4 { note } (1. d4 { alternative } d5) e5 2. Nf3';
    const edited = '1. e4 { changed } (1. d4 d5) e5 2. Nf3';
    const first = (await nextOpeningTask(service, 'white', new Set(), new Set(), 100))!;
    change(edited);
    const second = (await nextOpeningTask(service, 'white', new Set(), new Set(), 200))!;
    change(original);
    await hintOpeningTask(service, first.attemptId);
    change(edited);
    const result = await submitOpeningTask(service, second.attemptId, 'e2e4', 1000);
    expect(result.usedHint).toBe(true);
    expect((await submitOpeningTask(service, second.attemptId, 'e2e4', 2000)).usedHint).toBe(true);
  });

  it('invalidates an attempt after a note edit without erasing learned progress', async () => {
    const { db, service, change } = await setup();
    const task = (await nextOpeningTask(service, 'white', new Set(), new Set(), 100))!;
    await submitOpeningTask(service, task.attemptId, 'e2e4', 1000);
    change('1. e4 { changed } (1. d4 { alternative } d5) e5 2. Nf3');
    await expect(submitOpeningTask(service, task.attemptId, 'e2e4', 2000)).rejects.toThrow('study changed');
    const next = (await nextOpeningTask(service, 'white', new Set(), new Set(), 2000))!;
    expect(next.decisionKey).not.toBe(task.decisionKey);
    expect((await db.execute('SELECT repetitions FROM repertoire_progress')).rows[0]!.repetitions).toBe(1);
  });

  it('requires a legal promotion choice and accepts saved underpromotion', async () => {
    const { db, service } = await setup();
    const chapter = parsePgn(
      '[Event "Promotion"]\n[Result "*"]\n[SetUp "1"]\n[FEN "4k3/P7/8/8/8/8/8/4K3 w - - 0 1"]\n\n1. a8=N *',
    )[0]!;
    const promotion = {
      ...service,
      read: async () => ({
        id: 'study001',
        name: 'Promotion',
        color: 'white' as const,
        revision: chapter.revision,
        chapters: [{ ...chapter, id: 'chapter1', name: 'Promotion' }],
      }),
    } as unknown as StudyService;
    const task = (await nextOpeningTask(promotion, 'white', new Set(), new Set(), 100))!;
    await expect(submitOpeningTask(promotion, task.attemptId, 'a7a8')).rejects.toThrow('legal move');
    expect((await db.execute('SELECT * FROM repertoire_progress')).rows).toHaveLength(0);
    expect((await submitOpeningTask(promotion, task.attemptId, 'a7a8n', 1000)).outcome).toBe('correct');
  });

  it('captures only source references present when an attempt starts', async () => {
    const { db, service } = await setup();
    const key = trainingDecisions([await service.read('white')])[0]!.key;
    const source = {
      gameId: 'game1',
      analysisVersion: 'first',
      decisionKey: key,
      ply: 1,
      kind: 'mistake' as const,
      evidence: JSON.stringify({ gameUrl: 'https://lichess.org/game1' }),
    };
    const laterPly = { ...source, ply: 5 };
    const laterKind = { ...source, kind: 'off_repertoire' as const };
    const laterAnalysis = { ...source, analysisVersion: 'second' };
    const first = (await nextOpeningTask(
      service,
      'white',
      new Set(),
      new Set([key]),
      100,
      new Set(),
      new Map([[key, [source, source]]]),
    ))!;
    expect(first.sources.map(item => [item.ply, item.kind])).toEqual([[1, 'mistake']]);
    const pending = (await nextOpeningTask(
      service,
      'white',
      new Set(),
      new Set([key]),
      200,
      new Set(),
      new Map([[key, [source, laterPly, laterKind, laterAnalysis]]]),
    ))!;
    expect(pending.attemptId).toBe(first.attemptId);
    expect(pending.sources.map(item => [item.ply, item.kind])).toEqual([[1, 'mistake']]);
    expect(await acknowledgedSourceIdentities(db, 'alice')).toEqual(new Set());
    const result = await submitOpeningTask(service, first.attemptId, 'e2e4', 1000);
    expect(await submitOpeningTask(service, first.attemptId, 'e2e4', 2000)).toEqual(result);
    const acknowledged = await db.execute(
      `SELECT s.game_id FROM repertoire_training_attempt_sources s JOIN repertoire_training_attempts a
       ON a.user_id=s.user_id AND a.id=s.attempt_id WHERE a.completed_at IS NOT NULL`,
    );
    expect(acknowledged.rows.map(row => row.game_id)).toEqual(['game1']);
    expect(await acknowledgedSourceIdentities(db, 'alice')).toEqual(new Set([sourceIdentity(source)]));
    expect(await acknowledgedSourceIdentities(db, 'bob')).toEqual(new Set());
    const next = (await nextOpeningTask(
      service,
      'white',
      new Set(),
      new Set([key]),
      2000,
      new Set(),
      new Map([[key, [laterPly, laterKind, laterAnalysis]]]),
    ))!;
    expect(next.attemptId).not.toBe(first.attemptId);
    expect(next.sources.map(item => [item.ply, item.kind])).toEqual([
      [5, 'mistake'],
      [1, 'off_repertoire'],
      [1, 'mistake'],
    ]);
  });
});
