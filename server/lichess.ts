import { Hono } from 'hono';
import type { Config } from './config.ts';
import { decrypt, encrypt } from './crypto.ts';
import type { Db } from './db.ts';
import { requireUser, type Env } from './middleware.ts';

export interface LichessDeps {
  db: Db;
  config: Config;
  fetch: typeof fetch;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

// Only these Lichess API paths may be reached through the proxy.
const ALLOWED: RegExp[] = [
  /^\/bulk-pairing(\/|$)/,
  /^\/token\/admin-challenge$/,
  /^\/users$/,
  /^\/games\/export(\/|$)/,
  /^\/racer$/,
];

export async function accessToken({ db, config, fetch }: LichessDeps, userId: string): Promise<string> {
  const res = await db.execute({
    sql: 'SELECT access_token, refresh_token, token_expires_at FROM users WHERE id = ?',
    args: [userId],
  });
  const row = res.rows[0];
  if (!row?.access_token) throw new Error('No Lichess token stored for user');
  const access = decrypt(String(row.access_token), config.tokenEncryptionKey);
  const refresh = row.refresh_token
    ? decrypt(String(row.refresh_token), config.tokenEncryptionKey)
    : undefined;
  const expiresAt = Number(row.token_expires_at ?? 0);
  if (!refresh || expiresAt > Date.now() + 60_000) return access;

  const tokenRes = await fetch(`${config.lichessHost}/api/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refresh,
      client_id: config.oauthClientId,
    }),
  });
  if (!tokenRes.ok) return access;
  const token = (await tokenRes.json()) as TokenResponse;
  await db.execute({
    sql: 'UPDATE users SET access_token = ?, refresh_token = ?, token_expires_at = ?, updated_at = ? WHERE id = ?',
    args: [
      encrypt(token.access_token, config.tokenEncryptionKey),
      token.refresh_token
        ? encrypt(token.refresh_token, config.tokenEncryptionKey)
        : encrypt(refresh, config.tokenEncryptionKey),
      Date.now() + token.expires_in * 1000,
      Date.now(),
      userId,
    ],
  });
  return token.access_token;
}

export function lichessProxy(deps: LichessDeps): Hono<Env> {
  const { config, fetch } = deps;
  const app = new Hono<Env>();
  app.use('*', requireUser(deps.db));

  app.all('*', async c => {
    const path = c.req.path.replace(/^\/api\/lichess/, '') || '/';
    if (!ALLOWED.some(re => re.test(path))) return c.json({ error: 'Path not allowed' }, 403);

    const token = await accessToken(deps, c.get('user').id);
    const target = new URL(`${config.lichessHost}/api${path}`);
    target.search = new URL(c.req.url).search;

    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    const contentType = c.req.header('content-type');
    if (contentType) headers['Content-Type'] = contentType;

    const method = c.req.method;
    const body = method === 'GET' || method === 'HEAD' ? undefined : await c.req.arrayBuffer();
    const res = await fetch(target.toString(), { method, headers, body });
    const resHeaders: Record<string, string> = {};
    const resType = res.headers.get('content-type');
    if (resType) resHeaders['Content-Type'] = resType;
    return new Response(res.body, { status: res.status, headers: resHeaders });
  });

  return app;
}
