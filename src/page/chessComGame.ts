import { h } from 'snabbdom';
import { Chess } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Key } from '@lichess-org/chessground/types';
import { App } from '../app';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { errorMessage } from '../util';
import { apiFetch } from '../auth';
import { href } from '../view/util';
import { boardAppearanceStyle, loadBoardTheme, loadPieceSet } from '../board/themes';
import { loadBoardSize } from '../board/size';
import { StockfishEngine, DEFAULT_ANALYSIS_DEPTH, STOCKFISH_NAME } from '../chesscom/engine';
import type {
  ChessComAnalysisResponse,
  ChessComGameAnalysis,
  ChessComGameDetail,
  EngineEval,
  MoveAnalysis,
} from '../../shared/chesscomAnalysis';
import { analyzePgnMoves } from '../../shared/chesscomAnalysis';
import { evalBarState, formatEval } from '../chesscom/evalBar';

interface GameDetailResponse {
  game?: ChessComGameDetail;
  error?: string;
}

const classificationLabel: Record<string, string> = {
  brilliant: 'Brilliant',
  sharp: 'Sharp',
  best: 'Best',
  good: 'Good',
  inaccuracy: 'Inaccuracy',
  mistake: 'Mistake',
  blunder: 'Blunder',
};

const classificationClass: Record<string, string> = {
  brilliant: 'text-bg-primary',
  sharp: 'text-bg-info',
  best: 'text-bg-success',
  good: 'text-bg-secondary',
  inaccuracy: 'text-bg-warning',
  mistake: 'text-bg-danger',
  blunder: 'text-bg-danger',
};

const plyTurn = (fen: string): 'white' | 'black' => (fen.split(' ')[1] === 'w' ? 'white' : 'black');

export class ChessComGamePage {
  readonly app: App;
  readonly gameId: string;
  game?: ChessComGameDetail;
  analysis: ChessComGameAnalysis | null = null;
  loading = true;
  analyzing = false;
  progress = '';
  error?: string;
  status?: string;
  selectedPly = 0; // 0 = start position
  boardTheme = loadBoardTheme();
  pieceSet = loadPieceSet();
  boardSize = loadBoardSize();
  private ground?: Api;
  private boardEl?: HTMLElement;
  private engine?: StockfishEngine;
  private cancelled = false;
  private positions: string[] = []; // fens including start
  private moves: Array<{ san: string; uci: string; fenBefore: string; fenAfter: string }> = [];

  constructor(app: App, gameId: string) {
    this.app = app;
    this.gameId = gameId;
    void this.load();
  }

  redraw = () => this.app.redraw(this.render());

  private load = async () => {
    this.loading = true;
    this.error = undefined;
    this.redraw();
    try {
      const [gameRes, analysisRes] = await Promise.all([
        apiFetch(`/api/chesscom/games/${encodeURIComponent(this.gameId)}`),
        apiFetch(`/api/chesscom/games/${encodeURIComponent(this.gameId)}/analysis`),
      ]);
      const gameBody = (await gameRes.json().catch(() => ({}))) as GameDetailResponse;
      if (!gameRes.ok || !gameBody.game) {
        throw new Error(gameBody.error || `Game not found (${gameRes.status})`);
      }
      this.game = gameBody.game;
      const analysisBody = (await analysisRes.json().catch(() => ({}))) as ChessComAnalysisResponse;
      this.analysis = analysisBody.analysis ?? null;
      this.buildReplay(this.game.pgn);
      this.selectedPly = 0;
    } catch (err) {
      this.error = errorMessage(err);
    } finally {
      this.loading = false;
      this.redraw();
      this.syncBoard();
    }
  };

  private buildReplay = (pgn: string) => {
    const chess = new Chess();
    chess.loadPgn(pgn);
    const history = chess.history({ verbose: true });
    // Games can start from a custom position (SetUp/FEN headers).
    const startFen = chess.header().FEN;
    const replay = startFen ? new Chess(startFen) : new Chess();
    this.positions = [replay.fen()];
    this.moves = [];
    for (const m of history) {
      const before = replay.fen();
      const played = replay.move({ from: m.from, to: m.to, promotion: m.promotion });
      if (!played) break;
      const after = replay.fen();
      this.moves.push({
        san: played.san,
        uci: played.from + played.to + (played.promotion ?? ''),
        fenBefore: before,
        fenAfter: after,
      });
      this.positions.push(after);
    }
  };

  private currentFen = (): string =>
    this.positions[this.selectedPly] ?? this.positions[0] ?? new Chess().fen();

