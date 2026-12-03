import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeOpenLigaFixtures, openLigaSeason, projectOpenLigaSeason, readOpenLigaResults, readOpenLigaSeason,
  type OpenLigaSeason,
} from '../server/publicFootball/openLigaResults.js';
import { refreshOpenLigaLeague } from '../scripts/collect-openliga-results.js';

const now = new Date('2026-12-03T10:00:00Z');
const upstream = (id = 10, edits: Record<string, unknown> = {}) => ({
  matchID: id, leagueShortcut: 'bl1', leagueSeason: 2026,
  matchDateTimeUTC: '2026-11-29T15:30:00Z', matchIsFinished: true,
  group: { groupOrderID: 12 },
  team1: { teamName: 'München', teamIconUrl: 'https://image.invalid/keep-out' }, team2: { teamName: 'Bremen' },
  matchResults: [
    { resultTypeID: 5, pointsTeam1: 6, pointsTeam2: 5 },
    { resultTypeID: 1, pointsTeam1: 0, pointsTeam2: 0 },
    { resultTypeID: 2, pointsTeam1: 2, pointsTeam2: 1 },
  ],
  goals: [{ member: 'do-not-persist' }], suspicious: 'do-not-persist',
  ...edits,
});
const future = (id = 20) => upstream(id, { matchDateTimeUTC: '2026-12-05T23:05:00Z', matchIsFinished: false, group: { groupOrderID: 13 } });
const oldVersion = '2026-11-30T00:00:00';
const newVersion = '2026-12-03T00:00:00';
const fixtures = normalizeOpenLigaFixtures([...Array.from({ length: 6 }, (_, i) => upstream(i + 10)), future()], 'bl1', 2026, now);
const previous: OpenLigaSeason = {
  source: 'OpenLigaDB', license: 'ODbL-1.0', league: 'bl1', season: 2026, checkedAt: '2026-12-02T00:00:00.000Z',
  versions: { 12: oldVersion, 13: oldVersion }, fixtures,
};

test('only explicitly typed results are accepted and zeroes are not missing data', () => {
  const normalized = normalizeOpenLigaFixtures([upstream(), upstream(11, { matchResults: [{ resultTypeID: 5, pointsTeam1: 2, pointsTeam2: 0 }] }),
    upstream(12, { matchResults: [
      { resultTypeID: 2, pointsTeam1: 2, pointsTeam2: 0 },
      { resultTypeID: 1, pointsTeam1: 3, pointsTeam2: 1 },
    ] }), future()], 'bl1', 2026, now);
  assert.deepEqual(normalized[0].ht, [0, 0]);
  assert.deepEqual(normalized[0].ft, [2, 1]);
  assert.equal(normalized[1].ft, null);
  assert.equal(normalized[2].ht, null, 'inconsistent half-time is unavailable');
  assert.equal(normalized[3].ft, null, 'future score is never exposed');
  assert.equal(normalized[3].ht, null);
  assert.doesNotMatch(JSON.stringify(normalized), /teamIconUrl|goals|do-not-persist|https:\/\//);
});

test('mismatched source, duplicate conflicting matches and impossible UTC dates are rejected', () => {
  const normalized = normalizeOpenLigaFixtures([
    upstream(10), upstream(10, { team2: { teamName: 'Other team' } }),
    upstream(11, { leagueShortcut: 'bl2' }),
    upstream(12, { leagueSeason: 2025 }),
    upstream(13, { matchDateTimeUTC: '2026-11-31T15:30:00Z' }),
    upstream(14, { matchDateTimeUTC: '2026-12-20T15:30:00Z' }),
    upstream(15, { team1: { teamName: '<script>' } }),
  ], 'bl1', 2026, now);
  assert.deepEqual(normalized, []);
});

test('prospective schedules are removed after ten days without affecting real historical results', () => {
  const published = projectOpenLigaSeason(previous, now);
  assert.equal(published.length, 7);
  assert.ok(published.every(row => row.sources[0] === 'openligadb' && row.league.slug === 'germany-bundesliga'));
  assert.equal(published.at(-1)?.date, '2026-12-06');
  assert.equal(published.at(-1)?.time, '00:05');
  const stale = projectOpenLigaSeason({ ...previous, checkedAt: '2026-11-20T00:00:00.000Z' }, now);
  assert.equal(stale.length, 6);
  assert.ok(stale.every(row => row.status === 'finished'));
  assert.equal(openLigaSeason(new Date('2027-06-30T23:30:00Z')), 2027);
});

test('polls the latest played and imminent rounds without refetching unchanged data', async () => {
  const calls: string[] = [];
  const result = await refreshOpenLigaLeague('bl1', now, previous, async path => {
    calls.push(path);
    assert.match(path, /^getlastchangedate\//);
    return oldVersion;
  });
  assert.equal(result, null);
  assert.deepEqual(calls, ['getlastchangedate/bl1/2026/12', 'getlastchangedate/bl1/2026/13']);
});

test('refreshes just the changed round and rejects partial responses without mutating the cache', async () => {
  const calls: string[] = [];
  const updated = await refreshOpenLigaLeague('bl1', now, previous, async path => {
    calls.push(path);
    if (path === 'getlastchangedate/bl1/2026/12') return newVersion;
    if (path === 'getmatchdata/bl1/2026/12') return Array.from({ length: 6 }, (_, i) => upstream(i + 10));
    return oldVersion;
  });
  assert.equal(updated?.versions[12], newVersion);
  assert.equal(updated?.fixtures.length, 7);
  assert.deepEqual(calls, ['getlastchangedate/bl1/2026/12', 'getmatchdata/bl1/2026/12', 'getlastchangedate/bl1/2026/13']);
  await assert.rejects(refreshOpenLigaLeague('bl1', now, previous, async path =>
    path.startsWith('getlastchangedate/') ? newVersion : [upstream()]), /nepotpuno kolo/);
  assert.equal(previous.versions[12], oldVersion);
});

test('bundled seeds provide real scores and no non-German competitions', () => {
  // Use each seed's own observation time, including after a future season rollover.
  for (const [code, slug] of [
    ['bl1', 'germany-bundesliga'], ['bl2', 'germany-2-bundesliga'], ['bl3', 'germany-3-liga'],
  ] as const) {
    const seed = readOpenLigaSeason(code);
    assert.ok(seed);
    const sameLeague = readOpenLigaResults(new Date(seed.checkedAt)).filter(row => row.league.slug === slug);
    assert.ok(sameLeague.some(row => row.status === 'finished'));
    assert.ok(sameLeague.some(row => row.ht.home !== null && row.ft.home !== null));
    assert.ok(sameLeague.some(row => row.status === 'scheduled' && row.ft.home === null));
  }
});
