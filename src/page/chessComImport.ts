import { h } from 'snabbdom';
import { Chess } from 'chess.js';
import { App } from '../app';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { errorMessage } from '../util';
import { apiFetch } from '../auth';
import { href } from '../view/util';
import { StockfishEngine, DEFAULT_ANALYSIS_DEPTH, STOCKFISH_NAME } from '../chesscom/engine';
import { analyzePgnMoves } from '../../shared/chesscomAnalysis';
import type { ChessComAnalysisResponse, EngineEval } from '../../shared/chesscomAnalysis';
import type {
  ChessComImportedGame,
  ChessComImportResponse,
  ChessComListResponse,
} from '../../shared/chesscom';

interface ChessComArchiveList {
  archives?: string[];
}

interface ChessComArchiveGame {
  url?: string;
  pgn?: string;
  end_time?: number;
  time_class?: string;
  rules?: string;
  rated?: boolean;
  white?: { username?: string; result?: string };
  black?: { username?: string; result?: string };
}

interface ChessComArchiveResponse {
  games?: ChessComArchiveGame[];
}

const THIRTY_DAYS_SECONDS = 30 * 24 * 60 * 60;

const monthKey = (date: Date): string =>
  `${date.getUTCFullYear()}/${String(date.getUTCMonth() + 1).padStart(2, '0')}`;

const recentArchiveUrls = (archives: string[]): string[] => {
  const now = new Date();
  const prev = new Date(now.getTime() - THIRTY_DAYS_SECONDS * 1000);
  const wanted = new Set([monthKey(now), monthKey(prev)]);
  return archives.filter(url => {
    const m = url.match(/\/games\/(\d{4})\/(\d{2})$/);
    if (!m) return false;
    return wanted.has(`${m[1]}/${m[2]}`);
  });
};

const formatDate = (ms: number): string => {
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return String(ms);
  }
};

const resultLabel = (white: string, black: string, whiteResult: string, blackResult: string): string =>
  `${white} (${whiteResult}) vs ${black} (${blackResult})`;

export class ChessComImportPage {
  readonly app: App;
  games: ChessComImportedGame[] = [];
  loading = true;
  syncing = false;
  error?: string;
  status?: string;
  bgStatus?: string;
  bgRunning = false;
  private bgStopAfterCurrent = false;
  private bgFailedIds = new Set<string>();
  private bgSkipped = 0;
  private forceQueue: ChessComImportedGame[] = [];
  private forceTotal = 0;
  private forceCompleted = 0;
  private forceFailures: string[] = [];
  private forceActive = false;
  private destroyed = false;
  private engine?: StockfishEngine;

  constructor(app: App) {
    this.app = app;
    void this.load();
  }

  redraw = () => {
    if (this.destroyed) return;
    this.app.redraw(this.render());
  };

  private get username(): string | null {
    return this.app.auth.me?.chessComUsername ?? null;
  }

  load = async () => {
    this.loading = true;
    this.error = undefined;
    this.redraw();
    try {
      const res = await apiFetch('/api/chesscom/games');
      const body = (await res.json().catch(() => ({}))) as Partial<ChessComListResponse> & { error?: string };
      if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
      this.games = Array.isArray(body.games) ? body.games : [];
    } catch (err) {
      this.error = errorMessage(err);
    } finally {
      this.loading = false;
      this.redraw();
    }
    if (!this.destroyed && !this.syncing) void this.runBackgroundQueue();
  };

