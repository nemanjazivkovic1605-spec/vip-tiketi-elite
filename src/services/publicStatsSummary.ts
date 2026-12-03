import type { GlobalStats, TicketProductType } from '../types';
import { readPublicTicketSummary } from './publicTicketData';
import { createPublicStatsReader } from './publicStatsView';
import { withRequestTimeout } from '../utils/async';

const publicStatsReader = createPublicStatsReader({
  loadShared: readPublicTicketSummary,
  loadFallback: async () => {
    const response = await withRequestTimeout((signal) => fetch('/public-stats-summary.json', {
      headers: { Accept: 'application/json' }, signal,
    }), { timeoutMs: 4_000 });
    return response.ok ? response.json() : null;
  },
});

export const readPublicStatsView = publicStatsReader.read;
export const readPublicStatsSummary = async () => (await readPublicStatsView()).summary;
export const subscribePublicStatsSummary = publicStatsReader.subscribe;

export const getStatsFromSummary = async (filter: 'all' | TicketProductType = 'all'): Promise<GlobalStats | null> => {
  const summary = await readPublicStatsSummary();
  return summary ? filter === 'all' ? summary.all : summary.categories[filter] || null : null;
};
