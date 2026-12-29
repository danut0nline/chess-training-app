import { h } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import { apiUrl } from '../auth';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import * as form from '../view/form';
import { href } from '../view/util';
import { errorMessage } from '../util';
import { apiGet, apiPost } from '../woodpecker/api';
import { difficultyLabel, formatPercent, themeLabel } from '../woodpecker/util';
import { progressBar } from '../view/components';
import {
  isWoodpeckerDifficulty,
  THEMES,
  WOODPECKER_DIFFICULTIES,
  WOODPECKER_MODES,
} from '../../shared/woodpecker';
import type {
  LibraryInfo,
  Weakness,
  WeaknessList,
  WoodpeckerDifficulty,
  WoodpeckerSet,
  WoodpeckerSetListItem,
  WoodpeckerSetProgress,
} from '../../shared/woodpecker';

type ThemeSource = 'manual' | 'weakness';

// How many of the weakest themes are preselected in the create-set modal.
const PRESELECTED_WEAKNESSES = 5;

export class Woodpecker {
  readonly app: App;
  sets?: WoodpeckerSetListItem[];
  library?: LibraryInfo;
  error?: string;
  busy = false;
  createOpen = false;
  themeSource: ThemeSource = 'manual';
  difficulty: WoodpeckerDifficulty = 'normal';
  weaknesses?: Weakness[];
  weaknessRating?: number;
  weaknessRatingError?: string;
  weaknessNeedsReconnect = false;
  weaknessLoadError?: string;
  loadingWeaknesses = false;

  constructor(app: App) {
    this.app = app;
    this.load();
  }

  redraw = () => this.app.redraw(this.render());

  load = async () => {
    try {
      const [sets, library] = await Promise.all([
        apiGet<WoodpeckerSetListItem[]>('/sets'),
        apiGet<LibraryInfo>('/library'),
      ]);
      this.sets = sets;
      this.library = library;
    } catch (err) {
      this.error = errorMessage(err);
    }
    this.redraw();
  };

  openCreate = () => {
    this.createOpen = true;
    this.themeSource = 'manual';
    this.difficulty = 'normal';
    this.error = undefined;
    void this.loadWeaknesses();
    this.redraw();
  };

  onDifficultyChange = (event: Event) => {
    const value = (event.target as HTMLSelectElement | null)?.value;
    if (isWoodpeckerDifficulty(value)) this.difficulty = value;
  };

  closeCreate = () => {
    if (!this.createOpen) return;
    this.createOpen = false;
    this.redraw();
  };

  setThemeSource = (source: ThemeSource) => {
    if (this.themeSource === source) return;
    this.themeSource = source;
    this.redraw();
  };

  loadWeaknesses = async () => {
    if (this.loadingWeaknesses) return;
    this.loadingWeaknesses = true;
    this.weaknessLoadError = undefined;
    this.redraw();
    try {
      const data = await apiGet<WeaknessList>('/weaknesses');
      this.weaknesses = data.weaknesses;
      this.weaknessRating = data.rating;
      this.weaknessRatingError = data.ratingError;
      this.weaknessNeedsReconnect = Boolean(data.needsReconnect);
    } catch (err) {
      this.weaknessLoadError = errorMessage(err);
    }
    this.loadingWeaknesses = false;
    this.redraw();
  };

  onSubmit = async (data: FormData) => {
    if (this.busy) return;
    this.busy = true;
    this.error = undefined;
    this.redraw();
    try {
      const set = await apiPost<WoodpeckerSet>('/sets', {
        name: String(data.get('name') ?? ''),
        themes: data.getAll('themes').map(String),
        difficulty: String(data.get('difficulty') ?? 'normal'),
        puzzleCount: Number(data.get('puzzleCount')),
        repetitions: Number(data.get('repetitions')),
        mode: String(data.get('mode') ?? 'normal'),
      });
      page(`/endpoint/woodpecker/sets/${set.id}`);
    } catch (err) {
      this.error = errorMessage(err);
      this.busy = false;
      this.redraw();
    }
  };

  render = () =>
    layout(
      this.app,
      h('div', [
        breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Woodpecker training' }]),
        h('h1.mt-3', 'Woodpecker training'),
        h(
          'p.lead',
          'Build a set from the Lichess puzzle database, then solve it in repeated cycles. Theme statistics show where you improve and where you struggle.',
        ),
        h('h2.mt-5', 'Your sets'),
        this.renderSets(),
        this.renderCreateButton(),
        this.renderLibrary(),
        this.renderCreateModal(),
      ]),
    );

  renderLibrary = () => {
    if (!this.library) return undefined;
    return this.library.puzzles > 0
      ? h(
          'div.alert.alert-info',
          `${this.library.puzzles.toLocaleString()} puzzles imported, ${this.library.themes.length} themes available.`,
        )
      : h('div.alert.alert-warning', [
          'The puzzle library is empty. Import it with ',
          h('code', 'pnpm import-puzzles'),
          '.',
        ]);
  };

  renderCreateButton = () =>
    h(
      'button.btn.btn-primary.mb-4',
      { attrs: { type: 'button' }, on: { click: this.openCreate } },
      'Create a set',
    );

