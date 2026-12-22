// Types shared between the daily-plan feature modules.

export interface PlanError {
  needsReconnect: boolean;
  randomError?: string;
}

export interface PickedBand {
  ids: string[];
  ratingMin: number;
  ratingMax: number;
}
