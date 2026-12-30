import type { OpeningSource } from '../shared/repertoireTraining.ts';

export interface TrainingOccurrence {
  gameId: string;
  analysisVersion: string;
  decisionKey: string;
  kind: OpeningSource['kind'];
  evidence: string;
}

export const sourceIdentity = (
  source: Pick<TrainingOccurrence, 'gameId' | 'analysisVersion' | 'decisionKey'>,
) => JSON.stringify([source.gameId, source.analysisVersion, source.decisionKey]);

export function outstandingOccurrences(
  occurrences: TrainingOccurrence[],
  acknowledged: ReadonlySet<string>,
): TrainingOccurrence[] {
  return occurrences.filter(occurrence => !acknowledged.has(sourceIdentity(occurrence)));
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
    kind: occurrence.kind,
    classification: typeof evidence?.classification === 'string' ? evidence.classification : null,
  };
}
