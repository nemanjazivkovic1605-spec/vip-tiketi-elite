import type { GlobalStats, TicketProductType } from '../types';
import { readPublicTicketSummary } from './publicTicketData';
import { createPublicStatsReader } from './publicStatsView';

const publicStatsReader = createPublicStatsReader({
  loadShared: readPublicTicketSummary,
  loadFallback: async () => null,
});

export const readPublicStatsView = publicStatsReader.read;
export const readPublicStatsSummary = async () => (await readPublicStatsView()).summary;
export const subscribePublicStatsSummary = publicStatsReader.subscribe;

export const getStatsFromSummary = async (filter: 'all' | TicketProductType = 'all'): Promise<GlobalStats | null> => {
  const summary = await readPublicStatsSummary();
  return summary ? filter === 'all' ? summary.all : summary.categories[filter] || null : null;
};
