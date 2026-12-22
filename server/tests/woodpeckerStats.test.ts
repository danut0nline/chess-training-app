// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { activityFromDays } from '../woodpeckerStats.ts';

const now = new Date(2026, 5, 15, 12);
const key = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(
    2,
    '0',
  )}`;
const daysAgo = (days: number): string => {
  const date = new Date(now);
  date.setDate(date.getDate() - days);
  return key(date);
};

describe('activityFromDays', () => {
  it('counts a streak ending today and the 14/30 day windows', () => {
    const days = new Set([daysAgo(0), daysAgo(1), daysAgo(2), daysAgo(5), daysAgo(20)]);
    expect(activityFromDays(days, now)).toEqual({ streak: 3, days14: 4, days30: 5 });
  });

  it('keeps a streak that ended yesterday alive until today is over', () => {
    expect(activityFromDays(new Set([daysAgo(1), daysAgo(2)]), now).streak).toBe(2);
  });

  it('reports no streak when neither today nor yesterday was active', () => {
    expect(activityFromDays(new Set([daysAgo(2)]), now).streak).toBe(0);
  });

  it('ignores future days', () => {
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    expect(activityFromDays(new Set([key(tomorrow)]), now)).toEqual({
      streak: 0,
      days14: 0,
      days30: 0,
    });
  });
});
