import { type Tip,TipPublicationStatus } from '../types.js';
import { hasRealTicketOdds,isFinishedForStats,sortTicketsByDate } from '../utils/tickets.js';
import { mapTicketForPublic } from './tickets/ticketMappers.js';

export type HomepageRecentTickets = { tips: Tip[]; usesSavedResults: boolean };

function eligible(tips: readonly Tip[], today: string) {
  return sortTicketsByDate(tips.filter(tip => tip.publicationStatus === TipPublicationStatus.PUBLISHED && !tip.locked
    && /^\d{4}-\d{2}-\d{2}$/.test(tip.date) && tip.date <= today
    && Number.isFinite(Date.parse(tip.date)) && new Date(tip.date).toISOString().slice(0, 10) === tip.date
    && isFinishedForStats(tip.status) && Array.isArray(tip.matches) && hasRealTicketOdds(tip)));
}

export async function loadHomepageRecentTickets(
  live: readonly Tip[] | null, saved: () => Promise<readonly Tip[]>, today: string,
): Promise<HomepageRecentTickets> {
  const active = eligible(live ?? [], today);
  const byId = new Map<string, Tip>();
  for (const tip of active) if (!byId.has(tip.id)) byId.set(tip.id, mapTicketForPublic(tip));
  if (byId.size >= 5) return { tips: [...byId.values()].slice(0, 5), usesSavedResults: false };
  const activeIds = new Set(byId.keys());
  for (const tip of eligible(await saved().catch(() => []), today)) {
    if (!byId.has(tip.id)) byId.set(tip.id, mapTicketForPublic(tip));
  }
  const tips = sortTicketsByDate([...byId.values()]).slice(0, 5);
  return { tips, usesSavedResults: live === null || tips.some(tip => !activeIds.has(tip.id)) };
}
