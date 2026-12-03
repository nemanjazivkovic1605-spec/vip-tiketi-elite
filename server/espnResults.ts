import { cachedSportsJson, matchesResultFixture, type ResultFixtureLookup } from './freeFootballFeeds.js';
import { validDate } from './sportsApi.js';

const leagues = new Map<string, string>([
  ['epl', 'eng.1'], ['premier league', 'eng.1'], ['english premier league', 'eng.1'],
  ['championship', 'eng.2'], ['efl championship', 'eng.2'],
  ['league 1', 'eng.3'], ['league one', 'eng.3'], ['efl league one', 'eng.3'],
  ['league 2', 'eng.4'], ['league two', 'eng.4'], ['efl league two', 'eng.4'],
  ['la liga', 'esp.1'], ['laliga', 'esp.1'], ['laliga ea sports', 'esp.1'],
  ['serie a', 'ita.1'], ['serie a enilive', 'ita.1'],
  ['bundesliga', 'ger.1'], ['1. bundesliga', 'ger.1'], ['2. bundesliga', 'ger.2'],
  ['ligue 1', 'fra.1'], ['eredivisie', 'ned.1'],
]);

type Competitor = { homeAway?: string; team?: { displayName?: string }; score?: string };
type Competition = {
  date?: string;
  competitors?: Competitor[];
  status?: { type?: { name?: string; completed?: boolean } };
};

export async function findEspnResult(lookup: ResultFixtureLookup) {
  const league = lookup.league?.trim().toLowerCase().replace(/\s+-\s+(?:england|spain|italy|germany|france|netherlands)$/, '') || '';
  const leagueId = leagues.get(league);
  if (!leagueId || !validDate(lookup.date) || !lookup.kickoffAt) return null;
  const kickoff = new Date(lookup.kickoffAt);
  if (!Number.isFinite(kickoff.getTime())) return null;
  const day = kickoff.toISOString().slice(0, 10).replace(/-/g, '');
  const url = new URL(`https://site.api.espn.com/apis/site/v2/sports/soccer/${leagueId}/scoreboard`);
  url.searchParams.set('dates', day);
  const data: { events?: { competitions?: Competition[] }[] } = await cachedSportsJson(
    url, { Accept: 'application/json' }, 2 * 60_000, { useDefaultUserAgent: true },
  );
  const candidates = (Array.isArray(data.events) ? data.events : []).flatMap(event =>
    Array.isArray(event.competitions) ? event.competitions : [],
  ).flatMap(match => {
    if (match.status?.type?.name !== 'STATUS_FULL_TIME' || match.status.type.completed !== true || !Array.isArray(match.competitors)) return [];
    const home = match.competitors.find(team => team.homeAway === 'home');
    const away = match.competitors.find(team => team.homeAway === 'away');
    if (!home?.team?.displayName || !away?.team?.displayName
      || !/^\d+$/.test(home.score ?? '') || !/^\d+$/.test(away.score ?? '')) return [];
    return [{
      fixture: { date: match.date, status: { short: 'FT' } },
      teams: { home: { name: home.team.displayName }, away: { name: away.team.displayName } },
      score: { fulltime: { home: Number(home.score), away: Number(away.score) } },
    }];
  }).filter(match => matchesResultFixture(lookup, match));
  return candidates.length === 1 ? candidates[0] : null;
}
