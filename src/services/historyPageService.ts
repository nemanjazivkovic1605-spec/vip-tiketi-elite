import { type Tip, type TicketProductType, type TicketStatus } from '../types';
import { entryOrderKey, statsEntry } from '../utils/publicStats';
import { getTicketProductType } from '../utils/ticketProduct';
import { readPublicTicketData } from './publicTicketData';
import type { PublicTicketArchive, PublicTicketFreshness } from '../utils/publicTicketSnapshot';

export type HistoryPageOptions = { category?: 'all' | TicketProductType; status?: 'all' | TicketStatus; month?: string; date?: string; cursor?: string; limit?: number };
export type HistoryPage = { tips: Tip[]; cursor?: string; hasMore: boolean;
  snapshot?: { latestTicketDate: string; generatedAt: string; freshness: PublicTicketFreshness } };

export function pagePublicTicketArchive(archive:PublicTicketArchive, options:HistoryPageOptions = {}):HistoryPage {
  const limit = Math.min(50, Math.max(1, options.limit || 50));
  const category = options.category || 'all', status = options.status || 'all';
  const matching = archive.tips.filter(tip =>
    (category === 'all' || getTicketProductType(tip) === category) && (status === 'all' || tip.status === status)
    && (!options.month || tip.date.startsWith(options.month)) && (!options.date || tip.date === options.date))
    .flatMap(tip => { const entry = statsEntry(tip); return entry ? [{tip,key:entryOrderKey(entry)}] : []; })
    .filter(({ key }) => !options.cursor || key < options.cursor)
    .sort((a,b) => b.key.localeCompare(a.key));
  const selected = matching.slice(0,limit);
  return {tips:selected.map(({ tip }) => tip),hasMore:matching.length > limit,cursor:selected.at(-1)?.key,
    snapshot:{latestTicketDate:archive.latestTicketDate,generatedAt:archive.generatedAt,freshness:archive.freshness}};
}

export async function readHistoryPage(options:HistoryPageOptions={}):Promise<HistoryPage> {
  const archive = await readPublicTicketData();
  if (!archive) throw new Error('Istorija trenutno nije dostupna.');
  return pagePublicTicketArchive(archive, options);
}
