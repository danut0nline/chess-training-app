import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';

const { Client } = pg;

export const E2E_USER = {
  id: 'e2e-user',
  username: 'e2e-tester',
};

export const SESSION_COOKIE = 'liu_session';

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

const databaseUrl = (): string =>
  process.env.DATABASE_URL?.trim() || 'postgresql://postgres:postgres@127.0.0.1:5432/woodpecker';

export interface SeededSession {
  token: string;
  cookieName: string;
  user: { id: string; username: string };
}

export async function seedSession(): Promise<SeededSession> {
  const client = new Client({ connectionString: databaseUrl() });
  await client.connect();
  const token = randomBytes(32).toString('hex');
  const now = Date.now();
  const expiresAt = now + 24 * 60 * 60 * 1000;
  try {
    await client.query(
      `INSERT INTO users (id, username, access_token, refresh_token, token_expires_at, created_at, updated_at)
       VALUES ($1, $2, $3, NULL, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE SET
         username = EXCLUDED.username,
         updated_at = EXCLUDED.updated_at`,
      [E2E_USER.id, E2E_USER.username, 'e2e-not-a-real-lichess-token', now + 60 * 60 * 1000, now, now],
    );
    await client.query('DELETE FROM sessions WHERE user_id = $1', [E2E_USER.id]);
    await client.query(
      `INSERT INTO sessions (id, user_id, expires_at, created_at)
       VALUES ($1, $2, $3, $4)`,
      [sha256(token), E2E_USER.id, expiresAt, now],
    );
  } finally {
    await client.end();
  }

  return { token, cookieName: SESSION_COOKIE, user: E2E_USER };
}
