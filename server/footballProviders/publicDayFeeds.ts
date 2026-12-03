import { MatchStatus } from '../../src/types.js';
import { formatLeagueName } from '../../src/utils/leagueMapper.js';
import { cachedSportsJson, mapFootballDataMatch, mapSportsDbEvent, type FreeFixture } from '../freeFootballFeeds.js';
import { addDays, localDate } from '../sportsApi.js';
import type { PublicDayMatch } from '../../src/utils/matchFeedIdentity.js';
export { mergePublicDayMatches, sameDayFixture } from '../../src/utils/matchFeedIdentity.js';
export type { PublicDayMatch } from '../../src/utils/matchFeedIdentity.js';

export type PublicDay = { source: 'pitchapi' | 'fallback' | 'combined'; matches: PublicDayMatch[]; pitchAvailable: boolean };

const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Belgrade', hour: '2-digit', minute: '2-digit' });
const completeScore = (score: { home: number | null; away: number | null }): score is { home: number; away: number } =>
  [score.home, score.away].every(value => typeof value === 'number' && Number.isInteger(value) && value >= 0);
const freeMatch = (item: FreeFixture): PublicDayMatch | null => {
  const kickoff = new Date(item.fixture.date);
  const raw = item.fixture.status.short;
  if (raw === 'FT' && kickoff.getTime() > Date.now()) return null;
  if (!['FT', 'PST', 'CANC', 'ABD', 'SUSP', '1H', 'HT', '2H', 'ET', 'P', 'LIVE', 'NS'].includes(raw)) return null;
  const status = raw === 'FT' ? MatchStatus.FINISHED : ['PST', 'CANC', 'ABD', 'SUSP'].includes(raw) ? MatchStatus.POSTPONED
    : ['1H', 'HT', '2H', 'ET', 'P', 'LIVE'].includes(raw) ? MatchStatus.LIVE : MatchStatus.SCHEDULED;
  return {
    id: `${item.sourceProvider}:${item.providerId}`, source: item.sourceProvider, date: localDate(kickoff), time: time.format(kickoff),
    league: formatLeagueName(item.league.name), homeTeam: item.teams.home.name, awayTeam: item.teams.away.name,
    status, ...((status === MatchStatus.FINISHED || status === MatchStatus.LIVE) && completeScore(item.goals) ? { score: item.goals } : {}),
  };
};

export async function loadPublicDayFallback(date: string, readJson = cachedSportsJson): Promise<PublicDayMatch[]> {
  const fetchers: Array<Promise<Array<FreeFixture | null>>> = [];
  const key = process.env.FOOTBALL_DATA_API_KEY?.trim();
  if (key) {
    const url = new URL('https://api.football-data.org/v4/matches');
    // Query both UTC days that can intersect one Europe/Belgrade date; filter
    // again below. The ending day is exclusive in the provider's v4 range.
    url.searchParams.set('dateFrom', addDays(date, -1));
    url.searchParams.set('dateTo', addDays(date, 1));
    fetchers.push(readJson(url, { 'X-Auth-Token': key }, 120_000).then(payload => {
      if (!Array.isArray(payload?.matches)) throw new Error('invalid_football_data');
      return payload.matches.slice(0, 1000).filter((row: unknown) => row && typeof row === 'object').map(mapFootballDataMatch);
    }));
  }
  const sportsKey = process.env.THESPORTSDB_API_KEY?.trim() || '123';
  for (const utcDay of [date, addDays(date, -1)]) {
    const sports = new URL(`https://www.thesportsdb.com/api/v1/json/${encodeURIComponent(sportsKey)}/eventsday.php`);
    sports.searchParams.set('d', utcDay); sports.searchParams.set('s', 'Soccer');
    fetchers.push(readJson(sports, {}, 120_000).then(payload => {
      if (!payload || (payload.events !== null && !Array.isArray(payload.events))) throw new Error('invalid_sports_db');
      return (payload.events || []).slice(0, 1000).map((event: any) => {
        if (!event || typeof event !== 'object') return null;
        const match = mapSportsDbEvent(event);
        const status = String(event.strStatus || '').trim().toUpperCase();
        if (match && /^(?:1H|HT|2H|ET|P|LIVE|IN PLAY)$/.test(status)) match.fixture.status.short = status === 'IN PLAY' ? 'LIVE' : status;
        return match;
      });
    }));
  }
  const results = await waitForPublicSources(fetchers, 4200);
  if (!results.length) throw new Error('fallback_unavailable');
  return results.flatMap(items => items.filter((item): item is FreeFixture => item !== null)
    .map(freeMatch).filter((item): item is PublicDayMatch => item !== null && item.date === date));
}

export async function waitForPublicSources<T>(fetchers: readonly Promise<T>[], timeoutMs: number) {
  const results = new Map<number, T>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all(fetchers.map((work, index) => work.then(value => { results.set(index, value); }, () => undefined))),
      new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); }),
    ]);
    return [...results].sort(([a], [b]) => a - b).map(([, value]) => value);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
