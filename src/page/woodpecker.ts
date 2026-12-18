import { h } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import type { Me } from '../auth';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import * as form from '../view/form';
import { href } from '../view/util';
import { apiGet, apiPost } from '../woodpecker/api';
import { themeLabel } from '../woodpecker/util';
import { THEMES, WOODPECKER_MODES } from '../../shared/woodpecker';
import type { LibraryInfo, WoodpeckerSet } from '../../shared/woodpecker';

export class Woodpecker {
  readonly app: App;
  readonly me: Me;
  sets?: WoodpeckerSet[];
  library?: LibraryInfo;
  error?: string;
  busy = false;

  constructor(app: App, me: Me) {
    this.app = app;
    this.me = me;
    this.load();
  }

  redraw = () => this.app.redraw(this.render());

  load = async () => {
    try {
      const [sets, library] = await Promise.all([
        apiGet<WoodpeckerSet[]>('/sets'),
        apiGet<LibraryInfo>('/library'),
      ]);
      this.sets = sets;
      this.library = library;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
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
        ratingMin: Number(data.get('ratingMin')),
        ratingMax: Number(data.get('ratingMax')),
        puzzleCount: Number(data.get('puzzleCount')),
        repetitions: Number(data.get('repetitions')),
        mode: String(data.get('mode') ?? 'normal'),
      });
      page(`/endpoint/woodpecker/sets/${set.id}`);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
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
        this.renderLibrary(),
        h('h2.mt-5', 'Create a set'),
        this.renderForm(),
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
        form.label('Themes', 'themes'),
        h(
          'select.form-select',
          { attrs: { name: 'themes', multiple: true, size: Math.min(THEMES.length, 10) } },
          THEMES.map(t => h('option', { attrs: { value: t.id } }, t.label)),
        ),
        h('p.form-text', 'No selection = all themes. Multiple selections are combined (any of them).'),
      ]),
      h('div.row', [
        h('div.col', [
          form.label('Min rating', 'ratingMin'),
          form.input('ratingMin', { tpe: 'number', value: '1000', required: true }),
        ]),
        h('div.col', [
          form.label('Max rating', 'ratingMax'),
          form.input('ratingMax', { tpe: 'number', value: '2000', required: true }),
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

  renderSets = () => {
    if (this.sets === undefined) return h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }));
    if (!this.sets.length) return h('p.text-body-secondary', 'No sets yet.');
    return h(
      'div.list-group.mb-5',
      this.sets.map(set =>
        h(
          'a.list-group-item.list-group-item-action',
          { attrs: href(`/endpoint/woodpecker/sets/${set.id}`) },
          [
            h('div.d-flex.justify-content-between.align-items-center', [
              h('h3.mb-0', set.name),
              h('span.badge.text-bg-primary', `${set.puzzleCount} puzzles × ${set.repetitions}`),
            ]),
            h('div.mt-1', [
              ...(set.themes.length
                ? set.themes.map(t => h('span.badge.text-bg-secondary.me-1', themeLabel(t)))
                : [h('span.badge.text-bg-secondary.me-1', 'All themes')]),
              h('span.text-body-secondary', ` rating ${set.ratingMin}-${set.ratingMax}`),
              set.mode === 'completeCalculation'
                ? h('span.badge.text-bg-info.ms-2', 'Complete calculation')
                : undefined,
            ]),
          ],
        ),
      ),
    );
  };
}
