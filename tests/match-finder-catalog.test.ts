import assert from 'node:assert/strict';
import test from 'node:test';
import { finderScheduleLeagues, loadFinderSchedule, loadFinderScheduleCatalog } from '../server/publicFootball/finderSchedule.ts';
import { parseFinderFilters } from '../server/publicFootball/model.ts';

const env = { ODDS_API_KEY: 'catalog-test-key' };
const now = new Date('2026-12-04T18:00:00Z');
const catalogRow = (key: string, title: string, extras = {}) => ({ key, title, active: true, has_outrights: false, ...extras });
const england = finderScheduleLeagues.map(league => catalogRow(league.key, league.name));
const regional = [
  catalogRow('soccer_germany_bundesliga', 'Bundesliga - Germany'),
  catalogRow('soccer_germany_bundesliga2', 'Germany Bundesliga 2'),
  catalogRow('soccer_france_ligue_one', 'Ligue 1 – France'),
  catalogRow('soccer_spain_la_liga', 'La Liga – Spain'),
  catalogRow('soccer_italy_serie_a', 'Serie A – Italy'),
  catalogRow('soccer_uefa_champs_league', 'UEFA Champions League'),
];
const options = (payload: unknown) => ({ env, fetchCatalog: async () => payload });
const filters = (search = '') => parseFinderFilters(new URLSearchParams(search), now);

test('catalog accepts only active event-capable soccer leagues and preserves canonical options', async () => {
  const catalog = await loadFinderScheduleCatalog(options([
    ...england, ...regional, england[0],
    catalogRow('soccer_contract_only', 'Winner', { has_outrights: true }),
    catalogRow('soccer_out_of_season', 'Inactive', { active: false }),
    catalogRow('basketball_nba', 'Basketball'), catalogRow('soccer_any/event', 'Invalid Key'),
    catalogRow('soccer_untrusted_title', '<not a league name>'),
  ]));
  assert.equal(catalog.length, 10);
  assert.deepEqual(catalog.slice(0, 4), finderScheduleLeagues);
  assert.deepEqual(catalog.find(league => league.key === 'soccer_germany_bundesliga2'), {
    key: 'soccer_germany_bundesliga2', slug: 'germany-2-bundesliga', name: '2. Bundesliga', country: 'Germany',
  });
  assert.equal(catalog.find(league => league.key === 'soccer_france_ligue_one')?.country, 'France');
  assert.equal(catalog.find(league => league.key === 'soccer_uefa_champs_league')?.country, undefined);
  assert.doesNotMatch(JSON.stringify(catalog), /catalog-test-key|basketball|Contract|Inactive|Invalid Key|not a league name/);
});

test('catalog reuses the existing bounded HTTP cache and uses the free sports endpoint only', async () => {
  const original = globalThis.fetch;
  const requests: URL[] = [];
  globalThis.fetch = async target => {
    requests.push(new URL(String(target)));
    return Response.json(england);
  };
  try {
    assert.deepEqual(await loadFinderScheduleCatalog({ env }), finderScheduleLeagues);
    assert.deepEqual(await loadFinderScheduleCatalog({ env }), finderScheduleLeagues);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].origin, 'https://api.the-odds-api.com');
    assert.equal(requests[0].pathname, '/v4/sports/');
  } finally { globalThis.fetch = original; }
});

test('legacy leagues remain selectable when catalog times out or is unavailable', async () => {
  assert.deepEqual(await loadFinderScheduleCatalog({ env: {}, fetchCatalog: async () => { throw new Error('must not call'); } }), finderScheduleLeagues);
  assert.deepEqual(await loadFinderScheduleCatalog({ env, fetchCatalog: async () => ({ error: 'anonymous upstream' }) }), finderScheduleLeagues);
  assert.deepEqual(await loadFinderScheduleCatalog({ env, maxWait: 5, fetchCatalog: () => new Promise(() => {}) }), finderScheduleLeagues);
});

test('every catalog league is individually selectable, but overview is bounded and protects existing rows', async () => {
  const leagues = await loadFinderScheduleCatalog(options([
    ...england, ...regional, ...Array.from({ length: 60 }, (_, i) => catalogRow(`soccer_regional_${i}`, `Regional League ${i}`)),
  ]));
  assert.equal(leagues.length, 70);
  const calls: string[] = [];
  const fetchLeague = async ({ key }: { key: string }) => {
    calls.push(key);
    return [{ sport_key: key, commence_time: '2026-12-05T19:00:00Z', home_team: 'Борац', away_team: 'Железник' }];
  };
  const excludeLeagueSlugs = new Set(['england-premier-league', 'germany-bundesliga']);
  const settings = { env, catalog: leagues, fetchLeague, excludeLeagueSlugs };
  const result = await loadFinderSchedule(filters(), now, settings);
  assert.equal(result.total, 8);
  assert.equal(calls.length, 8);
  assert.ok(calls.includes('soccer_uefa_champs_league'));
  assert.ok(!calls.includes('soccer_epl') && !calls.includes('soccer_germany_bundesliga'));
  calls.length = 0;
  const selected = await loadFinderSchedule(filters('league=odds-regional-59&search=борац'), now, settings);
  assert.deepEqual(calls, ['soccer_regional_59']);
  assert.deepEqual(selected.rows.map(row => [row.league, row.home]), [['Regional League 59', 'Борац']]);
  calls.length = 0;
  await loadFinderSchedule(filters('league=england-premier-league'), now, settings);
  assert.deepEqual(calls, ['soccer_epl']);
  calls.length = 0;
  await loadFinderSchedule(filters('league=odd-unverified'), now, settings);
  assert.deepEqual(calls, []);
});
