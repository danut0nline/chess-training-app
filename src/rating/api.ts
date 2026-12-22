import { apiFetch } from '../auth';
import type { AppRatingOverview } from '../../shared/rating';

export const fetchAppRatingOverview = async (): Promise<AppRatingOverview> => {
  const response = await apiFetch('/api/rating/overview');
  if (!response.ok) throw new Error('Could not load your app rating.');
  return (await response.json()) as AppRatingOverview;
};
