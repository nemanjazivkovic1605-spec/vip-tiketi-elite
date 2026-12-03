import type { FinderFilters, PublicMatch } from '../../src/types/publicFootball.js';
import { cachedSportsJson } from '../freeFootballFeeds.js';
import { localDate } from '../sportsApi.js';
import { canonicalHistoricalLeague, historicalLeagueSpecs } from './historicalLeagueSpecs.js';
import { englishClubName } from '../footballAnalytics/englishPyramid.js';

export type FinderScheduleLeague = { key: string; slug: string; name: string; country?: string };

// Known leagues remain available when the live catalog is temporarily unavailable.
export const finderScheduleLeagues = [
  { key: 'soccer_epl', slug: 'england-premier-league', name: 'Premier League', country: 'England' },
  { key: 'soccer_efl_champ', slug: 'england-championship', name: 'Championship', country: 'England' },
  { key: 'soccer_england_league1', slug: 'england-league-one', name: 'League One', country: 'England' },
  { key: 'soccer_england_league2', slug: 'england-league-two', name: 'League Two', country: 'England' },
] as const satisfies readonly FinderScheduleLeague[];
const catalogAliases = new Map<string, FinderScheduleLeague>([
  ...finderScheduleLeagues.map(league => [league.key, league] as const),
  ...Object.values(historicalLeagueSpecs).map(league => [league.key, league] as const),
  ['soccer_germany_bundesliga', { key: 'soccer_germany_bundesliga', slug: 'germany-bundesliga', name: 'Bundesliga', country: 'Germany' }],
  ['soccer_germany_bundesliga2', { key: 'soccer_germany_bundesliga2', slug: 'germany-2-bundesliga', name: '2. Bundesliga', country: 'Germany' }],
]);
const countryNames: Record<string, string> = {
  argentina: 'Argentina', australia: 'Australia', austria: 'Austria', belgium: 'Belgium',
  brazil: 'Brazil', chile: 'Chile', china: 'China', denmark: 'Denmark', england: 'England',
  finland: 'Finland', france: 'France', germany: 'Germany', greece: 'Greece', italy: 'Italy',
  japan: 'Japan', korea: 'South Korea', mexico: 'Mexico', netherlands: 'Netherlands',
  norway: 'Norway', poland: 'Poland', portugal: 'Portugal', russia: 'Russia', saudi: 'Saudi Arabia',
  scotland: 'Scotland', serbia: 'Serbia', spain: 'Spain', sweden: 'Sweden', switzerland: 'Switzerland',
  turkey: 'Turkey', usa: 'United States',
};
const overviewPriority = new Map([
  ...finderScheduleLeagues.map(league => league.key),
  'soccer_uefa_champs_league', 'soccer_spain_la_liga', 'soccer_germany_bundesliga', 'soccer_italy_serie_a',
  'soccer_france_ligue_one', 'soccer_uefa_europa_league', 'soccer_netherlands_eredivisie',
].map((key, index) => [key, index] as const));
const overviewLimit = 8;
const leagueKey = (key: unknown): key is string => typeof key === 'string' && /^soccer_[a-z0-9]+(?:_[a-z0-9]+)*$/.test(key) && key.length <= 80;
const catalogTtl = 60 * 60_000;
const availableKey = (env: NodeJS.ProcessEnv) =>
  env.PUBLIC_MATCH_FINDER_SCHEDULE_ENABLED === 'false' ? '' : env.ODDS_API_KEY?.trim() || '';
const fallbackCatalog = (): FinderScheduleLeague[] => finderScheduleLeagues.map(row => ({ ...row }));

const fetchSportsCatalog = (key: string) => {
  const url = new URL('https://api.the-odds-api.com/v4/sports/');
  url.searchParams.set('apiKey', key);
  return cachedSportsJson(url, {}, catalogTtl);
};

