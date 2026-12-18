import { BASE_PATH } from './util';

type HttpClient = (url: string, options?: RequestInit) => Promise<Response>;

export interface Me {
  id: string;
  username: string;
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
      const res = await apiFetch('/api/auth/me');
      if (res.ok) {
        const user = (await res.json()) as { id: string; username: string };
        this.me = { ...user, httpClient: proxyClient };
      }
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
