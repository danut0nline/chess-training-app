// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, init } from 'snabbdom';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../../app';
import { url } from '../../view/util';
import { Trainer360 } from '../trainer360';

describe('360 Trainer', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('guides users to existing exercises and explains feedback and progress', () => {
    document.body.innerHTML = '<div id="app"></div>';
    const app = { auth: { me: { username: 'User' } } } as unknown as App;
    init([attributesModule, eventListenersModule, classModule])(
      document.getElementById('app')!,
      new Trainer360(app).render(),
    );

    const main = document.querySelector('main.trainer-360')!;
    expect(main.querySelector('h1')?.textContent).toBe('360 Trainer');
    expect(main.textContent).toContain('Each activity provides its own feedback and progress');
    expect(main.textContent).toContain('no separate score or completion tracking');
    const links = [...main.querySelectorAll<HTMLAnchorElement>('.trainer-360-list a')];
    expect(links.map(link => link.getAttribute('href'))).toEqual(
      [
        '/endpoint/solve',
        '/endpoint/blind',
        '/endpoint/hanging',
        '/endpoint/attacked-pieces',
        '/endpoint/endgame',
      ].map(url),
    );
    expect(links.every(link => !!link.querySelector('strong'))).toBe(true);
    links[0].focus();
    expect(document.activeElement).toBe(links[0]);
    expect(main.querySelector('nav a[href="' + url('/endpoint/training-room') + '"]')).toBeTruthy();
  });
});