const fetchWithDeadline = async <T>(task: Promise<T>, maxWait: number): Promise<T | undefined> => {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([task, new Promise<undefined>(resolve => { timeout = setTimeout(() => resolve(undefined), maxWait); })]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
};

export async function loadFinderScheduleCatalog({
  env = process.env, fetchCatalog = fetchSportsCatalog, maxWait = 1800,
}: {
  env?: NodeJS.ProcessEnv; fetchCatalog?: (apiKey: string) => Promise<unknown>; maxWait?: number;
} = {}): Promise<FinderScheduleLeague[]> {
  const key = availableKey(env);
  if (!key) return fallbackCatalog();
  try {
    const payload = await fetchWithDeadline(Promise.resolve().then(() => fetchCatalog(key)), maxWait);
    if (!Array.isArray(payload)) return fallbackCatalog();
    const unique = new Map<string, FinderScheduleLeague>();
    for (const raw of payload.slice(0, 1500)) {
      if (!raw || typeof raw !== 'object') continue;
      const row = raw as Record<string, unknown>;
      if (!leagueKey(row.key) || row.active !== true || row.has_outrights === true || unique.has(row.key)) continue;
      const alias = catalogAliases.get(row.key);
      if (alias) {
        unique.set(row.key, { ...alias });
      } else {
        const countryPrefix = row.key.slice('soccer_'.length).split('_')[0];
        const title = teamLabel(row.title);
        if (!title) continue;
        const country = Object.hasOwn(countryNames, countryPrefix) ? countryNames[countryPrefix]
          : row.key === 'soccer_spl' ? 'Scotland' : row.key === 'soccer_mls' ? 'United States' : undefined;
        unique.set(row.key, { key: row.key, slug: `odds-${row.key.slice('soccer_'.length).replaceAll('_', '-')}`, name: title, ...(country ? { country } : {}) });
      }
    }
    return unique.size ? [...unique.values()] : fallbackCatalog();
  } catch {
    return fallbackCatalog();
  }
}

export type FinderScheduleRow = {
  date: string; time: string; league: string; home: string; away: string;
};
export type FinderSchedule = { rows: FinderScheduleRow[]; total: number };
const empty = (): FinderSchedule => ({ rows: [], total: 0 });
const pageSize = 30;
export const usesFinderStats = (filters: FinderFilters) =>
  filters.form !== null || filters.over25 !== null || filters.btts !== null || filters.comeBacks !== null;

const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Belgrade', hour: '2-digit', minute: '2-digit' });
const teamLabel = (value: unknown) => typeof value === 'string' && value.length <= 100
  && /^[\p{L}\p{M}\p{N} .’'&()+/,:–-]+$/u.test(value) ? value.trim() : '';
const nameKey = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const clubKey = (value: string, league: string) => nameKey(
  (league.startsWith('england-') ? englishClubName(value) : value).replace(/\b(fc|cf|afc|sc)\b/gi, ''),
);
const fixtureKey = (league: string, home: string, away: string) => {
  const homeKey = clubKey(home, league), awayKey = clubKey(away, league);
  return homeKey && awayKey && homeKey !== awayKey ? `${league}:${homeKey}:${awayKey}` : null;
};

function selectFixtures(payload: unknown, league: FinderScheduleLeague, filters: FinderFilters, now: Date) {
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
    const key = fixtureKey(canonicalHistoricalLeague(league.slug), home, away);
    if (!key || (search && !nameKey(`${home} ${away}`).includes(search))) return [];
    const date = localDate(kickoff);
    if (date < filters.from || date > filters.to) return [];
    return [{ key, kickoff: kickoff.getTime(),
      row: { date, time: timeFormat.format(kickoff), league: league.name, home, away } }];
  });
}

const fetchFixtures = (league: FinderScheduleLeague, key: string) => {
  const url = new URL(`https://api.the-odds-api.com/v4/sports/${league.key}/events/`);
  url.searchParams.set('apiKey', key);
  return cachedSportsJson(url, {}, 10 * 60_000);
};

// Presentation-only fallback: no raw event IDs, prices, response bodies, statistics or storage.
export async function loadFinderSchedule(filters: FinderFilters, now: Date, {
  env = process.env, fetchLeague = fetchFixtures, maxWait, catalog = finderScheduleLeagues, excludeLeagueSlugs, knownFixtures = [],
}: {
  env?: NodeJS.ProcessEnv; fetchLeague?: (league: FinderScheduleLeague, key: string) => Promise<unknown>; maxWait?: number;
  catalog?: readonly FinderScheduleLeague[];
  excludeLeagueSlugs?: ReadonlySet<string>;
  knownFixtures?: readonly Pick<PublicMatch, 'league' | 'date' | 'homeTeam' | 'awayTeam'>[];
} = {}): Promise<FinderSchedule> {
  const key = availableKey(env);
  if (!key || usesFinderStats(filters)) return empty();
  const candidates = [...new Map(catalog.filter(league => leagueKey(league.key)).map(league => [league.key, league])).values()];
  const leagues = filters.league ? candidates.filter(league => filters.league === canonicalHistoricalLeague(league.slug)).slice(0, 1)
    : candidates.filter(league => !excludeLeagueSlugs?.has(canonicalHistoricalLeague(league.slug))).sort((a, b) => (overviewPriority.get(a.key) ?? 100) - (overviewPriority.get(b.key) ?? 100)
      || a.name.localeCompare(b.name) || a.key.localeCompare(b.key)).slice(0, overviewLimit);
  const completed: ReturnType<typeof selectFixtures> = [];
  const inFlight = leagues.map(league => Promise.resolve().then(() => fetchLeague(league, key))
    .then(payload => { completed.push(...selectFixtures(payload, league, filters, now)); }).catch(() => undefined));
  // One slow league must not block results received from the others. A cold overview
  // with eight competitions needs enough time for the shared paced provider queue.
  await fetchWithDeadline(Promise.all(inFlight), maxWait ?? (leagues.length > 4 ? 4400 : 2800));
  const ordered = [...completed].sort((a, b) => a.kickoff - b.kickoff || a.key.localeCompare(b.key));
  const unique = new Map<string, typeof ordered[number] | null>();
  for (const item of ordered) {
    if (!unique.has(item.key)) unique.set(item.key, item);
    else if (unique.get(item.key)?.kickoff !== item.kickoff) unique.set(item.key, null);
  }
  const represented = new Set(knownFixtures.flatMap(match => {
    const key = fixtureKey(match.league.slug, match.homeTeam, match.awayTeam);
    return key ? [`${key}:${match.date}`] : [];
  }));
  const distinct = [...unique.values()].flatMap(item => item && !represented.has(`${item.key}:${item.row.date}`) ? [item] : []);
  return { rows: distinct.slice(filters.offset, filters.offset + pageSize).map(item => item.row), total: distinct.length };
}
