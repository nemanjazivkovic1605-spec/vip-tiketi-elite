import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicStatsReader } from '../src/services/publicStatsView.js';
import { buildStatsSummary } from '../src/utils/publicStats.js';

const legacy = buildStatsSummary({}, 1, '2026-11-10T22:25:27.313Z');
const recent = buildStatsSummary({}, 2, '2026-12-03T20:00:00.000Z');

test('all stats consumers coalesce into one read; subscribers do not start reads or initial re-fetches', async () => {
  let sharedReads = 0;
  let notifications = 0;
  let now = 0;
  const reader = createPublicStatsReader({
    now: () => now,
    loadShared: async () => {
      sharedReads++;
      return { stats: recent, freshness: 'current' };
    },
    loadFallback: async () => assert.fail('current shared summary has no fallback'),
  });
  const unsubscribe = reader.subscribe(() => notifications++);
  assert.equal(sharedReads, 0);
  const [ticker, home, stats] = await Promise.all([reader.read(), reader.read(), reader.read()]);
  assert.equal(sharedReads, 1);
  assert.equal(ticker, home);
  assert.equal(ticker, stats);
  assert.equal(stats.freshness, 'current');
  now += 59_999;
  assert.equal(await reader.read(), ticker);
  assert.equal(sharedReads, 1);
  now++;
  assert.equal((await reader.read()).summary, recent);
  assert.equal(sharedReads, 2);
  assert.equal(notifications, 0);
  unsubscribe();
});

test('an unavailable source downgrades the last shared copy without replacing it with older data', async () => {
  let now = 0;
  let fail = false;
  let notifications = 0;
  const reader = createPublicStatsReader({
    now: () => now,
    loadShared: async () => {
      if (fail) throw new Error('source temporarily unavailable');
      return { stats: recent, freshness: 'current' };
    },
    loadFallback: async () => assert.fail('always retain a verified shared summary over the bundled copy'),
  });
  const unsubscribe = reader.subscribe(() => notifications++);
  await reader.read();
  fail = true;
  now += 60_000;
  assert.deepEqual(await reader.read(), { summary: recent, freshness: 'saved' });
  assert.equal(notifications, 1);
  unsubscribe();
  fail = false;
  now += 60_000;
  assert.deepEqual(await reader.read(), { summary: recent, freshness: 'current' });
  assert.equal(notifications, 1);
});

test('a valid bundled summary is always explicitly saved, not current', async () => {
  const reader = createPublicStatsReader({
    loadShared: async () => ({ stats: { schemaVersion: 999 }, freshness: 'current' }),
    loadFallback: async () => legacy,
  });
  assert.deepEqual(await reader.read(), { summary: legacy, freshness: 'saved' });
});

test('invalid or unreachable sources do not provide an authoritative empty stats object', async () => {
  const reader = createPublicStatsReader({
    loadShared: async () => null,
    loadFallback: async () => ({ ...legacy, generatedAt: 'not-a-date' }),
  });
  assert.deepEqual(await reader.read(), { summary: null, freshness: 'unavailable' });
});
