import { h } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import { apiUrl, type Me } from '../auth';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { apiGet, apiPost } from '../dailyPlan/api';
import { formatPercent } from '../woodpecker/util';
import {
  DAILY_PLAN_SETTING_MAX,
  localPlanDate,
  type DailyPlan,
  type DailyPlanSettings,
} from '../../shared/dailyPlan';

const SETTINGS_ROWS: { key: keyof DailyPlanSettings; label: string; help: string }[] = [
  { key: 'review', label: 'Review due now', help: 'Due review puzzles to include.' },
  { key: 'rating', label: 'Rating puzzles', help: 'Normal puzzles in your Lichess rating range.' },
  { key: 'calculation', label: 'Full calculation', help: 'Puzzles with the complete-calculation timer.' },
  { key: 'blind', label: 'Blind tactics', help: 'Game-backed puzzles with hidden moves.' },
  { key: 'hanging', label: 'Hanging pieces', help: 'Exercises to spot and punish hanging pieces.' },
];

export class DailyPlanPage {
  readonly app: App;
  readonly me: Me;
  date = localPlanDate();
  plan?: DailyPlan;
  error?: string;
  settingsError?: string;
  settingsNotice?: string;
  settings?: DailyPlanSettings;
  settingsOpen = false;
  savingSettings = false;

  constructor(app: App, me: Me) {
    this.app = app;
    this.me = me;
    this.load();
  }

  redraw = () => this.app.redraw(this.render());

  load = async () => {
    this.error = undefined;
    this.date = localPlanDate();
    try {
      this.plan = await apiGet<DailyPlan>(`/overview?date=${encodeURIComponent(this.date)}`);
      this.settings = this.plan.settings;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
    this.redraw();
  };

  start = () => page('/endpoint/daily-plan/run');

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

  saveSettings = async () => {
    if (!this.plan || !this.settings) return;
    this.savingSettings = true;
    this.settingsError = undefined;
    this.settingsNotice = undefined;
    this.redraw();
    try {
      const result = await apiPost<{ plan: DailyPlan; appliedToCurrentPlan: boolean }>('/settings', {
        date: this.plan.date,
        settings: this.settings,
      });
      this.plan = result.plan;
      this.settings = result.plan.settings;
      this.settingsNotice = result.appliedToCurrentPlan
        ? 'Settings saved and applied to today’s plan.'
        : 'Settings saved for future plans. Today’s plan has already started and remains unchanged.';
    } catch (err) {
      this.settingsError = err instanceof Error ? err.message : String(err);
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
        h(
          'p.lead',
          'Set your daily training mix. Random puzzles are always selected from your ranked weakness themes.',
        ),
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
              'button.btn.btn-outline-secondary',
              {
                attrs: {
                  type: 'button',
                  'aria-expanded': this.settingsOpen ? 'true' : 'false',
                  'aria-controls': 'daily-plan-settings',
                },
                on: { click: this.toggleSettings },
              },
              [h('span.me-1', { attrs: { 'aria-hidden': 'true' } }, '⚙'), 'Setup'],
            ),
          ]),
        ]),
      ]),
      this.settingsOpen ? this.renderSettings(plan) : undefined,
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
          'Choose how many tasks of each type to include (0–50). Random rating, calculation, and blind-tactics puzzles always come from your ranked weakness themes.',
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
