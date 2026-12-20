import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Config } from './config.ts';
import { decrypt, encrypt, pkceChallenge, randomToken } from './crypto.ts';
import type { Db } from './db.ts';
import { fetchPuzzleRating } from './lichess.ts';
import { createSession, deleteSession, readSession, SESSION_COOKIE } from './sessions.ts';

export interface AuthDeps {
  db: Db;
  config: Config;
  fetch: typeof fetch;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

interface Account {
  id: string;
  username: string;
}

export function authRoutes({ db, config, fetch }: AuthDeps): Hono {
  const app = new Hono();

  app.get('/login', async c => {
    const state = randomToken();
    const verifier = randomToken();
    const redirectTo = c.req.query('redirect') ?? config.appUrl;
    await db.execute({
      sql: 'INSERT INTO oauth_states (state, code_verifier, redirect_to, expires_at) VALUES (?, ?, ?, ?)',
      args: [state, verifier, redirectTo, Date.now() + 10 * 60 * 1000],
    });
    const url = new URL(`${config.lichessHost}/oauth`);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', config.oauthClientId);
    url.searchParams.set('redirect_uri', config.oauthRedirectUrl);
    if (config.scopes.length) url.searchParams.set('scope', config.scopes.join(' '));
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('code_challenge', pkceChallenge(verifier));
    return c.redirect(url.toString());
  });

  app.get('/callback', async c => {
    const code = c.req.query('code');
    const state = c.req.query('state');
    if (!code || !state) return c.text('Missing code or state', 400);
    const stored = await db.execute({
      sql: 'SELECT code_verifier, redirect_to, expires_at FROM oauth_states WHERE state = ?',
      args: [state],
    });
    await db.execute({ sql: 'DELETE FROM oauth_states WHERE state = ?', args: [state] });
    const row = stored.rows[0];
    if (!row || Number(row.expires_at) < Date.now()) return c.text('Invalid or expired OAuth state', 400);

    const tokenRes = await fetch(`${config.lichessHost}/api/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: config.oauthRedirectUrl,
        client_id: config.oauthClientId,
        code_verifier: String(row.code_verifier),
      }),
    });
    if (!tokenRes.ok) return c.text(`Token exchange failed (${tokenRes.status})`, 502);
    const token = (await tokenRes.json()) as TokenResponse;

    const accountRes = await fetch(`${config.lichessHost}/api/account`, {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    if (!accountRes.ok) return c.text('Failed to fetch Lichess account', 502);
    const account = (await accountRes.json()) as Account;

    const now = Date.now();
    await db.execute({
      sql: `INSERT INTO users (id, username, access_token, refresh_token, token_expires_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              username = excluded.username,
              access_token = excluded.access_token,
              refresh_token = excluded.refresh_token,
              token_expires_at = excluded.token_expires_at,
              updated_at = excluded.updated_at`,
      args: [
        account.id,
        account.username,
        encrypt(token.access_token, config.tokenEncryptionKey),
        token.refresh_token ? encrypt(token.refresh_token, config.tokenEncryptionKey) : null,
        now + token.expires_in * 1000,
        now,
        now,
      ],
    });
    const session = await createSession(db, account.id, config.sessionTtlMs);
    setCookie(c, SESSION_COOKIE, session, {
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'Lax',
      path: '/',
      maxAge: Math.floor(config.sessionTtlMs / 1000),
    });
    return c.redirect(String(row.redirect_to ?? config.appUrl));
  });

  app.get('/me', async c => {
    const user = await readSession(db, getCookie(c, SESSION_COOKIE));
    return user ? c.json(user) : c.json({ error: 'Unauthorized' }, 401);
  });

  // The navbar shows the Lichess puzzle rating on every page and refreshes it
  // after each played puzzle. The token stays on the server; a Lichess
  // hiccup only means the rating is omitted, never a broken page.
  app.get('/puzzle-rating', async c => {
    const user = await readSession(db, getCookie(c, SESSION_COOKIE));
    if (!user) return c.json({ error: 'Unauthorized' }, 401);
    try {
      const rating = await fetchPuzzleRating(db, config, user.id, fetch);
      return c.json({ rating });
    } catch (err) {
      console.warn('Failed to fetch Lichess puzzle rating', err);
      return c.json({});
    }
  });

  app.post('/logout', async c => {
    const cookie = getCookie(c, SESSION_COOKIE);
    const user = await readSession(db, cookie);
    if (user) {
      // Best effort: revoke the Lichess token server-side.
      try {
        const stored = await db.execute({
          sql: 'SELECT access_token FROM users WHERE id = ?',
          args: [user.id],
        });
        const access = stored.rows[0]?.access_token;
        if (access)
          await fetch(`${config.lichessHost}/api/token`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${decrypt(String(access), config.tokenEncryptionKey)}` },
          });
      } catch (err) {
        console.warn('Failed to revoke Lichess token', err);
      }
    }
    await deleteSession(db, cookie);
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  return app;
}
