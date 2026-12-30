import { h } from 'snabbdom';
import { App } from '../app';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { href } from '../view/util';

export class Help {
  readonly app: App;
  constructor(app: App) {
    this.app = app;
  }

  render = () =>
    layout(
      this.app,
      h('div', [
        breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Help' }]),
        h('h1.mt-3', 'Help'),
        h('p.lead', 'Start with the Daily plan. Use the Training room for a specific exercise.'),
        h('div.alert.alert-info', [
          h('strong', 'Start here: '),
          h('a', { attrs: href('/endpoint/daily-plan') }, 'Daily plan'),
          ' · ',
          h('a', { attrs: href('/endpoint/training-room') }, 'Training room'),
        ]),

        h('h2.mt-4', 'Getting started'),
        h('p', [
          'Log in with your Lichess account to use the training sections. OAuth runs on the server; the browser only receives a session cookie and your Lichess token never reaches the page. Some features need the ',
          h('code', 'puzzle:read'),
          ' and ',
          h('code', 'puzzle:write'),
          ' scopes (configured by the server). If Lichess rejects a token after scopes change, log out and log back in once.',
        ]),

        section('Daily plan', '/endpoint/daily-plan', [
          h(
            'p',
            'Builds one guided session per calendar day and keeps it stable across reloads so you can resume where you left off. Puzzle attempts are recorded once; hanging-piece exercises can be retried until solved.',
          ),
          h('ul', [
            h('li', [
              h('strong', 'Due reviews: '),
              'every review card that was due when the plan was created.',
            ]),
            h('li', [
              h('strong', 'Normal puzzles: '),
              'five random puzzles in Normal mode, within about \u00b1100 of your Lichess puzzle rating (the range widens only if the library is sparse).',
            ]),
            h('li', [
              h('strong', 'Complete calculation: '),
              'five random puzzles in Complete calculation mode from the same rating range, avoiding cards already in your review queue.',
            ]),
            h('li', [
              h('strong', 'Blind tactics: '),
              'five puzzles with the board frozen before the tactical position; choose how many plies to hide and play moves by clicking squares.',
            ]),
            h('li', [
              h('strong', 'Hanging pieces: '),
              'five randomly selected exercises in a randomized order to spot and punish hanging pieces.',
            ]),
            h('li', [
              h('strong', 'Weekly endgame: '),
              'one Syzygy-generated challenge, configurable by material family, side, and objective. It stays in daily training until you achieve the objective; after that, a new challenge starts the following week.',
            ]),
            h('li', [
              h('strong', 'Opening repertoire: '),
              'optional and off by default. After generating your repertoire, enable it in Plan settings; it selects up to 10 current mistakes, due reviews, then unstudied decisions (0–50).',
            ]),
          ]),
          h(
            'p.text-body-secondary',
            'Failed random and blind puzzles are added to the review queue. If your Lichess puzzle rating cannot be fetched, the review section still works and the random sections fill in after reconnecting.',
          ),
        ]),

          section('Opening repertoire', '/endpoint/repertoire', [
            h(
              'p',
              'Your dedicated White and Black Lichess studies are the only active source. Connect or reconnect explicitly to grant study:read and study:write; tokens stay encrypted on the server. Daily plans save study/chapter/decision/revision references, never copied moves or a mirrored tree.',
            ),
            h('ul', [
              h('li', [
                h('strong', 'Generation limits: '),
                'uses up to the latest 100 analyzed imported games; each color is limited to 400 nodes and eight branches per position, with 40 explorer lookups and 25 seconds shared across both colors. PGNs are limited to 512 KiB and studies to 64 chapters.',
              ]),
              h('li', [
                h('strong', 'Repairs and undo: '),
                'only legal repairs supported by stored engine analysis are automatic. Popularity is not proof of a mistake. Revisions and readback guard writes; undo is available only while the published revision is unchanged. Pending or conflicting work needs explicit review/reconciliation.',
              ]),
              h('li', [
                h('strong', 'Notes: '),
                'best-effort factual explanations are not engine evaluations. Annotation maintenance can remain incomplete; check its status instead of assuming every move has a note. Private study content is not sent to commentary services.',
              ]),
              h('li', [
                h('strong', 'Daily practice: '),
                'opening tasks are optional, default to 10, and are bounded from 0 to 50. Standalone training keeps its full backlog. Direct study edits make open tasks stale; explicitly refresh or skip them. A service failure is shown without discarding other daily sections.',
              ]),
              h('li', [
                h('strong', 'Disclosure and grading: '),
                'notes appear only after a hint or an incorrect legal move and reset for each decision. The server grades attempts with the opening review schedule; daily opening attempts do not submit puzzles or change puzzle ratings.',
              ]),
            ]),
          ]),

        section('Puzzle solving', '/endpoint/solve', [
          h(
            'p',
            'Creates standalone sessions from the Lichess puzzle database. Sessions are stored, so you can resume one after a reload. The setup page also lists your recent sessions.',
          ),
          h('ul', [
            h('li', [
              h('strong', 'Selection: '),
              h('em', 'Random'),
              ' picks from the whole rating band; ',
              h('em', 'Weakness training'),
              ' focuses on themes you miss most across Woodpecker, daily plan, review and previous solving attempts.',
            ]),
            h('li', [
              h('strong', 'Mode: '),
              h('em', 'Mixed'),
              ' (half Normal, half Complete calculation), ',
              h('em', 'Normal'),
              ', or ',
              h('em', 'Full calculation'),
              '.',
            ]),
            h('li', [
              h('strong', 'Rating band: '),
              'stays within about \u00b1100 of your Lichess puzzle rating.',
            ]),
          ]),
          h(
            'p.text-body-secondary',
            'Attempts feed the weakness ranking, failed puzzles join the review queue, and results sync to Lichess.',
          ),
        ]),

        section('Endgame training', '/endpoint/endgame', [
          h(
            'p',
            'Practice generated endgames in every non-bare-kings material family from 3 to 7 total pieces. Families can include queens, rooks, bishops, knights, and pawns. Choose which side to train and whether to aim for a win or a draw-or-better result.',
          ),
          h('ul', [
            h('li', [
              h('strong', 'Syzygy only: '),
              'positions are generated for your session and checked against the Syzygy tablebase. Opponent replies and result verification also use Syzygy; there is no puzzle corpus or engine fallback.',
            ]),
            h('li', [
              h('strong', 'Play: '),
              'make legal moves on the board. The opponent automatically plays Syzygy’s best reply. You can reveal the best move, restart, or give up.',
            ]),
            h('li', [
              h('strong', 'Results: '),
              'attempts are replayed and validated by the server before they are saved. Your position progress and recent sessions are kept with your account.',
            ]),
            h('li', [
              h('strong', 'Optimal move reference: '),
              'the canonical Syzygy line establishes the move count for that position when the challenge is created or opened; later sessions show your move count beside it.',
            ]),
            h('li', [
              h('strong', 'Move limit: '),
              'each attempt is limited to 32 plies. Give up to save a partial attempt, or restart to begin a new one.',
            ]),
          ]),
          h(
            'p.text-body-secondary',
            'Draw objectives use Syzygy’s 50-move-rule interpretation. If the tablebase service is unavailable or cannot support a sampled position, retry later; no other evaluation source is used.',
          ),
        ]),

        section('Blind tactics and visualization practice', '/endpoint/blind', [
          h(
            'p',
            'Visualization practice uses the same exercises and recorded attempts as Blind tactics. Solve regular rated puzzles using their full Lichess game history. The board stays frozen while moves played since that position and your puzzle moves appear in the move list.',
          ),
          h('ul', [
            h('li', [
              h('strong', 'Play moves: '),
              'click a piece on the frozen board to see its legal destinations, then click the square you want to move to.',
            ]),
            h('li', [
              h('strong', 'Hidden plies: '),
              'choose how many game plies to hide before the tactical position. Changing the number applies to the next puzzle.',
            ]),
            h('li', [
              h('strong', 'Reveal: '),
              'after solving, the board shows the final position so you can compare it with your visualization.',
            ]),
            h('li', [
              h('strong', 'Results: '),
              'attempts use the same rating-band selection, review queue, and Lichess sync as puzzle solving.',
            ]),
          ]),
        ]),

        section('Woodpecker training', '/endpoint/woodpecker', [
          h(
            'p',
            'Repeat a fixed set of puzzles in cycles, inspired by the Woodpecker Method. The goal is to solve the same positions faster and more accurately on each pass.',
          ),
          h('ul', [
            h('li', [
              h('strong', 'Create a set: '),
              'pick themes, a Lichess puzzle difficulty, the number of puzzles, repetitions and a mode.',
            ]),
            h('li', [
              h('strong', 'Modes: '),
              h('em', 'Normal'),
              ' has no per-move limit; ',
              h('em', 'Complete calculation'),
              ' gives unlimited time before your first move, then 3 seconds per move.',
            ]),
            h('li', [
              h('strong', 'Rounds: '),
              'every puzzle is repeated in each round. A wrong move fails it for that round (you can retry or view the solution; retries are not counted).',
            ]),
            h('li', [
              h('strong', 'Evaluation: '),
              'after a run, a report ranks your weakest themes and can create a follow-up set from them.',
            ]),
          ]),
        ]),

        section('Puzzle review', '/endpoint/review', [
          h(
            'p',
            'Rework failed puzzles with spaced repetition (SM-2 style). There is one review card per puzzle.',
          ),
          h('ul', [
            h('li', [
              h('strong', 'Schedule: '),
              'a first success is due after 1 day, then 6 days, then at growing intervals (interval \u00d7 ease). A failure resets the card to 1 day and lowers its ease.',
            ]),
            h('li', [
              h('strong', 'Queue: '),
              'seeded from existing failed attempts, and every new failed Woodpecker attempt is added automatically.',
            ]),
            h('li', [
              h('strong', 'Counting: '),
              'retries are practice and are not counted. Review results are submitted to Lichess as rated puzzle results too.',
            ]),
          ]),
        ]),

        section('Ratings & stats', '/endpoint/stats', [
          h(
            'p',
            'Combines your separate app-owned Glicko-2 rating with your Lichess puzzle dashboard for a selectable lookback period.',
          ),
          h('ul', [
            h('li', [
              h('strong', 'App rating: '),
              'uses accepted results across training modules and is stored separately from your Lichess rating.',
            ]),
            h('li', [
              h('strong', 'Lichess stats: '),
              'come from your Lichess puzzle dashboard and are cached per user, with refresh available on demand.',
            ]),
          ]),
          h(
            'p.text-body-secondary',
            'Lichess stats require the puzzle:read and puzzle:write OAuth scopes and a connected Lichess session.',
          ),
        ]),

        h('h2.mt-4', 'Lichess sync'),
        h('p', [
          'The trainer submits the first attempt of each puzzle in a run (solved or failed) to your Lichess puzzle history as a rated result. Later repetitions are practice and are not re-sent. Failed submissions stay pending and can be retried from the run page. This needs the ',
          h('code', 'puzzle:read'),
          ' and ',
          h('code', 'puzzle:write'),
          ' scopes.',
        ]),
      ]),
    );

  redraw = () => this.app.redraw(this.render());
}

const section = (title: string, path: string, body: ReturnType<typeof h>[]) =>
  h('div.card.mb-4', [
    h('div.card-body', [h('h2.h4.card-title', h('a', { attrs: href(path) }, title)), ...body]),
  ]);
