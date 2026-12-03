import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicFootballHandler } from '../server/publicFootball/http.ts';
import { loadFinderSchedule, loadFinderScheduleCatalog } from '../server/publicFootball/finderSchedule.ts';
import { snapshotFromMatches } from '../server/publicFootball/store.ts';

const at = new Date('2026-12-04T15:00:00Z');
const env = { ODDS_API_KEY: 'catalog-test-token' };
const italianCup = { key: 'soccer_italy_coppa_italia', title: 'Coppa Italia', active: true, has_outrights: false };
const spanishCup = { key: 'soccer_spain_copa_del_rey', title: 'Copa del Rey', active: true, has_outrights: false };
const premier = { key: 'soccer_epl', title: 'Premier League', active: true, has_outrights: false };
const setup = (payload: unknown) => {
  const requested: string[] = [];
  const handler = createPublicFootballHandler(async () => snapshotFromMatches([], at), () => at,
    (filters, now, options) => loadFinderSchedule(filters, now, {
      ...options, env, fetchLeague: async (league) => {
        requested.push(league.key);
        return [{ sport_key: league.key, commence_time: '2026-12-05T17:00:00Z',
          home_team: 'Synthetic Fixture Home', away_team: 'Synthetic Fixture Away' }];
      },
    }),
    () => loadFinderScheduleCatalog({ env, fetchCatalog: async () => payload }), () => [],
  );
  const call = async (query = '') => {
    const response = { statusCode: 200, body: '', setHeader() {}, end(body = '') { this.body = body; } };
    await handler({ method: 'GET', url: `/match-finder${query}`, headers: {} } as any, response as any);
    assert.equal(response.statusCode, 200);
    return response.body;
  };
  return { requested, call };
};
const slugs = (html: string) => [...(html.match(/<select name="league">([\s\S]*?)<\/select>/)?.[1] ?? '')
  .matchAll(/<option value="([^"]+)"/g)].map(([, value]) => value);

test('all 43 advertised options remain even if seasonal providers disappear or catalog is unavailable', async () => {
  const current = setup([premier, italianCup, spanishCup]);
  const seasonal = setup([premier, { ...italianCup, active: false }]);
  const offline = setup(null);
  const counts = await Promise.all([current, seasonal, offline].map(async ({ call }) =>
    slugs(await call('?league=spain-la-liga&comebacks=0&search=Real'))));
  for (const rows of counts) {
    assert.equal(rows.length, 43);
    assert.equal(new Set(rows).size, 43);
    assert.ok(rows.includes('odds-italy-coppa-italia'));
    assert.ok(rows.includes('odds-spain-copa-del-rey'));
    assert.ok(rows.includes('germany-3-liga'));
    assert.ok(rows.includes('odds-germany-liga3'));
  }
  assert.deepEqual(counts[0].toSorted(), counts[1].toSorted());
  assert.deepEqual(counts[0].toSorted(), counts[2].toSorted());
  assert.deepEqual(seasonal.requested, []);
});

test('inactive baseline entries alone never fetch fixtures, and live catalog may add a competition', async () => {
  const inactive = setup([premier, { ...italianCup, active: false }]);
  const saved = await inactive.call('?league=odds-italy-coppa-italia');
  assert.match(saved, /value="odds-italy-coppa-italia" selected=""/);
  assert.doesNotMatch(saved, /Synthetic Fixture Home/);
  assert.deepEqual(inactive.requested, []);
  const active = setup([premier, italianCup, { ...italianCup, key:'soccer_synthetic_new', title:'Synthetic New League' }]);
  const rendered = await active.call('?league=odds-italy-coppa-italia');
  assert.equal(slugs(rendered).length, 44);
  assert.match(rendered, /Synthetic Fixture Home/);
  assert.deepEqual(active.requested, ['soccer_italy_coppa_italia']);
});