  private syncBoard = () => {
    const fen = this.currentFen();
    const lastMove: Key[] | undefined =
      this.selectedPly > 0
        ? (() => {
            const uci = this.moves[this.selectedPly - 1]?.uci;
            if (!uci || uci.length < 4) return undefined;
            return [uci.slice(0, 2) as Key, uci.slice(2, 4) as Key];
          })()
        : undefined;
    const config = {
      fen,
      viewOnly: true,
      coordinates: true,
      orientation: 'white' as const,
      lastMove,
      movable: { free: false },
      drawable: { enabled: false },
    };
    if (this.boardEl) {
      if (this.ground) this.ground.set(config);
      else this.ground = Chessground(this.boardEl, config);
    }
  };

  private selectPly = (ply: number) => {
    this.selectedPly = Math.max(0, Math.min(ply, this.positions.length - 1));
    this.redraw();
    this.syncBoard();
  };

  private analyze = async () => {
    if (!this.game || this.analyzing) return;
    this.analyzing = true;
    this.error = undefined;
    this.status = undefined;
    this.progress = 'Starting Stockfish...';
    this.cancelled = false;
    this.redraw();
    const engine = new StockfishEngine(`${import.meta.env.BASE_URL}stockfish/stockfish-19-lite-single.js`);
    this.engine = engine;
    try {
      const evals: EngineEval[] = [];
      const total = this.positions.length;
      for (let i = 0; i < total; i++) {
        if (this.cancelled) throw new Error('Analysis cancelled');
        this.progress = `Analyzing position ${i + 1}/${total} (depth ${DEFAULT_ANALYSIS_DEPTH})...`;
        this.redraw();
        const fen = this.positions[i]!;
        const ev = await engine.evaluate(fen, DEFAULT_ANALYSIS_DEPTH);
        if (this.cancelled) throw new Error('Analysis cancelled');
        evals.push(ev);
        // Yield so the UI stays responsive.
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      if (this.cancelled) throw new Error('Analysis cancelled');
      this.progress = 'Computing review...';
      this.redraw();
      const { moves, summary } = analyzePgnMoves(this.game.pgn, evals, DEFAULT_ANALYSIS_DEPTH);
      const payload = {
        engine: STOCKFISH_NAME,
        depth: DEFAULT_ANALYSIS_DEPTH,
        moves,
        summary,
      };
      const saveRes = await apiFetch(`/api/chesscom/games/${encodeURIComponent(this.gameId)}/analysis`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const saveBody = (await saveRes.json().catch(() => ({}))) as ChessComAnalysisResponse & {
        error?: string;
      };
      if (!saveRes.ok || !saveBody.analysis) {
        throw new Error(saveBody.error || `Failed to save analysis (${saveRes.status})`);
      }
      this.analysis = saveBody.analysis;
      this.status = 'Analysis saved.';
      this.progress = '';
      this.selectedPly = 0;
    } catch (err) {
      if (!this.cancelled) this.error = errorMessage(err);
      this.progress = '';
    } finally {
      engine.destroy();
      if (this.engine === engine) this.engine = undefined;
      this.analyzing = false;
      this.redraw();
      this.syncBoard();
    }
  };

  private cancel = () => {
    this.cancelled = true;
    this.engine?.stop();
    this.engine?.destroy();
    this.status = 'Analysis cancelled.';
    this.progress = '';
    this.analyzing = false;
    this.redraw();
  };

  private destroy = () => {
    this.cancelled = true;
    this.engine?.destroy();
    this.engine = undefined;
    this.ground?.destroy();
    this.ground = undefined;
  };

  private moveAnalysis = (ply: number): MoveAnalysis | undefined =>
    this.analysis?.moves.find(m => m.ply === ply);

  private currentEval = (): { cp: number | null; mate: number | null } => {
    if (!this.analysis) return { cp: null, mate: null };
    if (this.selectedPly === 0) {
      const first = this.analysis.moves[0];
      return { cp: first?.bestEvalCp ?? null, mate: first?.bestMate ?? null };
    }
    const move = this.moveAnalysis(this.selectedPly);
    return { cp: move?.evalCp ?? null, mate: move?.mate ?? null };
  };

  private renderEvalBar = () => {
    const { cp, mate } = this.currentEval();
    const state = evalBarState(cp, mate);
    const percent = Math.round(state.whitePercent * 10) / 10;
    return h(
      'div.eval-bar',
      {
        attrs: {
          role: 'meter',
          'aria-label': 'Evaluation',
          'aria-valuemin': '0',
          'aria-valuemax': '100',
          'aria-valuenow': String(Math.round(percent)),
          'aria-valuetext': state.label,
          title: state.available ? `Evaluation: ${state.label}` : 'Evaluation unavailable until analysis',
        },
      },
      [
        h('div.eval-bar-white', {
          hook: {
            insert: vnode => {
              (vnode.elm as HTMLElement).style.height = `${percent}%`;
            },
            update: vnode => {
              (vnode.elm as HTMLElement).style.height = `${percent}%`;
            },
          },
        }),
      ],
    );
  };

  private renderMoveList = () => {
    const rows: ReturnType<typeof h>[] = [];
    for (let i = 0; i < this.moves.length; i += 2) {
      const white = this.moves[i]!;
      const black = this.moves[i + 1];
      const wn = i / 2 + 1;
      const wPly = i + 1;
      const bPly = i + 2;
      const wa = this.moveAnalysis(wPly);
      const ba = black ? this.moveAnalysis(bPly) : undefined;
      rows.push(
        h('tr', { key: String(wn) }, [
          h('td.text-body-secondary', String(wn)),
          h('td', [
            h(
              'button.btn.btn-link.btn-sm.p-0.text-decoration-none',
              {
                attrs: { type: 'button' },
                class: { 'fw-bold': this.selectedPly === wPly },
                on: { click: () => this.selectPly(wPly) },
              },
              white.san,
            ),
            wa ? this.renderBadge(wa) : undefined,
          ]),
          h('td', [
            black
              ? h(
                  'button.btn.btn-link.btn-sm.p-0.text-decoration-none',
                  {
                    attrs: { type: 'button' },
                    class: { 'fw-bold': this.selectedPly === bPly },
                    on: { click: () => this.selectPly(bPly) },
                  },
                  black.san,
                )
              : '',
            ba ? this.renderBadge(ba) : undefined,
          ]),
          h('td.small.text-body-secondary', wa ? formatEval(wa.evalCp, wa.mate) : ''),
          h('td.small.text-body-secondary', ba ? formatEval(ba.evalCp, ba.mate) : ''),
        ]),
      );
    }
    return h('div.table-responsive', { attrs: { style: 'max-height: 420px; overflow: auto;' } }, [
      h('table.table.table-sm.align-middle.mb-0', [
        h('thead', [
          h('tr', [h('th', '#'), h('th', 'White'), h('th', 'Black'), h('th', 'W eval'), h('th', 'B eval')]),
        ]),
        h('tbody', rows),
      ]),
    ]);
  };

  private renderBadge = (m: MoveAnalysis) =>
    h(
      `span.badge.ms-1.${classificationClass[m.classification] ?? 'text-bg-secondary'}`,
      { attrs: { title: `Win% loss: ${m.winLoss.toFixed(1)}` } },
      classificationLabel[m.classification] ?? m.classification,
    );

  private renderKeyMoments = () => {
    if (!this.analysis) return undefined;
    const moments = this.analysis.moves.filter(m => m.keyMoment);
    if (!moments.length) return h('p.text-body-secondary.small.mb-0', 'No key moments detected.');
    return h(
      'ul.list-group.list-group-flush',
      moments.map(m =>
        h('li.list-group-item.py-1.px-0', { key: String(m.ply) }, [
          h(
            'button.btn.btn-link.btn-sm.p-0',
            { attrs: { type: 'button' }, on: { click: () => this.selectPly(m.ply) } },
            `Ply ${m.ply}: ${m.san}`,
          ),
          ' ',
          this.renderBadge(m),
          h('span.small.text-body-secondary.ms-2', `(${formatEval(m.evalCp, m.mate)})`),
        ]),
      ),
    );
  };

  private renderSummary = () => {
    if (!this.analysis) return h('p.text-body-secondary', 'No analysis yet. Click Analyze to run Stockfish.');
    const s = this.analysis.summary;
    const side = (label: string, acc: number, sum: typeof s.white) =>
      h('div.col-sm-6', [
        h('h3.h6', label),
        h('div.fs-4.fw-semibold', `${acc.toFixed(1)}%`),
        h('div.small.text-body-secondary', [
          `Brilliant ${sum.brilliant ?? 0} · Sharp ${sum.sharp ?? 0} · Best ${sum.best} · Good ${sum.good} · Inaccuracy ${sum.inaccuracy} · Mistake ${sum.mistake} · Blunder ${sum.blunder}`,
        ]),
      ]);
    return h('div', [
      h('div.row.g-3.mb-3', [
        side('White accuracy', s.accuracyWhite, s.white),
        side('Black accuracy', s.accuracyBlack, s.black),
      ]),
      h('div.small.text-body-secondary.mb-2', [
        `Engine: ${this.analysis.engine}, depth ${this.analysis.depth}. `,
        `Analyzed ${new Date(this.analysis.analyzedAt).toLocaleString()}.`,
      ]),
      h('h3.h6', 'Key moments'),
      this.renderKeyMoments(),
    ]);
  };

  render = () =>
    layout(
      this.app,
      h(
        'div',
        { attrs: { style: '--board-size: min(72vmin, 520px);' }, hook: { destroy: () => this.destroy() } },
        [
          breadcrumbs([
            { label: 'Home', path: '/' },
            { label: 'Games', path: '/endpoint/games' },
            { label: 'Game review' },
          ]),
          h('h1.mt-3', 'Chess.com game review'),
          this.game
            ? h('p.lead', [
                `${this.game.whiteUsername} (${this.game.whiteResult}) vs ${this.game.blackUsername} (${this.game.blackResult})`,
                h('span.text-body-secondary.small.ms-2', this.game.timeClass),
              ])
            : undefined,
          this.error ? h('div.alert.alert-danger.py-2', this.error) : undefined,
          this.status ? h('div.alert.alert-info.py-2', this.status) : undefined,
          this.loading
            ? h('p.text-body-secondary', 'Loading game...')
            : !this.game
              ? h('div.alert.alert-warning', [
                  'Game not found. ',
                  h('a', { attrs: href('/endpoint/games') }, 'Back to list'),
                ])
              : h('div.row.g-4', [
                  h('div.col-lg-6', [
                    h('div.eval-board-row.d-flex.gap-2.align-items-stretch', [
                      this.renderEvalBar(),
                      h(
                        'div#chesscom-board.position-relative.woodpecker-board.eval-board-board',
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
                    h('div.mt-2.d-flex.flex-wrap.gap-2.align-items-center', [
                      h(
                        'button.btn.btn-outline-secondary.btn-sm',
                        { attrs: { type: 'button' }, on: { click: () => this.selectPly(0) } },
                        'Start',
                      ),
                      h(
                        'button.btn.btn-outline-secondary.btn-sm',
                        {
                          attrs: { type: 'button' },
                          on: { click: () => this.selectPly(this.selectedPly - 1) },
                        },
                        'Prev',
                      ),
                      h(
                        'button.btn.btn-outline-secondary.btn-sm',
                        {
                          attrs: { type: 'button' },
                          on: { click: () => this.selectPly(this.selectedPly + 1) },
                        },
                        'Next',
                      ),
                      h(
                        'button.btn.btn-outline-secondary.btn-sm',
                        { attrs: { type: 'button' }, on: { click: () => this.selectPly(this.moves.length) } },
                        'End',
                      ),
                      h(
                        'span.small.text-body-secondary.ms-2',
                        `Ply ${this.selectedPly}/${this.moves.length}`,
                      ),
                      (() => {
                        const { cp, mate } = this.currentEval();
                        const state = evalBarState(cp, mate);
                        return h(
                          'span.small.text-body-secondary.ms-2',
                          state.available ? `Eval ${state.label}` : 'Eval —',
                        );
                      })(),
                    ]),
                    this.selectedPly > 0
                      ? h('div.mt-2.small.text-body-secondary', [
                          (() => {
                            const m = this.moveAnalysis(this.selectedPly);
                            if (!m) return `Move: ${this.moves[this.selectedPly - 1]?.san ?? ''}`;
                            return h('span', [
                              `Move: ${m.san} `,
                              this.renderBadge(m),
                              ` eval ${formatEval(m.evalCp, m.mate)} (best ${m.bestUci ?? 'n/a'})`,
                            ]);
                          })(),
                        ])
                      : h('div.mt-2.small.text-body-secondary', `Turn: ${plyTurn(this.currentFen())}`),
                  ]),
                  h('div.col-lg-6', [
                    h('div.card.mb-3', [
                      h('div.card-body', [
                        h('div.d-flex.justify-content-between.align-items-start.gap-2.flex-wrap', [
                          h('h2.h5.mb-0', 'Analysis'),
                          h('div.d-flex.gap-2', [
                            this.analyzing
                              ? h(
                                  'button.btn.btn-outline-danger.btn-sm',
                                  { attrs: { type: 'button' }, on: { click: () => this.cancel() } },
                                  'Cancel',
                                )
                              : h(
                                  'button.btn.btn-primary.btn-sm',
                                  {
                                    attrs: {
                                      type: 'button',
                                      ...(this.analyzing ? { disabled: 'disabled' } : {}),
                                    },
                                    on: { click: () => void this.analyze() },
                                  },
                                  this.analysis ? 'Re-analyze' : 'Analyze',
                                ),
                          ]),
                        ]),
                        this.analyzing ? h('div.small.text-body-secondary.mt-2', this.progress) : undefined,
                        h('div.mt-3', [this.renderSummary()]),
                      ]),
                    ]),
                    h('div.card', [
                      h('div.card-body', [
                        h('h2.h5', 'Moves'),
                        this.moves.length
                          ? this.renderMoveList()
                          : h('p.text-body-secondary.mb-0', 'No moves found in PGN.'),
                      ]),
                    ]),
                  ]),
                ]),
        ],
      ),
    );
}
