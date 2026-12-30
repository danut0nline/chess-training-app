// Types shared between the daily-plan feature modules.

export interface PlanError {
  needsReconnect: boolean;
  randomError?: string;
  openingError?: string;
}

export interface PickedBand {
  ids: string[];
  ratingMin: number;
  ratingMax: number;
}

// Outcome of lazily building one plan section: the user-facing error (if any)
// and whether rows were inserted, so ordering can be rewritten once at the end.
export interface EnsureOutcome {
  error?: string;
  changed: boolean;
}
