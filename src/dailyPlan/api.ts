import { createApiClient } from '../api/client';

const client = createApiClient('/api/daily-plan');

export const apiGet = client.get;
export const apiPost = client.post;
