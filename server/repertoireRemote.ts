import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { REPERTOIRE_MAX_PGN_BYTES } from '../shared/repertoire.ts';

export class StudyError extends Error {
  readonly code: 'reconnect' | 'pending' | 'conflict' | 'invalid' | 'remote' | 'cooldown';
  readonly status: 400 | 403 | 409 | 429 | 502;
  constructor(
    message: string,
    code: 'reconnect' | 'pending' | 'conflict' | 'invalid' | 'remote' | 'cooldown',
    status: 400 | 403 | 409 | 429 | 502 = 409,
  ) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const STUDY_USER_AGENT = 'ChessTrainingApp/1.0 (https://github.com/danut0nline/chess-training-app)';

/** Uses the service's dedicated PG connection; lock spans response-body consumption. */
export class StudyRemote {
  readonly db: Db;
  readonly config: Config;
  readonly token: string;
  readonly fetchImpl: typeof fetch;
  constructor(db: Db, config: Config, token: string, fetchImpl: typeof fetch) {
    this.db = db;
    this.config = config;
    this.token = token;
    this.fetchImpl = fetchImpl;
  }

  async request(path: string, init: RequestInit = {}): Promise<string> {
    await this.db.execute('SELECT pg_advisory_lock(197, 0)');
    try {
      const state = await this.db.execute('SELECT cooldown_until FROM repertoire_remote_state WHERE id = 1');
      if (Number(state.rows[0]?.cooldown_until) > Date.now())
        throw new StudyError('Lichess cooldown active. Retry reconciliation later.', 'cooldown', 429);
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${this.token}`);
      headers.set('User-Agent', STUDY_USER_AGENT);
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.config.lichessHost}${path}`, {
          ...init,
          headers,
          signal: AbortSignal.timeout(15000),
        });
      } catch {
        throw new StudyError(
          'Lichess connection failed or timed out. Retry reconciliation later.',
          'remote',
          502,
        );
      }
      if (response.status === 429) {
        const retry = response.headers.get('Retry-After');
        const seconds =
          retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry ?? '') - Date.now();
        await this.db.execute({
          sql: 'UPDATE repertoire_remote_state SET cooldown_until = ? WHERE id = 1',
          args: [Date.now() + Math.max(60000, Number.isFinite(seconds) ? seconds : 60000)],
        });
        await response.body?.cancel();
        throw new StudyError('Lichess rate limit; wait at least one minute.', 'cooldown', 429);
      }
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        throw new StudyError('Reconnect Lichess and grant study:read and study:write.', 'reconnect', 403);
      }
      if (response.status === 406) {
        await response.body?.cancel();
        throw new StudyError(
          headers.get('Accept') === 'application/x-chess-pgn'
            ? 'Lichess rejected study export (406). On Lichess, open each affected Chess Training White or Chess Training Black study, set Share & export to Only me, and keep it private/invite-only. Then retry reconciliation.'
            : 'Lichess rejected the requested response format (406). Check study access on Lichess and retry reconciliation later.',
          'invalid',
          400,
        );
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new StudyError(
          `Lichess study request failed (${response.status}).`,
          response.status < 500 ? 'invalid' : 'remote',
          response.status < 500 ? 400 : 502,
        );
      }
      const reader = response.body?.getReader();
      if (!reader) return '';
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > REPERTOIRE_MAX_PGN_BYTES)
            throw new StudyError('Remote response exceeds 512 KiB; outcome is unconfirmed.', 'remote', 502);
          chunks.push(value);
        }
      } catch (error) {
        await reader.cancel().catch(() => {});
        if (error instanceof StudyError) throw error;
        throw new StudyError('Lichess response was interrupted. Retry reconciliation later.', 'remote', 502);
      } finally {
        reader.releaseLock();
      }
      return Buffer.concat(chunks).toString('utf8');
    } finally {
      await this.db.execute('SELECT pg_advisory_unlock(197, 0)');
    }
  }

  async consent(userId: string): Promise<void> {
    const json = JSON.parse(
      await this.request('/api/token/test', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', Accept: 'application/json' },
        body: this.token,
      }),
    ) as Record<string, { userId: string; scopes: string } | null>;
    const permission = json[this.token];
    const scopes = permission?.scopes.split(',') ?? [];
    if (permission?.userId !== userId || !['study:read', 'study:write'].every(s => scopes.includes(s)))
      throw new StudyError(
        'Reconnect Lichess and explicitly grant study:read and study:write.',
        'reconnect',
        403,
      );
  }

  post(path: string, values: Record<string, string>): Promise<string> {
    return this.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(values),
    });
  }
}
