// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RUN_TIMER_COUNTDOWN_MS, RUN_TIMER_TICK_MS, RunTimer, setTimerText } from '../runTimer';

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
};

const fireVisibilityChange = (hidden: boolean) => {
  setHidden(hidden);
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('RunTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setHidden(false);
  });

  afterEach(() => {
    vi.clearAllTimers();
    Reflect.deleteProperty(document, 'hidden');
    vi.useRealTimers();
  });

  it('ticks once per second by default', () => {
    const tick = vi.fn(() => true);
    const timer = new RunTimer({ tick, delay: () => RUN_TIMER_TICK_MS });
    timer.start();

    vi.advanceTimersByTime(999);
    expect(tick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(tick).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3_000);
    expect(tick).toHaveBeenCalledTimes(4);
    timer.stop();
  });

  it('re-evaluates the delay after every tick', () => {
    let delay = RUN_TIMER_TICK_MS;
    const tick = vi.fn(() => true);
    const timer = new RunTimer({ tick, delay: () => delay });
    timer.start();

    vi.advanceTimersByTime(1_000); // first tick; the next delay is still 1 s
    expect(tick).toHaveBeenCalledTimes(1);

    delay = RUN_TIMER_COUNTDOWN_MS;
    vi.advanceTimersByTime(1_000); // second tick; now schedules every 100 ms
    expect(tick).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(300);
    expect(tick).toHaveBeenCalledTimes(5);
    timer.stop();
  });

  it('restarts with the current delay when asked', () => {
    let delay = RUN_TIMER_TICK_MS;
    const tick = vi.fn(() => true);
    const timer = new RunTimer({ tick, delay: () => delay });
    timer.start();

    vi.advanceTimersByTime(500);
    delay = RUN_TIMER_COUNTDOWN_MS;
    timer.restart();
    vi.advanceTimersByTime(RUN_TIMER_COUNTDOWN_MS);

    expect(tick).toHaveBeenCalledTimes(1);
    timer.stop();
  });

  it('stops when a tick returns false', () => {
    const tick = vi.fn(() => false);
    const timer = new RunTimer({ tick, delay: () => RUN_TIMER_TICK_MS });
    timer.start();

    vi.advanceTimersByTime(5_000);

    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('pauses while the document is hidden and refreshes when visible again', () => {
    const tick = vi.fn(() => true);
    const timer = new RunTimer({ tick, delay: () => RUN_TIMER_TICK_MS });
    timer.start();

    fireVisibilityChange(true);
    vi.advanceTimersByTime(10_000);
    expect(tick).not.toHaveBeenCalled();

    fireVisibilityChange(false);
    expect(tick).toHaveBeenCalledTimes(1); // immediate catch-up
    vi.advanceTimersByTime(1_000);
    expect(tick).toHaveBeenCalledTimes(2);
    timer.stop();
  });

  it('keeps timestamp-derived elapsed time across a hidden period', () => {
    const startedAt = Date.now();
    const timer = new RunTimer({ tick: () => true, delay: () => RUN_TIMER_TICK_MS });
    timer.start();

    fireVisibilityChange(true);
    vi.advanceTimersByTime(5_000);
    fireVisibilityChange(false);

    expect(Date.now() - startedAt).toBe(5_000);
    timer.stop();
  });

  it('stops listening for visibility changes after stop', () => {
    const tick = vi.fn(() => true);
    const timer = new RunTimer({ tick, delay: () => RUN_TIMER_TICK_MS });
    timer.start();
    timer.stop();

    fireVisibilityChange(true);
    fireVisibilityChange(false);
    vi.advanceTimersByTime(5_000);

    expect(tick).not.toHaveBeenCalled();
  });
});

describe('setTimerText', () => {
  it('writes only when the text changed', () => {
    const el = document.createElement('div');
    let writes = 0;
    let text = '';
    Object.defineProperty(el, 'textContent', {
      configurable: true,
      get: () => text,
      set: (value: string) => {
        writes++;
        text = value;
      },
    });

    setTimerText(el, '0:01');
    setTimerText(el, '0:01');
    setTimerText(el, '0:02');

    expect(writes).toBe(2);
    expect(el.textContent).toBe('0:02');
  });

  it('does nothing without an element', () => {
    expect(() => setTimerText(undefined, '0:01')).not.toThrow();
  });
});
