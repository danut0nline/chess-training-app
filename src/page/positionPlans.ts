import { h } from 'snabbdom';
import { Chess } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { DrawShape } from '@lichess-org/chessground/draw';
import { App } from '../app';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { errorMessage } from '../util';
import { boardAppearanceStyle, loadBoardTheme, loadPieceSet } from '../board/themes';
import { loadBoardSize } from '../board/size';
import { buildPlans } from '../../shared/positionPlans';
import type { PositionPlan, PositionPlansResponse } from '../../shared/positionPlans';
import { StockfishEngine, STOCKFISH_NAME } from '../chesscom/engine';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const formatEval = (plan: PositionPlan): string => {
  if (plan.mate !== null) return `M${plan.mate}`;
  if (plan.evalCp === null) return '—';
  const pawns = plan.evalCp / 100;
  const sign = pawns > 0 ? '+' : '';
  return `${sign}${pawns.toFixed(2)}`;
};

export class PositionPlansPage {
  readonly app: App;
  fenInput = START_FEN;
  loading = false;
  error?: string;
  result?: PositionPlansResponse;
  selected = 0;
  boardTheme = loadBoardTheme();
  pieceSet = loadPieceSet();
  boardSize = loadBoardSize();
  private ground?: Api;
  private boardEl?: HTMLElement;
  private engine?: StockfishEngine;

  constructor(app: App) {
    this.app = app;
  }

  redraw = () => this.app.redraw(this.render());

  private destroy = () => {
    this.engine?.destroy();
    this.engine = undefined;
    this.ground?.destroy();
    this.ground = undefined;
    this.boardEl = undefined;
  };

  private normalizedFen = (): string => {
    const raw = this.fenInput.trim() || START_FEN;
    return new Chess(raw).fen();
  };

  private turnLabel = (): string => {
    const fen = this.result?.fen ?? (this.fenInput.trim() || START_FEN);
    try {
      return new Chess(fen).turn() === 'w' ? 'White' : 'Black';
    } catch {
      return 'White';
    }
  };

  private shapes = (): DrawShape[] => {
    const plan = this.result?.plans[this.selected];
    if (!plan) return [];
    return plan.arrows.map((arrow, i) => ({
      orig: arrow.orig as DrawShape['orig'],
      dest: arrow.dest as DrawShape['dest'],
      brush: arrow.brush,
      ...(i === 0 ? { label: { text: formatEval(plan) } } : {}),
    }));
  };

  private syncBoard = () => {
    const fen = this.result?.fen ?? START_FEN;
    const shapes = this.shapes();
    const config = {
      fen,
      viewOnly: true,
      coordinates: true,
      orientation: 'white' as const,
      movable: { free: false },
      drawable: { enabled: true, visible: true, autoShapes: shapes, eraseOnClick: false },
    };
    if (this.boardEl) {
      if (this.ground) this.ground.set(config);
      else this.ground = Chessground(this.boardEl, config);
    }
  };

  private select = (index: number) => {
    this.selected = index;
    this.redraw();
    this.syncBoard();
  };

  private generate = async () => {
    if (this.loading) return;
    this.loading = true;
    this.error = undefined;
    this.result = undefined;
    this.selected = 0;
    this.redraw();
    const engine = new StockfishEngine(`${import.meta.env.BASE_URL}stockfish/stockfish-19-lite-single.js`);
    this.engine = engine;
    try {
      const fen = this.normalizedFen();
      const lines = await engine.evaluateMultiPv(fen, 14, 6);
      const plans = buildPlans(fen, lines, 6);
      if (!plans.length) throw new Error('No legal engine plans found for this position');
      this.result = {
        fen,
        turn: new Chess(fen).turn() === 'w' ? 'white' : 'black',
        plans,
        depth: 14,
        multiPv: 6,
        engine: STOCKFISH_NAME,
      };
      this.selected = 0;
    } catch (err) {
      this.error = errorMessage(err);
    } finally {
      engine.destroy();
      if (this.engine === engine) this.engine = undefined;
      this.loading = false;
      this.redraw();
      this.syncBoard();
    }
  };

