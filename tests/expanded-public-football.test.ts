import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicFootballHandler } from '../server/publicFootball/http.ts';
import { snapshotFromMatches } from '../server/publicFootball/store.ts';
import { withOpenLigaResults } from '../server/publicFootball/withOpenLigaResults.ts';
import type { PublicMatch } from '../src/types/publicFootball.ts';

const now = new Date('2026-12-04T10:00:00Z');
const germany: PublicMatch = {
  id: 'a'.repeat(32), league: { slug: 'germany-bundesliga', name: 'Bundesliga', country: 'Germany' },
  season: '2026/27', date: '2026-12-02', time: '20:00', kickoffAt: '2026-12-02T19:00:00Z',
  homeTeam: 'Synthetic Berlin', awayTeam: 'Synthetic Cologne', status: 'finished',
  ht: { home: 0, away: 1 }, ft: { home: 2, away: 1 }, checkedAt: now.toISOString(), sources: ['openligadb'],
};
const upcoming: PublicMatch = { ...germany, id: 'b'.repeat(32), date: '2026-12-05', kickoffAt: '2026-12-05T18:00:00Z',
  homeTeam: 'Another Synthetic', ht: { home: null, away: null }, ft: { home: null, away: null }, status: 'scheduled' };
const existing: PublicMatch = { ...germany, id: 'c'.repeat(32), league: { slug: 'england-premier-league', name: 'Premier League', country: 'England' },
  homeTeam: 'Synthetic English', awayTeam: 'Another English', sources: ['openfootball'] };

test('open Germany results add score and form to attributed HTML without changing original snapshot or raw API', async () => {
  const source = snapshotFromMatches([existing], now);
  const catalog = [{ key: 'soccer_spain_la_liga', slug: 'odds-spain-la-liga', name: 'La Liga', country: 'Spain' }];
  let excluded: ReadonlySet<string> | undefined;
  const handler = createPublicFootballHandler(async () => source, () => now, async (_filters, _at, options) => {
    excluded = options?.excludeLeagueSlugs;
    return { rows: [{ date: '2026-12-05', time: '13:00', league: 'La Liga', home: 'Synthetic Spanish', away: 'Another Spanish' }], total: 1 };
  }, async () => catalog, async () => [germany, upcoming]);
  const call = async (url: string) => {
    const response = { statusCode: 200, body: '', setHeader() {}, end(body = '') { this.body = body; } };
    await handler({ method: 'GET', url, headers: {} } as any, response as any);
    assert.equal(response.statusCode, 200, url);
    return response.body;
  };
  const bundesliga = await call('/fudbal/lige/germany-bundesliga');
  assert.match(bundesliga, /Synthetic Berlin/);
  assert.match(bundesliga, /0\s*:\s*1/);
  assert.match(bundesliga, /2\s*:\s*1/);
  assert.match(bundesliga, /OpenLigaDB/);
  const finder = await call('/match-finder');
  assert.match(finder, /Dodatni raspored/);
  assert.match(finder, /odds-spain-la-liga/);
  assert.match(finder, /Another Synthetic/);
  assert.match(finder, /Synthetic Spanish/);
  assert.ok(excluded?.has('germany-bundesliga'));
  assert.doesNotMatch(await call('/api/public-football?action=overview'), /Synthetic Berlin|Synthetic Spanish/);
  assert.deepEqual(source.matches, [existing]);
});

test('a supplemental feed cannot clear a finished result or change existing match URLs', async () => {
  const retained = { ...germany, id: 'd'.repeat(32) };
  const older = snapshotFromMatches([retained], now);
  const rescheduled = { ...germany, date: '2026-12-05', status: 'scheduled' as const, ft: { home: null, away: null } };
  assert.deepEqual((await withOpenLigaResults(older, now, () => [rescheduled])).matches, [retained]);
  const newer = await withOpenLigaResults(older, now, () => [germany]);
  assert.equal(newer.matches.length, 1);
  assert.equal(newer.matches[0].id, retained.id);
});
