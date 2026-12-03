import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createQueryCache } from '../src/services/firestore/queryCache.ts';

test('deduplicates an in-flight query and refreshes LRU order', async () => {
  const cache = createQueryCache(2);
  let calls = 0;
  let finish!: (value: string) => void;
  const loader = () => {
    calls += 1;
    return new Promise<string>((resolve) => { finish = resolve; });
  };

  const first = cache.get('a', loader, 10_000);
  const duplicate = cache.get('a', loader, 10_000);
  assert.equal(calls, 1);
  finish('value');
  assert.equal(await first, 'value');
  assert.equal(await duplicate, 'value');

  await cache.get('b', async () => 'b');
  await cache.get('a', async () => 'ignored');
  await cache.get('c', async () => 'c');
  assert.equal(cache.size(), 2);
  await cache.get('b', async () => { calls += 1; return 'reloaded'; });
  assert.equal(calls, 2);
});

test('expired and rejected queries are removed and zero TTL bypasses cache', async () => {
  const cache = createQueryCache(3);
  await cache.get('expired', async () => 1, -1);
  assert.equal(cache.size(), 0);

  let attempts = 0;
  await assert.rejects(cache.get('failure', async () => { attempts += 1; throw new Error('expected'); }));
  assert.equal(cache.size(), 0);
  await cache.get('failure', async () => { attempts += 1; return 2; });
  assert.equal(attempts, 2);

  await cache.get('uncached', async () => 1, 0);
  assert.equal(cache.size(), 1);
});

test('evicts the oldest live entry when capacity is reached', async () => {
  const cache = createQueryCache(1);
  await cache.get('old', async () => 1, 10_000);
  await cache.get('new', async () => 2, 10_000);
  assert.equal(cache.size(), 1);
  let calls = 0;
  await cache.get('new', async () => { calls += 1; return 4; }, 10_000);
  assert.equal(calls, 0);
});

test('deduplicates a slow query beyond the data TTL and starts a fresh TTL on resolution', async () => {
  let timestamp = 0;
  const cache = createQueryCache(2, () => timestamp);
  let calls = 0;
  let finish!: (value: string) => void;
  const loader = () => {
    calls += 1;
    return new Promise<string>((resolve) => { finish = resolve; });
  };

  const first = cache.get('slow', loader, 10_000);
  timestamp = 11_000;
  const duplicate = cache.get('slow', loader, 10_000);
  assert.equal(calls, 1);

  timestamp = 12_000;
  finish('value');
  assert.equal(await first, 'value');
  assert.equal(await duplicate, 'value');

  timestamp = 21_000;
  assert.equal(await cache.get('slow', async () => 'unexpected', 10_000), 'value');
  timestamp = 22_000;
  assert.equal(await cache.get('slow', async () => 'fresh', 10_000), 'fresh');
});

test('retries a stuck loader after the finite grace period and ignores its late result', async () => {
  let timestamp = 0;
  const cache = createQueryCache(2, () => timestamp);
  let finishOld!: (value: string) => void;
  const oldPromise = cache.get('stuck', () => new Promise<string>((resolve) => { finishOld = resolve; }), 10_000);

  timestamp = 30_001;
  assert.equal(await cache.get('stuck', async () => 'replacement', 10_000), 'replacement');

  timestamp = 39_000;
  finishOld('late');
  assert.equal(await oldPromise, 'late');
  assert.equal(await cache.get('stuck', async () => 'unexpected', 10_000), 'replacement');

  timestamp = 40_002;
  assert.equal(await cache.get('stuck', async () => 'fresh', 10_000), 'fresh');
});
