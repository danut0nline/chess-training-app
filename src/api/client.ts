import { apiFetch } from '../auth';

export interface ApiErrorOptions {
  status?: number;
  code?: string;
  needsReconnect?: boolean;
}

// One error contract for every feature API client, so callers can handle
// failures uniformly (reconnect prompts, status/code checks, messages).
export class ApiError extends Error {
  status: number;
  code?: string;
  needsReconnect: boolean;

  constructor(message: string, options: ApiErrorOptions = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = options.status ?? 0;
    this.code = options.code;
    this.needsReconnect = options.needsReconnect ?? false;
  }
}

interface ErrorBody {
  error?: string;
  code?: string;
  needsReconnect?: boolean;
}

const toJson = async <T>(res: Response): Promise<T> => {
  const raw: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const body = (typeof raw === 'object' && raw !== null ? raw : {}) as ErrorBody;
    throw new ApiError(body.error ?? `${res.status} ${res.statusText}`, {
      status: res.status,
      code: body.code,
      needsReconnect: Boolean(body.needsReconnect),
    });
  }
  return raw as T;
};

export interface ApiClient {
  get: <T>(path: string) => Promise<T>;
  post: <T>(path: string, body?: unknown) => Promise<T>;
  delete: <T>(path: string) => Promise<T>;
}

export const createApiClient = (prefix: string): ApiClient => {
  const request = async <T>(path: string, options?: RequestInit): Promise<T> =>
    toJson<T>(await apiFetch(`${prefix}${path}`, options));

  return {
    get: <T>(path: string) => request<T>(path),
    post: <T>(path: string, body?: unknown) =>
      request<T>(path, {
        method: 'POST',
        ...(body === undefined
          ? {}
          : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      }),
    delete: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
  };
};
