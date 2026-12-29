import { init, attributesModule, eventListenersModule, classModule, type VNode } from 'snabbdom';
import { loadingBody } from './view/util';
import '../scss/style.scss';
import 'bootstrap/js/dist/dropdown.js';
import '@lichess-org/chessground/assets/chessground.base.css';
import '@lichess-org/chessground/assets/chessground.brown.css';
import routing from './routing';
import { App } from './app';

async function attach(element: HTMLDivElement) {
  const patch = init([attributesModule, eventListenersModule, classModule]);

  const app = new App(redraw);

  let vnode = patch(element, loadingBody());

  function redraw(ui: VNode) {
    vnode = patch(vnode, ui);
  }

  await app.auth.init();
  routing(app);
}

attach(document.querySelector<HTMLDivElement>('#app')!);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`);
  });
}
