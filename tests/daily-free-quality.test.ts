import test from 'node:test';
import assert from 'node:assert/strict';
import { assessDailyFreeCandidate, completedRecentMatches } from '../server/dailyFreeQuality.ts';
import { buildCandidate, type Fixture, type Odds, type Prediction } from '../server/dailyPickSelection.ts';

const now = new Date('2099-11-10T08:00:00.000Z');
const fixture: Fixture = {
  fixture: { id: 42, date: '2099-11-10T18:00:00.000Z', status: { short: 'NS' } },
  league: { id: 9, name: 'Test league', country: 'Test country' },
  teams: { home: { id: 10, name: 'Alpha' }, away: { id: 11, name: 'Beta' } },
};
const odds: Odds[] = [{ fixture: { id: 42 }, update: now.toISOString(), bookmakers: [{ id: 1, name: 'Test source', bets: [
  { name: 'Double Chance', values: [{ value: 'Home/Draw', odd: '1.45' }] },
] }] }];
const prediction: Prediction = { teams: { home: { id: 10 }, away: { id: 11 } },
  predictions: { winner: { id: 10 }, win_or_draw: true, percent: { home: '50%', draw: '25%', away: '25%' } } };
const candidate = buildCandidate(fixture, odds, prediction, now)!;
const results = (name: string, count: number) => Array.from({ length: count }, (_, index) => ({
  fixture: { date: `2099-11-0${index + 1}T08:00:00.000Z`, status: { short: 'FT' } },
  teams: { home: { name }, away: { name: `Opponent ${index + 1}` } },
  goals: { home: index % 3, away: (index + 1) % 2 },
}));
const completeStats = (count = 5) => ({ provider: 'isolated-test', date: '2099-11-10', homeTeam: 'Alpha', awayTeam: 'Beta',
  lastMatches: { home: results('Alpha', count), away: results('Beta', count) },
  goalsForAgainst: { home: { scored: 6, conceded: 4 }, away: { scored: 5, conceded: 5 } } });

test('quality scoring is data completeness only and accepts an actual fresh fixture with five completed results per side', () => {
  const assessment = assessDailyFreeCandidate(candidate, completeStats(), now);
  assert.equal(assessment.eligible, true);
  assert.deepEqual(assessment.sample, { homeLast5: 5, awayLast5: 5 });
  assert.equal(assessment.dataStatus.actualOdds, 'available');
  assert.equal(assessment.dataStatus.oddsTimestamp, 'available');
  assert.equal(assessment.dataStatus.goalsForAgainst, 'available');
  assert.equal(assessment.dataStatus.xga, 'missing');
  assert.ok(assessment.qualityScore >= 30 && assessment.qualityScore < 100);
  assert.ok(!('probability' in assessment));
});

test('rejects insufficient, stale, incomplete, mismatched and started candidates without treating missing stats as zero', () => {
  assert.equal(assessDailyFreeCandidate(candidate, completeStats(4), now).eligible, false);
  const staleOdds = assessDailyFreeCandidate({ ...candidate, oddsUpdatedAt: '2099-11-09T08:00:00.000Z' }, completeStats(), now);
  assert.equal(staleOdds.dataStatus.oddsTimestamp, 'stale');
  assert.equal(staleOdds.eligible, false);
  const mismatch = assessDailyFreeCandidate(candidate, { ...completeStats(), homeTeam: 'Other team' }, now);
  assert.equal(mismatch.eligible, false);
  assert.match(mismatch.rejectionReasons.join(' '), /statistika ne odgovara domacinu/);
  assert.equal(assessDailyFreeCandidate(candidate, null, now).eligible, false);
  const started = { ...candidate, kickoffAt: '2099-11-10T07:00:00.000Z' };
  assert.equal(assessDailyFreeCandidate(started, completeStats(), now).eligible, false);
  assert.equal(assessDailyFreeCandidate({ ...candidate, oddsProvider: undefined }, completeStats(), now).dataStatus.actualOdds, 'missing');
});

test('only completed, dated, scored matches before kickoff and within the configured lookback count toward samples', () => {
  const good = results('Alpha', 5);
  const records = [...good,
    { fixture: { date: '2099-11-10T19:00:00Z', status: { short: 'FT' } }, teams: { home: { name: 'A' }, away: { name: 'B' } }, goals: { home: 1, away: 0 } },
    { fixture: { date: '2099-11-09T08:00:00Z', status: { short: 'NS' } }, teams: { home: { name: 'A' }, away: { name: 'B' } }, goals: { home: 1, away: 0 } },
    { fixture: { date: '2099-11-09T08:00:00Z', status: { short: 'FT' } }, teams: { home: { name: 'A' }, away: { name: 'B' } }, goals: { home: null, away: 0 } },
  ];
  assert.equal(completedRecentMatches(records, '2099-11-10T18:00:00Z', now).length, 5);
});

test('empty or placeholder-only arrays are not counted as available statistics', () => {
  const stats = {
    ...completeStats(),
    standings: [null, {}],
    h2h: [null],
    xg: [null, {}],
    injuries: [],
  };
  const assessment = assessDailyFreeCandidate(candidate, stats as any, now);
  assert.equal(assessment.dataStatus.standings, 'missing');
  assert.equal(assessment.dataStatus.h2h, 'missing');
  assert.equal(assessment.dataStatus.xg, 'missing');
  assert.equal(assessment.dataStatus.injuries, 'missing');
});
