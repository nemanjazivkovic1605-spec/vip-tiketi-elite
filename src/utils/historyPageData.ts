import type { StatsEntry } from './publicStats.js';

export const shouldUsePublicHistoryFallback = <Row>(
  entries: readonly Pick<StatsEntry, 'id'>[],
  ticketIds: ReadonlySet<string>,
  fallbackRows: readonly Row[],
) => entries.some((entry) => !ticketIds.has(entry.id)) && fallbackRows.length > 0;
