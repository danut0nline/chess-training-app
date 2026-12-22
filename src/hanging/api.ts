import { createApiClient } from '../api/client';

const client = createApiClient('/api/hanging');

export const apiGet = client.get;
export const apiPost = client.post;
