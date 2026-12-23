import type { EndgameGenerationRequest, EndgameGenerationResponse } from '../../shared/endgame';
import { apiFetch } from '../auth';

export class EndgameGenerationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'EndgameGenerationError';
    this.code = code;
  }
}

export async function generateEndgameChallenge(
  request: EndgameGenerationRequest,
): Promise<EndgameGenerationResponse> {
  const response = await apiFetch('/api/endgame/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new EndgameGenerationError('invalid-response', 'The endgame service returned an invalid response.');
  }

  if (!response.ok) {
    const body =
      typeof result === 'object' && result !== null && !Array.isArray(result)
        ? (result as { error?: unknown; message?: unknown })
        : {};
    throw new EndgameGenerationError(
      typeof body.error === 'string' ? body.error : 'generation-failed',
      typeof body.message === 'string' ? body.message : 'Could not generate an endgame challenge. Try again.',
    );
  }
  return result as EndgameGenerationResponse;
}
