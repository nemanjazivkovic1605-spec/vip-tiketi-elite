import assert from 'node:assert/strict';
import test from 'node:test';
import { filterStaleCollectorDatasets, type CollectorDataset } from '../server/publicFootball/collector.js';
import type { MatchObservation } from '../src/types/footballAnalytics.js';
import { collectorLeagueSummary, summarizeCollectorLeagues } from '../scripts/public-football-collector-diagnostics.js';

const now = new Date('2026-12-03T10:00:00Z');
const match = (matchDate: string, status: MatchObservation['status'], finished = false): MatchObservation => ({
  provider: 'openfootball', environment: 'real', season: '2026/27', matchDate, status,
  league: { name: 'Premier League' }, home: { name: 'Home' }, away: { name: 'Away' },
  ft: finished ? { home: 0, away: 0 } : { home: null, away: null },
} as MatchObservation);

test('collector run summary differentiates stale fixtures, missing coverage and eligible schedules', () => {
  const source: CollectorDataset[] = [
    { name: 'Premier League', state: 'available', records: [match('2026-09-20', 'finished', true), match('2026-12-04', 'scheduled')] },
    { name: 'Championship', state: 'available', records: [match('2026-12-01', 'finished', true), match('2026-12-04', 'scheduled'), match('2026-12-05', 'postponed')] },
    { name: 'League One', state: 'unavailable', records: [], reason: 'untrusted raw text' },
    { name: 'League Two', state: 'available', records: [match('2026-12-02', 'finished', true)] },
    { name: 'National League', state: 'error', records: [] },
  ];
  const windowed = source.map(dataset => ({ ...dataset, records: dataset.records.filter(row => row.matchDate! >= '2026-11-03') }));
  const filtered = filterStaleCollectorDatasets(windowed, now);
  const result = summarizeCollectorLeagues(source, filtered, '2026-12-03', 14);

  assert.deepEqual(result.map(row => [row.state, row.latestResult, row.upcoming, row.eligibleRows]), [
    ['stale', '2026-09-20', 1, 0],
    ['ready', '2026-12-01', 1, 3],
    ['unavailable', null, 0, 0],
    ['no-upcoming', '2026-12-02', 0, 1],
    ['error', null, 0, 0],
  ]);
  const summary = collectorLeagueSummary(result);
  assert.match(summary, /Premier League \| Zastarelo \(isključeno iz upisa\) \| 2026-09-20 \| 1 \| 0/);
  assert.doesNotMatch(summary, /untrusted raw text/);
  assert.match(collectorLeagueSummary([{ ...result[0], name: '<img>|markdown' }]), /img  markdown/);
  assert.doesNotMatch(collectorLeagueSummary([{ ...result[0], name: '<img>|markdown' }]), /<img>/);
});