  renderCreateModal = () => {
    if (!this.createOpen) return undefined;
    return h(
      'dialog.app-modal',
      {
        key: 'create-set-modal',
        attrs: { 'aria-labelledby': 'create-set-title' },
        hook: {
          insert: vnode => {
            const dialog = vnode.elm as HTMLDialogElement;
            if (dialog.open) return;
            if (typeof dialog.showModal === 'function') dialog.showModal();
            else dialog.setAttribute('open', '');
          },
        },
        on: {
          close: this.closeCreate,
          click: (event: Event) => {
            if (event.target === event.currentTarget) this.closeCreate();
          },
        },
      },
      h(
        'div.card.shadow',
        h('div.card-body', [
          h('div.d-flex.justify-content-between.align-items-center.mb-3', [
            h('h2#create-set-title.h5.mb-0', 'Create a training set'),
            h(
              'button.btn.btn-sm.btn-outline-secondary',
              { attrs: { type: 'button' }, on: { click: this.closeCreate } },
              'Close',
            ),
          ]),
          this.renderForm(),
        ]),
      ),
    );
  };

  renderForm = () =>
    form.form(this.onSubmit, [
      this.error ? h('div.alert.alert-danger', this.error) : undefined,
      h('div.mb-3', [
        form.label('Name', 'name'),
        form.input('name', { required: true, placeholder: 'e.g. Forks and pins' }),
      ]),
      h('div.mb-3', [
        form.label('Mode', 'mode'),
        h(
          'select#mode.form-select',
          { attrs: { name: 'mode' } },
          WOODPECKER_MODES.map(mode =>
            h(
              'option',
              {
                attrs: {
                  value: mode.id,
                  ...(mode.id === 'normal' ? { selected: 'selected' } : {}),
                },
              },
              mode.label,
            ),
          ),
        ),
        h(
          'p.form-text',
          'Complete calculation: unlimited time before the first move, then 3 seconds per move.',
        ),
      ]),
      h('div.mb-3', [
        form.label('Themes'),
        this.renderThemeSource(),
        this.themeSource === 'manual' ? this.renderThemeSelect() : this.renderWeaknessPicker(),
      ]),
      h('div.row', [
        h('div.col', [
          form.label('Difficulty', 'difficulty'),
          h(
            'select#difficulty.form-select',
            {
              attrs: { name: 'difficulty' },
              on: { change: this.onDifficultyChange },
            },
            WOODPECKER_DIFFICULTIES.map(option =>
              h(
                'option',
                {
                  attrs: {
                    value: option.id,
                    ...(option.id === this.difficulty ? { selected: 'selected' } : {}),
                  },
                },
                option.label,
              ),
            ),
          ),
        ]),
        h('div.col', [
          form.label('Puzzles', 'puzzleCount'),
          form.input('puzzleCount', { tpe: 'number', value: '20', required: true }),
        ]),
        h('div.col', [
          form.label('Repetitions', 'repetitions'),
          form.input('repetitions', { tpe: 'number', value: '4', required: true }),
        ]),
      ]),
      form.submit(this.busy ? 'Creating...' : 'Create set'),
    ]);

  renderThemeSource = () =>
    h('div.btn-group.mb-3', { attrs: { role: 'group', 'aria-label': 'Theme source' } }, [
      h(
        'button.btn',
        {
          class: {
            'btn-primary': this.themeSource === 'manual',
            'btn-outline-primary': this.themeSource !== 'manual',
          },
          attrs: { type: 'button' },
          on: { click: () => this.setThemeSource('manual') },
        },
        'Choose themes',
      ),
      h(
        'button.btn',
        {
          class: {
            'btn-primary': this.themeSource === 'weakness',
            'btn-outline-primary': this.themeSource !== 'weakness',
          },
          attrs: { type: 'button' },
          on: { click: () => this.setThemeSource('weakness') },
        },
        'Focus on weaknesses',
      ),
    ]);

  renderThemeSelect = () =>
    h('div', [
      h(
        'select.form-select',
        { attrs: { name: 'themes', multiple: true, size: Math.min(THEMES.length, 10) } },
        THEMES.map(t => h('option', { attrs: { value: t.id } }, t.label)),
      ),
      h('p.form-text', 'No selection = all themes. Multiple selections are combined (any of them).'),
    ]);