  sync = async () => {
    const username = this.username;
    if (!username || this.syncing) return;
    this.syncing = true;
    this.error = undefined;
    this.status = 'Fetching Chess.com archives...';
    this.redraw();
    try {
      const cutoff = Math.floor(Date.now() / 1000) - THIRTY_DAYS_SECONDS;
      const archivesRes = await fetch(
        `https://api.chess.com/pub/player/${encodeURIComponent(username)}/games/archives`,
        { headers: { Accept: 'application/json' } },
      );
      if (archivesRes.status === 404) {
        throw new Error(`Chess.com user "${username}" was not found.`);
      }
      if (archivesRes.status === 429) {
        throw new Error('Chess.com rate limit reached. Please wait a moment and try again.');
      }
      if (!archivesRes.ok) {
        throw new Error(`Chess.com archives request failed (${archivesRes.status})`);
      }
      const archivesBody = (await archivesRes.json()) as ChessComArchiveList;
      const archives = Array.isArray(archivesBody.archives) ? archivesBody.archives : [];
      const urls = recentArchiveUrls(archives);
      const games: ChessComArchiveGame[] = [];
      for (const url of urls) {
        this.status = `Fetching ${url.split('/').slice(-2).join('/')}...`;
        this.redraw();
        const res = await fetch(url, { headers: { Accept: 'application/json' } });
        if (res.status === 429) {
          throw new Error('Chess.com rate limit reached. Please wait a moment and try again.');
        }
        if (res.status === 404) {
          throw new Error('Chess.com archive was not found.');
        }
        if (!res.ok) throw new Error(`Chess.com games request failed (${res.status})`);
        const body = (await res.json()) as ChessComArchiveResponse;
        if (Array.isArray(body.games)) games.push(...body.games);
      }

      const eligible = games.filter(
        g =>
          (g.time_class === 'rapid' || g.time_class === 'daily') &&
          (g.rules ?? 'chess') === 'chess' &&
          typeof g.end_time === 'number' &&
          g.end_time >= cutoff &&
          typeof g.url === 'string' &&
          typeof g.pgn === 'string' &&
          typeof g.white?.username === 'string' &&
          typeof g.white?.result === 'string' &&
          typeof g.black?.username === 'string' &&
          typeof g.black?.result === 'string',
      );

      const payload = eligible.map(g => ({
        gameUrl: g.url as string,
        pgn: g.pgn as string,
        endTime: g.end_time as number,
        timeClass: g.time_class as string,
        rated: g.rated === true,
        whiteUsername: g.white!.username as string,
        whiteResult: g.white!.result as string,
        blackUsername: g.black!.username as string,
        blackResult: g.black!.result as string,
      }));

      this.status = `Importing ${payload.length} game${payload.length === 1 ? '' : 's'}...`;
      this.redraw();

      const importRes = await apiFetch('/api/chesscom/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ games: payload }),
      });
      const importBody = (await importRes.json().catch(() => ({}))) as Partial<ChessComImportResponse> & {
        error?: string;
      };
      if (!importRes.ok) throw new Error(importBody.error || `Import failed (${importRes.status})`);

      const imported = typeof importBody.imported === 'number' ? importBody.imported : 0;
      const skipped = typeof importBody.skipped === 'number' ? importBody.skipped : 0;
      this.status = payload.length
        ? `Synced ${payload.length} games: ${imported} imported, ${skipped} skipped.`
        : 'No rapid or daily games found in the last 30 days.';
      await this.load();
      this.status = payload.length
        ? `Synced ${payload.length} games: ${imported} imported, ${skipped} skipped.`
        : 'No rapid or daily games found in the last 30 days.';
      void this.runBackgroundQueue();
    } catch (err) {
      this.error = errorMessage(err);
      this.status = undefined;
    } finally {
      this.syncing = false;
      this.redraw();
      void this.runBackgroundQueue();
    }
  };

  syncLichess = async () => {
    if (this.syncing) return;
    this.syncing = true;
    this.error = undefined;
    this.status = 'Syncing recent Lichess games...';
    this.redraw();
    try {
      const res = await apiFetch('/api/lichess-games/sync', { method: 'POST' });
      const body = (await res.json().catch(() => ({}))) as {
        imported?: number;
        skipped?: number;
        total?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(body.error || `Lichess sync failed (${res.status})`);
      const total = typeof body.total === 'number' ? body.total : 0;
      this.status = total
        ? `Synced ${total} Lichess games: ${body.imported ?? 0} imported, ${body.skipped ?? 0} skipped.`
        : 'No recent Lichess rapid/classical games found.';
      await this.load();
      this.status = total
        ? `Synced ${total} Lichess games: ${body.imported ?? 0} imported, ${body.skipped ?? 0} skipped.`
        : 'No recent Lichess rapid/classical games found.';
      void this.runBackgroundQueue();
    } catch (err) {
      this.error = errorMessage(err);
      this.status = undefined;
    } finally {
      this.syncing = false;
      this.redraw();
      void this.runBackgroundQueue();
    }
  };

  private analyzeGame = async (game: ChessComImportedGame, force = false): Promise<boolean> => {
    const progress = force ? `Reanalysis ${this.forceCompleted + 1}/${this.forceTotal}: ` : '';
    this.bgStatus = `Analyzing ${game.whiteUsername} vs ${game.blackUsername}...`;
    this.redraw();
    const engine =
      this.engine ?? new StockfishEngine(`${import.meta.env.BASE_URL}stockfish/stockfish-19-lite-single.js`);
    this.engine = engine;
    try {
      const chess = new Chess();
      chess.loadPgn(game.pgn);
      const history = chess.history({ verbose: true });
      // Games can start from a custom position (SetUp/FEN headers).
      const startFen = chess.header().FEN;
      const replay = startFen ? new Chess(startFen) : new Chess();
      const positions: string[] = [replay.fen()];
      for (const m of history) {
        replay.move({ from: m.from, to: m.to, promotion: m.promotion });
        positions.push(replay.fen());
      }
      const evals: EngineEval[] = [];
      const total = positions.length;
      for (let i = 0; i < total; i++) {
        this.bgStatus = `${progress}Analyzing ${game.whiteUsername} vs ${game.blackUsername} (${i + 1}/${total})...`;
        this.redraw();
        const ev = await engine.evaluate(positions[i]!, DEFAULT_ANALYSIS_DEPTH);
        evals.push(ev);
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      const { moves, summary } = analyzePgnMoves(game.pgn, evals, DEFAULT_ANALYSIS_DEPTH);
      const payload = {
        engine: STOCKFISH_NAME,
        depth: DEFAULT_ANALYSIS_DEPTH,
        moves,
        summary,
        ...(force ? { forceReanalysis: true } : {}),
      };
      const saveRes = await apiFetch(`/api/chesscom/games/${encodeURIComponent(game.id)}/analysis`, {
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
      const analyzedAt = saveBody.analysis.analyzedAt;
      this.games = this.games.map(g => (g.id === game.id ? { ...g, analyzedAt } : g));
      return true;
    } finally {
      // no-op
    }
  };

  forceReanalysis = () => {
    if (this.destroyed || this.loading || this.syncing || this.forceActive || !this.games.length) return;
    this.forceQueue = [...this.games];
    this.forceTotal = this.forceQueue.length;
    this.forceCompleted = 0;
    this.forceFailures = [];
    this.forceActive = true;
    this.bgStatus = `Reanalysis queued: ${this.forceTotal} game(s). Keep this page open.`;
    this.redraw();
    void this.runBackgroundQueue();
  };

  runBackgroundQueue = async () => {
    if (this.bgRunning || this.destroyed || this.syncing) return;
    const pending = () => this.games.find(g => !g.analyzedAt && g.pgn && !this.bgFailedIds.has(g.id));
    if (!this.forceQueue.length && !pending()) return;
    if (!this.forceActive) this.forceTotal = 0;
    this.bgRunning = true;
    this.bgStopAfterCurrent = false;
    this.error = undefined;
    this.redraw();
    try {
      while (!this.destroyed && !this.bgStopAfterCurrent) {
        const forced = this.forceQueue.length > 0;
        const next = forced ? this.forceQueue.shift() : pending();
        if (!next) break;
        try {
          await this.analyzeGame(next, forced);
          this.bgFailedIds.delete(next.id);
        } catch (err) {
          this.bgFailedIds.add(next.id);
          this.engine?.destroy();
          this.engine = undefined;
          if (forced)
            this.forceFailures.push(`${next.whiteUsername} vs ${next.blackUsername}: ${errorMessage(err)}`);
          else this.bgSkipped++;
        } finally {
          if (forced) {
            this.forceCompleted++;
            if (!this.forceQueue.length) {
              this.forceActive = false;
              this.bgStatus = `Reanalysis complete: ${this.forceCompleted}/${this.forceTotal} processed, ${this.forceFailures.length} failed.`;
              this.redraw();
            }
          }
        }
      }
    } finally {
      this.engine?.destroy();
      this.engine = undefined;
      this.bgRunning = false;
      if (!this.destroyed) {
        const remaining = this.games.filter(g => !g.analyzedAt && !this.bgFailedIds.has(g.id)).length;
        const skipped = this.bgSkipped ? ` Skipped ${this.bgSkipped} game(s) with errors.` : '';
        this.bgStatus =
          this.forceTotal && !this.forceActive
            ? `Reanalysis complete: ${this.forceCompleted}/${this.forceTotal} processed, ${this.forceFailures.length} failed.`
            : this.bgStopAfterCurrent
              ? 'Background analysis paused.'
              : remaining === 0
                ? `Background analysis complete.${skipped}`
                : skipped
                  ? `Background analysis paused.${skipped}`
                  : undefined;
        this.redraw();
      }
    }
  };

  render = () =>
    layout(
      this.app,
      h(
        'div',
        {
          hook: {
            destroy: () => {
              this.destroyed = true;
              this.bgStopAfterCurrent = true;
              // Finish current analysis, then stop before next (no engine destroy here).
            },
          },
        },
        [
          breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Games' }]),
          h('h1.mt-3', 'Games'),
          h('p.lead', 'Import games, analyze them, then practice mistakes from your results.'),
          h('ol.small.text-body-secondary.ps-3', [
            h('li', [
              'Set your Chess.com username in ',
              h('a', { attrs: href('/settings') }, 'Settings'),
              '.',
            ]),
            h('li', 'Sync games (Chess.com or Lichess).'),
            h('li', [
              'Open a game to review analysis, or go to ',
              h('a', { attrs: href('/endpoint/review-mistakes') }, 'Review mistakes'),
              '.',
            ]),
          ]),

          !this.username
            ? h('div.alert.alert-warning', [
                'No Chess.com username saved. ',
                h('a', { attrs: href('/settings') }, 'Add one in Settings'),
                ' to sync games.',
              ])
            : h('p.text-body-secondary', [
                'Saved Chess.com username: ',
                h('strong', this.username),
                ' · ',
                h('a', { attrs: href('/settings') }, 'Change in Settings'),
              ]),

          this.error ? h('div.alert.alert-danger.py-2', this.error) : undefined,
          this.status ? h('div.alert.alert-info.py-2', this.status) : undefined,
          this.bgStatus ? h('div.alert.alert-secondary.py-2', this.bgStatus) : undefined,
          this.forceFailures.length
            ? h('div.alert.alert-warning.py-2', [
                h('p.mb-1', 'Reanalysis failures:'),
                h(
                  'ul.mb-0',
                  this.forceFailures.map(failure => h('li', failure)),
                ),
              ])
            : undefined,

          h('div.mb-3', [
            h(
              'button.btn.btn-primary',
              {
                attrs: {
                  type: 'button',
                  ...(!this.username || this.syncing ? { disabled: 'disabled' } : {}),
                },
                on: { click: () => void this.sync() },
              },
              this.syncing ? 'Syncing...' : 'Sync last 30 days games',
            ),
            ' ',
            h(
              'button.btn.btn-outline-primary',
              {
                attrs: {
                  type: 'button',
                  ...(this.syncing ? { disabled: 'disabled' } : {}),
                },
                on: { click: () => void this.syncLichess() },
              },
              'Sync Lichess games',
            ),
            ' ',
            h(
              'button.btn.btn-outline-secondary.ms-2',
              {
                attrs: {
                  type: 'button',
                  ...(this.loading ? { disabled: 'disabled' } : {}),
                },
                on: { click: () => void this.load() },
              },
              this.loading ? 'Loading...' : 'Refresh list',
            ),
            ' ',
            h(
              'button.btn.btn-outline-secondary.ms-2',
              {
                attrs: {
                  type: 'button',
                  ...(this.loading || this.syncing || this.forceActive || !this.games.length
                    ? { disabled: 'disabled' }
                    : {}),
                },
                on: { click: this.forceReanalysis },
              },
              'Force reanalysis of all games',
            ),
          ]),
          h('p.small.text-body-secondary', 'Reanalysis runs in this browser while this page stays open.'),

          this.loading
            ? h('p.text-body-secondary', 'Loading imported games...')
            : this.games.length === 0
              ? h('div.alert.alert-secondary', 'No imported games yet.')
              : h('div.table-responsive', [
                  h('table.table.table-sm.align-middle', [
                    h('thead', [
                      h('tr', [
                        h('th', 'Date'),
                        h('th', 'Players'),
                        h('th', 'Rated'),
                        h('th', 'Analysis'),
                        h('th', 'Game'),
                      ]),
                    ]),
                    h(
                      'tbody',
                      this.games.map(g =>
                        h('tr', { key: g.id }, [
                          h('td', formatDate(g.endTime)),
                          h(
                            'td',
                            resultLabel(g.whiteUsername, g.blackUsername, g.whiteResult, g.blackResult),
                          ),
                          h('td', g.rated ? 'Yes' : 'No'),
                          h('td', [
                            g.analyzedAt
                              ? h('span.badge.text-bg-success', 'Analyzed')
                              : h('span.badge.text-bg-secondary', 'Not analyzed'),
                          ]),
                          h('td', [
                            h('a', { attrs: href(`/endpoint/games/${g.id}`) }, 'Review'),
                            ' ',
                            h(
                              'a.text-body-secondary.small',
                              {
                                attrs: {
                                  href: g.gameUrl,
                                  target: '_blank',
                                  rel: 'noopener noreferrer',
                                },
                              },
                              'Chess.com',
                            ),
                          ]),
                        ]),
                      ),
                    ),
                  ]),
                ]),
        ],
      ),
    );
}