  private renderPlan = (plan: PositionPlan, index: number) =>
    h(
      'li.list-group-item.list-group-item-action.py-2',
      {
        key: String(plan.multipv),
        class: { active: this.selected === index },
        attrs: { tabindex: '0', role: 'button' },
        on: {
          mouseenter: () => this.select(index),
          focus: () => this.select(index),
          click: () => this.select(index),
        },
      },
      [
        h('div.d-flex.justify-content-between.align-items-start.gap-2', [
          h('div', [h('strong.me-2', `${index + 1}. ${plan.san}`), h('span', plan.text)]),
          h('span.badge.text-bg-secondary', formatEval(plan)),
        ]),
        plan.pv.length > 1
          ? h(
              'div.small.mt-1',
              {
                class: {
                  'text-light': this.selected === index,
                  'text-body-secondary': this.selected !== index,
                },
              },
              `Line: ${plan.pv.slice(0, 6).join(' ')}`,
            )
          : undefined,
      ],
    );

  render = () =>
    layout(
      this.app,
      h(
        'div',
        {
          attrs: { style: `--board-size: min(72vmin, ${this.boardSize}px);` },
          hook: { destroy: () => this.destroy() },
        },
        [
          breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Position plans' }]),
          h('h1.mt-3', 'Position plans'),
          h('p.lead', 'Enter any FEN and generate Stockfish MultiPV candidate plans with board arrows.'),
          h('div.card.mb-3', [
            h('div.card-body', [
              h('label.form-label', { attrs: { for: 'plans-fen' } }, 'FEN position'),
              h('div.d-flex.flex-column.flex-md-row.gap-2', [
                h('input#plans-fen.form-control', {
                  attrs: {
                    type: 'text',
                    value: this.fenInput,
                    placeholder: START_FEN,
                    'aria-label': 'FEN position',
                  },
                  on: {
                    input: (e: Event) => {
                      this.fenInput = (e.target as HTMLInputElement).value;
                    },
                    keydown: (e: KeyboardEvent) => {
                      if (e.key === 'Enter') void this.generate();
                    },
                  },
                }),
                h(
                  'button.btn.btn-primary',
                  {
                    attrs: { type: 'button', ...(this.loading ? { disabled: 'disabled' } : {}) },
                    on: { click: () => void this.generate() },
                  },
                  this.loading ? 'Analyzing...' : 'Generate',
                ),
              ]),
              h(
                'div.small.text-body-secondary.mt-2',
                'Local Stockfish 19 (MultiPV). Works for openings, middlegames, and endgames.',
              ),
            ]),
          ]),
          this.error ? h('div.alert.alert-danger.py-2', this.error) : undefined,
          h('div.row.g-4', [
            h('div.col-lg-6', [
              h(
                'div#position-plans-board.position-relative.woodpecker-board',
                {
                  attrs: {
                    style: `width: ${this.boardSize}px; max-width: 100%; ${boardAppearanceStyle(this.boardTheme, this.pieceSet)};`,
                    'data-board': this.boardTheme,
                    'data-piece-set': this.pieceSet,
                  },
                },
                [
                  h('div.cg-wrap', {
                    hook: {
                      insert: vnode => {
                        this.boardEl = vnode.elm as HTMLElement;
                        this.ground = undefined;
                        this.syncBoard();
                      },
                      destroy: () => {
                        this.ground?.destroy();
                        this.ground = undefined;
                        this.boardEl = undefined;
                      },
                    },
                  }),
                ],
              ),
            ]),
            h('div.col-lg-6', [
              h('div.card', [
                h('div.card-body', [
                  h('h2.h5', `Plans for ${this.result?.turn ?? this.turnLabel()} in this position`),
                  this.result?.plans.length
                    ? h(
                        'ul.list-group.list-group-flush',
                        this.result.plans.map((plan, i) => this.renderPlan(plan, i)),
                      )
                    : h(
                        'p.text-body-secondary.mb-0',
                        this.loading
                          ? 'Running local Stockfish MultiPV...'
                          : 'Generate plans to see candidate moves and arrows.',
                      ),
                  this.result
                    ? h(
                        'div.small.text-body-secondary.mt-3',
                        `Engine: ${this.result.engine} · depth ${this.result.depth} · MultiPV ${this.result.multiPv}`,
                      )
                    : undefined,
                ]),
              ]),
            ]),
          ]),
        ],
      ),
    );
}
