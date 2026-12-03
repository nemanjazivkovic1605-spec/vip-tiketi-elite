import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCollectorJobSummary } from '../server/publicFootball/collectorSummary.ts';

const fresh = { freshestFinishedDate: '2026-12-01', freshnessDays: 1, recentFinishedMatches: 5, lookaheadFixtures: 8 };

test('job summary marks a green expected dry-run as stale and shows zero writes', () => {
  const summary = formatCollectorJobSummary({
    eventName: 'schedule', mode: 'dry-run', writeRequested: false, writeEnabled: false,
    writeGateReason: 'Scheduled writes are disabled.',
    freshness: null, freshnessError: 'No fresh finished results.', transmittedMatches: 0, payloadBytes: 22,
    datasets: [{ name: 'Premier League', state: 'unavailable', records: 0, reason: 'No recent results.' }],
  });
  assert.match(summary, /Run mode: \*\*dry-run\*\*/);
  assert.match(summary, /Freshness: \*\*Blocked:\*\* No fresh finished results\./);
  assert.match(summary, /Scheduled writes are disabled/);
  assert.match(summary, /Snapshot writes: 0/);
  assert.match(summary, /Premier League \| unavailable \| 0 \| No recent results/);
});

test('job summary separates a global dry-run gate from a source-specific exclusion', () => {
  const summary = formatCollectorJobSummary({
    eventName: 'schedule', mode: 'dry-run', writeRequested: true, writeEnabled: true,
    freshness: fresh, transmittedMatches: 11, payloadBytes: 2048,
    sourceExclusions: ['OpenLigaDB excluded: collector policy remains fail-closed pending shared cache and rate-limit controls.'],
    datasets: [{ name: 'Premier League', state: 'available', records: 11 }],
  });
  assert.match(summary, /Eligible — latest FT 2026-12-01/);
  assert.match(summary, /Dry-run only; data is eligible, but no write was attempted/);
  assert.match(summary, /Source exclusions/);
  assert.match(summary, /OpenLigaDB excluded: collector policy remains fail-closed/);
  assert.doesNotMatch(summary, /Blocked: OpenLigaDB/);
  assert.match(summary, /Snapshot writes: 0/);
});

test('job summary reports successful refresh only with a verified receipt and omits secrets', () => {
  const summary = formatCollectorJobSummary({
    eventName: 'schedule', mode: 'write', writeRequested: true, writeEnabled: true,
    freshness: fresh, transmittedMatches: 11, payloadBytes: 2048,
    datasets: [{ name: 'Premier League', state: 'available', records: 11 }],
    result: { status: 'complete', created: 3, updated: 2, snapshotWrite: { provider: 'turso', verified: true, matchCount: 88 }, authToken: 'secret-value' },
  });
  assert.match(summary, /Write completed/);
  assert.match(summary, /Snapshot writes: 1/);
  assert.match(summary, /status: complete/);
  assert.doesNotMatch(summary, /secret-value/);
});

test('job summary treats a verified already-current snapshot as successful without a write', () => {
  const summary = formatCollectorJobSummary({
    eventName: 'schedule', mode: 'already-current', writeRequested: true, writeEnabled: true,
    freshness: null, transmittedMatches: 0, payloadBytes: 0, datasets: [],
  });
  assert.match(summary, /today’s snapshot was already verified/);
  assert.match(summary, /Snapshot writes: 0/);
});
