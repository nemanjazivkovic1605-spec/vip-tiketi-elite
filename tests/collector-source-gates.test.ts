import test from 'node:test';
import assert from 'node:assert/strict';
import type { MatchObservation } from '../src/types/footballAnalytics.ts';
import { collectorSourcePolicy } from '../server/footballAnalytics/sourceRegistry.ts';
import { shouldWritePublicCollector } from '../server/publicFootball/collectorSourceGates.ts';
import { collectorFixtureIdentity, collectorSourceIncluded, filterCollectorSourceDatasets, openLigaDBCollectorSourceEnabled } from '../server/publicFootball/collectorSourceGates.ts';

const now = new Date('2026-12-02T12:00:00.000Z');
const observation = (patch: Partial<MatchObservation> = {}): MatchObservation => ({
  provider: 'openfootball', sourceId: 'openfootball-1', environment: 'real',
  league: { sourceId: 'pl', name: 'Premier League', country: 'England', tier: 1 },
  season: '2026/27', kickoffAt: null, matchDate: '2026-12-01', matchTime: '20:00',
  home: { sourceId: 'home', name: 'Arsenal' }, away: { sourceId: 'away', name: 'Chelsea' },
  status: 'finished', ht: { home: 1, away: 0 }, ft: { home: 2, away: 0 },
  extraTime: { home: null, away: null }, penalties: { home: null, away: null },
  xg: { home: null, away: null }, shots: { home: null, away: null }, shotsOnTarget: { home: null, away: null },
  events: null, individualShots: null, observedAt: now.toISOString(), statsChecked: false, ...patch,
});

test('freshness identity deduplicates the same real fixture across providers but keeps distinct fixtures', () => {
  const openFootball = observation({ sourceId: 'of-123' });
  const openLigaDB = observation({ provider: 'openligadb', sourceId: 'ol-987', home: { sourceId: 'different-home-id', name: 'Arsenal' }, away: { sourceId: 'different-away-id', name: 'Chelsea' } });
  const otherFixture = observation({ sourceId: 'of-456', matchDate: '2026-12-02', home: { sourceId: 'liv', name: 'Liverpool' }, away: { sourceId: 'tot', name: 'Tottenham' } });

  const identities = new Set([
    collectorFixtureIdentity(openFootball, 'premier-league', '2026-12-01'),
    collectorFixtureIdentity(openLigaDB, 'premier-league', '2026-12-01'),
    collectorFixtureIdentity(otherFixture, 'premier-league', '2026-12-02'),
  ]);
  assert.equal(identities.size, 2);
  assert.equal(
    collectorFixtureIdentity(openFootball, 'premier-league', '2026-12-01'),
    collectorFixtureIdentity(openLigaDB, 'premier-league', '2026-12-01'),
  );
});

test('OpenLigaDB source opt-in requires both its explicit flag and policy approval', () => {
  assert.equal(openLigaDBCollectorSourceEnabled(false, true), false);
  assert.equal(openLigaDBCollectorSourceEnabled(true, false), false);
  assert.equal(openLigaDBCollectorSourceEnabled(true, true), true);
  assert.equal(collectorSourcePolicy('openligadb').allowed, false);
  assert.equal(openLigaDBCollectorSourceEnabled(true, collectorSourcePolicy('openligadb').allowed), false);
});

test('disabling OpenLigaDB removes its records from payload while preserving OpenFootball', () => {
  const datasets = [
    { name: 'Premier League', state: 'available' as const, records: [observation()] },
    { name: 'Premier League (OpenLigaDB)', state: 'available' as const, records: [observation({ provider: 'openligadb', sourceId: 'pl-1' })] },
  ];
  const disabled = filterCollectorSourceDatasets(datasets, false);
  assert.deepEqual(disabled.map(dataset => dataset.name), ['Premier League']);
  assert.deepEqual(disabled.flatMap(dataset => dataset.records.map(record => record.provider)), ['openfootball']);
  assert.equal(collectorSourceIncluded('openfootball', false), true);
  assert.equal(collectorSourceIncluded('openligadb', false), false);
  assert.equal(collectorSourceIncluded('openligadb', true), true);
});

test('OpenFootball write permission is independent from OpenLigaDB opt-in but retains its own gates', () => {
  assert.equal(shouldWritePublicCollector('schedule', undefined, 'true'), true);
  assert.equal(shouldWritePublicCollector('schedule', undefined, 'false'), false);
  assert.equal(shouldWritePublicCollector('workflow_dispatch', 'true', 'false'), true);
  assert.equal(shouldWritePublicCollector('pull_request', 'true', 'true'), false);
  assert.equal(collectorSourcePolicy('openfootball', 'openfootball').allowed, true);
  assert.equal(collectorSourcePolicy('openfootball', '').allowed, false);
  assert.equal(collectorSourcePolicy('openfootball', 'openligadb').allowed, false);
});

test('OpenFootball still needs its public source allowlist while OpenLigaDB remains fail-closed', () => {
  assert.equal(collectorSourcePolicy('openfootball', 'openfootball').allowed, true);
  assert.equal(collectorSourcePolicy('openfootball', '').allowed, false);
  assert.equal(collectorSourcePolicy('openfootball', 'openligadb').allowed, false);
  assert.equal(collectorSourcePolicy('openligadb', 'openligadb').allowed, false);
  assert.equal(collectorSourceIncluded('openfootball', false), true);
});
