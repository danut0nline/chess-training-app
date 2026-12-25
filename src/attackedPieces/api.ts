import { createApiClient } from '../api/client';

const client = createApiClient('/api/attacked-pieces');

export const apiGet = client.get;
export const apiPost = client.post;
