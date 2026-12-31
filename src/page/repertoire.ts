import { h, type VNode } from 'snabbdom';
import type { App } from '../app';
import { apiFetch, apiUrl } from '../auth';
import type {
  RepertoireColor,
  RepertoireDisplay,
  RepertoireGeneration,
  RepertoireGeneratedPgn,
  RepertoireNode,
  RepertoireNoteMaintenance,
  RepertoireReceipt,
  RepertoireSettings,
} from '../../shared/repertoire';
import { breadcrumbs } from '../view/breadcrumbs';
import layout from '../view/layout';
import { href } from '../view/util';

class StudyRequestError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

export class RepertoirePage {
  readonly app: App;
  private readonly controller = new AbortController();
  private data?: RepertoireDisplay;
  private receipts: RepertoireReceipt[] = [];
  private error = '';
  private busy = false;
  private started = false;
  private generation?: RepertoireGeneration;
  private downloads?: RepertoireGeneratedPgn[];
  private downloadError = '';
  private noteStatus = '';
  private depth = 15;
  private frequency = 5;
  private connection: 'checking' | 'connected' | 'reconnect' | 'unavailable' = 'checking';

  constructor(app: App) {
    this.app = app;
  }

  private async request(path: string, options: RequestInit = {}): Promise<unknown> {
    const response = await apiFetch(`/api/repertoire${path}`, { ...options, signal: this.controller.signal });
    const value = await response.json();
    if (!response.ok) throw new StudyRequestError(value.error ?? 'Study request failed.', value.code);
    return value;
  }

  private refresh = async (): Promise<void> => {
    if (this.controller.signal.aborted) return;
    this.busy = true;
    this.error = '';
    this.downloadError = '';
    this.redraw();
    await Promise.all([
      this.request('')
        .then(data => {
          this.data = data as RepertoireDisplay;
          this.connection = 'connected';
          this.depth = this.data.settings.depthFullMoves;
          this.frequency = this.data.settings.opponentFrequencyPercent;
        })
        .catch(error => {
          this.data = undefined;
          this.connection =
            error instanceof StudyRequestError && error.code === 'reconnect' ? 'reconnect' : 'unavailable';
          this.error = error instanceof Error ? error.message : 'Study read failed.';
        }),
      this.request('/operations')
        .then(receipts => {
          this.receipts = receipts as RepertoireReceipt[];
        })
        .catch(() => {}),
      this.request('/generation')
        .then(generation => {
          this.generation = (generation as RepertoireGeneration | null) ?? undefined;
        })
        .catch(() => {}),
      this.request('/generated-pgn')
        .then(downloads => {
          if (!Array.isArray(downloads)) throw new Error('Invalid generated PGN status.');
          this.downloads = downloads as RepertoireGeneratedPgn[];
        })
        .catch(error => {
          this.downloads = undefined;
          this.downloadError = error instanceof Error ? error.message : 'Generated PGN status unavailable.';
        }),
    ]);
    if (this.data) this.receipts = this.data.receipts;
    this.busy = false;
    if (!this.controller.signal.aborted) this.redraw();
  };

