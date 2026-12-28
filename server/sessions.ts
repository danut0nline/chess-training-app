import type { Db } from './db.ts';
import { randomToken, sha256 } from './crypto.ts';

export const SESSION_COOKIE = 'liu_session';

export interface SessionUser {
  id: string;
  username: string;
  chessComUsername: string | null;
}

export async function createSession(db: Db, userId: string, ttlMs: number): Promise<string> {
  const token = randomToken();
  const now = Date.now();
  await db.execute({
    sql: 'INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
    args: [sha256(token), userId, now + ttlMs, now],
  });
  return token;
}

export async function readSession(db: Db, token: string | undefined): Promise<SessionUser | undefined> {
  if (!token) return undefined;
  const res = await db.execute({
    sql: `SELECT u.id, u.username, u.chess_com_username FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.id = ? AND s.expires_at > ?`,
    args: [sha256(token), Date.now()],
  });
  const row = res.rows[0];
  return row
    ? {
        id: String(row.id),
        username: String(row.username),
        chessComUsername: row.chess_com_username == null ? null : String(row.chess_com_username),
      }
    : undefined;
}

export async function deleteSession(db: Db, token: string | undefined): Promise<void> {
  if (!token) return;
  await db.execute({ sql: 'DELETE FROM sessions WHERE id = ?', args: [sha256(token)] });
}

// SEC-08: revoke every session for a user, used on login (rotation) and
// logout ("log out everywhere").
export async function deleteUserSessions(db: Db, userId: string): Promise<void> {
  await db.execute({ sql: 'DELETE FROM sessions WHERE user_id = ?', args: [userId] });
}

export async function purgeExpiredSessions(db: Db): Promise<void> {
  await db.execute({ sql: 'DELETE FROM sessions WHERE expires_at <= ?', args: [Date.now()] });
}
