import type {
  EndgameChallenge,
  EndgameAttemptResponse,
  EndgameAttemptSubmission,
  EndgameGenerationRequest,
  EndgameGenerationResponse,
  EndgamePositionEvaluation,
  EndgameProgressResponse,
} from '../../shared/endgame';
import { apiFetch } from '../auth';

export class EndgameApiError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'EndgameApiError';
    this.code = code;
  }
}

export class EndgameGenerationError extends EndgameApiError {
  constructor(code: string, message: string) {
    super(code, message);
    this.name = 'EndgameGenerationError';
  }
}

async function readResponse<T>(response: Response): Promise<T> {
  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new EndgameApiError('invalid-response', 'The endgame service returned an invalid response.');
  }

  if (!response.ok) {
    const body =
      typeof result === 'object' && result !== null && !Array.isArray(result)
        ? (result as { error?: unknown; message?: unknown })
        : {};
    throw new EndgameApiError(
      typeof body.error === 'string' ? body.error : 'request-failed',
      typeof body.message === 'string' ? body.message : 'The endgame service could not complete the request.',
    );
  }
  return result as T;
}

export async function generateEndgameChallenge(
  request: EndgameGenerationRequest,
): Promise<EndgameGenerationResponse> {
  const response = await apiFetch('/api/endgame/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  try {
    return await readResponse<EndgameGenerationResponse>(response);
  } catch (error) {
    if (error instanceof EndgameApiError) {
      throw new EndgameGenerationError(error.code, error.message);
    }
    throw error;
  }
}

export async function fetchEndgameChallenge(challengeId: string): Promise<EndgameChallenge> {
  const response = await apiFetch(`/api/endgame/challenges/${encodeURIComponent(challengeId)}`);
  const result = await readResponse<{ challenge: EndgameChallenge }>(response);
  return result.challenge;
}

export async function evaluateEndgamePosition(fen: string): Promise<EndgamePositionEvaluation> {
  const response = await apiFetch('/api/endgame/evaluate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fen }),
  });
  return readResponse<EndgamePositionEvaluation>(response);
}

export async function submitEndgameAttempt(
  submission: EndgameAttemptSubmission,
  dailyPlanDate?: string,
): Promise<EndgameAttemptResponse> {
  const query = dailyPlanDate ? `?dailyPlanDate=${encodeURIComponent(dailyPlanDate)}` : '';
  const response = await apiFetch(`/api/endgame/attempts${query}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(submission),
  });
  return readResponse<EndgameAttemptResponse>(response);
}

export async function fetchEndgameProgress(): Promise<EndgameProgressResponse> {
  const response = await apiFetch('/api/endgame/progress');
  return readResponse<EndgameProgressResponse>(response);
}
