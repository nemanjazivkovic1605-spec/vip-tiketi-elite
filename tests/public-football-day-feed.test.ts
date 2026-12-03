import test from 'node:test';
import assert from 'node:assert/strict';
import { mergePublicDayMatches, waitForPublicSources, type PublicDayMatch } from '../server/footballProviders/publicDayFeeds.ts';
import { MatchStatus } from '../src/types.ts';
import { belgradeDay, shiftBelgradeDay } from '../src/utils/belgradeDays.ts';

const day = '2026-12-03';
const scheduled: PublicDayMatch = { id: 'pitchapi:1', source: 'pitchapi', date: day, time: '21:00', league: 'Serie A',
  homeTeam: 'FC Exemple', awayTeam: 'Team Away', status: MatchStatus.SCHEDULED };
const finished: PublicDayMatch = { ...scheduled, id: 'football-data.org:2', league: 'Italian Serie A',
  time: '21:15', homeTeam: 'Éxemple', status: MatchStatus.FINISHED, score: { home: 0, away: 0 } };

test('same competition, local date, normalized teams and nearby kickoff where one entry is newer', () => {
  const result = mergePublicDayMatches([scheduled, finished, { ...scheduled, id: 'other:1', league: 'Brazilian Serie A' },
    { ...scheduled, id: 'next:1', date: '2026-12-04' }], day);
  assert.equal(result.length, 2);
  assert.deepEqual(result.find(row => row.status === MatchStatus.FINISHED)?.score, { home: 0, away: 0 });
  assert.equal(result.find(row => row.status === MatchStatus.SCHEDULED)?.league, 'Brazilian Serie A');
});

test('conflicting final scores are not substituted with a guess or an apparent zero', () => {
  const result = mergePublicDayMatches([scheduled, finished, { ...finished, id: 'other:2', score: { home: 1, away: 0 } }], day);
  assert.equal(result.length, 1);
  assert.equal(result[0].status, MatchStatus.FINISHED);
  assert.equal(result[0].score, undefined);
});

test('calendar shortcuts use Serbia date at UTC midnight boundaries and DST', () => {
  assert.equal(belgradeDay(new Date('2026-12-02T23:30:00Z')), day);
  assert.equal(belgradeDay(new Date('2026-10-24T22:30:00Z')), '2026-10-25');
  assert.equal(belgradeDay(new Date('2026-10-25T22:30:00Z')), '2026-10-25');
  assert.equal(shiftBelgradeDay('2026-03-29', -1), '2026-03-28');
  assert.equal(shiftBelgradeDay('2026-03-29', 1), '2026-03-30');
});

test('one stalled or rejected provider does not hide already validated results', async () => {
  assert.deepEqual(await waitForPublicSources([Promise.resolve('actual'), Promise.reject(new Error('unavailable')), new Promise<string>(() => {})], 20), ['actual']);
});