  renderWeaknessPicker = () => {
    if (this.loadingWeaknesses)
      return h('div.d-flex.align-items-center.gap-2.text-body-secondary', [
        h('div.spinner-border.spinner-border-sm', { attrs: { role: 'status' } }),
        'Loading your weaknesses...',
      ]);
    if (this.weaknessLoadError)
      return h('div', [
        h('div.alert.alert-warning.mb-2', this.weaknessLoadError),
        h(
          'button.btn.btn-sm.btn-outline-secondary',
          { attrs: { type: 'button' }, on: { click: this.loadWeaknesses } },
          'Retry',
        ),
      ]);
    const weaknesses = this.weaknesses ?? [];
    return h('div', [
      weaknesses.length
        ? h(
            'div.list-group.mb-2',
            weaknesses.map((weakness, index) =>
              h('label.list-group-item.d-flex.justify-content-between.align-items-center.gap-2', [
                h('span', [
                  h('input.form-check-input.me-2', {
                    attrs: {
                      type: 'checkbox',
                      name: 'themes',
                      value: weakness.theme,
                      ...(index < PRESELECTED_WEAKNESSES ? { checked: 'checked' } : {}),
                    },
                  }),
                  themeLabel(weakness.theme),
                ]),
                h('span.badge.text-bg-danger', weakness.score.toFixed(1)),
              ]),
            ),
          )
        : h(
            'p.text-body-secondary',
            'Not enough solved puzzles yet to rank your weaknesses. Choose themes manually instead.',
          ),
      weaknesses.length
        ? h(
            'p.form-text',
            'Ordered from weakest to strongest. Only themes with at least 3 attempts are ranked.',
          )
        : undefined,
      this.renderRatingHint(),
    ]);
  };

  renderRatingHint = () => {
    if (this.weaknessRatingError)
      return h('div.alert.alert-warning.mt-2.mb-0', [
        h('div.mb-1', this.weaknessRatingError),
        this.weaknessNeedsReconnect
          ? h('a.btn.btn-sm.btn-primary', { attrs: { href: apiUrl('/api/auth/login') } }, 'Reconnect Lichess')
          : undefined,
      ]);
    if (this.weaknessRating === undefined) return undefined;
    return h('p.form-text', `Lichess difficulty is relative to your puzzle rating (${this.weaknessRating}).`);
  };

  renderSets = () => {
    if (this.sets === undefined) return h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }));
    if (!this.sets.length) return h('p.text-body-secondary', 'No sets yet.');
    return h(
      'div.list-group.mb-4',
      this.sets.map(set =>
        h(
          'a.list-group-item.list-group-item-action',
          { attrs: href(`/endpoint/woodpecker/sets/${set.id}`) },
          [
            h('div.d-flex.flex-wrap.justify-content-between.align-items-center.gap-2', [
              h('h3.mb-0', set.name),
              h('div.d-flex.flex-wrap.gap-1', [
                this.renderNextCycleBadge(set.progress),
                h('span.badge.text-bg-primary', `${set.puzzleCount} puzzles × ${set.repetitions}`),
              ]),
            ]),
            h('div.mt-1', [
              ...(set.themes.length
                ? set.themes.map(t => h('span.badge.text-bg-secondary.me-1', themeLabel(t)))
                : [h('span.badge.text-bg-secondary.me-1', 'All themes')]),
              h('span.text-body-secondary', ` ${difficultyLabel(set.difficulty)} difficulty`),
              set.mode === 'completeCalculation'
                ? h('span.badge.text-bg-info.ms-2', 'Complete calculation')
                : undefined,
            ]),
            this.renderSetProgress(set),
          ],
        ),
      ),
    );
  };

  renderNextCycleBadge = (progress: WoodpeckerSetProgress) => {
    if (progress.cyclesCompleted >= progress.totalCycles)
      return h('span.badge.text-bg-success', 'Set complete');
    const next = progress.activeCycle ?? progress.cyclesCompleted + 1;
    return progress.lastCycleAccuracy === undefined
      ? h('span.badge.text-bg-warning', `Next cycle: ${next} / ${progress.totalCycles}`)
      : h('span.badge.text-bg-warning', `Next cycle target: ${formatPercent(progress.lastCycleAccuracy)}`);
  };

  renderSetProgress = (set: WoodpeckerSetListItem) => {
    const progress = set.progress;
    const activeRatio = set.puzzleCount ? (progress.activeCycleCompleted ?? 0) / set.puzzleCount : 0;
    const overallRatio = progress.totalPuzzles ? progress.puzzlesCompleted / progress.totalPuzzles : 0;
    return h('div.mt-2', [
      h('div.d-flex.flex-wrap.justify-content-between.small.text-body-secondary', [
        h(
          'span',
          `Active cycle ${progress.activeCycle ?? 1} / ${progress.totalCycles}: ${
            progress.activeCycleCompleted ?? 0
          } / ${set.puzzleCount} puzzles`,
        ),
        h(
          'span',
          progress.activeCycleAccuracy === undefined
            ? 'Accuracy: –'
            : `Accuracy: ${formatPercent(progress.activeCycleAccuracy)}`,
        ),
      ]),
      progressBar(activeRatio, { label: 'Active cycle progress', height: 6, variant: 'bg-primary' }),
      h('div.d-flex.flex-wrap.justify-content-between.small.text-body-secondary.mt-2', [
        h(
          'span',
          `Set progress: ${progress.puzzlesCompleted} / ${progress.totalPuzzles} puzzles · ${progress.cyclesCompleted} / ${progress.totalCycles} cycles`,
        ),
        h(
          'span',
          progress.performance === undefined
            ? 'Accuracy: –'
            : `Accuracy: ${formatPercent(progress.performance)}`,
        ),
      ]),
      progressBar(overallRatio, { label: 'Set progress', height: 6, variant: 'bg-success' }),
    ]);
  };
}
