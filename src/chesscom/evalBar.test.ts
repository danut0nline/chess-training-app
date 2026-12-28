import { describe, expect, it } from 'vitest';
import { evalBarState, formatEval } from './evalBar';

describe('evaluation bar', () => {
  it('maps equal position to 50%', () => {
    const state = evalBarState(0, null);
    expect(state.whitePercent).toBe(50);
    expect(state.label).toBe('0.00');
    expect(state.available).toBe(true);
  });

  it('maps white advantage above 50% and black below 50%', () => {
    expect(evalBarState(300, null).whitePercent).toBeGreaterThan(50);
    expect(evalBarState(-300, null).whitePercent).toBeLessThan(50);
    expect(evalBarState(300, null).label).toBe('+3.00');
    expect(evalBarState(-300, null).label).toBe('-3.00');
  });

  it('maps mate scores to full bar edges', () => {
    expect(evalBarState(null, 3)).toMatchObject({ whitePercent: 100, label: '+M3' });
    expect(evalBarState(null, -2)).toMatchObject({ whitePercent: 0, label: 'M-2' });
  });

  it('renders a neutral unavailable state without analysis', () => {
    expect(evalBarState(null, null)).toEqual({ whitePercent: 50, label: '—', available: false });
  });

  it('formats centipawns and mates', () => {
    expect(formatEval(null, null)).toBe('0.0');
    expect(formatEval(125, null)).toBe('+1.25');
    expect(formatEval(null, 4)).toBe('+M4');
  });
});
