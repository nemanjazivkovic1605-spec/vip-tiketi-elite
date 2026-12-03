import test from 'node:test';
import assert from 'node:assert/strict';
import { mapOpenLigaMatch, mapSportsDbEvent, mapFootballDataMatch, cachedSportsJson, teamKey, findFreeFixture } from '../server/freeFootballFeeds.ts';
import { loadIndependentOdds, mapVerifiedOdds, oddsSportForFixture } from '../server/oddsProvider.ts';
import { getSportsKey } from '../server/sportsApi.ts';
import { resultQueueCursor } from '../server/resultsQueue.ts';
import { resolveFootballData } from '../server/footballData.ts';
import { resolveFixtureForResult } from '../server/worldCupAutomation.ts';
import { findEspnResult } from '../server/espnResults.ts';
import { clearSportsDataCache, MAX_SPORTS_CACHE_ENTRIES, resolveSportsDataWithProviders } from '../src/services/sportsData/sportsDataProvider.ts';

const fixture = mapOpenLigaMatch({ matchID: 12, matchDateTimeUTC: '2099-11-10T19:00:00Z', leagueName: '1. Bundesliga', leagueShortcut: 'bl1',
  team1: { teamName: 'Bayern Munich' }, team2: { teamName: 'Borussia Dortmund' }, matchIsFinished: false, matchResults: [] })!;
const now = new Date('2099-11-10T10:00:00Z');
const event = { sport_key: 'soccer_germany_bundesliga', commence_time: fixture.fixture.date, home_team: 'Bayern Munich', away_team: 'Borussia Dortmund',
  bookmakers: [{ title: 'Real price source', last_update: now.toISOString(), markets: [{ key: 'totals', outcomes: [{ name: 'Over', point: 2.5, price: 1.85 }] }] }] };

test('free result sources keep regular-time scores, do not infer full time from a score', () => {
  assert.equal(mapSportsDbEvent({ idEvent: '1', strHomeTeam: 'Home', strAwayTeam: 'Away', strLeague: 'League', strTimestamp: '2099-11-10T10:00:00Z', intHomeScore: '2', intAwayScore: '1' })!.fixture.status.short, 'TBD');
  assert.equal(mapOpenLigaMatch({ matchID: 1, matchDateTimeUTC: '2099-11-10T19:00:00Z', leagueName: 'League', team1: { teamName: 'Home' }, team2: { teamName: 'Away' },
    matchIsFinished: true, matchResults: [{ resultTypeID: 1, pointsTeam1: 1, pointsTeam2: 0 }] })!.fixture.status.short, 'TBD');
  const item = mapFootballDataMatch({ id: 2, utcDate: '2099-11-10T19:00:00Z', status: 'FINISHED', competition: { name: 'Cup' }, homeTeam: { name: 'Home' }, awayTeam: { name: 'Away' },
    score: { duration: 'EXTRA_TIME', fullTime: { home: 3, away: 1 }, regularTime: { home: 1, away: 1 } } })!;
  assert.deepEqual(item.score.fulltime, { home: 1, away: 1 });
  assert.notEqual(fixture.fixture.id, 12, 'namespaced identity avoids collisions with API-Football fixture IDs');
});

test('odds are joined only to the same teams, sport and kickoff, never inferred', () => {
  assert.equal(mapVerifiedOdds(fixture, [event], event.sport_key, now)[0].bookmakers[0].bets[0].values[0].odd, '1.85');
  for (const changed of [{ away_team: 'Borussia Dortmund U21' }, { home_team: 'Bayern Munich Women' }, { commence_time: '2099-11-11T19:00:00Z' }, { sport_key: 'other' }]) {
    assert.deepEqual(mapVerifiedOdds(fixture, [{ ...event, ...changed }], event.sport_key, now), []);
  }
  assert.deepEqual(mapVerifiedOdds(fixture, [event, event], event.sport_key, now), []);
  assert.deepEqual(mapVerifiedOdds(fixture, [event], event.sport_key, new Date('2099-11-11T10:00:00Z')), []);
  assert.equal(oddsSportForFixture(fixture), event.sport_key);
  assert.equal(oddsSportForFixture({ ...fixture, league: { id: 2, name: '2. Bundesliga' } }), 'soccer_germany_bundesliga2');
  assert.equal(oddsSportForFixture({ ...fixture, league: { id: 2, name: 'Bundesliga 2' } }), 'soccer_germany_bundesliga2');
  assert.equal(oddsSportForFixture({ ...fixture, league: { id: 1, name: '1. Fussball-Bundesliga 2026/2027' } }), 'soccer_germany_bundesliga');
  assert.equal(oddsSportForFixture({ ...fixture, league: { id: 1, name: 'Bundesliga 2026' } }), 'soccer_germany_bundesliga');
  assert.equal(oddsSportForFixture({ ...fixture, league: { id: 3, name: 'Premier League', country: 'Bhutan' } }), null);
  assert.notEqual(teamKey('Australia U19'), teamKey('Australia'));
});

