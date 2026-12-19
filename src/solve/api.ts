import { apiFetch } from '../auth';

export class SolveApiError extends Error {
  needsReconnect: boolean;

  constructor(message: string, needsReconnect = false) {
    super(message);
    this.name = 'SolveApiError';
    this.needsReconnect = needsReconnect;
  }
}

const toJson = async <T>(res: Response): Promise<T> => {
  const body = (await res.json().catch(() => ({}))) as { error?: string; needsReconnect?: boolean };
  if (!res.ok)
    throw new SolveApiError(body.error ?? `${res.status} ${res.statusText}`, Boolean(body.needsReconnect));
  return body as T;
};

export const apiGet = async <T>(path: string): Promise<T> => toJson<T>(await apiFetch(`/api/solve${path}`));

export const apiPost = async <T>(path: string, body?: unknown): Promise<T> =>
  toJson<T>(
    await apiFetch(`/api/solve${path}`, {
      method: 'POST',
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    }),
  );

export const apiDelete = async <T>(path: string): Promise<T> =>
  toJson<T>(await apiFetch(`/api/solve${path}`, { method: 'DELETE' }));
