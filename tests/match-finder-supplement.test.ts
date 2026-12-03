import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicFootballHandler } from '../server/publicFootball/http.ts';
import { loadFinderSchedule } from '../server/publicFootball/finderSchedule.ts';
import { parseFinderFilters } from '../server/publicFootball/model.ts';
import { snapshotFromMatches } from '../server/publicFootball/store.ts';
import type { PublicMatch } from '../src/types/publicFootball.ts';

const now = new Date('2026-12-04T18:00:00Z');
const env = { ODDS_API_KEY: 'fixture-test-token' };
const league = { slug: 'england-premier-league', name: 'Premier League', country: 'England' };
const verified: PublicMatch = {
  id: 'd'.repeat(32), league, season: '2026/27', date: '2026-12-05', time: '00:30',
  kickoffAt: '2026-12-04T23:30:00Z', homeTeam: 'Manchester United', awayTeam: 'Tottenham Hotspur',
  status: 'scheduled', ht: { home: null, away: null }, ft: { home: null, away: null },
  checkedAt: now.toISOString(), sources: ['openfootball'],
};
const copy = { id: 'upstream-private-id', sport_key: 'soccer_epl', commence_time: '2026-12-04T23:30:00Z',
  home_team: 'Man Utd FC', away_team: 'Spurs' };
const additional = { ...copy, commence_time: '2026-12-05T16:00:00Z',
  home_team: 'Synthetic Extra Home', away_team: 'Synthetic Extra Away' };

test('an already represented league keeps verified rows and fills only missing HTML fixtures', async () => {
  const snapshot = snapshotFromMatches([verified], now);
  let requests = 0;
  const handler = createPublicFootballHandler(async () => snapshot, () => now,
    (filters, at, options) => loadFinderSchedule(filters, at, { ...options, env,
      fetchLeague: async () => { requests++; return [copy, additional]; },
    }), async () => [], () => []);
  const call = async (url: string) => {
    const response = { statusCode: 200, body: '', setHeader() {}, end(body = '') { this.body = body; } };
    await handler({ method: 'GET', url, headers: {} } as any, response as any);
    assert.equal(response.statusCode, 200, url);
    return response.body;
  };
  const query = 'league=england-premier-league&from=2026-12-05&to=2026-12-05';
  const html = await call(`/match-finder?${query}`);
  assert.equal(requests, 1);
  assert.match(html, /Manchester United/);
  assert.match(html, /Dodatni raspored.*?Synthetic Extra Home/s);
  assert.doesNotMatch(html, /Man Utd FC|fixture-test-token|upstream-private-id/);
  assert.doesNotMatch(await call(`/match-finder?${query}&form=0`), /Synthetic Extra Home/);
  const api = await call(`/api/football-analytics?public=1&action=finder&${query}`);
  assert.doesNotMatch(api, /Synthetic Extra Home|upstream-private-id/);
  assert.equal(requests, 1);
  assert.deepEqual(snapshot.matches, [verified]);
});

test('subtracting verified fixtures precedes pagination and is confined to the same league and Belgrade date', async () => {
  const filters = parseFinderFilters(new URLSearchParams({ league: league.slug, offset: '30' }), now);
  const payload = [copy, ...Array.from({ length: 31 }, (_, i) => ({
    ...additional, home_team: `Synthetic Extra Home ${String(i).padStart(2, '0')}`,
  }))];
  const schedule = await loadFinderSchedule(filters, now, {
    env, fetchLeague: async () => payload,
    knownFixtures: [
      verified,
      { ...verified, date: '2026-12-04', homeTeam: payload[1].home_team, awayTeam: additional.away_team },
      { ...verified, league: { ...league, slug: 'england-championship' },
        homeTeam: payload[2].home_team, awayTeam: additional.away_team },
    ],
  });
  assert.equal(schedule.total, 31);
  assert.equal(schedule.rows.length, 1);
  assert.equal(schedule.rows[0].home, 'Synthetic Extra Home 30');
});

test('both 3. Liga selections share verified fixtures and suppress provider duplicates', async () => {
  const third = { slug: 'germany-3-liga', name: '3. Liga', country: 'Germany' };
  const kept = { ...verified, league: third, homeTeam: 'München FC', awayTeam: 'Synthetic Dresden' };
  const snapshot = snapshotFromMatches([kept], now);
  const key = 'soccer_germany_liga3', alias = 'odds-germany-liga3';
  const catalog = [{ key, slug: alias, name: 'Germany Liga 3' }];
  const handler = createPublicFootballHandler(async () => snapshot, () => now,
    (filters, at, options) => loadFinderSchedule(filters, at, { ...options, env,
      fetchLeague: async option => {
        assert.equal(option.key, key);
        return [
          { ...copy, sport_key: key, home_team: 'Munchen', away_team: kept.awayTeam },
          { ...additional, sport_key: key },
        ];
      },
    }), async () => catalog, () => []);
  for (const value of [third.slug, alias]) {
    const response = { statusCode: 200, body: '', setHeader() {}, end(body = '') { this.body = body; } };
    await handler({ method: 'GET', url: `/match-finder?league=${value}`, headers: {} } as any, response as any);
    assert.equal(response.statusCode, 200);
    assert.match(response.body, /München FC|München/);
    assert.match(response.body, /Synthetic Extra Home/);
    assert.doesNotMatch(response.body, />Munchen /);
    for (const choice of [third.slug, alias]) assert.match(response.body, new RegExp(`<option value="${choice}"`));
    assert.match(response.body, new RegExp(`<option value="${value}" selected=""`));
    assert.match(response.body, new RegExp(`<a[^>]+href="/match-finder\\?[^"]*league=${value}"[^>]*>Sutra</a>`));
  }
});
