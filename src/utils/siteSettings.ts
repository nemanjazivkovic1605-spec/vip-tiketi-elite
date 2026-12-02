import type { AppSettings } from '../types';
import { DEFAULT_SETTINGS } from '../services/mockSettings';

export const normalizeSiteSettings = (value: Partial<AppSettings> | undefined): AppSettings => ({
  ...DEFAULT_SETTINGS,
  ...value,
  dailyFreeLimit: [3, 4, 5, 6].includes(Number(value?.dailyFreeLimit))
    ? Number(value?.dailyFreeLimit) as AppSettings['dailyFreeLimit']
    : DEFAULT_SETTINGS.dailyFreeLimit,
  safePickAccess: value?.safePickAccess === 'LOCKED' ? 'LOCKED' : 'FREE',
});
