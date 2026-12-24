// Shared DTOs for normal, full-calculation, and blind-tactics performance
// metrics. The shapes intentionally retain several common aliases so callers
// and persisted metric snapshots can evolve without breaking older readers.

export const TACTICS_METRIC_MIN_SAMPLE = 5;
export const BLIND_RELIABLE_MIN_SAMPLE = 5;

export interface TacticsTimingMetric {
  medianMs: number | null;
  sampleSize: number;
  minMs?: number | null;
  maxMs?: number | null;
}

export interface TacticsRateMetric {
  rate: number | null;
  sampleSize: number;
}

export interface TacticsThemeMetric {
  theme: string;
  attempts: number;
  solved: number;
  solveRate: number | null;
}

export interface TacticsDifficultyBandMetric {
  min: number;
  max: number;
  attempts: number;
  solved: number;
  solveRate: number | null;
}

export interface TacticsSolutionLengthMetric {
  solutionLength: number;
  attempts: number;
  solved: number;
  solveRate: number | null;
}

export interface TacticsHiddenPlyMetric {
  hiddenPly: number;
  attempts: number;
  solved: number;
  solveRate: number | null;
  medianTimeMs: number | null;
  timeSampleSize: number;
}

export interface NormalTacticsMetrics {
  attempts: number;
  solved: number;
  failed: number;
  firstTrySolveRate: number | null;
  firstTrySampleSize: number;
  timeToFirstMove: TacticsTimingMetric;
  timeToFirstMoveMedianMs: number | null;
  timeToFirstMoveSampleSize: number;
  totalSolveTime: TacticsTimingMetric;
  totalSolveTimeMedianMs: number | null;
  totalSolveTimeSampleSize: number;
  solutionRate: number | null;
  giveUpRate: number | null;
  solutionGiveUpRate: number | null;
  byTheme: TacticsThemeMetric[];
  themes: TacticsThemeMetric[];
  themePerformance: TacticsThemeMetric[];
  byDifficultyBand: TacticsDifficultyBandMetric[];
  difficultyBands: TacticsDifficultyBandMetric[];
}

export interface FullCalculationMetrics {
  attempts: number;
  solved: number;
  failed: number;
  cleanFullLineSolveRate: number | null;
  fullLineSolveRate: number | null;
  preFirstMoveCalculationTime: TacticsTimingMetric;
  preFirstMoveMedianMs: number | null;
  preFirstMoveSampleSize: number;
  postFirstMoveTimeLimitViolations: number;
  timeLimitViolations: number;
  postMoveTimeLimitViolationRate: number | null;
  accuracyBySolutionLength: TacticsSolutionLengthMetric[];
  solutionLengths: TacticsSolutionLengthMetric[];
  totalSolveTime: TacticsTimingMetric;
  totalSolveTimeMedianMs: number | null;
}

export interface BlindTacticsMetrics {
  attempts: number;
  solved: number;
  failed: number;
  solveRate: number | null;
  byHiddenPly: TacticsHiddenPlyMetric[];
  hiddenPlyMetrics: TacticsHiddenPlyMetric[];
  resultsByHiddenPly: TacticsHiddenPlyMetric[];
  wrongMoveRate: number | null;
  giveUpRate: number | null;
  revealRate: number | null;
  wrongMoves: number;
  giveUps: number;
  reveals: number;
  medianTimeMs: number | null;
  medianTimeSampleSize: number;
  reliableHighestHiddenPly: number | null;
  reliableHighestHiddenPlyLevel: number | null;
  highestReliableHiddenPly: number | null;
  minReliableSampleSize: number;
}

export interface TacticsMetrics {
  normal: NormalTacticsMetrics;
  fullCalculation: FullCalculationMetrics;
  blind: BlindTacticsMetrics;
  normalTactics: NormalTacticsMetrics;
  fullCalc: FullCalculationMetrics;
  blindTactics: BlindTacticsMetrics;
}

export const emptyTiming = (): TacticsTimingMetric => ({
  medianMs: null,
  sampleSize: 0,
});

export const emptyNormalTacticsMetrics = (): NormalTacticsMetrics => ({
  attempts: 0,
  solved: 0,
  failed: 0,
  firstTrySolveRate: null,
  firstTrySampleSize: 0,
  timeToFirstMove: emptyTiming(),
  timeToFirstMoveMedianMs: null,
  timeToFirstMoveSampleSize: 0,
  totalSolveTime: emptyTiming(),
  totalSolveTimeMedianMs: null,
  totalSolveTimeSampleSize: 0,
  solutionRate: null,
  giveUpRate: null,
  solutionGiveUpRate: null,
  byTheme: [],
  themes: [],
  themePerformance: [],
  byDifficultyBand: [],
  difficultyBands: [],
});

export const emptyFullCalculationMetrics = (): FullCalculationMetrics => ({
  attempts: 0,
  solved: 0,
  failed: 0,
  cleanFullLineSolveRate: null,
  fullLineSolveRate: null,
  preFirstMoveCalculationTime: emptyTiming(),
  preFirstMoveMedianMs: null,
  preFirstMoveSampleSize: 0,
  postFirstMoveTimeLimitViolations: 0,
  timeLimitViolations: 0,
  postMoveTimeLimitViolationRate: null,
  accuracyBySolutionLength: [],
  solutionLengths: [],
  totalSolveTime: emptyTiming(),
  totalSolveTimeMedianMs: null,
});

export const emptyBlindTacticsMetrics = (): BlindTacticsMetrics => ({
  attempts: 0,
  solved: 0,
  failed: 0,
  solveRate: null,
  byHiddenPly: [],
  hiddenPlyMetrics: [],
  resultsByHiddenPly: [],
  wrongMoveRate: null,
  giveUpRate: null,
  revealRate: null,
  wrongMoves: 0,
  giveUps: 0,
  reveals: 0,
  medianTimeMs: null,
  medianTimeSampleSize: 0,
  reliableHighestHiddenPly: null,
  reliableHighestHiddenPlyLevel: null,
  highestReliableHiddenPly: null,
  minReliableSampleSize: BLIND_RELIABLE_MIN_SAMPLE,
});

export const emptyTacticsMetrics = (): TacticsMetrics => {
  const normal = emptyNormalTacticsMetrics();
  const fullCalculation = emptyFullCalculationMetrics();
  const blind = emptyBlindTacticsMetrics();
  return {
    normal,
    fullCalculation,
    blind,
    normalTactics: normal,
    fullCalc: fullCalculation,
    blindTactics: blind,
  };
};
