import { THEMES } from '../../shared/woodpecker';

const labels = new Map(THEMES.map(t => [t.id, t.label]));

export const themeLabel = (id: string): string => labels.get(id) ?? id;

export const formatDuration = (ms: number): string => {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
};

export const formatPercent = (value: number): string => `${Math.round(value * 100)}%`;
