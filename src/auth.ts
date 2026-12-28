import { BASE_PATH } from './util';

export interface Me {
  id: string;
  username: string;
  chessComUsername?: string | null;
  puzzleRating?: number;
  localRating?: number;
}

export const apiUrl = (path: string) => `${BASE_PATH}${path}`;

const triggerBatchRefresh = (refresh: string): void => {
  void fetch(apiUrl('/api/lichess-batch/refresh'), {
    method: 'POST',
    credentials: 'same-origin',
    keepalive: true,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
    },
    body: JSON.stringify({ refresh }),
  }).catch(() => {
    // Background cache refresh is best-effort; the next request retries it.
  });
};

export const apiFetch = async (path: string, options: RequestInit = {}): Promise<Response> => {
  const headers = new Headers(options.headers);
  headers.set('X-Requested-With', 'fetch');
  const res = await fetch(apiUrl(path), { credentials: 'same-origin', ...options, headers });
  const refresh = res.headers?.get?.('X-Lichess-Batch-Refresh') ?? null;
  if (refresh && path !== '/api/lichess-batch/refresh') triggerBatchRefresh(refresh);
  return res;
};

export class Auth {
  me?: Me;

  async init() {
    try {
      const meRes = await apiFetch('/api/auth/me');
      if (!meRes.ok) return;
      const user = (await meRes.json()) as {
        id: string;
        username: string;
        chessComUsername?: string | null;
      };
      this.me = { ...user };
      // Ratings are fetched in the background so page init is not blocked by
      // Lichess. this.me is updated when they resolve.
      void (async () => {
        try {
          const [ratingRes, localRatingRes] = await Promise.all([
            apiFetch('/api/auth/puzzle-rating'),
            apiFetch('/api/rating/overview'),
          ]);
          if (ratingRes.ok) {
            const { rating } = (await ratingRes.json()) as { rating?: number };
            if (typeof rating === 'number' && this.me) this.me.puzzleRating = rating;
          }
          if (localRatingRes.ok) {
            const { rating } = (await localRatingRes.json()) as { rating?: number };
            if (typeof rating === 'number' && this.me) this.me.localRating = rating;
          }
        } catch (err) {
          console.error(err);
        }
      })();
    } catch (err) {
      console.error(err);
    }
  }

  // Keeps profile ratings in sync after a puzzle result was recorded. Normal
  // attempt refreshes use the stale-while-revalidate endpoint; explicit
  // refreshes pass refresh=true to force a synchronous Lichess revalidation.
  // Both ratings refresh concurrently so neither waits on the other.
  async refreshPuzzleRating(refresh = false): Promise<void> {
    if (!this.me) return;
    const puzzleRatingTask = (async () => {
      try {
        const res = await apiFetch(refresh ? '/api/auth/puzzle-rating?refresh=1' : '/api/auth/puzzle-rating');
        if (res.ok) {
          const { rating } = (await res.json()) as { rating?: number };
          if (typeof rating === 'number' && this.me) this.me.puzzleRating = rating;
        }
      } catch (err) {
        console.error(err);
      }
    })();
    await Promise.allSettled([puzzleRatingTask, this.refreshLocalRating()]);
  }

  async refreshLocalRating(): Promise<void> {
    if (!this.me) return;
    try {
      const res = await apiFetch('/api/rating/overview');
      if (!res.ok) return;
      const { rating } = (await res.json()) as { rating?: number };
      if (typeof rating === 'number') this.me.localRating = rating;
    } catch (err) {
      console.error(err);
    }
  }

  async login() {
    location.href = apiUrl('/api/auth/login');
  }

  async logout() {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    localStorage.clear();
    this.me = undefined;
  }
}
