import { apiFetch } from '../auth';

const toJson = async <T>(res: Response): Promise<T> => {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body as T;
};

export const apiGet = async <T>(path: string): Promise<T> =>
  toJson<T>(await apiFetch(`/api/woodpecker${path}`));

export const apiPost = async <T>(path: string, body?: unknown): Promise<T> =>
  toJson<T>(
    await apiFetch(`/api/woodpecker${path}`, {
      method: 'POST',
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    }),
  );

export const apiDelete = async <T>(path: string): Promise<T> =>
  toJson<T>(await apiFetch(`/api/woodpecker${path}`, { method: 'DELETE' }));
