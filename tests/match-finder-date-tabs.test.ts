import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicFootballHandler } from '../server/publicFootball/http.ts';
import { snapshotFromMatches } from '../server/publicFootball/store.ts';

// 00:15 on December 4 in Serbia, but still December 3 in UTC.
const now = new Date('2026-12-03T23:15:00Z');
const catalog = Array.from({ length: 43 }, (_, i) => ({
  key: `soccer_test_${i}`, slug: `odds-test-${i}`, name: `Test league ${i}`,
}));
const handler = createPublicFootballHandler(
  async () => snapshotFromMatches([], now), () => now,
  async () => ({ rows: [], total: 0 }), async () => catalog, () => [],
);
const call = async (url: string) => {
  const response = { statusCode: 200, body: '',
    setHeader() {}, end(body = '') { this.body = body; } };
  await handler({ url, method: 'GET', headers: {} } as any, response as any);
  return response;
};
const tabs = (html: string) => {
  const nav = html.match(/<nav[^>]*aria-label="Izbor dana"[^>]*>(.*?)<\/nav>/)?.[1] ?? '';
  return [...nav.matchAll(/href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(([, href, label]) =>
    [label, new URL(href.replaceAll('&amp;', '&'), 'https://eliteviptips.com')] as const);
};

test('changing a Match Finder date keeps all active filters and resets both pages', async () => {
  const filters = { league: 'odds-test-42', search: 'Čukarički & Voždovac', form: '0',
    over25: '45.5', btts: '0', comebacks: '0', sample: '5' };
  const params = new URLSearchParams({ ...filters,
    offset: '30', scheduleOffset: '60', other: 'not-a-filter',
  });
  const page = await call(`/match-finder?${params}`);
  assert.equal(page.statusCode, 200);
  assert.equal([...page.body.matchAll(/<option value="odds-test-\d+"/g)].length, 43);
  const links = tabs(page.body);
  assert.deepEqual(links.map(([label, url]) => [label, url.searchParams.get('from'), url.searchParams.get('to')]), [
    ['Danas', '2026-12-04', '2026-12-04'],
    ['Sutra', '2026-12-05', '2026-12-05'],
    ['Narednih 7 dana', '2026-12-04', '2026-12-10'],
  ]);
  for (const [, url] of links) {
    assert.equal(url.pathname, '/match-finder');
    assert.deepEqual(Object.fromEntries([...url.searchParams].filter(([key]) => key !== 'from' && key !== 'to')), filters);
    assert.equal((await call(url.pathname + url.search)).statusCode, 200);
  }
});

test('default Finder date tabs stay clean and the explicit reset clears all filters', async () => {
  const page = await call('/match-finder');
  const links = tabs(page.body);
  assert.equal(links.length, 3);
  for (const [, url] of links) assert.deepEqual([...url.searchParams.keys()], ['from', 'to']);
  assert.match(page.body, /href="\/match-finder">Resetuj<\/a>/);
});
