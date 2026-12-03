import type { StatsEntry } from './publicStats.js';

export type OrderedStatsEntry = Pick<StatsEntry, 'id'> & { key: string };

export const mergePublicStatsPage = <Ticket extends { id: string }>(
  entries: readonly OrderedStatsEntry[],
  limit: number,
  liveTickets: ReadonlyMap<string, Ticket>,
  fallbackTickets: ReadonlyMap<string, Ticket>,
) => {
  const selected = entries.slice(0, limit);
  const fallbackIds = new Set<string>();
  const missingIds: string[] = [];
  const tips = selected.flatMap((entry) => {
    const liveTicket = liveTickets.get(entry.id);
    if (liveTicket) return [liveTicket];
    const fallbackTicket = fallbackTickets.get(entry.id);
    if (fallbackTicket) {
      fallbackIds.add(entry.id);
      return [fallbackTicket];
    }
    missingIds.push(entry.id);
    return [];
  });

  return {
    tips,
    cursor: selected.at(-1)?.key,
    hasMore: entries.length > limit,
    usedFallback: fallbackIds.size > 0,
    missingIds,
  };
};

export const canPersistPublicStatsPage = (page: Pick<ReturnType<typeof mergePublicStatsPage>, 'usedFallback' | 'missingIds'>) =>
  !page.usedFallback && page.missingIds.length === 0;