test('missing odds key makes no upstream request and suspended sports accounts can be disabled', async () => {
  const previous = process.env.ODDS_API_KEY, enabled = process.env.API_FOOTBALL_ENABLED;
  delete process.env.ODDS_API_KEY;
  process.env.API_FOOTBALL_ENABLED = 'false';
  try {
    const result = await loadIndependentOdds([fixture], now);
    assert.equal(result.odds.length, 0);
    assert.match(result.warning!, /ODDS_API_KEY/);
    assert.equal(getSportsKey(), '');
  } finally {
    if (previous !== undefined) process.env.ODDS_API_KEY = previous;
    if (enabled === undefined) delete process.env.API_FOOTBALL_ENABLED; else process.env.API_FOOTBALL_ENABLED = enabled;
  }
});

test('free feed cache coalesces repeated requests without Firestore writes', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({ events: [] })); };
  try {
    const url = new URL('https://www.thesportsdb.com/api/v1/json/123/test-cache');
    await Promise.all([cachedSportsJson(url), cachedSportsJson(url)]);
    await cachedSportsJson(url);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});

test('sports enrichment cache is bounded and retains recently used entries', async () => {
  clearSportsDataCache();
  const calls = new Map<string, number>();
  const provider = { id: 'test', endpointLabel: 'isolated', getEnrichedStats: async (lookup: { homeTeam: string }) => {
    calls.set(lookup.homeTeam, (calls.get(lookup.homeTeam) || 0) + 1);
    return { provider: 'test', standings: [{ team: lookup.homeTeam }] };
  } };
  const lookup = (index: number) => ({ homeTeam: `Home ${index}`, awayTeam: 'Away', date: '2026-11-29' });
  try {
    for (let index = 0; index < MAX_SPORTS_CACHE_ENTRIES; index++) {
      await resolveSportsDataWithProviders(lookup(index), [provider]);
    }
    await resolveSportsDataWithProviders(lookup(0), [provider]);
    await resolveSportsDataWithProviders(lookup(MAX_SPORTS_CACHE_ENTRIES), [provider]);

    assert.equal((await resolveSportsDataWithProviders(lookup(0), [provider])).fromCache, true);
    assert.equal((await resolveSportsDataWithProviders(lookup(2), [provider])).fromCache, true);
    assert.equal((await resolveSportsDataWithProviders(lookup(1), [provider])).fromCache, false);
    assert.equal(calls.get('Home 0'), 1);
    assert.equal(calls.get('Home 1'), 2);
  } finally {
    clearSportsDataCache();
  }
});

test('result pagination does not skip the second half of a due window or a timed-out batch', () => {
  const ids = Array.from({ length: 60 }, (_, index) => String(index).padStart(3, '0'));
  assert.equal(resultQueueCursor(ids, ids, ids[29]), ids[29]);
  assert.equal(resultQueueCursor(ids, ids, ids[4]), ids[4]);
  assert.equal(resultQueueCursor(ids, ids.slice(0, 20), ids[19]), ids[59]);
  assert.equal(resultQueueCursor(ids.slice(0, 3), ids.slice(0, 3), ids[2]), '');
});

test('an empty successful fixture response falls through to another real match source', async () => {
  const original = globalThis.fetch, enabled = process.env.API_FOOTBALL_ENABLED, key = process.env.FOOTBALL_DATA_API_KEY;
  process.env.API_FOOTBALL_ENABLED = 'false';
  process.env.FOOTBALL_DATA_API_KEY = 'test-only-no-real-credential';
  globalThis.fetch = async (input) => {
    const url = String(input);
    return new Response(JSON.stringify(url.includes('football-data.org') ? { matches: [] } : url.includes('thesportsdb.com') ? { events: [{
      idEvent: '42', strHomeTeam: 'Home', strAwayTeam: 'Away', strLeague: 'League', strTimestamp: '2098-11-10T19:00:00Z', strStatus: 'NS',
    }] } : []));
  };
  try {
    const result = await resolveFootballData('/matches', { dateFrom: '2098-11-10', dateTo: '2098-11-10' });
    assert.equal(result.matches.length, 1);
    assert.equal(result.matches[0].source, 'TheSportsDB');
  } finally {
    globalThis.fetch = original;
    if (enabled === undefined) delete process.env.API_FOOTBALL_ENABLED; else process.env.API_FOOTBALL_ENABLED = enabled;
    if (key === undefined) delete process.env.FOOTBALL_DATA_API_KEY; else process.env.FOOTBALL_DATA_API_KEY = key;
  }
});

