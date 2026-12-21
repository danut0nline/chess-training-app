import type { Report, RoundStat, ThemeStat, Weakness } from '../shared/woodpecker.ts';

export interface Attempt {
  puzzleId: string;
  round: number;
  durationMs: number;
  result: 'solved' | 'failed';
}

export interface ReportInput {
  runId: string;
  setId: string;
  setName: string;
  attempts: Attempt[];
  themesByPuzzle: Map<string, string[]>;
  generatedAt: number;
}

// A theme needs this many attempts before it is trusted as a weakness.
export const MIN_THEME_ATTEMPTS = 3;

// Weakness = inaccuracy dominates, slowness adds a secondary penalty.
// Both terms are normalized against the run so themes are comparable.
export function weaknessScore(accuracy: number, avgMs: number, overallAvgMs: number): number {
  const timeRatio = overallAvgMs > 0 ? avgMs / overallAvgMs : 1;
  const score = (1 - accuracy) * 100 + Math.max(0, timeRatio - 1) * 30;
  return Math.round(score * 10) / 10;
}

const avg = (ns: number[]): number => (ns.length ? Math.round(ns.reduce((a, b) => a + b, 0) / ns.length) : 0);

export interface ThemeAttempt {
  puzzleId: string;
  durationMs: number;
  result: 'solved' | 'failed';
}

export const themeStats = (attempts: ThemeAttempt[], themesByPuzzle: Map<string, string[]>): ThemeStat[] => {
  const byTheme = new Map<string, ThemeAttempt[]>();
  for (const attempt of attempts) {
    for (const theme of themesByPuzzle.get(attempt.puzzleId) ?? []) {
      byTheme.set(theme, [...(byTheme.get(theme) ?? []), attempt]);
    }
  }
  return [...byTheme.entries()]
    .map(([theme, list]) => {
      const solved = list.filter(a => a.result === 'solved');
      return {
        theme,
        attempts: list.length,
        solved: solved.length,
        failed: list.length - solved.length,
        accuracy: solved.length / list.length,
        avgMs: avg(list.map(a => a.durationMs)),
        avgSolvedMs: avg(solved.map(a => a.durationMs)),
      };
    })
    .sort((a, b) => b.attempts - a.attempts || a.theme.localeCompare(b.theme));
};

// Weakest themes first. Shared by the Woodpecker report and the daily plan's
// weakness-training session.
export const rankWeaknesses = (
  attempts: ThemeAttempt[],
  themesByPuzzle: Map<string, string[]>,
): Weakness[] => {
  const solvedTimes = attempts.filter(a => a.result === 'solved').map(a => a.durationMs);
  const overallAvgMs = avg(solvedTimes.length ? solvedTimes : attempts.map(a => a.durationMs));
  return themeStats(attempts, themesByPuzzle)
    .filter(t => t.attempts >= MIN_THEME_ATTEMPTS)
    .map(t => ({ theme: t.theme, score: weaknessScore(t.accuracy, t.avgMs, overallAvgMs) }))
    .sort((a, b) => b.score - a.score);
};

export function buildReport(input: ReportInput): Report {
  const { attempts } = input;

  const byRound = new Map<number, Attempt[]>();
  for (const attempt of attempts) {
    byRound.set(attempt.round, [...(byRound.get(attempt.round) ?? []), attempt]);
  }

  const themes = themeStats(attempts, input.themesByPuzzle);
  const weaknesses = rankWeaknesses(attempts, input.themesByPuzzle);

  const rounds: RoundStat[] = [...byRound.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([round, list]) => {
      const solved = list.filter(a => a.result === 'solved').length;
      return {
        round,
        attempts: list.length,
        solved,
        failed: list.length - solved,
        accuracy: solved / list.length,
        avgMs: avg(list.map(a => a.durationMs)),
        totalMs: list.reduce((sum, a) => sum + a.durationMs, 0),
      };
    });

  const solved = attempts.filter(a => a.result === 'solved').length;
  return {
    runId: input.runId,
    setId: input.setId,
    setName: input.setName,
    rounds,
    themes,
    weaknesses,
    attempts: attempts.length,
    solved,
    failed: attempts.length - solved,
    accuracy: attempts.length ? solved / attempts.length : 0,
    totalMs: attempts.reduce((sum, a) => sum + a.durationMs, 0),
    generatedAt: input.generatedAt,
  };
}
