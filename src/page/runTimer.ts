export interface RunTimerOptions {
  /** Runs one tick. Return false to stop the timer. */
  tick: () => boolean;
  /** Delay in milliseconds before the next tick; re-evaluated after every tick. */
  delay: () => number;
}

/** Idle cadence for run clocks: the elapsed text only changes once per second. */
export const RUN_TIMER_TICK_MS = 1000;

/** Fast cadence while a per-move countdown shows tenths of a second. */
export const RUN_TIMER_COUNTDOWN_MS = 100;

/**
 * Self-adjusting clock used by the run pages.
 *
 * The delay is re-evaluated before every tick, so a page can tick once per
 * second while idle and switch to a faster cadence only while a move countdown
 * is active. Ticks pause while the document is hidden; run clocks are derived
 * from timestamps, so hiding the tab never loses elapsed time and the display
 * catches up as soon as the tab is visible again.
 */
export class RunTimer {
  private handle?: ReturnType<typeof setTimeout>;
  private active = false;
  private readonly tick: () => boolean;
  private readonly delay: () => number;

  constructor(options: RunTimerOptions) {
    this.tick = options.tick;
    this.delay = options.delay;
  }

  start = () => {
    if (this.active) return;
    this.active = true;
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    this.schedule();
  };

  /** Re-schedules the next tick with the current delay (e.g. a countdown just started). */
  restart = () => {
    if (!this.active) return;
    this.clear();
    this.schedule();
  };

  stop = () => {
    if (!this.active) return;
    this.active = false;
    this.clear();
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
  };

  private schedule = () => {
    if (!this.active || document.hidden) return;
    this.handle = setTimeout(this.onTick, this.delay());
  };

  private clear = () => {
    if (this.handle !== undefined) clearTimeout(this.handle);
    this.handle = undefined;
  };

  private onTick = () => {
    this.handle = undefined;
    if (!this.active) return;
    if (!this.tick()) {
      this.stop();
      return;
    }
    this.schedule();
  };

  private onVisibilityChange = () => {
    if (document.hidden) {
      this.clear();
    } else if (this.active && this.handle === undefined) {
      this.onTick();
    }
  };
}

/** Writes clock text only when it changed, so ticks do not touch the DOM needlessly. */
export const setTimerText = (el: HTMLElement | undefined, text: string): void => {
  if (el && el.textContent !== text) el.textContent = text;
};
