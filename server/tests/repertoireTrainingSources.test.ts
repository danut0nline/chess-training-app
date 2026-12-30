// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  analyzedMistakes,
  outstandingOccurrences,
  partitionOccurrences,
  sourceIdentity,
  sourceOf,
} from '../repertoireTrainingSources.ts';

describe('opening game source links', () => {
  it('only exposes trusted HTTPS game origins and never returns analyzed moves', () => {
    const occurrence = {
      gameId: 'game',
      analysisVersion: 'version',
      decisionKey: 'white|position',
      ply: 1,
      kind: 'off_repertoire' as const,
      evidence: '',
    };
    const source = (gameUrl: string) =>
      sourceOf({
        ...occurrence,
        evidence: JSON.stringify({ gameUrl, bestUci: 'e2e4', classification: 'good' }),
      });
    expect(source('https://lichess.org/game123')).toEqual({
      gameId: 'game',
      gameUrl: 'https://lichess.org/game123',
      ply: 1,
      kind: 'off_repertoire',
      classification: 'good',
    });
    for (const url of ['javascript:alert(1)', 'https://lichess.org.evil.test/game', 'https://u@lichess.org/'])
      expect(source(url).gameUrl).toBeNull();
    expect(sourceOf({ ...occurrence, evidence: '{' }).gameUrl).toBeNull();
  });

  it('only identifies analyzed mistakes at the same decision', () => {
    const occurrence = {
      gameId: 'game',
      analysisVersion: 'version',
      decisionKey: 'white|position',
      ply: 1,
      kind: 'mistake' as const,
      evidence: JSON.stringify({ playedUci: 'e2e4', classification: 'mistake' }),
    };
    expect(analyzedMistakes([occurrence], occurrence.decisionKey)).toEqual(new Set(['e2e4']));
    expect(analyzedMistakes([occurrence], 'black|position').size).toBe(0);
    expect(
      analyzedMistakes(
        [{ ...occurrence, evidence: JSON.stringify({ playedUci: 'e2e4', classification: 'good' }) }],
        occurrence.decisionKey,
      ).size,
    ).toBe(0);
    expect(analyzedMistakes([{ ...occurrence, evidence: '{' }], occurrence.decisionKey).size).toBe(0);
  });

  it('acknowledges exact occurrences without hiding later plies, kinds, or analyses', () => {
    const occurrence = {
      gameId: 'game',
      analysisVersion: 'first',
      decisionKey: 'white|position',
      ply: 1,
      kind: 'mistake' as const,
      evidence: '{}',
    };
    const changed = { ...occurrence, analysisVersion: 'second' };
    const anotherDecision = { ...occurrence, decisionKey: 'white|other' };
    const anotherPly = { ...occurrence, ply: 5 };
    const anotherKind = { ...occurrence, kind: 'off_repertoire' as const };
    expect(
      outstandingOccurrences(
        [occurrence, occurrence, changed, anotherDecision, anotherPly, anotherKind],
        new Set([sourceIdentity(occurrence)]),
      ),
    ).toEqual([changed, anotherDecision, anotherPly, anotherKind]);
  });

  it('only queues current decisions and retains every unresolved source', () => {
    const base = {
      gameId: 'game',
      analysisVersion: 'version',
      decisionKey: 'white|root',
      ply: 1,
      kind: 'mistake' as const,
      evidence: '{}',
    };
    const deviation = { ...base, gameId: 'second', kind: 'off_repertoire' as const };
    const unresolved = { ...base, gameId: 'third', decisionKey: 'white|missing' };
    const acknowledged = { ...base, gameId: 'old' };
    const partition = partitionOccurrences(
      [base, deviation, unresolved, acknowledged],
      new Set(['white|root']),
      new Set([sourceIdentity(acknowledged)]),
    );
    expect(partition.byDecision.get('white|root')).toEqual([base, deviation]);
    expect(partition.mistakeKeys).toEqual(new Set(['white|root']));
    expect(partition.gameKeys).toEqual(new Set(['white|root']));
    expect(partition.unresolved).toEqual([unresolved]);
  });
});
