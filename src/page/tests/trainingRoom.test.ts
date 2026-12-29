// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, init } from 'snabbdom';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../../app';
import { url } from '../../view/util';
import { TrainingRoom } from '../trainingRoom';

describe('Training Room', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('offers keyboard-focusable links to every existing trainer in responsive groups', () => {
    document.body.innerHTML = '<div id="app"></div>';
    const app = { auth: { me: { username: 'User' } } } as unknown as App;
    init([attributesModule, eventListenersModule, classModule])(
      document.getElementById('app')!,
      new TrainingRoom(app).render(),
    );

    const main = document.querySelector('main.training-room')!;
    expect(main.querySelector('h1')?.textContent).toBe('Training Room');
    expect([...main.querySelectorAll('.training-room-section > h2')].map(h => h.textContent)).toEqual([
      'Your plan',
      'Puzzles',
      'Review',
      'Exercises',
    ]);
    const links = [...main.querySelectorAll<HTMLAnchorElement>('.training-room-grid a')];
    expect(links.map(link => link.getAttribute('href'))).toEqual(
      [
        '/endpoint/daily-plan',
        '/endpoint/trainer-360',
        '/endpoint/solve',
        '/endpoint/blind',
        '/endpoint/woodpecker',
        '/endpoint/review',
        '/endpoint/review-mistakes',
        '/endpoint/visualization',
        '/endpoint/hanging',
        '/endpoint/blunder-prevention',
        '/endpoint/attacked-pieces',
        '/endpoint/endgame',
      ].map(url),
    );
    expect(links.every(link => !!link.querySelector('strong') && !!link.querySelector('span'))).toBe(true);
    expect(
      links.find(link => link.getAttribute('href') === url('/endpoint/visualization'))?.textContent,
    ).toContain('Visualization practice');
    links[0].focus();
    expect(document.activeElement).toBe(links[0]);
  });
});
