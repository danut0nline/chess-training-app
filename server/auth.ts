import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Config } from './config.ts';
import { decrypt, encrypt, pkceChallenge, randomToken } from './crypto.ts';
import type { Db } from './db.ts';
import { fetchPuzzleRating, LICHESS_OAUTH_TIMEOUT_MS, LICHESS_REVOKE_TIMEOUT_MS } from './lichess.ts';
import {
  createSession,
  deleteSession,
  deleteUserSessions,
  purgeExpiredSessions,
  readSession,
  SESSION_COOKIE,
} from './sessions.ts';

export interface AuthDeps {
  db: Db;
  config: Config;
  fetch: typeof fetch;
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
}

interface Account {
  id: string;
  username: string;
}

const OAUTH_STATE_COOKIE = 'liu_oauth_state';
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

// SEC-04: only relative, same-origin paths are allowed as the post-login
// redirect target. Absolute URLs, protocol-relative URLs and backslashes all
// fall back to the application root.
const safeRedirect = (value: string | undefined, fallback: string): string => {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return fallback;
  try {
    const url = new URL(value, 'http://localhost');
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
};

// SEC-14: minimal structured audit logging for security-relevant events.
// Never logs tokens or cookies.
const audit = (event: string, fields: Record<string, unknown> = {}): void => {
  console.log(JSON.stringify({ event, ...fields, at: new Date().toISOString() }));
};

export function authRoutes({ db, config, fetch }: AuthDeps): Hono {
  const app = new Hono();

  // SEC-12: opportunistically delete expired OAuth states and sessions so
  // unauthenticated traffic cannot grow these tables without bound.
  const purgeExpired = async (): Promise<void> => {
    await db.execute({ sql: 'DELETE FROM oauth_states WHERE expires_at <= ?', args: [Date.now()] });
    await purgeExpiredSessions(db);
  };

  // Best-effort Lichess token revocation. Runs after the local logout has been
  // committed so a slow or hung Lichess request never delays the response.
  const revokeLichessToken = async (userId: string): Promise<void> => {
    try {
      const stored = await db.execute({
        sql: 'SELECT access_token FROM users WHERE id = ?',
        args: [userId],
      });
      const access = stored.rows[0]?.access_token;
      if (!access) return;
      const res = await fetch(`${config.lichessHost}/api/token`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${decrypt(String(access), config.tokenEncryptionKey)}` },
        signal: AbortSignal.timeout(LICHESS_REVOKE_TIMEOUT_MS),
      });
      if (!res.ok) audit('token_revocation_failed', { userId, status: res.status });
    } catch (err) {
      audit('token_revocation_failed', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  app.get('/login', async c => {
    const state = randomToken();
    const verifier = randomToken();
    const redirectTo = safeRedirect(c.req.query('redirect'), config.appUrl);
    await db.execute({
      sql: 'INSERT INTO oauth_states (state, code_verifier, redirect_to, expires_at) VALUES (?, ?, ?, ?)',
      args: [state, verifier, redirectTo, Date.now() + OAUTH_STATE_TTL_MS],
    });
    await purgeExpired();

    // SEC-19: bind the OAuth state to the browser that started the login, so an
    // attacker cannot pre-start a login and hand the callback URL to a victim.
    setCookie(c, OAUTH_STATE_COOKIE, state, {
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'Lax',
      path: '/',
      maxAge: Math.floor(OAUTH_STATE_TTL_MS / 1000),
    });

    const url = new URL(`${config.lichessHost}/oauth`);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', config.oauthClientId);
    url.searchParams.set('redirect_uri', config.oauthRedirectUrl);
    const scopes =
      c.req.query('repertoire') === '1'
        ? [...new Set([...config.scopes, 'study:read', 'study:write'])]
        : config.scopes;
    if (scopes.length) url.searchParams.set('scope', scopes.join(' '));
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('code_challenge', pkceChallenge(verifier));
    return c.redirect(url.toString());
  });

  app.get('/callback', async c => {
    const code = c.req.query('code');
    const state = c.req.query('state');
    if (!code || !state) return c.text('Missing code or state', 400);

    // SEC-19: the callback must present the same state value that was set in
    // the login cookie.
    if (getCookie(c, OAUTH_STATE_COOKIE) !== state) {
      audit('oauth_state_mismatch', {});
      return c.text('Invalid OAuth state', 400);
    }

    const stored = await db.execute({
      sql: 'SELECT code_verifier, redirect_to, expires_at FROM oauth_states WHERE state = ?',
      args: [state],
    });
    await db.execute({ sql: 'DELETE FROM oauth_states WHERE state = ?', args: [state] });
    const row = stored.rows[0];
    if (!row || Number(row.expires_at) < Date.now()) return c.text('Invalid or expired OAuth state', 400);

    let token: TokenResponse;
    try {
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
        signal: AbortSignal.timeout(LICHESS_OAUTH_TIMEOUT_MS),
      });
      if (!tokenRes.ok) {
        audit('oauth_token_exchange_failed', { status: tokenRes.status });
        return c.text('Token exchange failed', 502);
      }
      token = (await tokenRes.json()) as TokenResponse;
    } catch (err) {
      audit('oauth_token_exchange_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return c.text('Token exchange failed', 502);
    }

    let account: Account;
    try {
      const accountRes = await fetch(`${config.lichessHost}/api/account`, {
        headers: { Authorization: `Bearer ${token.access_token}` },
        signal: AbortSignal.timeout(LICHESS_OAUTH_TIMEOUT_MS),
      });
      if (!accountRes.ok) {
        audit('oauth_account_failed', { status: accountRes.status });
        return c.text('Failed to fetch Lichess account', 502);
      }
      account = (await accountRes.json()) as Account;
    } catch (err) {
      audit('oauth_account_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return c.text('Failed to fetch Lichess account', 502);
    }

    const now = Date.now();
    await db.execute({
      // SEC-18: Lichess tokens are long-lived and refresh tokens are never
      // used, so the refresh token is not persisted.
      sql: `INSERT INTO users (id, username, access_token, token_expires_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              username = excluded.username,
              access_token = excluded.access_token,
              refresh_token = NULL,
              token_expires_at = excluded.token_expires_at,
              updated_at = excluded.updated_at`,
      args: [
        account.id,
        account.username,
        encrypt(token.access_token, config.tokenEncryptionKey),
        now + token.expires_in * 1000,
        now,
        now,
      ],
    });

    // SEC-08: rotate the session on login and revoke any previous sessions.
    await deleteUserSessions(db, account.id);
    const session = await createSession(db, account.id, config.sessionTtlMs);
    setCookie(c, SESSION_COOKIE, session, {
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'Lax',
      path: '/',
      maxAge: Math.floor(config.sessionTtlMs / 1000),
    });
    // The one-shot state cookie is left to expire on its own (10 minutes); it
    // grants nothing and is overwritten by the next login.
    audit('login_success', { userId: account.id });
    return c.redirect(safeRedirect(String(row.redirect_to ?? config.appUrl), config.appUrl));
  });

  app.get('/me', async c => {
    const user = await readSession(db, getCookie(c, SESSION_COOKIE));
    return user ? c.json(user) : c.json({ error: 'Unauthorized' }, 401);
  });

  app.put('/chess-com-username', async c => {
    const user = await readSession(db, getCookie(c, SESSION_COOKIE));
    if (!user) return c.json({ error: 'Unauthorized' }, 401);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ error: 'Invalid request body' }, 400);
    }
    const raw = (body as { chessComUsername?: unknown }).chessComUsername;
    if (raw !== null && raw !== undefined && typeof raw !== 'string') {
      return c.json({ error: 'chessComUsername must be a string or null' }, 400);
    }
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    const chessComUsername = trimmed === '' ? null : trimmed;
    if (chessComUsername !== null) {
      if (chessComUsername.length > 50) {
        return c.json({ error: 'Chess.com username is too long (max 50 characters)' }, 400);
      }
      if (!/^[A-Za-z0-9_-]+$/.test(chessComUsername)) {
        return c.json(
          { error: 'Chess.com username may contain only letters, numbers, underscores, and hyphens' },
          400,
        );
      }
    }

    const now = Date.now();
    await db.execute({
      sql: 'UPDATE users SET chess_com_username = ?, updated_at = ? WHERE id = ?',
      args: [chessComUsername, now, user.id],
    });
    return c.json({ chessComUsername });
  });

  // The navbar shows the Lichess puzzle rating on every page and refreshes it
  // after each played puzzle. The token stays on the server; a Lichess
  // hiccup only means the rating is omitted, never a broken page. Cached
  // values (including stale ones) are served immediately with a background
  // refresh; ?refresh=1 forces a synchronous revalidation.
  app.get('/puzzle-rating', async c => {
    const user = await readSession(db, getCookie(c, SESSION_COOKIE));
    if (!user) return c.json({ error: 'Unauthorized' }, 401);
    const refresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true';
    try {
      const rating = await fetchPuzzleRating(db, config, user.id, fetch, { refresh });
      return rating === undefined ? c.json({}) : c.json({ rating });
    } catch (err) {
      console.warn('Failed to fetch Lichess puzzle rating', err);
      return c.json({});
    }
  });

  app.post('/logout', async c => {
    const cookie = getCookie(c, SESSION_COOKIE);
    const user = await readSession(db, cookie);
    if (user) {
      // SEC-08: log out everywhere by revoking every session for the user.
      await deleteUserSessions(db, user.id);
    }
    await deleteSession(db, cookie);
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    if (user) {
      // Revoke the Lichess token in the background, after the local sessions
      // and cookie are invalidated, so a slow upstream cannot block logout.
      void revokeLichessToken(user.id);
    }
    return c.json({ ok: true });
  });

  return app;
}
