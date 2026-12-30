import type { OpeningSource } from '../shared/repertoireTraining.ts';
import type { Db } from './db.ts';

export interface TrainingOccurrence {
  gameId: string;
  analysisVersion: string;
  decisionKey: string;
  ply: number;
  kind: OpeningSource['kind'];
  evidence: string;
}

export const sourceIdentity = (
  source: Pick<TrainingOccurrence, 'gameId' | 'analysisVersion' | 'decisionKey' | 'ply' | 'kind'>,
) => JSON.stringify([source.gameId, source.analysisVersion, source.decisionKey, source.ply, source.kind]);

export async function acknowledgedSourceIdentities(db: Db, userId: string): Promise<Set<string>> {
  const rows = await db.execute<{
    game_id: string;
    analysis_version: string;
    decision_key: string;
    ply: number;
    kind: TrainingOccurrence['kind'];
  }>({
    sql: `SELECT s.game_id,s.analysis_version,s.decision_key,s.ply,s.kind
      FROM repertoire_training_attempt_sources s
      JOIN repertoire_training_attempts a ON a.user_id=s.user_id AND a.id=s.attempt_id
      WHERE s.user_id=? AND a.completed_at IS NOT NULL AND a.outcome IS NOT NULL`,
    args: [userId],
  });
  return new Set(
    rows.rows.map(row =>
      sourceIdentity({
        gameId: row.game_id,
        analysisVersion: row.analysis_version,
        decisionKey: row.decision_key,
        ply: row.ply,
        kind: row.kind,
      }),
    ),
  );
}

export function outstandingOccurrences(
  occurrences: TrainingOccurrence[],
  acknowledged: ReadonlySet<string>,
): TrainingOccurrence[] {
  return occurrences.filter(occurrence => !acknowledged.has(sourceIdentity(occurrence)));
}

export function partitionOccurrences(
  occurrences: TrainingOccurrence[],
  decisionKeys: ReadonlySet<string>,
  acknowledged: ReadonlySet<string>,
): {
  byDecision: Map<string, TrainingOccurrence[]>;
  mistakeKeys: Set<string>;
  gameKeys: Set<string>;
  unresolved: TrainingOccurrence[];
} {
  const byDecision = new Map<string, TrainingOccurrence[]>();
  const mistakeKeys = new Set<string>();
  const gameKeys = new Set<string>();
  const unresolved: TrainingOccurrence[] = [];
  for (const occurrence of outstandingOccurrences(occurrences, acknowledged)) {
    if (!decisionKeys.has(occurrence.decisionKey)) {
      unresolved.push(occurrence);
      continue;
    }
    const sources = byDecision.get(occurrence.decisionKey) ?? [];
    sources.push(occurrence);
    byDecision.set(occurrence.decisionKey, sources);
    (occurrence.kind === 'mistake' ? mistakeKeys : gameKeys).add(occurrence.decisionKey);
  }
  return { byDecision, mistakeKeys, gameKeys, unresolved };
}

export function analyzedMistakes(occurrences: TrainingOccurrence[], decisionKey: string): Set<string> {
  const moves = new Set<string>();
  for (const occurrence of occurrences) {
    if (occurrence.decisionKey !== decisionKey || occurrence.kind !== 'mistake') continue;
    try {
      const evidence = JSON.parse(occurrence.evidence) as { playedUci?: unknown; classification?: unknown };
      if (
        (evidence?.classification === 'mistake' || evidence?.classification === 'blunder') &&
        typeof evidence.playedUci === 'string' &&
        /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(evidence.playedUci)
      )
        moves.add(evidence.playedUci);
    } catch {
      // An unreadable occurrence cannot establish an engine classification.
    }
  }
  return moves;
}

export function sourceOf(occurrence: TrainingOccurrence): OpeningSource {
  let evidence: { gameUrl?: unknown; classification?: unknown } = {};
  try {
    evidence = JSON.parse(occurrence.evidence);
  } catch {
    // Historical evidence can be unavailable without invalidating the occurrence.
  }
  let gameUrl: string | null = null;
  if (typeof evidence?.gameUrl === 'string') {
    try {
      const url = new URL(evidence.gameUrl);
      if (
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        !url.port &&
        ['lichess.org', 'www.chess.com', 'chess.com'].includes(url.hostname)
      )
        gameUrl = url.href;
    } catch {
      // Invalid source links are omitted instead of being rendered.
    }
  }
  return {
    gameId: occurrence.gameId,
    gameUrl,
    ply: Number.isInteger(occurrence.ply) && occurrence.ply > 0 ? occurrence.ply : null,
    kind: occurrence.kind,
    classification: typeof evidence?.classification === 'string' ? evidence.classification : null,
  };
}
