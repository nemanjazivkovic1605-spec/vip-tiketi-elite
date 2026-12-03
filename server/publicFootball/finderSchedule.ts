import type { FinderFilters } from '../../src/types/publicFootball.js';
import { cachedSportsJson, teamKey } from '../freeFootballFeeds.js';
import { localDate } from '../sportsApi.js';

// Only these documented football leagues, on the zero-credit /events endpoint.
export const finderScheduleLeagues = [
  { key: 'soccer_epl', slug: 'england-premier-league', name: 'Premier League' },
  { key: 'soccer_efl_champ', slug: 'england-championship', name: 'Championship' },
  { key: 'soccer_england_league1', slug: 'england-league-one', name: 'League One' },
  { key: 'soccer_england_league2', slug: 'england-league-two', name: 'League Two' },
] as const;
type League = typeof finderScheduleLeagues[number];
export type FinderScheduleRow = {
  date: string; time: string; league: League['name']; home: string; away: string;
};
export type FinderSchedule = { rows: FinderScheduleRow[]; total: number };
const empty = (): FinderSchedule => ({ rows: [], total: 0 });
const pageSize = 30;
export const usesFinderStats = (filters: FinderFilters) =>
  filters.form !== null || filters.over25 !== null || filters.btts !== null || filters.comeBacks !== null;

const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Belgrade', hour: '2-digit', minute: '2-digit' });
const teamLabel = (value: unknown) => typeof value === 'string' && value.length <= 100
  && /^[\p{L}\p{N} .’'&()+/-]+$/u.test(value) ? value.trim() : '';
const nameKey = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');

function selectFixtures(payload: unknown, league: League, filters: FinderFilters, now: Date) {
  if (!Array.isArray(payload)) return [];
  const search = nameKey(filters.search);
  return payload.slice(0, 300).flatMap((raw: unknown) => {
    if (!raw || typeof raw !== 'object') return [];
    const event = raw as Record<string, unknown>;
    if (event.sport_key !== league.key || typeof event.commence_time !== 'string'
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(event.commence_time)) return [];
    const kickoff = new Date(event.commence_time);
    if (!Number.isFinite(kickoff.getTime()) || kickoff.getTime() <= now.getTime()
      || kickoff.toISOString().slice(0, 10) !== event.commence_time.slice(0, 10)) return [];
    const home = teamLabel(event.home_team), away = teamLabel(event.away_team);
    const homeKey = teamKey(home), awayKey = teamKey(away);
    if (!homeKey || !awayKey || homeKey === awayKey || (search && !nameKey(`${home} ${away}`).includes(search))) return [];
    const date = localDate(kickoff);
    if (date < filters.from || date > filters.to) return [];
    return [{ key: `${league.slug}:${homeKey}:${awayKey}`, kickoff: kickoff.getTime(),
      row: { date, time: timeFormat.format(kickoff), league: league.name, home, away } }];
  });
}

const fetchFixtures = (league: League, key: string) => {
  const url = new URL(`https://api.the-odds-api.com/v4/sports/${league.key}/events/`);
  url.searchParams.set('apiKey', key);
  return cachedSportsJson(url, {}, 10 * 60_000);
};

// Presentation-only fallback: no raw event IDs, prices, response bodies, statistics or storage.
export async function loadFinderSchedule(filters: FinderFilters, now: Date, {
  env = process.env, fetchLeague = fetchFixtures, maxWait = 2800,
}: {
  env?: NodeJS.ProcessEnv; fetchLeague?: (league: League, key: string) => Promise<unknown>; maxWait?: number;
} = {}): Promise<FinderSchedule> {
  const key = env.ODDS_API_KEY?.trim();
  if (!key || env.PUBLIC_MATCH_FINDER_SCHEDULE_ENABLED === 'false' || usesFinderStats(filters)) return empty();
  const leagues = finderScheduleLeagues.filter(league => !filters.league || filters.league === league.slug);
  const completed: ReturnType<typeof selectFixtures> = [];
  const inFlight = leagues.map(league => Promise.resolve().then(() => fetchLeague(league, key))
    .then(payload => { completed.push(...selectFixtures(payload, league, filters, now)); }).catch(() => undefined));
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    // One slow league must not block results already received from the others.
    await Promise.race([Promise.all(inFlight), new Promise<void>(resolve => { timeout = setTimeout(resolve, maxWait); })]);
  } finally { if (timeout) clearTimeout(timeout); }
  const ordered = [...completed].sort((a, b) => a.kickoff - b.kickoff || a.key.localeCompare(b.key));
  const unique = new Map<string, typeof ordered[number] | null>();
  for (const item of ordered) {
    if (!unique.has(item.key)) unique.set(item.key, item);
    else if (unique.get(item.key)?.kickoff !== item.kickoff) unique.set(item.key, null);
  }
  const distinct = [...unique.values()].flatMap(item => item ? [item] : []);
  return { rows: distinct.slice(filters.offset, filters.offset + pageSize).map(item => item.row), total: distinct.length };
}
