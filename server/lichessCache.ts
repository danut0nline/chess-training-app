import type { Db } from './db.ts';

// Cross-instance coordination lives in Postgres so serverless instances and
// separate Node workers cannot stampede Lichess for the same user/resource.
export type RefreshMode = 'background' | 'sync' | 'force';

export const CACHE_LEASE_MS = 30_000;
export const BACKGROUND_FAILURE_COOLDOWN_MS = 30_000;
export const INVALIDATION_DEBOUNCE_MS = 10_000;

export interface CacheLeaseRow {
  inFlightUntil: number;
  lastRefreshAt: number;
  invalidatedAt?: number;
  cooldownUntil?: number;
}

export interface CacheSnapshot<T> {
  value?: T;
  fetchedAt?: number;
  invalidatedAt?: number;
}

export type RefreshOutcome<T> = { ran: true; result: T; startedAt: number } | { ran: false };

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export const isCacheStale = (
  snapshot: CacheSnapshot<unknown>,
  freshMs: number,
  now = Date.now(),
): boolean => {
  if (snapshot.value === undefined || snapshot.fetchedAt === undefined) return true;
  if (snapshot.invalidatedAt !== undefined && snapshot.invalidatedAt > snapshot.fetchedAt) return true;
  return now - snapshot.fetchedAt > freshMs;
};

// Atomic lease claim. Background revalidation is debounced after an accepted
// submission and after a failed attempt; explicit refresh and cache misses may
// run immediately (still serialized by the in-flight lease).
export async function claimCacheLease(
  db: Db,
  userId: string,
  resource: string,
  now: number,
  mode: RefreshMode,
): Promise<boolean> {
  const inFlightUntil = now + CACHE_LEASE_MS;
  if (mode === 'background') {
    const res = await db.execute({
      sql: `INSERT INTO lichess_cache_leases
              (user_id, resource, in_flight_until, last_refresh_at, invalidated_at, cooldown_until)
            VALUES (?, ?, ?, ?, NULL, NULL)
            ON CONFLICT (user_id, resource) DO UPDATE SET
              in_flight_until = excluded.in_flight_until,
              last_refresh_at = excluded.last_refresh_at
            WHERE lichess_cache_leases.in_flight_until <= ?
              AND (lichess_cache_leases.cooldown_until IS NULL OR lichess_cache_leases.cooldown_until <= ?)
              AND (
                lichess_cache_leases.invalidated_at IS NULL
                OR lichess_cache_leases.invalidated_at <= ?
              )
            RETURNING user_id`,
      args: [userId, resource, inFlightUntil, now, now, now, now - INVALIDATION_DEBOUNCE_MS],
    });
    return res.rows.length > 0;
  }

  const res = await db.execute({
    sql: `INSERT INTO lichess_cache_leases
            (user_id, resource, in_flight_until, last_refresh_at, invalidated_at, cooldown_until)
          VALUES (?, ?, ?, ?, NULL, NULL)
          ON CONFLICT (user_id, resource) DO UPDATE SET
            in_flight_until = excluded.in_flight_until,
            last_refresh_at = excluded.last_refresh_at
          WHERE lichess_cache_leases.in_flight_until <= ?
          RETURNING user_id`,
    args: [userId, resource, inFlightUntil, now, now],
  });
  return res.rows.length > 0;
}

export async function releaseCacheLease(
  db: Db,
  userId: string,
  resource: string,
  failed: boolean,
): Promise<void> {
  if (failed) {
    await db.execute({
      sql: `UPDATE lichess_cache_leases
            SET in_flight_until = 0, cooldown_until = ?
            WHERE user_id = ? AND resource = ?`,
      args: [Date.now() + BACKGROUND_FAILURE_COOLDOWN_MS, userId, resource],
    });
    return;
  }
  await db.execute({
    sql: `UPDATE lichess_cache_leases
          SET in_flight_until = 0, cooldown_until = NULL
          WHERE user_id = ? AND resource = ?`,
    args: [userId, resource],
  });
}

export async function readCacheLease(
  db: Db,
  userId: string,
  resource: string,
): Promise<CacheLeaseRow | undefined> {
  const res = await db.execute({
    sql: `SELECT in_flight_until, last_refresh_at, invalidated_at, cooldown_until
          FROM lichess_cache_leases
          WHERE user_id = ? AND resource = ?`,
    args: [userId, resource],
  });
  const row = res.rows[0];
  if (!row) return undefined;
  return {
    inFlightUntil: Number(row.in_flight_until),
    lastRefreshAt: Number(row.last_refresh_at),
    ...(row.invalidated_at == null ? {} : { invalidatedAt: Number(row.invalidated_at) }),
    ...(row.cooldown_until == null ? {} : { cooldownUntil: Number(row.cooldown_until) }),
  };
}

