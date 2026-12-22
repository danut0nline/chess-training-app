import { createApiClient } from '../api/client';

const client = createApiClient('/api/review');

export const apiGet = client.get;
export const apiPost = client.post;
