import { createApiClient } from '../api/client';

const client = createApiClient('/api/solve');

export const apiGet = client.get;
export const apiPost = client.post;
export const apiDelete = client.delete;
