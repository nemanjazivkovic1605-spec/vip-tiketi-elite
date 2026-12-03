import { MatchStatus } from '../../src/types.js';
import type { PublicMatch } from '../../src/types/publicFootball.js';
import type { PublicDayMatch } from '../../src/utils/matchFeedIdentity.js';
import { OPEN_LIGA_ATTRIBUTION, OPEN_LIGA_LICENSE, openLigaSeason } from '../publicFootball/openLigaResults.js';
import { readOpenLigaHistory } from '../publicFootball/openLigaHistory.js';
import { readPublishedOpenLigaResults } from '../publicFootball/publishedOpenLigaResults.js';
import { validDate, localDate } from '../sportsApi.js';

const allowed = new Set(['germany-bundesliga', 'germany-2-bundesliga', 'germany-3-liga']);

export type OpenLigaDay = {
  attribution: typeof OPEN_LIGA_ATTRIBUTION;
  license: typeof OPEN_LIGA_LICENSE;
  data: string;
  matches: PublicDayMatch[];
};
const readPartition = (now: Date, date: string) => {
  const season = Number(date.slice(0, 4)) - Number(Number(date.slice(5, 7)) < 7);
  // Older seasons are immutable and need no network request.
  return season < openLigaSeason(now) ? readOpenLigaHistory(now) : season === openLigaSeason(now) ? readPublishedOpenLigaResults(now) : [];
};
export async function loadPublishedOpenLigaDay(date: string, now = new Date(),
  load: (now: Date, selected: string) => PublicMatch[] | Promise<PublicMatch[]> = readPartition,
): Promise<OpenLigaDay | undefined> {
  if (!validDate(date)) return;
  const matches = new Map<string, PublicDayMatch>();
  for (const row of await load(now,date)) {
    if (row.date !== date || row.league.country !== 'Germany' || !allowed.has(row.league.slug)
      || row.sources.length !== 1 || row.sources[0] !== 'openligadb' || !row.time || !row.kickoffAt
      || !Number.isFinite(Date.parse(row.kickoffAt)) || localDate(new Date(row.kickoffAt)) !== date) continue;
    const finished = row.status === 'finished' && Date.parse(row.kickoffAt) < now.getTime()
      && [row.ft.home, row.ft.away].every(score => typeof score === 'number' && Number.isInteger(score) && score >= 0);
    const upcoming = row.status === 'scheduled' && Date.parse(row.kickoffAt) > now.getTime();
    if (!finished && !upcoming) continue;
    matches.set(row.id, { id: row.id, date: row.date, time: row.time, league: row.league.name, homeTeam: row.homeTeam, awayTeam: row.awayTeam,
      source: 'OpenLigaDB', status: finished ? MatchStatus.FINISHED : MatchStatus.SCHEDULED,
      ...(finished ? { score: { home: row.ft.home!, away: row.ft.away! } } : {}),
    });
  }
  return matches.size ? {
    attribution: OPEN_LIGA_ATTRIBUTION, license: OPEN_LIGA_LICENSE,
    data: 'https://github.com/nemanjazivkovic1605-spec/vip-tiketi-elite/tree/main/data/openligadb',
    matches: [...matches.values()].sort((a,b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id)),
  } : undefined;
}
