import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicFootballHandler } from '../server/publicFootball/http.ts';
import { parseFinderFilters } from '../server/publicFootball/model.ts';
import { loadFinderSchedule } from '../server/publicFootball/finderSchedule.ts';
import { snapshotFromMatches } from '../server/publicFootball/store.ts';

const now = new Date('2026-12-04T18:00:00Z');
const fake = (overrides: Record<string, unknown> = {}) => ({
  id: 'secret-upstream-id', sport_key: 'soccer_epl', commence_time: '2026-12-04T23:30:00Z',
  home_team: 'Synthetic North FC', away_team: 'Synthetic South', hidden: 'excess payload', ...overrides,
});
const filter = (search: string = '') => parseFinderFilters(new URLSearchParams(search), now);
const env = { ODDS_API_KEY: 'mock-authorization' };

test('schedule-only rows use Belgrade dates; no odds, raw identifiers, stale or invalid data, or duplicates', async () => {
  let calls = 0;
  const load = async () => { calls++; return [
    fake(), fake(), fake({ home_team: 'Other & FC', away_team: 'Known Club', commence_time: '2026-12-05T13:30:00Z' }),
    fake({ sport_key: 'other_sport' }), fake({ home_team: 'Past Club', commence_time: '2026-12-04T17:59:00Z' }),
    fake({ home_team: 'Impossible Date', commence_time: '2026-11-31T18:45:00Z' }),
    fake({ home_team: 'Suspicious', away_team: 'Conflicting', commence_time: '2026-12-05T18:30:00Z' }),
    fake({ home_team: 'Suspicious', away_team: 'Conflicting', commence_time: '2026-12-05T20:30:00Z' }),
  ]; };
  const result = await loadFinderSchedule(filter('from=2026-12-05&to=2026-12-05&league=england-premier-league'), now,
    { env, fetchLeague: load });
  assert.equal(calls, 1);
  assert.equal(result.total, 2);
  assert.deepEqual(result.rows[0], { date: '2026-12-05', time: '00:30', league: 'Premier League', home: 'Synthetic North FC', away: 'Synthetic South' });
  assert.doesNotMatch(JSON.stringify(result), /excess payload|secret-upstream-id|mock-authorization|odds/i);
  assert.equal((await loadFinderSchedule(filter('from=2026-12-04&to=2026-12-04&league=england-premier-league'), now, { env, fetchLeague: load })).total, 0);
  assert.equal((await loadFinderSchedule(filter('search=synthetic&league=england-premier-league'), now, { env, fetchLeague: load })).total, 1);
});

test('unsupported leagues and statistical filters do not contact the schedule source', async () => {
  let calls = 0;
  const fetchLeague = async () => { calls++; return []; };
  for (const search of ['league=england-national-league', 'form=0', 'over25=60', 'btts=0', 'comebacks=1']) {
    assert.equal((await loadFinderSchedule(filter(search), now, { env, fetchLeague })).total, 0);
  }
  await loadFinderSchedule(filter(), now, { env: {}, fetchLeague });
  await loadFinderSchedule(filter(), now, { env: { ...env, PUBLIC_MATCH_FINDER_SCHEDULE_ENABLED: 'false' }, fetchLeague });
  assert.equal(calls, 0);
});

test('partial schedule survives slow or failed leagues and caps upstream scope', async () => {
  const seen: string[] = [];
  const schedule = await loadFinderSchedule(filter(), now, { env, maxWait: 25, fetchLeague: async league => {
    seen.push(league.key);
    if (league.key === 'soccer_epl') return [fake()];
    if (league.key === 'soccer_efl_champ') return new Promise(() => {});
    throw new Error('internal diagnostic not public');
  } });
  assert.equal(seen.length, 4);
  assert.equal(schedule.total, 1);
});

test('fallback exists only in finder HTML and never presents unsupported analysis', async () => {
  const snapshot = snapshotFromMatches([], now);
  let called = 0;
  const handler = createPublicFootballHandler(async () => snapshot, () => now, async (filters, at) => {
    called++;
    return loadFinderSchedule(filters, at, { env, fetchLeague: async () => [fake()] });
  }, async () => [], () => []);
  const call = async (url: string) => {
    const response = { statusCode: 200, body: '', headers: {} as Record<string, string>,
      setHeader(name: string, value: string) { this.headers[name] = value; }, end(body = '') { this.body = body; } };
    await handler({ url, method: 'GET', headers: {} } as any, response as any);
    return response;
  };
  const html = await call('/match-finder?league=england-premier-league');
  assert.equal(html.statusCode, 200);
  assert.match(html.body, /Synthetic North FC/);
  assert.match(html.body, /The Odds API/);
  assert.match(html.body, /1 u izabranom periodu/);
  assert.doesNotMatch(html.body, /secret-upstream-id|mock-authorization|excess payload/);
  assert.equal(html.headers['Cache-Control'], 'public, max-age=0, s-maxage=90, stale-while-revalidate=30');
  for (const url of ['/api/football-analytics?public=1&action=finder', '/fudbal', '/match-finder?form=0']) {
    assert.doesNotMatch((await call(url)).body, /Synthetic North FC|The Odds API/);
  }
  assert.equal(called, 1);
});
