import type { Context, Next } from 'hono';
import { getCookie } from 'hono/cookie';
import type { Db } from './db.ts';
import { readSession, SESSION_COOKIE, type SessionUser } from './sessions.ts';

export interface Env {
  Variables: {
    user: SessionUser;
  };
}

export const requireUser =
  (db: Db) =>
  async (c: Context<Env>, next: Next): Promise<Response | void> => {
    const user = await readSession(db, getCookie(c, SESSION_COOKIE));
    if (!user) return c.json({ error: 'Unauthorized' }, 401);
    c.set('user', user);
    await next();
  };

// SEC-11: a few GET handlers mutate state; require the same custom header that
// the CSRF guard enforces on mutating requests so a cross-site navigation
// cannot trigger them (browsers do not send custom headers cross-site).
export const requireFetchHeader = (c: Context): Response | undefined =>
  c.req.header('x-requested-with') === 'fetch'
    ? undefined
    : c.json({ error: 'Missing X-Requested-With header' }, 403);
