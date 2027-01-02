import { App } from './app';
import page from 'page';
import { BASE_PATH } from './util';
import { loadingBody } from './view/util';

export function normalizeEndgameChallengeRouteId(routeId: string): string {
  let decodedId: string;
  try {
    decodedId = decodeURIComponent(routeId);
  } catch {
    return routeId;
  }

  const match = decodedId.match(/^(eg1:[^:]+:[^:]+:[^:]+:)(.+)$/);
  if (!match) return decodedId;

  try {
    return `${match[1]}${encodeURIComponent(decodeURIComponent(match[2]!))}`;
  } catch {
    return decodedId;
  }
}

export default function (app: App) {
  const withAuth = (f: () => void) => {
    if (app.auth.me) f();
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
  page('/endpoint/training-room', _ =>
    withAuth(
      () => void load(import('./page/trainingRoom'), ({ TrainingRoom }) => new TrainingRoom(app).redraw()),
    ),
  );
  page('/endpoint/trainer-360', _ =>
    withAuth(() => void load(import('./page/trainer360'), ({ Trainer360 }) => new Trainer360(app).redraw())),
  );
  page('/endpoint/repertoire', _ =>
    withAuth(
      () => void load(import('./page/repertoire'), ({ RepertoirePage }) => new RepertoirePage(app).redraw()),
    ),
  );
  page('/endpoint/repertoire/run', _ =>
    withAuth(
      () =>
        void load(import('./page/repertoireRun'), ({ RepertoireRunPage }) =>
          new RepertoireRunPage(app).redraw(),
        ),
    ),
  );
  page('/endpoint/daily-plan', _ =>
    withAuth(
      () => void load(import('./page/dailyPlan'), ({ DailyPlanPage }) => new DailyPlanPage(app).redraw()),
    ),
  );
  page('/endpoint/daily-plan/run', _ =>
    withAuth(
      () =>
        void load(import('./page/dailyPlanRun'), ({ DailyPlanRunPage }) =>
          new DailyPlanRunPage(app).redraw(),
        ),
    ),
  );
  page('/endpoint/solve', _ =>
    withAuth(() => void load(import('./page/solve'), ({ SolvePage }) => new SolvePage(app).redraw())),
  );
  page('/endpoint/solve/runs/:id', ctx =>
    withAuth(
      () =>
        void load(import('./page/solveRun'), ({ SolveRunPage }) =>
          new SolveRunPage(app, ctx.params.id).redraw(),
        ),
    ),
  );
  page('/endpoint/blind', _ =>
    withAuth(() => void load(import('./page/solve'), ({ SolvePage }) => new SolvePage(app, true).redraw())),
  );
  page('/endpoint/blind/runs/:id', ctx =>
    withAuth(
      () =>
        void load(import('./page/solveRun'), ({ SolveRunPage }) =>
          new SolveRunPage(app, ctx.params.id, true).redraw(),
        ),
    ),
  );
  page('/endpoint/visualization', _ =>
    withAuth(
      () => void load(import('./page/solve'), ({ SolvePage }) => new SolvePage(app, true, true).redraw()),
    ),
  );
  page('/endpoint/visualization/runs/:id', ctx =>
    withAuth(
      () =>
        void load(import('./page/solveRun'), ({ SolveRunPage }) =>
          new SolveRunPage(app, ctx.params.id, true, true).redraw(),
        ),
    ),
  );
  page('/endpoint/woodpecker', _ =>
    withAuth(() => void load(import('./page/woodpecker'), ({ Woodpecker }) => new Woodpecker(app).redraw())),
  );
  page('/endpoint/woodpecker/sets/:id', ctx =>
    withAuth(
      () =>
        void load(import('./page/woodpeckerSet'), ({ WoodpeckerSetPage }) =>
          new WoodpeckerSetPage(app, ctx.params.id).redraw(),
        ),
    ),
  );
  page('/endpoint/woodpecker/runs/:id', ctx =>
    withAuth(
      () =>
        void load(import('./page/woodpeckerRun'), ({ WoodpeckerRunPage }) =>
          new WoodpeckerRunPage(app, ctx.params.id).redraw(),
        ),
    ),
  );
  page('/endpoint/review', _ =>
    withAuth(() => void load(import('./page/review'), ({ Review }) => new Review(app).redraw())),
  );
  page('/endpoint/review/run', _ =>
    withAuth(
      () => void load(import('./page/reviewRun'), ({ ReviewRunPage }) => new ReviewRunPage(app).redraw()),
    ),
  );
  page('/endpoint/review-mistakes', _ =>
    withAuth(
      () =>
        void load(import('./page/reviewMistakes'), ({ ReviewMistakesPage }) =>
          new ReviewMistakesPage(app).redraw(),
        ),
    ),
  );
  page('/endpoint/hanging', _ =>
    withAuth(() => void load(import('./page/hanging'), ({ HangingPage }) => new HangingPage(app).redraw())),
  );
  page('/endpoint/blunder-prevention', _ =>
    withAuth(
      () => void load(import('./page/hanging'), ({ HangingPage }) => new HangingPage(app, true).redraw()),
    ),
  );
  page('/endpoint/hanging/run/:id', ctx =>
    withAuth(
      () =>
        void load(import('./page/hangingRun'), ({ HangingRunPage }) =>
          new HangingRunPage(app, ctx.params.id).redraw(),
        ),
    ),
  );
  page('/endpoint/blunder-prevention/run/:id', ctx =>
    withAuth(
      () =>
        void load(import('./page/hangingRun'), ({ HangingRunPage }) =>
          new HangingRunPage(app, ctx.params.id, true).redraw(),
        ),
    ),
  );
  page('/endpoint/attacked-pieces', _ =>
    withAuth(
      () =>
        void load(import('./page/attackedPieces'), ({ AttackedPiecesPage }) =>
          new AttackedPiecesPage(app).redraw(),
        ),
    ),
  );
  page('/endpoint/attacked-pieces/run/:id', ctx =>
    withAuth(
      () =>
        void load(import('./page/attackedPiecesRun'), ({ AttackedPiecesRunPage }) =>
          new AttackedPiecesRunPage(app, ctx.params.id).redraw(),
        ),
    ),
  );
  page('/endpoint/endgame', _ =>
    withAuth(() => void load(import('./page/endgame'), ({ EndgamePage }) => new EndgamePage(app).redraw())),
  );
  page('/endpoint/endgame/runs/:id', ctx =>
    withAuth(
      () =>
        void load(import('./page/endgameRun'), ({ EndgameRunPage }) =>
          new EndgameRunPage(
            app,
            normalizeEndgameChallengeRouteId(ctx.params.id),
            new URLSearchParams(ctx.querystring).get('dailyPlanDate') ?? undefined,
          ).redraw(),
        ),
    ),
  );
  page('/endpoint/games', _ =>
    withAuth(
      () =>
        void load(import('./page/chessComImport'), ({ ChessComImportPage }) =>
          new ChessComImportPage(app).redraw(),
        ),
    ),
  );
  page('/endpoint/games/:id', ctx =>
    withAuth(
      () =>
        void load(import('./page/chessComGame'), ({ ChessComGamePage }) =>
          new ChessComGamePage(app, ctx.params.id).redraw(),
        ),
    ),
  );
  page('/endpoint/position-plans', _ =>
    withAuth(
      () =>
        void load(import('./page/positionPlans'), ({ PositionPlansPage }) =>
          new PositionPlansPage(app).redraw(),
        ),
    ),
  );
  page('/endpoint/chesscom', _ => page.redirect('/endpoint/games'));
  page('/endpoint/chesscom/games/:id', ctx => page.redirect(`/endpoint/games/${ctx.params.id}`));
  page('/settings', _ =>
    withAuth(
      () => void load(import('./page/settings'), ({ SettingsPage }) => new SettingsPage(app).redraw()),
    ),
  );
  page('/endpoint/stats', _ =>
    withAuth(() => void load(import('./page/stats'), ({ StatsPage }) => new StatsPage(app).redraw())),
  );
  page('/endpoint/rating', _ =>
    withAuth(() => void load(import('./page/stats'), ({ StatsPage }) => new StatsPage(app).redraw())),
  );
  page('/endpoint/help', _ => void load(import('./page/help'), ({ Help }) => new Help(app).redraw()));
  page('/too-many-requests', _ => app.tooManyRequests());
  page('*', _ => app.notFound());
  page({ hashbang: true });
}
