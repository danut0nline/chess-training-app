// DTOs shared between the Hono backend and the Snabbdom frontend.

import type { HangingExercise, HangingExerciseType } from './hanging';
import type { PuzzleAttemptInput, PuzzleResult, PuzzleRunItem, SectionCount } from './puzzle';
import type { EndgameObjective, EndgameSide, GeneratedMaterialFamily } from './endgame';
import type { OpeningPriority, OpeningSource, OpeningTask } from './repertoireTraining';

export type DailyPlanKind =
  | 'review'
  | 'reviewMistake'
  | 'rating'
  | 'calculation'
  | 'blind'
  | 'hanging'
  | 'endgame'
  | 'opening';
export type DailyPlanResult = PuzzleResult | 'skipped';
export type DailyPlanMode = 'normal' | 'completeCalculation';

export type DailyPlanSectionCount = SectionCount;

export interface DailyPlanCounts extends SectionCount {
  review: DailyPlanSectionCount;
  reviewMistakes: DailyPlanSectionCount;
  rating: DailyPlanSectionCount;
  calculation: DailyPlanSectionCount;
  blind: DailyPlanSectionCount;
  hanging: DailyPlanSectionCount;
  endgame: DailyPlanSectionCount;
  opening: DailyPlanSectionCount;
}

export interface DailyPlanSettings {
  review: number;
  reviewMistakes: number;
  rating: number;
  calculation: number;
  blind: number;
  hanging: number;
  endgameEnabled: boolean;
  endgameMaterialFamily: GeneratedMaterialFamily;
  endgameSide: EndgameSide;
  endgameObjective: EndgameObjective;
  openingEnabled: boolean;
  openingCount: number;
}

export interface DailyPlanSummary {
  date: string;
  sessionId?: string;
  createdAt: number;
  puzzleRating?: number;
  ratingMin?: number;
  ratingMax?: number;
  randomError?: string;
  needsReconnect: boolean;
  openingAvailable: boolean;
  openingIncluded: boolean;
  openingError?: string;
  counts: DailyPlanCounts;
}

export interface MistakePlanExplanation {
  status: 'disabled' | 'insufficient' | 'prioritized' | 'no-matching-due';
  limit: number;
  selected: number;
  prioritized: number;
  areas: Array<{
    startMove: number;
    endMove: number;
    mistakes: number;
    blunders: number;
    games: number;
    selected: number;
  }>;
}

export interface DailyPlanItem {
  position: number;
  kind: DailyPlanKind;
  hangingType?: HangingExerciseType;
  puzzleId: string;
  rating: number;
  themes: string[];
  completed: boolean;
  result?: DailyPlanResult;
  completedAt?: number;
  opening?: DailyPlanOpeningReference;
}

export interface DailyPlanOpeningReference {
  decisionKey: string;
  color: 'white' | 'black';
  studyId: string;
  chapterId: string;
  studyRevision: string;
  decisionSignature: string;
  priority: OpeningPriority;
}

export interface DailyPlanOpeningRun extends OpeningTask {
  taskId: string;
  position: number;
  index: number;
  total: number;
}

export interface DailyPlanOpeningNext {
  task: DailyPlanOpeningRun | null;
  plan: DailyPlanSummary;
  openingRecovery?: { error: string; taskId: string };
  error?: string;
  processingWarning?: string;
  unresolved?: OpeningSource[];
}

export interface DailyPlan extends DailyPlanSummary {
  settings: DailyPlanSettings;
  settingsAppliedToCurrentPlan: boolean;
  items: DailyPlanItem[];
  mistakeExplanation?: MistakePlanExplanation;
}

export interface DailyPlanRunPuzzle extends PuzzleRunItem {
  kind: DailyPlanKind;
  mode: DailyPlanMode;
  position: number;
  index: number;
  total: number;
  hanging?: HangingExercise;
}

export interface DailyPlanNext {
  done: boolean;
  plan: DailyPlanSummary;
  puzzle?: DailyPlanRunPuzzle;
  opening?: DailyPlanOpeningRun;
  openingRecovery?: { error: string; taskId: string };
  endgame?: {
    challengeId: string;
    position: number;
    index: number;
    total: number;
  };
}

export interface DailyPlanAttemptInput extends PuzzleAttemptInput {
  date: string;
  sessionId?: string;
  retryId?: string;
}

export interface DailyPlanSessionHistory {
  sessions: DailyPlan[];
  hasMore: boolean;
}

export const DAILY_PLAN_RANDOM_COUNT = 5;
export const DEFAULT_DAILY_PLAN_SETTINGS: DailyPlanSettings = {
  review: 50,
  reviewMistakes: 5,
  rating: DAILY_PLAN_RANDOM_COUNT,
  calculation: DAILY_PLAN_RANDOM_COUNT,
  blind: DAILY_PLAN_RANDOM_COUNT,
  hanging: DAILY_PLAN_RANDOM_COUNT,
  openingEnabled: false,
  openingCount: 10,
  endgameEnabled: true,
  endgameMaterialFamily: 'KPvK',
  endgameSide: 'white',
  endgameObjective: 'win',
};
export const DAILY_PLAN_SETTING_MAX = 50;
export const DAILY_PLAN_OPENING_MAX = DAILY_PLAN_SETTING_MAX;
export const DAILY_PLAN_BAND = 100;

export const localPlanDate = (date = new Date()): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export const isValidPlanDate = (value: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};
