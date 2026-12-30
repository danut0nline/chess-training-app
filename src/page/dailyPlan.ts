import { h } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import { apiUrl } from '../auth';
import layout from '../view/layout';
import { href } from '../view/util';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { errorMessage } from '../util';
import { apiGet, apiPost } from '../dailyPlan/api';
import { formatPercent } from '../woodpecker/util';
import {
  DAILY_PLAN_SETTING_MAX,
  localPlanDate,
  type DailyPlan,
  type DailyPlanSettings,
  type DailyPlanSessionHistory,
} from '../../shared/dailyPlan';
import { ENDGAME_GENERATED_MATERIAL_FAMILIES, formatEndgameMaterialFamily } from '../../shared/endgame';

const SETTINGS_ROWS: { key: keyof DailyPlanSettings; label: string; help: string }[] = [
  { key: 'review', label: 'Review due now', help: 'Due review puzzles to include.' },
  { key: 'reviewMistakes', label: 'Review mistakes', help: 'Your game mistake/blunder puzzles to include.' },
  { key: 'rating', label: 'Rating puzzles', help: 'Normal puzzles in your Lichess rating range.' },
  { key: 'calculation', label: 'Full calculation', help: 'Puzzles with the complete-calculation timer.' },
  { key: 'blind', label: 'Blind tactics', help: 'Game-backed puzzles with hidden moves.' },
  { key: 'hanging', label: 'Hanging pieces', help: 'Exercises to spot and punish hanging pieces.' },
  {
    key: 'openingCount',
    label: 'Daily opening tasks',
    help: 'Maximum current mistakes, due reviews, then unstudied decisions (0–50).',
  },
];

const ENDGAME_FAMILY_GROUPS = [3, 4, 5, 6, 7].map(pieceCount => ({
  pieceCount,
  families: ENDGAME_GENERATED_MATERIAL_FAMILIES.filter(
    family => family.replace('v', '').length === pieceCount,
  ),
}));

export class DailyPlanPage {
  readonly app: App;
  date = localPlanDate();
  plan?: DailyPlan;
  error?: string;
  settingsError?: string;
  settingsNotice?: string;
  settings?: DailyPlanSettings;
  settingsOpen = false;
  savingSettings = false;
  startingSession = false;
  sessionRequestId?: string;
  history?: DailyPlan[];
  historyOpen = false;
  historyHasMore = false;

  constructor(app: App) {
    this.app = app;
    this.load();
  }

  redraw = () => this.app.redraw(this.render());

  load = async () => {
    this.error = undefined;
    this.date = localPlanDate();
    try {
      this.plan = await apiGet<DailyPlan>(`/overview?date=${encodeURIComponent(this.date)}`);
      this.sessionRequestId = undefined;
      this.settings = this.plan.settings;
    } catch (err) {
      this.error = errorMessage(err);
    }
    this.redraw();
  };

  start = () => page('/endpoint/daily-plan/run');

  startNewSession = async () => {
    if (!this.plan || this.startingSession) return;
    this.startingSession = true;
    this.error = undefined;
    this.sessionRequestId ??= crypto.randomUUID();
    this.redraw();
    try {
      this.plan = await apiPost<DailyPlan>('/sessions', {
        date: this.plan.date,
        sessionId: this.plan.sessionId,
        requestId: this.sessionRequestId,
      });
      this.settings = this.plan.settings;
      this.sessionRequestId = undefined;
      if (this.historyOpen) await this.loadHistory();
    } catch (err) {
      this.error = errorMessage(err);
    } finally {
      this.startingSession = false;
      this.redraw();
    }
  };

  loadHistory = async (append = false) => {
    try {
      const offset = append ? (this.history?.length ?? 0) : 0;
      const result = await apiGet<DailyPlanSessionHistory>(
        `/sessions?date=${encodeURIComponent(this.plan?.date ?? this.date)}&offset=${offset}`,
      );
      this.history = append ? [...(this.history ?? []), ...result.sessions] : result.sessions;
      this.historyHasMore = result.hasMore;
    } catch (err) {
      this.error = errorMessage(err);
    }
    this.redraw();
  };

  toggleHistory = async () => {
    this.historyOpen = !this.historyOpen;
    if (this.historyOpen) await this.loadHistory();
    this.redraw();
  };

