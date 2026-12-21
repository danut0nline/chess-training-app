import { BASE_PATH } from './util';

type HttpClient = (url: string, options?: RequestInit) => Promise<Response>;

export interface Me {
  id: string;
  username: string;
  puzzleRating?: number;
  localRating?: number;
  httpClient: HttpClient; // routes Lichess calls through the backend proxy
}

export const apiUrl = (path: string) => `${BASE_PATH}${path}`;

export const apiFetch = (path: string, options: RequestInit = {}): Promise<Response> => {
  const headers = new Headers(options.headers);
  headers.set('X-Requested-With', 'fetch');
  return fetch(apiUrl(path), { credentials: 'same-origin', ...options, headers });
};

// Existing pages build absolute Lichess URLs; the OAuth token never leaves the server.
const proxyClient: HttpClient = (url, options) => {
  const target = new URL(url, location.href);
  return apiFetch(`/api/lichess${target.pathname.replace(/^\/api/, '')}${target.search}`, options);
};

export class Auth {
  me?: Me;

  async init() {
    try {
      const [meRes, ratingRes, localRatingRes] = await Promise.all([
        apiFetch('/api/auth/me'),
        apiFetch('/api/auth/puzzle-rating'),
        apiFetch('/api/rating/overview'),
      ]);
      if (!meRes.ok) return;
      const user = (await meRes.json()) as { id: string; username: string };
      this.me = { ...user, httpClient: proxyClient };
      if (ratingRes.ok) {
        const { rating } = (await ratingRes.json()) as { rating?: number };
        if (typeof rating === 'number') this.me.puzzleRating = rating;
      }
      if (localRatingRes.ok) {
        const { rating } = (await localRatingRes.json()) as { rating?: number };
        if (typeof rating === 'number') this.me.localRating = rating;
      }
    } catch (err) {
      console.error(err);
    }
  }

  // Keeps profile ratings in sync after a puzzle result was recorded.
  async refreshPuzzleRating(): Promise<void> {
    if (this.me) {
      try {
        const res = await apiFetch('/api/auth/puzzle-rating');
        if (res.ok) {
          const { rating } = (await res.json()) as { rating?: number };
          if (typeof rating === 'number') this.me.puzzleRating = rating;
        }
      } catch (err) {
        console.error(err);
      }
    }
    await this.refreshLocalRating();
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
