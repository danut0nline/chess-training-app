import { h } from 'snabbdom';
import { App } from '../app';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { errorMessage } from '../util';
import { apiFetch } from '../auth';

export class SettingsPage {
  readonly app: App;
  chessComUsername: string;
  saving = false;
  error?: string;
  saved = false;

  constructor(app: App) {
    this.app = app;
    this.chessComUsername = this.app.auth.me?.chessComUsername ?? '';
  }

  redraw = () => this.app.redraw(this.render());

  onInput = (e: Event) => {
    this.chessComUsername = (e.target as HTMLInputElement).value;
    this.saved = false;
    this.error = undefined;
    this.redraw();
  };

  save = async () => {
    if (this.saving) return;
    this.saving = true;
    this.error = undefined;
    this.saved = false;
    this.redraw();
    try {
      const res = await apiFetch('/api/auth/chess-com-username', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chessComUsername: this.chessComUsername }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        chessComUsername?: string | null;
        error?: string;
      };
      if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
      const saved = body.chessComUsername ?? null;
      this.chessComUsername = saved ?? '';
      if (this.app.auth.me) this.app.auth.me.chessComUsername = saved;
      this.saved = true;
    } catch (err) {
      this.error = errorMessage(err);
    } finally {
      this.saving = false;
      this.redraw();
    }
  };

  render = () =>
    layout(
      this.app,
      h('div', [
        breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Settings' }]),
        h('h1.mt-3', 'Settings'),
        h('p.lead', 'Manage your profile settings.'),

        h('section.card.mt-4', [
          h('div.card-body', [
            h('h2.h5.card-title', 'Chess.com'),
            h(
              'p.text-body-secondary',
              'Save your Chess.com username to connect Chess.com imports to your account.',
            ),
            this.error ? h('div.alert.alert-danger.py-2', this.error) : undefined,
            this.saved ? h('div.alert.alert-success.py-2', 'Chess.com username saved.') : undefined,
            h('div.mb-3', [
              h('label.form-label', { attrs: { for: 'chesscom-username' } }, 'Chess.com username'),
              h('input#chesscom-username.form-control', {
                attrs: {
                  type: 'text',
                  value: this.chessComUsername,
                  placeholder: 'e.g. magnuscarlsen',
                  maxlength: '50',
                  autocomplete: 'off',
                  spellcheck: 'false',
                  name: 'chesscom-username',
                },
                on: { input: this.onInput },
              }),
              h(
                'div.form-text',
                this.app.auth.me?.chessComUsername
                  ? `Current saved username: ${this.app.auth.me.chessComUsername}`
                  : 'No Chess.com username saved yet. Leave blank to clear.',
              ),
            ]),
            h(
              'button.btn.btn-primary',
              {
                attrs: {
                  type: 'button',
                  ...(this.saving ? { disabled: 'disabled' } : {}),
                },
                on: { click: () => void this.save() },
              },
              this.saving ? 'Saving...' : 'Save',
            ),
          ]),
        ]),
      ]),
    );
}
