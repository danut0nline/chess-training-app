// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const date = new Date(2024, 0, 2, 3, 4);
const options: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
};

describe('timeFormat', () => {
  beforeEach(() => {
    vi.resetModules();
    document.documentElement.lang = '';
  });

  it('formats with the document language when it is valid', async () => {
    document.documentElement.lang = 'de-DE';
    const { timeFormat } = await import('../util');
    expect(timeFormat(date)).toBe(new Intl.DateTimeFormat('de-DE', options).format(date));
  });

  it('falls back to en when the document language is empty', async () => {
    const { timeFormat } = await import('../util');
    expect(timeFormat(date)).toBe(new Intl.DateTimeFormat('en', options).format(date));
  });

  it('falls back to en when the document language is invalid', async () => {
    document.documentElement.lang = 'not a locale';
    const { timeFormat } = await import('../util');
    expect(timeFormat(date)).toBe(new Intl.DateTimeFormat('en', options).format(date));
  });
});
