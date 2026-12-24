export type RatingModule = 'dailyPlan' | 'solve' | 'woodpecker' | 'review' | 'hanging';

/** Stable training skills; these are intentionally independent of source modules. */
export const RATING_SKILL_TYPES = [
  'normalTactics',
  'fullCalculation',
  'blindTactics',
  'hangingAfterMove',
  'hangingAfterVariation',
  'undefendedPieces',
] as const;

export type RatingSkillType = (typeof RATING_SKILL_TYPES)[number];

export interface RatingModuleSummary {
  module: RatingModule;
  games: number;
  wins: number;
  losses: number;
}

export interface RatingSkillSummary {
  skillType: RatingSkillType;
  rating: number;
  ratingDeviation: number;
  games: number;
  wins: number;
  losses: number;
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
  modules: RatingModuleSummary[];
  skillTypes: RatingSkillSummary[];
  /** Historical ledger events whose skill could not be reliably recovered. */
  legacyUnclassified: RatingUnclassifiedSummary;
  updatedAt?: number;
}
