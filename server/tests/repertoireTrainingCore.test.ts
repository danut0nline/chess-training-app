// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parsePgn } from '../repertoirePgn.ts';
import { trainingDecisions, trainingQueue } from '../repertoireTrainingCore.ts';
import type { RepertoireStudy } from '../../shared/repertoire.ts';

const study = (moves: string, color: 'white' | 'black' = 'white'): RepertoireStudy => {
  const chapter = parsePgn(`[Event "Test"]\n[Result "*"]\n\n${moves} *`)[0]!;
  return {
    id: 'study001',
    name: 'Test',
    color,
    revision: chapter.revision,
    chapters: [{ ...chapter, id: 'chapter1', name: 'Test' }],
  };
};

describe('opening training decisions', () => {
  it('uses side to move and retains saved alternatives', () => {
    const white = trainingDecisions([study('1. e4 { First } (1. d4 { Second } d5) e5 2. Nf3')]);
    expect(white).toHaveLength(2);
    expect(white.find(d => d.node.ply === 0)?.choices.map(c => c.uci)).toEqual(['e2e4', 'd2d4']);
    const black = trainingDecisions([study('1. e4 e5 2. Nf3 Nc6', 'black')]);
    expect(black.map(d => d.node.ply)).toEqual([1, 3]);
  });

  it('prioritizes mistakes, overdue, then new and excludes future reviews', () => {
    const decisions = trainingDecisions([study('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4')]);
    const [a, b, c, d] = decisions;
    const record = (decision: typeof a, dueAt: number) => ({
      decisionKey: decision!.key,
      revision: decision!.signature,
      dueAt,
      repetitions: 1,
      intervalDays: 1,
      ease: 2.5,
    });
    const queue = trainingQueue(decisions, [record(b, 5), record(c, 20)], new Set([d!.key]), 10);
    expect(queue.map(item => item.priority)).toEqual(['mistake', 'review', 'new']);
    expect(queue.map(item => item.decision.key)).toEqual([d!.key, b!.key, a!.key]);
  });

  it('preserves progress through note edits but resets changed choices', () => {
    const original = trainingDecisions([study('1. e4 { Note } e5 2. Nf3')]);
    const changed = trainingDecisions([study('1. e4 { Changed } e5 2. Nf3')]);
    expect(changed[0]!.key).toBe(original[0]!.key);
    expect(changed[0]!.signature).toBe(original[0]!.signature);
    expect(changed[1]!.signature).toBe(original[1]!.signature);
    const changedMoves = trainingDecisions([study('1. e4 (1. d4) e5 2. Nf3')]);
    expect(changedMoves[0]!.signature).not.toBe(original[0]!.signature);
  });

  it('keeps analyzed deviations distinct from verified mistakes and overdue reviews', () => {
    const decisions = trainingDecisions([study('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4')]);
    const [mistake, review, deviation, unstudied] = decisions;
    const records = [review!, deviation!].map(decision => ({
      decisionKey: decision.key,
      revision: decision.signature,
      dueAt: decision === review ? 5 : 20,
      repetitions: 1,
      intervalDays: 1,
      ease: 2.5,
    }));
    const queue = trainingQueue(
      decisions,
      records,
      new Set([mistake!.key]),
      10,
      new Set(),
      new Set([deviation!.key]),
    );
    expect(queue.map(item => item.priority)).toEqual(['mistake', 'review', 'game', 'new']);
    expect(queue.at(-1)?.decision.key).toBe(unstudied!.key);
  });

  it('combines alternatives and notes from duplicate positions across chapters', () => {
    const first = study('1. e4 { First chapter } e5');
    const second = study('1. e4 { Second chapter } c5 (1... e5)');
    first.chapters.push({ ...second.chapters[0]!, id: 'chapter2' });
    const root = trainingDecisions([first])[0]!;
    expect(root.choices).toHaveLength(1);
    expect(root.choices[0]!.comments).toEqual(['First chapter', 'Second chapter']);
    expect(root.choices[0]!.children.map(child => child.uci)).toEqual(['e7e5', 'c7c5']);
    const signature = root.signature;
    first.chapters[1]!.root.children[0]!.comments.push('Edited');
    expect(trainingDecisions([first])[0]!.signature).toBe(signature);
  });

  it('continues past ten decisions without imposing a daily limit', () => {
    const decisions = trainingDecisions([
      study(
        '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 11. Nbd2 Bb7 12. Bc2 Re8',
      ),
    ]);
    const first = trainingQueue(decisions, [], new Set(), 0);
    expect(first).toHaveLength(12);
    const completed = new Set(first.slice(0, 10).map(item => item.decision.key));
    expect(trainingQueue(decisions, [], new Set(), 0, completed)).toHaveLength(2);
  });
});
