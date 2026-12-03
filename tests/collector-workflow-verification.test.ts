import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkCollectorWriteReceipt } from '../scripts/public-football-collector-diagnostics.js';
import { previousOpenLigaSeasonArchived, summarizeOpenLigaChanges } from '../scripts/collect-openliga-results.js';
import { publicCollectorRunSummary } from '../server/publicFootball/collectorRun.js';
import { projectOpenLigaSeason, type OpenLigaSeason } from '../server/publicFootball/openLigaResults.js';

const receipt = {
  status: 'partial', version: 'from-read-back',
  received: 8, created: 2, updated: 1, unchanged: 3, conflicts: 1, rejected: 1,
  baseMatches: 98, finalMatches: 100,
  snapshotWrite: { provider: 'turso', verified: true, version: 'from-read-back', matchCount: 100 },
};
test('a green HTTP response counts only verified Turso rows and distinguishes discarded from out-of-window rows', () => {
  assert.deepEqual(checkCollectorWriteReceipt(receipt, 9), {
    created: 2, updated: 1, unchanged: 3, rejected: 1, conflicts: 1, skippedAtServer: 2, storedMatches: 100,
  });
  for (const patch of [{ finalMatches: 99 }, { created: 7 }, { received: 15 }, { version: 'stale' },
    { snapshotWrite: { ...receipt.snapshotWrite, verified: false } },
    { snapshotWrite: { ...receipt.snapshotWrite, matchCount: 99 } },
  ]) assert.throws(() => checkCollectorWriteReceipt({ ...receipt, ...patch }, 9), /nisu potvrđeni/);
});

test('an unchanged verification may refresh metadata but is not a new result', () => {
  const unchanged = publicCollectorRunSummary({ mode: 'scheduled-write', outcome: 'verified-unchanged',
    candidateMatches: 5, accounting: { submitted: 5, created: 0, updated: 0, unchanged: 5, storedMatches: 100 } });
  assert.match(unchanged, /nema novih ili izmenjenih utakmica/);
  assert.match(unchanged, /Novi mečevi: 0/);
  assert.match(unchanged, /Ukupno potvrđenih redova u bazi: 100/);
  const dry = publicCollectorRunSummary({ mode: 'schedule-disabled', outcome: 'dry-run-blocked',
    accounting: { downloaded: 12, excludedByFreshness: 12, submitted: 0 } });
  assert.match(dry, /Poslato na upis: 0/);
  assert.doesNotMatch(dry, /potvrđen čitanjem/);
});

const now = new Date('2027-08-03T10:00:00Z');
const existing: OpenLigaSeason = {
  source: 'OpenLigaDB', license: 'ODbL-1.0', league: 'bl1', season: 2026,
  checkedAt: '2026-12-01T10:00:00.000Z', versions: {}, fixtures: [
    { id: 1, group: 12, kickoffAt: '2026-11-21T16:00:00.000Z', home: 'A', away: 'B', finished: true, ht: [1, 0], ft: [2, 1] },
    { id: 2, group: 13, kickoffAt: '2026-12-04T16:00:00.000Z', home: 'B', away: 'C', finished: false, ht: null, ft: null },
  ],
};
test('German refresh counts new scores, not metadata renewals or all stored rows', () => {
  assert.deepEqual(summarizeOpenLigaChanges(existing, { ...existing, checkedAt: now.toISOString() }),
    { created: 0, updated: 0, unchanged: 2, newResults: 0 });
  const settled = { ...existing.fixtures[1], finished: true, ht: [0, 0] as [number, number], ft: [1, 1] as [number, number] };
  assert.deepEqual(summarizeOpenLigaChanges(existing, { ...existing, fixtures: [existing.fixtures[0], settled, { ...settled, id: 3 }] }),
    { created: 1, updated: 1, unchanged: 1, newResults: 2 });
});

test('German season rollover cannot drop already verified scores', () => {
  const archive = projectOpenLigaSeason(existing, now);
  assert.equal(archive.length, 1);
  assert.equal(previousOpenLigaSeasonArchived(existing, archive, now), true);
  assert.equal(previousOpenLigaSeasonArchived(existing, [], now), false);
  assert.equal(previousOpenLigaSeasonArchived(existing, [{ ...archive[0], ht: { home: null, away: null } }], now), false);
});

test('scheduled snapshots preserve the opt-in policy and German publication verifies exact bytes', () => {
  const openFootball = readFileSync(new URL('../.github/workflows/football-data-collector.yml', import.meta.url), 'utf8');
  const openLiga = readFileSync(new URL('../.github/workflows/openliga-results.yml', import.meta.url), 'utf8');
  assert.match(openFootball, /vars\.ELITE_PUBLIC_FOOTBALL_DAILY_SYNC_ENABLED == 'true'/);
  assert.match(openLiga, /OPEN_LIGA_WRITE:.*github\.event_name == 'schedule' \|\| inputs\.confirm_write/);
  assert.match(openLiga, /cmp --silent "\$path" "\$check"/);
  assert.match(openLiga, /failed_leagues != '' && steps\.refresh\.outputs\.failed_leagues != '0'/);
  assert.doesNotMatch(openLiga, /git .*push .*--force/);
});
