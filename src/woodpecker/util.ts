import { THEMES, WOODPECKER_DIFFICULTIES } from '../../shared/woodpecker';

const labels = new Map(THEMES.map(t => [t.id, t.label]));
const difficultyLabels = new Map<string, string>(WOODPECKER_DIFFICULTIES.map(d => [d.id, d.label]));

export const themeLabel = (id: string): string => labels.get(id) ?? id;

export const difficultyLabel = (id: string): string => difficultyLabels.get(id) ?? id;

export const formatDuration = (ms: number): string => {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
};

export const formatPercent = (value: number): string => `${Math.round(value * 100)}%`;

// Average seconds per puzzle from milliseconds, e.g. "12.4s".
export const formatPace = (ms: number): string => `${(Math.max(0, ms) / 1000).toFixed(1)}s`;

// A value already expressed in seconds, e.g. "12.0s".
export const formatSeconds = (seconds: number): string => `${Math.max(0, seconds).toFixed(1)}s`;

export const formatDelta = (value: number): string => {
  const pct = Math.round(value * 100);
  if (pct === 0) return '0%';
  return `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`;
};
