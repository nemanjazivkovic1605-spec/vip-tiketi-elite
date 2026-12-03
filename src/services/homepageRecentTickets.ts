import type { Tip } from '../types.js';
import { homepageCanShowRecentTickets, type PublicTicketFreshness, type PublicTicketSummary } from '../utils/publicTicketSnapshot.js';

export type HomepageRecentTickets = { tips: Tip[]; freshness: PublicTicketFreshness | 'unavailable'; latestTicketDate: string | null };

export function recentHomepageTickets(summary: PublicTicketSummary | null, now = new Date()): HomepageRecentTickets {
  if (!summary || !homepageCanShowRecentTickets(summary.latestTicketDate,now))
    return { tips:[],freshness:'unavailable',latestTicketDate:null };
  const tips = summary.recentTips.filter(tip => homepageCanShowRecentTickets(tip.date,now));
  return {tips,freshness:tips.length ? summary.freshness : 'unavailable',latestTicketDate:tips[0]?.date ?? null};
}
