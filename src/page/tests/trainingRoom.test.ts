// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, init } from 'snabbdom';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../../app';
import { endpoints } from '../../endpoints';
import { url } from '../../view/util';
import { TrainingRoom } from '../trainingRoom';

describe('Training Room', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('offers keyboard-focusable links to every existing trainer in responsive groups', () => {
    document.body.innerHTML = '<div id="app"></div>';
    const patch = init([attributesModule, eventListenersModule, classModule]);
    const root = document.getElementById('app')!;
    const app = { auth: { me: { username: 'User' } } } as unknown as App;
    const page = new TrainingRoom(app);
    patch(root, page.render());

    const main = () => document.querySelector('main.training-room')!;
    expect(main().querySelector('h1')?.textContent).toBe('Training Room');
    expect([...main().querySelectorAll('.training-room-section h2')].map(h => h.textContent?.trim())).toEqual(
      ['Start here', 'More training'],
    );

    const links = [...main().querySelectorAll<HTMLAnchorElement>('.training-room-grid a')];
    expect(links.map(link => link.getAttribute('href'))).toEqual(
      [
        '/endpoint/daily-plan',
        '/endpoint/solve',
        '/endpoint/review',
        '/endpoint/review-mistakes',
        '/endpoint/games',
        '/endpoint/trainer-360',
        '/endpoint/repertoire',
        '/endpoint/blind',
        '/endpoint/woodpecker',
        '/endpoint/visualization',
        '/endpoint/hanging',
        '/endpoint/blunder-prevention',
        '/endpoint/attacked-pieces',
        '/endpoint/endgame',
        '/endpoint/position-plans',
      ].map(url),
    );
    expect(main().querySelector('button')).toBeNull();
    for (const link of links) {
      const endpoint = endpoints.find(entry => url(entry.path) === link.getAttribute('href'))!;
      expect(link.querySelector('strong')?.textContent).toBe(endpoint.name);
      expect(link.querySelector('span')?.textContent).toBe(endpoint.desc);
      link.focus();
      expect(document.activeElement).toBe(link);
    }
  });
});