  private mutate = async (path: string, body: unknown): Promise<void> => {
    if (this.busy || this.controller.signal.aborted) return;
    this.busy = true;
    this.error = '';
    this.redraw();
    try {
      const result = (await this.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })) as RepertoireReceipt;
      if (result.state !== 'verified') this.error = result.error ?? `Publication ${result.state}.`;
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Study write failed.';
    }
    const error = this.error;
    await this.refresh();
    if (error && !this.controller.signal.aborted) {
      this.error = error;
      this.redraw();
    }
  };

  private create = (color: RepertoireColor) =>
    this.mutate('/studies', { color, operationId: crypto.randomUUID() });

  private get ready(): boolean {
    return (
      this.connection === 'connected' &&
      (['white', 'black'] as const).every(color => this.data?.studies.some(study => study.color === color)) &&
      !this.receipts.some(op => op.state === 'pending')
    );
  }

  private generate = async (): Promise<void> => {
    if (this.busy || !this.data || !this.ready) return;
    this.busy = true;
    this.error = '';
    this.redraw();
    try {
      const settings: RepertoireSettings = {
        ...this.data.settings,
        depthFullMoves: this.depth,
        opponentFrequencyPercent: this.frequency,
      };

      await this.request('/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      this.generation = (await this.request('/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationId: crypto.randomUUID() }),
      })) as RepertoireGeneration;
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Generation failed.';
    }
    const error = this.error;
    await this.refresh();
    if (error && !this.controller.signal.aborted) {
      this.error = error;
      this.redraw();
    }
  };

  private refreshNotes = async (): Promise<void> => {
    if (this.busy || this.controller.signal.aborted) return;
    this.busy = true;
    this.error = '';
    this.noteStatus = '';
    this.redraw();
    try {
      const result = (await this.request('/notes/refresh', {
        method: 'POST',
      })) as RepertoireNoteMaintenance;
      this.noteStatus = result.complete
        ? `Notes verified for ${result.annotated} of ${result.moves} moves.`
        : `Notes incomplete: ${result.remainingChapters} chapters remain. ${result.errors.join(' ')}`;
    } catch (error) {
      this.noteStatus = error instanceof Error ? error.message : 'Note maintenance failed.';
    }
    await this.refresh();
  };

  private tree(node: RepertoireNode): VNode {
    return h(
      'ol',
      node.children.map(child =>
        h('li', [
          ...child.leadingComments.map(comment => h('p.text-body-secondary', comment)),
          h('strong', child.san ?? ''),
          ...child.comments.map(comment => h('p', comment)),
          ...(child.children.length
            ? [h('details', [h('summary', 'Continuation and variations'), this.tree(child)])]
            : []),
        ]),
      ),
    );
  }

  private reconcileButton(op: RepertoireReceipt): VNode {
    return h(
      'button.btn.btn-outline-secondary',
      {
        attrs: { type: 'button', disabled: this.busy || this.connection !== 'connected' },
        on: { click: () => void this.mutate(`/reconcile/${encodeURIComponent(op.id)}`, {}) },
      },
      'Reconcile remote outcome',
    );
  }

  render = (): VNode =>
    layout(
      this.app,
      h(
        'main',
        {
          hook: {
            insert: () => {
              if (!this.started) {
                this.started = true;
                queueMicrotask(() => void this.refresh());
              }
            },
            destroy: () => this.controller.abort(),
          },
        },
        [
          breadcrumbs([
            { label: 'Home', path: '/' },
            { label: 'Training Room', path: '/endpoint/training-room' },
            { label: 'Opening repertoire' },
          ]),
          h('h1', 'Opening repertoire'),
          h(
            'a.btn.btn-outline-primary.mb-3',
            { attrs: href('/endpoint/repertoire/run') },
            'Train opening repertoire',
          ),
          h(
            'p.lead',
            'Your private Lichess studies are the source. Edit moves and notes on Lichess; refresh here to learn from the latest version.',
          ),
          h(
            'p',
            'Connection requests study:read and study:write access. Only dedicated app-created studies are managed; unrelated studies are never changed.',
          ),
          h(
            'p',
            { attrs: { role: 'status' } },
            this.connection === 'connected'
              ? 'Lichess connected: study:read and study:write access verified.'
              : this.connection === 'reconnect'
                ? 'Lichess study consent required. Connect and grant study:read and study:write.'
                : this.connection === 'checking'
                  ? 'Checking Lichess study access…'
                  : 'Study read unavailable. Refresh to retry; reconnect only if consent is required.',
          ),
          ...(this.connection === 'reconnect'
            ? [
                h(
                  'a.btn.btn-primary.me-2',
                  {
                    attrs: {
                      href: apiUrl(
                        '/api/auth/login?repertoire=1&redirect=' +
                          encodeURIComponent(apiUrl('/#/endpoint/repertoire')),
                      ),
                    },
                  },
                  'Connect / reconnect Lichess studies',
                ),
              ]
            : []),
          h(
            'button.btn.btn-outline-secondary',
            {
              attrs: { type: 'button', disabled: this.busy },
              on: { click: () => void this.refresh() },
            },
            this.busy ? 'Reading studies…' : 'Refresh from Lichess',
          ),
          ...(this.error ? [h('p.alert.alert-warning.mt-3', { attrs: { role: 'alert' } }, this.error)] : []),
          ...(this.downloadError
            ? [h('p.alert.alert-warning.mt-3', { attrs: { role: 'alert' } }, this.downloadError)]
            : []),
          ...(this.noteStatus ? [h('p.mt-3', this.noteStatus)] : []),
          ...(this.receipts.some(op => op.state === 'pending')
            ? [
                h('section.card.card-body.mt-3', [
                  h('h2.h4', 'Pending study operations'),
                  h(
                    'p',
                    'Lichess may already have completed these operations. Reconcile reads the existing remote outcome without repeating creation or overwriting studies. Do not create replacement studies. Generation waits for verified White and Black studies and no pending operations.',
                  ),
                  ...this.receipts
                    .filter(op => op.state === 'pending')
                    .map(op =>
                      h('div.mt-2', [
                        h('p', `${op.color}: ${op.kind} — pending`),
                        ...(op.error ? [h('p', op.error)] : []),
                        this.reconcileButton(op),
                      ]),
                    ),
                ]),
              ]
            : []),
          h('section.card.card-body.mt-3', [
            h('h2.h4', 'Generate from analyzed games'),
            h(
              'p',
              'Uses your latest 100 analyzed games, 15 full moves and opponent replies at or above 5% by default. Existing study edits are preserved.',
            ),
            h('details', [
              h('summary', 'Advanced generation settings'),
              h('label.d-block.mt-2', [
                'Depth in full moves (1–30) ',
                h('input', {
                  attrs: { type: 'number', min: 1, max: 30, value: this.depth, disabled: this.busy },
                  on: {
                    input: (event: Event) => {
                      this.depth = Number((event.target as HTMLInputElement).value);
                    },
                  },
                }),
              ]),
              h('label.d-block.mt-2', [
                'Minimum opponent frequency % (1–100) ',
                h('input', {
                  attrs: {
                    type: 'number',
                    min: 1,
                    max: 100,
                    step: 0.1,
                    value: this.frequency,
                    disabled: this.busy,
                  },
                  on: {
                    input: (event: Event) => {
                      this.frequency = Number((event.target as HTMLInputElement).value);
                    },
                  },
                }),
              ]),
            ]),
            h(
              'button.btn.btn-primary.mt-3',
              {
                attrs: { type: 'button', disabled: this.busy || !this.ready },
                on: { click: () => void this.generate() },
              },
              this.busy ? 'Working…' : 'Generate repertoire',
            ),
            h(
              'p.mt-2',
              this.ready
                ? 'Ready to generate: both dedicated studies verified.'
                : 'Not ready: verify both dedicated studies and reconcile pending operations before generating.',
            ),
            ...(this.generation
              ? [
                  h(
                    'p.mt-3',
                    `Selected ${this.generation.selectedGames} analyzed games; ${this.generation.unidentifiedGames} could not be matched to your platform identity.`,
                  ),
                  ...this.generation.coverage.map(c =>
                    h('div.mt-2', [
                      h(
                        'h3.h5',
                        `${c.color}: ${c.games} games, ${c.nodes} moves, ${c.repairs} repairs, ${c.explorerLookups} explorer lookups`,
                      ),
                      h(
                        'p',
                        c.publication
                          ? `Publication: ${c.publication.state}${c.publication.error ? ` — ${c.publication.error}` : ''}`
                          : 'No publication needed or possible.',
                      ),
                      ...(c.unresolved.length
                        ? [
                            h('details', [
                              h('summary', `${c.unresolved.length} unresolved coverage notices`),
                              h(
                                'ul',
                                c.unresolved.map(message => h('li', message)),
                              ),
                            ]),
                          ]
                        : []),
                    ]),
                  ),
                ]
              : []),
          ]),
          ...(['white', 'black'] as const).map(color => {
            const study = this.data?.studies.find(s => s.color === color);
            const pending = this.receipts.some(op => op.color === color && op.state === 'pending');
            const download = this.downloads?.find(item => item.color === color);
            return h('section.card.card-body.mt-3', [
              h('h2.h4', `${color === 'white' ? 'White' : 'Black'} repertoire`),
              ...(download
                ? [
                    h(
                      'a.btn.btn-outline-secondary',
                      { attrs: { href: apiUrl(`/api/repertoire/generated-pgn/${color}`), download: '' } },
                      `Download generated ${color} PGN`,
                    ),
                    h(
                      'p.text-body-secondary',
                      `Generated snapshot from ${new Date(download.createdAt).toISOString()} — ${download.complete ? 'complete' : 'incomplete coverage'}. It can differ from the live Lichess study and includes unpublished lines.`,
                    ),
                  ]
                : this.downloads
                  ? [
                      h(
                        'button.btn.btn-outline-secondary',
                        { attrs: { type: 'button', disabled: true } },
                        `Download generated ${color} PGN`,
                      ),
                      h('p.text-body-secondary', 'No generated PGN is available for this color.'),
                    ]
                  : []),
              ...(study
                ? [
                    h(
                      'a',
                      {
                        attrs: {
                          href: `https://lichess.org/study/${study.id}`,
                          target: '_blank',
                          rel: 'noopener noreferrer',
                        },
                      },
                      'Edit this study on Lichess',
                    ),
                    h('p.text-body-secondary', `${study.chapters.length} / 64 chapters`),
                    ...study.chapters.map(chapter =>
                      h('details.mt-2', [
                        h('summary', chapter.name),
                        ...chapter.root.comments.map(comment => h('p', comment)),
                        this.tree(chapter.root),
                        h('details', [
                          h('summary', 'Authoritative PGN and revision'),
                          h('p', chapter.revision),
                          h('pre', chapter.pgn),
                        ]),
                      ]),
                    ),
                  ]
                : [
                    h(
                      'button.btn.btn-outline-primary',
                      {
                        attrs: { type: 'button', disabled: this.busy || !this.data || pending },
                        on: { click: () => void this.create(color) },
                      },
                      `Create private ${color} study`,
                    ),
                    ...(pending
                      ? [
                          h(
                            'p.mt-2',
                            'Setup pending. Reconcile the existing operation above instead of creating again.',
                          ),
                        ]
                      : []),
                  ]),
            ]);
          }),
          h('details.mt-4', [
            h('summary', 'Publication history and guarded undo'),
            h(
              'p',
              'Pending operations are reconciled by reading Lichess, never by blindly repeating a write. Undo refuses newer edits. Preflight and readback cannot eliminate the narrow simultaneous-edit race: Lichess has no documented conditional write API.',
            ),
            ...this.receipts.map(op =>
              h('div.card.card-body.mt-2', [
                h('p', `${op.color}: ${op.kind} — ${op.state}`),
                ...(op.error ? [h('p', op.error)] : []),
                ...(op.kind === 'update' && op.state === 'verified'
                  ? [
                      h(
                        'button.btn.btn-outline-secondary',
                        {
                          attrs: { type: 'button', disabled: this.busy },
                          on: {
                            click: () =>
                              void this.mutate(`/undo/${encodeURIComponent(op.id)}`, {
                                operationId: crypto.randomUUID(),
                              }),
                          },
                        },
                        'Undo this repair on Lichess',
                      ),
                    ]
                  : []),
              ]),
            ),
            h(
              'button.btn.btn-outline-secondary.mt-2',
              {
                attrs: {
                  type: 'button',
                  disabled: this.busy || !this.data || this.receipts.some(op => op.state === 'pending'),
                },
                on: { click: () => void this.refreshNotes() },
              },
              'Fill missing move notes on Lichess',
            ),
          ]),
        ],
      ),
    );

  redraw = () => this.app.redraw(this.render());
}
