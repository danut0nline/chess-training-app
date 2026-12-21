export type RatingModule = 'dailyPlan' | 'solve' | 'woodpecker' | 'review' | 'hanging';

export interface RatingModuleSummary {
  module: RatingModule;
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
  updatedAt?: number;
}
