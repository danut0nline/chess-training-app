import { App } from './app';
import page from 'page';
import type { Me } from './auth';
import { BASE_PATH } from './util';
import { loadingBody } from './view/util';

export default function (app: App) {
  const withAuth = (f: (me: Me) => void) => {
    if (app.auth.me) f(app.auth.me);
    else page('/login');
  };

  // Pages are loaded on demand so every route gets its own chunk. The loading
  // view covers the download, and a newer navigation cancels an older render.
  let navigation = 0;
  const load = async <M>(pending: Promise<M>, render: (loaded: M) => void) => {
    const current = ++navigation;
    app.redraw(loadingBody());
    try {
      const loaded = await pending;
      if (current === navigation) render(loaded);
    } catch {
      if (current === navigation) app.notFound();
    }
  };

  page.base(BASE_PATH);
  page('/', ctx => {
    if (ctx.querystring.includes('code=liu_')) history.pushState({}, '', BASE_PATH || '/');
    void load(import('./page/home'), ({ Home }) => new Home(app).redraw());
  });
  page('/login', async _ => {
    if (app.auth.me) return page('/');
    await app.auth.login();
  });
  page('/logout', async _ => {
    await app.auth.logout();
    location.href = BASE_PATH;
  });
  page('/endpoint/daily-plan', _ =>
    withAuth(
      me => void load(import('./page/dailyPlan'), ({ DailyPlanPage }) => new DailyPlanPage(app, me).redraw()),
    ),
  );
  page('/endpoint/daily-plan/run', _ =>
    withAuth(
      me =>
        void load(import('./page/dailyPlanRun'), ({ DailyPlanRunPage }) =>
          new DailyPlanRunPage(app, me).redraw(),
        ),
    ),
  );
  page('/endpoint/solve', _ =>
    withAuth(me => void load(import('./page/solve'), ({ SolvePage }) => new SolvePage(app, me).redraw())),
  );
  page('/endpoint/solve/runs/:id', ctx =>
    withAuth(
      me =>
        void load(import('./page/solveRun'), ({ SolveRunPage }) =>
          new SolveRunPage(app, me, ctx.params.id).redraw(),
        ),
    ),
  );
  page('/endpoint/blind', _ =>
    withAuth(
      me => void load(import('./page/solve'), ({ SolvePage }) => new SolvePage(app, me, true).redraw()),
    ),
  );
  page('/endpoint/blind/runs/:id', ctx =>
    withAuth(
      me =>
        void load(import('./page/solveRun'), ({ SolveRunPage }) =>
          new SolveRunPage(app, me, ctx.params.id, true).redraw(),
        ),
    ),
  );
  page('/endpoint/woodpecker', _ =>
    withAuth(
      me => void load(import('./page/woodpecker'), ({ Woodpecker }) => new Woodpecker(app, me).redraw()),
    ),
  );
  page('/endpoint/woodpecker/sets/:id', ctx =>
    withAuth(
      me =>
        void load(import('./page/woodpeckerSet'), ({ WoodpeckerSetPage }) =>
          new WoodpeckerSetPage(app, me, ctx.params.id).redraw(),
        ),
    ),
  );
  page('/endpoint/woodpecker/runs/:id', ctx =>
    withAuth(
      me =>
        void load(import('./page/woodpeckerRun'), ({ WoodpeckerRunPage }) =>
          new WoodpeckerRunPage(app, me, ctx.params.id).redraw(),
        ),
    ),
  );
  page('/endpoint/review', _ =>
    withAuth(me => void load(import('./page/review'), ({ Review }) => new Review(app, me).redraw())),
  );
  page('/endpoint/review/run', _ =>
    withAuth(
      me => void load(import('./page/reviewRun'), ({ ReviewRunPage }) => new ReviewRunPage(app, me).redraw()),
    ),
  );
  page('/endpoint/hanging', _ =>
    withAuth(
      me => void load(import('./page/hanging'), ({ HangingPage }) => new HangingPage(app, me).redraw()),
    ),
  );
  page('/endpoint/hanging/run/:id', ctx =>
    withAuth(
      me =>
        void load(import('./page/hangingRun'), ({ HangingRunPage }) =>
          new HangingRunPage(app, me, ctx.params.id).redraw(),
        ),
    ),
  );
  page('/endpoint/stats', _ =>
    withAuth(me => void load(import('./page/stats'), ({ StatsPage }) => new StatsPage(app, me).redraw())),
  );
  page('/endpoint/rating', _ =>
    withAuth(me => void load(import('./page/stats'), ({ StatsPage }) => new StatsPage(app, me).redraw())),
  );
  page('/endpoint/help', _ => void load(import('./page/help'), ({ Help }) => new Help(app).redraw()));
  page('/too-many-requests', _ => app.tooManyRequests());
  page('*', _ => app.notFound());
  page({ hashbang: true });
}
