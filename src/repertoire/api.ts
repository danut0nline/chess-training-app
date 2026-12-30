import { apiFetch } from '../auth';
import type { OpeningProcessingStatus } from '../../shared/repertoireTraining';

export async function openingRequest<T>(path: string, body: unknown, signal: AbortSignal): Promise<T> {
  const response = await apiFetch(`/api/opening-training${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? 'Opening training unavailable.');
  return value as T;
}

export async function openingProcessingStatus(signal: AbortSignal): Promise<OpeningProcessingStatus> {
  const response = await apiFetch('/api/repertoire-incremental/status', { signal });
  if (!response.ok) throw new Error('Could not load game processing status.');
  return (await response.json()) as OpeningProcessingStatus;
}
