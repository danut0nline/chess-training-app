// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from '../client';

const response = (body: unknown, status = 200, statusText = '') =>
  ({
    ok: status >= 200 && status < 300,
    status,
    statusText,
    json: async () => body,
  }) as Response;

const invalidJson = (status: number, statusText: string) =>
  ({
    ok: false,
    status,
    statusText,
    json: async () => {
      throw new SyntaxError('invalid json');
    },
  }) as unknown as Response;

describe('createApiClient', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('prefixes the feature path and returns the parsed body', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ sets: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(createApiClient('/api/woodpecker').get('/sets')).resolves.toEqual({ sets: [] });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/woodpecker/sets',
      expect.objectContaining({ credentials: 'same-origin' }),
    );
  });

  it('posts JSON only when a body is given and keeps the CSRF header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({}));
    vi.stubGlobal('fetch', fetchMock);
    const client = createApiClient('/api/solve');

    await client.post('/sessions', { mode: 'mixed' });
    const [, withBody] = fetchMock.mock.calls[0];
    expect(withBody.method).toBe('POST');
    expect(withBody.body).toBe(JSON.stringify({ mode: 'mixed' }));
    expect(new Headers(withBody.headers).get('X-Requested-With')).toBe('fetch');
    expect(new Headers(withBody.headers).get('Content-Type')).toBe('application/json');

    await client.post('/sessions');
    const [, withoutBody] = fetchMock.mock.calls[1];
    expect(withoutBody.body).toBeUndefined();
    expect(new Headers(withoutBody.headers).get('Content-Type')).toBeNull();
  });

  it('sends deletes without a body', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({}));
    vi.stubGlobal('fetch', fetchMock);

    await createApiClient('/api/solve').delete('/sessions/1');
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/solve/sessions/1');
    expect(options.method).toBe('DELETE');
    expect(options.body).toBeUndefined();
  });

  it('throws one ApiError carrying status, code and needsReconnect', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          response({ error: 'Reconnect Lichess.', code: 'reconnect', needsReconnect: true }, 401),
        ),
    );

    const error = await createApiClient('/api/daily-plan')
      .get('/overview')
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: 'ApiError',
      message: 'Reconnect Lichess.',
      status: 401,
      code: 'reconnect',
      needsReconnect: true,
    });
  });

  it('fires a background cache refresh when the response carries a refresh hint', async () => {
    const hinted = {
      ...response({ ok: true }),
      headers: new Headers({ 'X-Lichess-Batch-Refresh': 'hint-token' }),
    } as Response;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(hinted)
      .mockResolvedValue(response({ refreshed: 1 }));
    vi.stubGlobal('fetch', fetchMock);

    await createApiClient('/api/woodpecker').post('/sets', { name: 'test' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, options] = fetchMock.mock.calls[1];
    expect(url).toBe('/api/lichess-batch/refresh');
    expect(options.method).toBe('POST');
    expect(options.keepalive).toBe(true);
    expect(JSON.parse(options.body)).toEqual({ refresh: 'hint-token' });
    expect(new Headers(options.headers).get('X-Requested-With')).toBe('fetch');
  });

  it('falls back to the status text when the body has no error message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(invalidJson(502, 'Bad Gateway')));

    const error = await createApiClient('/api/review')
      .get('/overview')
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      message: '502 Bad Gateway',
      status: 502,
      code: undefined,
      needsReconnect: false,
    });
  });
});