test('result lookup prefers a verified score to a stale fixture copy and falls back by date for non-native IDs', async () => {
  const original = globalThis.fetch;
  const keys = ['API_FOOTBALL_ENABLED', 'PRODUCT_API_FOOTBALL_ENABLED', 'API_FOOTBALL_KEY', 'FOOTBALL_DATA_API_KEY', 'SPORTS_API_INTERVAL_MS'];
  const settings = keys.map(key => [key, process.env[key]] as const);
  Object.assign(process.env, { API_FOOTBALL_ENABLED: 'false', PRODUCT_API_FOOTBALL_ENABLED: 'true',
    API_FOOTBALL_KEY: 'unit-result-backup', FOOTBALL_DATA_API_KEY: 'unit-stale-result', SPORTS_API_INTERVAL_MS: '0' });
  const date = '2096-11-14', kickoffAt = `${date}T19:00:00Z`;
  const lookup = { id: 'product-leg', source: 'the-odds-api', fixtureId: 'odds-only-id', date,
    homeTeam: 'Atalanta BC', awayTeam: 'Lecce', kickoffAt };
  const apiQueries: string[] = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === 'api.football-data.org') return Response.json({ matches: [{ id: 1, utcDate: kickoffAt, status: 'TIMED',
      competition: { id: 1, name: 'Serie A' }, homeTeam: { name: 'Atalanta BC' }, awayTeam: { name: 'Lecce' } }] });
    if (url.hostname === 'v3.football.api-sports.io') {
      apiQueries.push(url.search);
      return Response.json({ response: [{ fixture: { date: kickoffAt, status: { short: 'FT' } },
        teams: { home: { name: 'Atalanta' }, away: { name: 'Lecce' } }, goals: { home: 1, away: 0 } }] });
    }
    if (url.hostname.includes('thesportsdb')) return Response.json({ events: [{ idEvent: 2,
      strTimestamp: kickoffAt, strLeague: 'Serie A', strHomeTeam: 'Atalanta BC', strAwayTeam: 'Lecce',
      strStatus: 'Match Finished', intHomeScore: 1, intAwayScore: 0 }] });
    return Response.json([]);
  };
  try {
    assert.equal((await findFreeFixture(lookup))?.sourceProvider, 'TheSportsDB');
    assert.equal((await resolveFixtureForResult(lookup, false, true))?.provider, 'api-football');
    assert.equal(apiQueries.length, 1);
    assert.match(apiQueries[0], /date=2096-11-14/);
    assert.doesNotMatch(apiQueries[0], /odds-only-id/);
    assert.equal(await resolveFixtureForResult({ ...lookup, kickoffAt: `${date}T21:00:00Z` }, false, true), null);
  } finally {
    globalThis.fetch = original;
    for (const [key, value] of settings) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

test('ESPN fallback accepts a finished league match with known aliases but rejects ET and a different kickoff', async () => {
  const original = globalThis.fetch;
  const date = '2095-11-29', kickoffAt = `${date}T15:15:00Z`;
  const lookup = { date, kickoffAt, league: 'La Liga - Spain', homeTeam: 'Deportivo La Coruña', awayTeam: 'FC Barcelona' };
  const competitors = [
    { homeAway: 'away', team: { displayName: 'Barcelona' }, score: '5' },
    { homeAway: 'home', team: { displayName: 'Deportivo' }, score: '1' },
  ];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'site.api.espn.com');
    assert.equal(url.pathname, '/apis/site/v2/sports/soccer/esp.1/scoreboard');
    const requested = url.searchParams.get('dates');
    const extraTime = requested === '20951130';
    return Response.json({ events: [{ competitions: [{ date: extraTime ? '2095-11-30T15:15:00Z' : kickoffAt, competitors,
      status: { type: { name: extraTime ? 'STATUS_AFTER_EXTRA_TIME' : 'STATUS_FULL_TIME', completed: true } } }] }] });
  };
  try {
    assert.deepEqual((await findEspnResult(lookup))?.score.fulltime, { home: 1, away: 5 });
    assert.equal(await findEspnResult({ ...lookup, kickoffAt: `${date}T19:30:00Z` }), null);
    assert.equal(await findEspnResult({ ...lookup, homeTeam: 'Deportivo Women' }), null);
    assert.equal(await findEspnResult({ ...lookup, date: '2095-11-30', kickoffAt: '2095-11-30T15:15:00Z' }), null);
  } finally { globalThis.fetch = original; }
});
