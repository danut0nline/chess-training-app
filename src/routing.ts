import { App } from './app';
import page from 'page';
import { Home } from './page/home';
import type { Me } from './auth';
import { BASE_PATH } from './util';
import { Woodpecker } from './page/woodpecker';
import { WoodpeckerSetPage } from './page/woodpeckerSet';
import { WoodpeckerRunPage } from './page/woodpeckerRun';
import { Review } from './page/review';
import { ReviewRunPage } from './page/reviewRun';
import { DailyPlanPage } from './page/dailyPlan';
import { DailyPlanRunPage } from './page/dailyPlanRun';
import { SolvePage } from './page/solve';
import { SolveRunPage } from './page/solveRun';
import { HangingPage } from './page/hanging';
import { HangingRunPage } from './page/hangingRun';
import { Stats } from './page/stats';
import { Help } from './page/help';
import { RatingPage } from './page/rating';

export default function (app: App) {
  const withAuth = (f: (me: Me) => void) => {
    if (app.auth.me) f(app.auth.me);
    else page('/login');
  };

  page.base(BASE_PATH);
  page('/', ctx => {
    if (ctx.querystring.includes('code=liu_')) history.pushState({}, '', BASE_PATH || '/');
    new Home(app).redraw();
  });
  page('/login', async _ => {
    if (app.auth.me) return page('/');
    await app.auth.login();
  });
  page('/logout', async _ => {
    await app.auth.logout();
    location.href = BASE_PATH;
  });
  page('/endpoint/daily-plan', _ => withAuth(me => new DailyPlanPage(app, me).redraw()));
  page('/endpoint/daily-plan/run', _ => withAuth(me => new DailyPlanRunPage(app, me).redraw()));
  page('/endpoint/solve', _ => withAuth(me => new SolvePage(app, me).redraw()));
  page('/endpoint/solve/runs/:id', ctx => withAuth(me => new SolveRunPage(app, me, ctx.params.id).redraw()));
  page('/endpoint/blind', _ => withAuth(me => new SolvePage(app, me, true).redraw()));
  page('/endpoint/blind/runs/:id', ctx =>
    withAuth(me => new SolveRunPage(app, me, ctx.params.id, true).redraw()),
  );
  page('/endpoint/woodpecker', _ => withAuth(me => new Woodpecker(app, me).redraw()));
  page('/endpoint/woodpecker/sets/:id', ctx =>
    withAuth(me => new WoodpeckerSetPage(app, me, ctx.params.id).redraw()),
  );
  page('/endpoint/woodpecker/runs/:id', ctx =>
    withAuth(me => new WoodpeckerRunPage(app, me, ctx.params.id).redraw()),
  );
  page('/endpoint/review', _ => withAuth(me => new Review(app, me).redraw()));
  page('/endpoint/review/run', _ => withAuth(me => new ReviewRunPage(app, me).redraw()));
  page('/endpoint/hanging', _ => withAuth(me => new HangingPage(app, me).redraw()));
  page('/endpoint/hanging/run/:id', ctx =>
    withAuth(me => new HangingRunPage(app, me, ctx.params.id).redraw()),
  );
  page('/endpoint/stats', _ => withAuth(me => new Stats(app, me).redraw()));
  page('/endpoint/rating', _ => withAuth(_me => new RatingPage(app).redraw()));
  page('/endpoint/help', _ => new Help(app).redraw());
  page('/too-many-requests', _ => app.tooManyRequests());
  page('*', _ => app.notFound());
  page({ hashbang: true });
}