  toggleSettings = () => {
    this.settingsOpen = !this.settingsOpen;
    this.redraw();
  };

  updateSetting = (key: keyof DailyPlanSettings, event: Event) => {
    if (!this.settings) return;
    const input = event.target as HTMLInputElement;
    const value = Number(input.value);
    this.settings = {
      ...this.settings,
      [key]: Number.isFinite(value) ? Math.min(DAILY_PLAN_SETTING_MAX, Math.max(0, Math.floor(value))) : 0,
    };
    this.settingsError = undefined;
    this.settingsNotice = undefined;
  };

  updateEndgameSetting = (
    key: 'endgameMaterialFamily' | 'endgameSide' | 'endgameObjective',
    event: Event,
  ) => {
    if (!this.settings) return;
    const value = (event.target as HTMLSelectElement).value;
    this.settings = { ...this.settings, [key]: value } as DailyPlanSettings;
    this.settingsError = undefined;
    this.settingsNotice = undefined;
  };

  updateEndgameEnabled = (event: Event) => {
    if (!this.settings) return;
    this.settings = {
      ...this.settings,
      endgameEnabled: (event.target as HTMLInputElement).checked,
    };
    this.settingsError = undefined;
    this.settingsNotice = undefined;
  };

  updateOpeningEnabled = (event: Event) => {
    if (!this.settings) return;
    this.settings = {
      ...this.settings,
      openingEnabled: (event.target as HTMLInputElement).checked,
    };
    this.settingsError = undefined;
    this.settingsNotice = undefined;
  };

  saveSettings = async () => {
    if (!this.plan || !this.settings) return;
    this.savingSettings = true;
    this.settingsError = undefined;
    this.settingsNotice = undefined;
    this.redraw();
    try {
      const result = await apiPost<{ plan: DailyPlan; appliedToCurrentPlan: boolean }>('/settings', {
        date: this.plan.date,
        ...(this.plan.sessionId ? { sessionId: this.plan.sessionId } : {}),
        settings: this.settings,
      });
      this.plan = result.plan;
      this.settings = result.plan.settings;
      this.settingsNotice = result.appliedToCurrentPlan
        ? 'Settings saved and applied to today’s plan.'
        : 'Settings saved for future plans. Today’s plan has already started and remains unchanged.';
    } catch (err) {
      this.settingsError = errorMessage(err);
    }
    this.savingSettings = false;
    this.redraw();
  };

