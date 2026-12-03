import assert from 'node:assert/strict';
import test from 'node:test';
import { getHistoricalRound } from '../scripts/backfill-openliga-results.js';

const now = new Date('2026-12-03T20:00:00Z');
const raw = (i: number, props: Record<string, unknown> = {}) => ({
  matchID: i + 1, leagueShortcut: 'bl1', leagueSeason: 2023,
  matchDateTimeUTC: '2024-05-17T18:00:00Z', matchIsFinished: true, group: { groupOrderID: 33 },
  team1: { teamName: 'Domaćin', teamIconUrl: 'https://not-licensed.invalid/crest.svg' },
  team2: { teamName: 'Gost' },
  matchResults: [
    { resultTypeID: 1, pointsTeam1: 0, pointsTeam2: 0 },
    { resultTypeID: 2, pointsTeam1: 0, pointsTeam2: 0 },
  ],
  ...props,
});

test('past-season fetch checks the final round change first and preserves absent HT, not a fabricated zero', async () => {
  const events = Array.from({ length: 306 }, (_, i) => raw(i));
  events[0] = raw(0, { matchResults: [{ resultTypeID: 2, pointsTeam1: 0, pointsTeam2: 0 }] });
  events[1] = raw(1, { matchResults: [{ resultTypeID: 7, pointsTeam1: 5, pointsTeam2: 3 }] });
  events[2] = raw(2, { matchIsFinished: false });
  const requests: string[] = [];
  const result = await getHistoricalRound('bl1', 2023, now, async path => {
    requests.push(path);
    return requests.length === 1 ? '2024-05-18T20:20:12.123' : events;
  });
  assert.deepEqual(requests, ['/getlastchangedate/bl1/2023/34', '/getmatchdata/bl1/2023']);
  assert.deepEqual(result.value.versions, { 34: '2024-05-18T20:20:12.123' });
  assert.equal(result.raw, 306);
  assert.equal(result.excluded, 2);
  assert.equal(result.missingHt, 1);
  assert.equal(result.value.fixtures[0].ht, null);
  assert.deepEqual(result.value.fixtures[0].ft, [0, 0]);
  assert.equal(result.value.fixtures[1].id, 4);
  assert.doesNotMatch(JSON.stringify(result.value), /teamIconUrl|not-licensed/);
});

test('unverified version stops before full download and materially incomplete results are rejected', async () => {
  const calls: string[] = [];
  await assert.rejects(getHistoricalRound('bl2', 2024, now, async path => {
    calls.push(path);
    return '0001-01-01T00:00:00';
  }), /nije potvrdio verziju/);
  assert.deepEqual(calls, ['/getlastchangedate/bl2/2024/34']);
  await assert.rejects(getHistoricalRound('bl1', 2023, now, async path =>
    path.startsWith('/getlastchangedate/') ? '2024-05-18T00:00:00' : [raw(0)]), /dovoljno potvrđenih/);
});
