export type RatingModule = 'dailyPlan' | 'solve' | 'woodpecker' | 'review' | 'hanging' | 'attackedPieces';

/** Stable training skills; these are intentionally independent of source modules. */
export const RATING_SKILL_TYPES = [
  'normalTactics',
  'fullCalculation',
  'blindTactics',
  'hangingAfterMove',
  'hangingAfterVariation',
  'undefendedPieces',
  'attackedPieces',
] as const;

export type RatingSkillType = (typeof RATING_SKILL_TYPES)[number];

export interface RatingModuleSummary {
  module: RatingModule;
  games: number;
  wins: number;
  losses: number;
}

export interface RatingTrendSummary {
  /** null represents the full history since the initial 1500 rating. */
  periodDays: 30 | 90 | null;
  startRating: number;
  currentRating: number;
  ratingChange: number;
  ratedAttempts: number;
}

export interface RatingTrendOverview {
  days30: RatingTrendSummary;
  days90: RatingTrendSummary;
  allTime: RatingTrendSummary;
}

export interface RatingSkillSummary {
  skillType: RatingSkillType;
  rating: number;
  ratingDeviation: number;
  games: number;
  wins: number;
  losses: number;
  /** Accepted first-result rating events; practice and ineligible repeats are excluded. */
  attempts: number;
  /** Number of rated results represented by this skill's solve-rate sample. */
  sampleSize: number;
  firstTrySolveRate: number | null;
  medianResponseTimeMs: number | null;
  responseTimeSampleSize: number;
  provisional: boolean;
  comparisonEligible: boolean;
  trends: RatingTrendOverview;
  // Source-module breakdowns for this puzzle skill.
  modules?: RatingModuleSummary[];
  sourceModules?: RatingModuleSummary[];
  byModule?: RatingModuleSummary[];
}

export interface RatingUnclassifiedSummary {
  games: number;
  wins: number;
  losses: number;
}

export interface AppRatingOverview {
  rating: number;
  ratingDeviation: number;
  games: number;
  wins: number;
  losses: number;
  attempts: number;
  sampleSize: number;
  firstTrySolveRate: number | null;
  medianResponseTimeMs: number | null;
  responseTimeSampleSize: number;
  provisional: boolean;
  comparisonEligible: boolean;
  trends: RatingTrendOverview;
  modules: RatingModuleSummary[];
  skillTypes: RatingSkillSummary[];
  /** Historical ledger events whose skill could not be reliably recovered. */
  legacyUnclassified: RatingUnclassifiedSummary;
  updatedAt?: number;
}