export async function markCacheInvalidated(
  db: Db,
  userId: string,
  resources: string[],
  now = Date.now(),
): Promise<void> {
  if (!resources.length) return;
  const placeholders = resources.map(() => '(?, ?, 0, 0, ?)').join(', ');
  await db.execute({
    sql: `INSERT INTO lichess_cache_leases
            (user_id, resource, in_flight_until, last_refresh_at, invalidated_at)
          VALUES ${placeholders}
          ON CONFLICT (user_id, resource) DO UPDATE SET
            invalidated_at = excluded.invalidated_at`,
    args: resources.flatMap(resource => [userId, resource, now]),
  });
}

export async function markCacheInvalidatedForPrefix(
  db: Db,
  userId: string,
  prefix: string,
  now = Date.now(),
): Promise<void> {
  await db.execute({
    sql: `UPDATE lichess_cache_leases
          SET invalidated_at = ?
          WHERE user_id = ? AND resource LIKE ?`,
    args: [now, userId, `${prefix}%`],
  });
}

const localFlights = new WeakMap<Db, Map<string, Promise<unknown>>>();

export function inProcessSingleFlight<T>(db: Db, key: string, task: () => Promise<T>): Promise<T> {
  let flights = localFlights.get(db);
  if (!flights) {
    flights = new Map();
    localFlights.set(db, flights);
  }
  const existing = flights.get(key);
  if (existing) return existing as Promise<T>;
  let promise: Promise<T>;
  try {
    promise = task();
  } catch (err) {
    return Promise.reject(err);
  }
  flights.set(key, promise);
  const cleanup = () => {
    if (flights?.get(key) === promise) flights.delete(key);
  };
  promise.then(cleanup, cleanup);
  return promise;
}

// Serializes refreshes for a resource in this process (joining waiters onto
// the same promise) and across instances via the DB lease.
export function runCacheRefresh<T>(
  db: Db,
  userId: string,
  resource: string,
  mode: RefreshMode,
  task: () => Promise<T>,
): Promise<RefreshOutcome<T>> {
  return inProcessSingleFlight(db, `${userId}\u0000${resource}`, async () => {
    const startedAt = Date.now();
    const claimed = await claimCacheLease(db, userId, resource, startedAt, mode);
    if (!claimed) return { ran: false };
    try {
      const result = await task();
      await releaseCacheLease(db, userId, resource, false).catch(() => {});
      return { ran: true, result, startedAt };
    } catch (err) {
      await releaseCacheLease(db, userId, resource, true).catch(() => {});
      throw err;
    }
  });
}

// Sync path used for cache misses and explicit refresh. If another instance
// owns the in-flight lease, wait for its result instead of issuing a duplicate
// Lichess request.
export async function refreshCacheSync<T>(args: {
  db: Db;
  userId: string;
  resource: string;
  force?: boolean;
  readCached: () => Promise<CacheSnapshot<T>>;
  task: () => Promise<T>;
  timeoutMs?: number;
}): Promise<{ value: T | undefined; refreshed: boolean }> {
  const requestStartedAt = Date.now();
  const deadline = requestStartedAt + (args.timeoutMs ?? 15_000);
  const mode: RefreshMode = args.force ? 'force' : 'sync';
  for (;;) {
    const outcome = await runCacheRefresh(args.db, args.userId, args.resource, mode, args.task);
    if (outcome.ran) return { value: outcome.result, refreshed: true };

    const snapshot = await args.readCached();
    const satisfiesForce = !args.force || (snapshot.fetchedAt ?? 0) >= requestStartedAt;
    if (snapshot.value !== undefined && satisfiesForce) {
      return { value: snapshot.value, refreshed: false };
    }
    if (Date.now() >= deadline) return { value: snapshot.value, refreshed: false };

    const lease = await readCacheLease(args.db, args.userId, args.resource);
    await sleep(lease && lease.inFlightUntil > Date.now() ? 25 : 10);
  }
}

export function triggerBackgroundRefresh<T>(
  db: Db,
  userId: string,
  resource: string,
  task: () => Promise<T>,
  onError?: (err: unknown) => void,
): void {
  void runCacheRefresh(db, userId, resource, 'background', task).catch(err => {
    if (onError) onError(err);
    else console.warn('Failed to refresh Lichess cache in background', err);
  });
}
