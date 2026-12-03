import { strict as assert } from 'node:assert';
import test from 'node:test';
import { publicCollectorRunMode, publicCollectorRunSummary } from '../server/publicFootball/collectorRun.js';

test('collector distinguishes why a run is dry without weakening write authorization', () => {
  assert.equal(publicCollectorRunMode('schedule', 'true', undefined), 'schedule-disabled');
  assert.equal(publicCollectorRunMode('schedule', 'false', 'true'), 'scheduled-write');
  assert.equal(publicCollectorRunMode('workflow_dispatch', 'false', 'true'), 'manual-dry-run');
  assert.equal(publicCollectorRunMode('workflow_dispatch', 'true', 'false'), 'confirmed-write');
  assert.equal(publicCollectorRunMode('push', 'true', 'true'), 'unsupported-event');
});

test('collector workflow summary never presents a dry run or skip as a new refresh', () => {
  assert.match(publicCollectorRunSummary({ mode: 'schedule-disabled', outcome: 'dry-run-ready', candidateMatches: 10 }), /nije izvršen.*pokušaju/);
  assert.match(publicCollectorRunSummary({ mode: 'confirmed-write', outcome: 'already-verified' }), /nije izvršen.*pokušaju/);
  assert.match(publicCollectorRunSummary({ mode: 'scheduled-write', outcome: 'blocked' }), /izvora: ne/);
  assert.match(publicCollectorRunSummary({ mode: 'scheduled-write', outcome: 'failed' }), /upis: nije potvrđen/);
  assert.match(publicCollectorRunSummary({ mode: 'scheduled-write', outcome: 'written-partial' }), /upis: potvrđen čitanjem/);
});
