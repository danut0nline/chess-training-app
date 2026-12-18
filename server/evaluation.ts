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

export function buildReport(input: ReportInput): Report {
  const { attempts } = input;

  const byRound = new Map<number, Attempt[]>();
  const byTheme = new Map<string, Attempt[]>();
  for (const attempt of attempts) {
    byRound.set(attempt.round, [...(byRound.get(attempt.round) ?? []), attempt]);
    for (const theme of input.themesByPuzzle.get(attempt.puzzleId) ?? []) {
      byTheme.set(theme, [...(byTheme.get(theme) ?? []), attempt]);
    }
  }

  const solvedTimes = attempts.filter(a => a.result === 'solved').map(a => a.durationMs);
  const overallAvgMs = avg(solvedTimes.length ? solvedTimes : attempts.map(a => a.durationMs));

  const themes: ThemeStat[] = [...byTheme.entries()]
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

  const weaknesses: Weakness[] = themes
    .filter(t => t.attempts >= MIN_THEME_ATTEMPTS)
    .map(t => ({ theme: t.theme, score: weaknessScore(t.accuracy, t.avgMs, overallAvgMs) }))
    .sort((a, b) => b.score - a.score);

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