  render = () =>
    layout(
      this.app,
      h('div', [
        breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Daily plan' }]),
        h('h1.mt-3', 'Daily plan'),
        h('p.lead', 'Do today’s training in one focused session. Advanced setup is optional.'),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        this.plan
          ? this.renderPlan(this.plan)
          : h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } })),
      ]),
    );

  renderPlan = (plan: DailyPlan) => {
    const counts = plan.counts;
    const pending = counts.completed < counts.total;
    const complete = !pending && counts.total > 0 && !plan.randomError;
    const accuracy = counts.completed ? counts.solved / counts.completed : 0;
    const pct = counts.total ? Math.round((counts.completed / counts.total) * 100) : 0;
    return h('div', [
      this.renderStatus(plan),
      plan.openingError
        ? h(
            'div.alert.alert-warning',
            `Opening training could not fully refresh: ${plan.openingError} Other daily sections remain available.`,
          )
        : undefined,
      h('div.card.mb-4', [
        h('div.card-body', [
          h('div.d-flex.flex-wrap.justify-content-between.align-items-center.gap-2.mb-2', [
            h('h2.h5.mb-0', `Local day ${plan.date}`),
            plan.puzzleRating !== undefined
              ? h(
                  'span.text-body-secondary',
                  `Lichess rating ${plan.puzzleRating} · range ${plan.ratingMin}-${plan.ratingMax}`,
                )
              : undefined,
          ]),
          h(
            'p.mb-3',
            `${counts.completed} of ${counts.total} tasks complete · ${counts.solved} solved · ${counts.failed} failed · ${formatPercent(accuracy)} accuracy`,
          ),
          plan.openingIncluded
            ? h(
                'p.mb-3',
                counts.opening.total
                  ? `Opening repertoire: ${counts.opening.completed} of ${counts.opening.total} complete.`
                  : 'Opening repertoire: no current mistakes, due reviews, or unstudied decisions are available.',
              )
            : undefined,
          plan.mistakeExplanation
            ? h('div.alert.alert-light', [
                h('h3.h6', 'Game mistake review selection'),
                h(
                  'p.mb-1',
                  plan.mistakeExplanation.status === 'disabled'
                    ? 'Game mistake review was disabled when this plan was generated.'
                    : plan.mistakeExplanation.status === 'insufficient'
                      ? 'Not enough recurring evidence across affected games; due game mistakes use their usual order.'
                      : plan.mistakeExplanation.status === 'no-matching-due'
                        ? 'No due game mistakes matched supported ranges; due game mistakes use their usual order.'
                        : `${plan.mistakeExplanation.prioritized} of ${plan.mistakeExplanation.selected} due game mistakes were prioritized by supported move ranges. Remaining slots use the usual due order.`,
                ),
                h(
                  'p.mb-1',
                  `${plan.mistakeExplanation.selected} selected, within your configured limit of ${plan.mistakeExplanation.limit}.`,
                ),
                plan.mistakeExplanation.areas.length
                  ? h(
                      'p.mb-1',
                      `Supported ranges, ranked by saved count, then blunders, then earlier moves: ${plan.mistakeExplanation.areas
                        .map(
                          area =>
                            `moves ${area.startMove}–${area.endMove} (${area.mistakes} ${area.mistakes === 1 ? 'mistake' : 'mistakes'}, ${area.blunders} ${area.blunders === 1 ? 'blunder' : 'blunders'}, ${area.games} affected games, ${area.selected} selected)`,
                        )
                        .join('; ')}.`,
                    )
                  : undefined,
                h(
                  'p.mb-0.text-body-secondary',
                  'Supported ranges have saved mistakes or blunders from at least two affected games within your latest 100 analyzed games at most, ordered by game date. Games without saved mistakes count toward this window; older games, unanalyzed moves and inaccuracies are excluded. Counts are not rates and move ranges are not chess phases.',
                ),
              ])
            : undefined,
          h(
            'div.progress.mb-3',
            { attrs: { style: 'height: 8px' } },
            h('div.progress-bar', { attrs: { style: `width: ${pct}%` } }),
          ),
          h('div.d-flex.flex-wrap.gap-2', [
            h(
              'button.btn.btn-primary.btn-lg',
              {
                attrs: pending ? { type: 'button' } : { type: 'button', disabled: 'disabled' },
                on: { click: this.start },
              },
              pending
                ? counts.completed
                  ? `Continue plan (${counts.completed}/${counts.total})`
                  : 'Start plan'
                : complete
                  ? 'Plan complete'
                  : plan.needsReconnect
                    ? 'Reconnect to continue'
                    : 'Nothing to start yet',
            ),
            plan.needsReconnect
              ? h(
                  'a.btn.btn-outline-primary.btn-lg',
                  { attrs: { href: apiUrl('/api/auth/login') } },
                  'Reconnect Lichess',
                )
              : undefined,
            h(
              'button.btn.btn-outline-secondary',
              { attrs: { type: 'button' }, on: { click: this.load } },
              'Refresh',
            ),
            h(
              'button.btn.btn-outline-primary',
              {
                attrs: {
                  type: 'button',
                  ...(pending || !counts.total || plan.randomError || this.startingSession || !plan.sessionId
                    ? { disabled: 'disabled' }
                    : {}),
                },
                on: { click: this.startNewSession },
              },
              this.startingSession ? 'Starting new session...' : 'New session',
            ),
            h(
              'button.btn.btn-outline-secondary',
              {
                attrs: { type: 'button', 'aria-expanded': this.historyOpen ? 'true' : 'false' },
                on: { click: this.toggleHistory },
              },
              this.historyOpen ? 'Hide sessions' : 'Session history',
            ),
            h(
              'button.btn.btn-outline-secondary',
              {
                attrs: {
                  type: 'button',
                  'aria-expanded': this.settingsOpen ? 'true' : 'false',
                  'aria-controls': 'daily-plan-settings',
                },
                on: { click: this.toggleSettings },
              },
              [
                h('span.me-1', { attrs: { 'aria-hidden': 'true' } }, '⚙'),
                this.settingsOpen ? 'Hide settings' : 'Plan settings',
              ],
            ),
          ]),
          h(
            'p.small.text-body-secondary.mt-2.mb-0',
            'Finish the current plan to start a fresh session. Previous sessions and attempts are preserved; some due puzzles may appear again.',
          ),
        ]),
      ]),
      this.settingsOpen ? this.renderSettings(plan) : undefined,
      this.historyOpen
        ? h('section.card.mb-4', [
            h('div.card-body', [
              h('h2.h5', 'Previous sessions'),
              this.history
                ? this.history.length
                  ? h(
                      'div',
                      this.history.map(session =>
                        h('details.mb-2', { key: session.sessionId }, [
                          h(
                            'summary',
                            `${new Date(session.createdAt).toLocaleTimeString()}: ${session.counts.completed}/${session.counts.total} complete, ${session.counts.solved} solved, ${session.counts.failed} failed`,
                          ),
                          h(
                            'ul',
                            session.items.map(item =>
                              h('li', `${item.kind}: ${item.puzzleId} (${item.result ?? 'unfinished'})`),
                            ),
                          ),
                        ]),
                      ),
                    )
                  : h('p', 'No previous sessions for today.')
                : h('p', { attrs: { role: 'status' } }, 'Loading sessions...'),
              this.historyHasMore
                ? h(
                    'button.btn.btn-outline-secondary',
                    {
                      attrs: { type: 'button' },
                      on: { click: () => this.loadHistory(true) },
                    },
                    'Load older sessions',
                  )
                : undefined,
            ]),
          ])
        : undefined,
    ]);
  };

  renderSettings = (plan: DailyPlan) =>
    h(
      'div#daily-plan-settings.card.mb-4',
      { attrs: { role: 'region', 'aria-label': 'Daily plan configuration' } },
      h('div.card-body', [
        h('h2.h4', 'Daily plan configuration'),
        h(
          'p.text-body-secondary',
          'Choose how many tasks of each type to include (0–50). The weekly endgame repeats until you solve it; the next challenge begins in a later week.',
        ),
        this.settingsNotice ? h('div.alert.alert-success.py-2', this.settingsNotice) : undefined,
        !plan.settingsAppliedToCurrentPlan && !this.settingsNotice
          ? h(
              'div.alert.alert-info.py-2',
              'These settings are saved for future plans. Today’s plan has already started and remains unchanged.',
            )
          : undefined,
        this.settingsError ? h('div.alert.alert-danger.py-2', this.settingsError) : undefined,
        h(
          'div.row.g-3',
          SETTINGS_ROWS.map(({ key, label, help }) =>
            h('div.col-md-6.col-lg-4', [
              h('label.form-label.fw-semibold', { attrs: { for: `daily-plan-${key}` } }, label),
              h('input.form-control', {
                attrs: {
                  id: `daily-plan-${key}`,
                  type: 'number',
                  min: '0',
                  max: String(DAILY_PLAN_SETTING_MAX),
                  step: '1',
                  value: String(this.settings?.[key] ?? plan.settings[key]),
                  'aria-label': label,
                },
                on: { input: event => this.updateSetting(key, event) },
              }),
              h('div.form-text', help),
            ]),
          ),
        ),
        h('hr.my-4'),
        h('h3.h5', 'Opening repertoire'),
        h(
          'p.text-body-secondary',
          'Uses current Lichess study content. Daily tasks are references, not copied lines; a changed study requires an explicit refresh.',
        ),
        !plan.openingAvailable && !this.settings?.openingEnabled
          ? h('p.form-text', [
              'Generate your repertoire before enabling daily opening training. ',
              h('a', { attrs: href('/endpoint/repertoire') }, 'Open repertoire setup'),
              '.',
            ])
          : undefined,
        h('div.form-check.mb-3', [
          h('input.form-check-input', {
            attrs: {
              id: 'daily-plan-opening-enabled',
              type: 'checkbox',
              checked: this.settings?.openingEnabled ?? plan.settings.openingEnabled,
              ...(!plan.openingAvailable && !this.settings?.openingEnabled ? { disabled: 'disabled' } : {}),
            },
            on: { change: this.updateOpeningEnabled },
          }),
          h(
            'label.form-check-label.fw-semibold',
            { attrs: { for: 'daily-plan-opening-enabled' } },
            'Include opening repertoire training',
          ),
        ]),
        h('h3.h5', 'Weekly endgame'),
        h(
          'p.text-body-secondary',
          'Before the plan starts, changing the family, side, or objective refreshes an unattempted challenge. Once attempted, it keeps its original settings until solved; new settings then apply to a later weekly challenge.',
        ),
        h('div.form-check.mb-3', [
          h('input.form-check-input', {
            attrs: {
              id: 'daily-plan-endgame-enabled',
              type: 'checkbox',
              checked: this.settings?.endgameEnabled ?? plan.settings.endgameEnabled,
            },
            on: { change: this.updateEndgameEnabled },
          }),
          h(
            'label.form-check-label.fw-semibold',
            { attrs: { for: 'daily-plan-endgame-enabled' } },
            'Include the weekly endgame in daily training',
          ),
        ]),
        h('div.row.g-3', [
          h('div.col-md-6.col-lg-4', [
            h(
              'label.form-label.fw-semibold',
              { attrs: { for: 'daily-plan-endgame-family' } },
              'Material family',
            ),
            h(
              'select.form-select',
              {
                attrs: { id: 'daily-plan-endgame-family', 'aria-label': 'Endgame material family' },
                on: {
                  change: event => this.updateEndgameSetting('endgameMaterialFamily', event),
                },
              },
              ENDGAME_FAMILY_GROUPS.map(group =>
                h(
                  'optgroup',
                  { attrs: { label: `${group.pieceCount} pieces` } },
                  group.families.map(family =>
                    h(
                      'option',
                      {
                        attrs: {
                          value: family,
                          selected:
                            family ===
                            (this.settings?.endgameMaterialFamily ?? plan.settings.endgameMaterialFamily),
                        },
                      },
                      formatEndgameMaterialFamily(family),
                    ),
                  ),
                ),
              ),
            ),
          ]),
          h('div.col-md-6.col-lg-4', [
            h('label.form-label.fw-semibold', { attrs: { for: 'daily-plan-endgame-side' } }, 'Side to train'),
            h(
              'select.form-select',
              {
                attrs: { id: 'daily-plan-endgame-side', 'aria-label': 'Endgame side to train' },
                on: { change: event => this.updateEndgameSetting('endgameSide', event) },
              },
              ['white', 'black'].map(side =>
                h(
                  'option',
                  {
                    attrs: {
                      value: side,
                      selected: side === (this.settings?.endgameSide ?? plan.settings.endgameSide),
                    },
                  },
                  side === 'white' ? 'White' : 'Black',
                ),
              ),
            ),
          ]),
          h('div.col-md-6.col-lg-4', [
            h(
              'label.form-label.fw-semibold',
              { attrs: { for: 'daily-plan-endgame-objective' } },
              'Objective',
            ),
            h(
              'select.form-select',
              {
                attrs: { id: 'daily-plan-endgame-objective', 'aria-label': 'Endgame objective' },
                on: { change: event => this.updateEndgameSetting('endgameObjective', event) },
              },
              ['win', 'draw'].map(objective =>
                h(
                  'option',
                  {
                    attrs: {
                      value: objective,
                      selected:
                        objective === (this.settings?.endgameObjective ?? plan.settings.endgameObjective),
                    },
                  },
                  objective === 'win' ? 'Win' : 'Draw or better',
                ),
              ),
            ),
          ]),
        ]),
        h(
          'button.btn.btn-primary.mt-3',
          {
            attrs: this.savingSettings ? { type: 'button', disabled: 'disabled' } : { type: 'button' },
            on: { click: this.saveSettings },
          },
          this.savingSettings ? 'Saving…' : 'Save configuration',
        ),
      ]),
    );

  renderStatus = (plan: DailyPlan) => {
    if (!plan.randomError) return undefined;
    return h('div.alert.alert-warning', [
      h('div.mb-2', plan.randomError),
      plan.needsReconnect
        ? h('div.text-body-secondary.small', 'Review puzzles still work while Lichess is unavailable.')
        : undefined,
    ]);
  };
}
