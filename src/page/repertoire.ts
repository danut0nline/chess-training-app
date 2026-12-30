import { h, type VNode } from 'snabbdom';
import type { App } from '../app';
import { apiFetch, apiUrl } from '../auth';
import type {
  RepertoireColor,
  RepertoireDisplay,
  RepertoireNode,
  RepertoireReceipt,
} from '../../shared/repertoire';
import { breadcrumbs } from '../view/breadcrumbs';
import layout from '../view/layout';

export class RepertoirePage {
  readonly app: App;
  private readonly controller = new AbortController();
  private data?: RepertoireDisplay;
  private receipts: RepertoireReceipt[] = [];
  private error = '';
  private busy = false;
  private started = false;

  constructor(app: App) {
    this.app = app;
  }

  private async request(path: string, options: RequestInit = {}): Promise<unknown> {
    const response = await apiFetch(`/api/repertoire${path}`, { ...options, signal: this.controller.signal });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error ?? 'Study request failed.');
    return value;
  }

  private refresh = async (): Promise<void> => {
    if (this.controller.signal.aborted) return;
    this.busy = true;
    this.error = '';
    this.redraw();
    await Promise.all([
      this.request('')
        .then(data => {
          this.data = data as RepertoireDisplay;
        })
        .catch(error => {
          this.error = error instanceof Error ? error.message : 'Study read failed.';
        }),
      this.request('/operations')
        .then(receipts => {
          this.receipts = receipts as RepertoireReceipt[];
        })
        .catch(() => {}),
    ]);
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
            'p.lead',
            'Your private Lichess studies are the source. Edit moves and notes on Lichess; refresh here to learn from the latest version.',
          ),
          h(
            'p',
            'Connection requests study:read and study:write access. Only dedicated app-created studies are managed; unrelated studies are never changed.',
          ),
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
          h(
            'button.btn.btn-outline-secondary',
            {
              attrs: { type: 'button', disabled: this.busy },
              on: { click: () => void this.refresh() },
            },
            this.busy ? 'Reading studies…' : 'Refresh from Lichess',
          ),
          ...(this.error ? [h('p.alert.alert-warning.mt-3', { attrs: { role: 'alert' } }, this.error)] : []),
          ...(['white', 'black'] as const).map(color => {
            const study = this.data?.studies.find(s => s.color === color);
            return h('section.card.card-body.mt-3', [
              h('h2.h4', `${color === 'white' ? 'White' : 'Black'} repertoire`),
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
                        attrs: { type: 'button', disabled: this.busy || !this.data },
                        on: { click: () => void this.create(color) },
                      },
                      `Create private ${color} study`,
                    ),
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
                ...(op.state === 'pending'
                  ? [
                      h(
                        'button.btn.btn-outline-secondary',
                        {
                          attrs: { type: 'button', disabled: this.busy },
                          on: {
                            click: () => void this.mutate(`/reconcile/${encodeURIComponent(op.id)}`, {}),
                          },
                        },
                        'Reconcile remote outcome',
                      ),
                    ]
                  : []),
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
          ]),
        ],
      ),
    );

  redraw = () => this.app.redraw(this.render());
}
