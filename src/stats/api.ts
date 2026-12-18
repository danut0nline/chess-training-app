import { apiFetch } from '../auth';
import type { StatsDashboard } from '../../shared/lichess';

export class StatsApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'StatsApiError';
    this.status = status;
    this.code = code;
  }
}

export const fetchStatsDashboard = async (days: number, refresh: boolean): Promise<StatsDashboard> => {
  const query = new URLSearchParams({ days: String(days) });
  if (refresh) query.set('refresh', '1');
  const res = await apiFetch(`/api/stats/dashboard?${query.toString()}`);
  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    raw = {};
  }
  if (!res.ok) {
    const body = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
    const message = typeof body.error === 'string' ? body.error : `${res.status} ${res.statusText}`;
    const code = typeof body.code === 'string' ? body.code : undefined;
    throw new StatsApiError(message, res.status, code);
  }
  return raw as StatsDashboard;
};
