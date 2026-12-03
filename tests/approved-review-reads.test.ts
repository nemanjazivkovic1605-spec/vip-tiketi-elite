import assert from 'node:assert/strict';
import test from 'node:test';
import type { Review } from '../src/types.js';
import { createApprovedReviewReads } from '../src/services/approvedReviewReads.js';

const review = (index: number): Review => ({
  id: `r${index}`, userId: '', name: 'Fixture', rating: 5, text: 'Sample',
  status: 'approved', createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 59 - index)).toISOString(),
});

test('first paint reads only seven approved rows; expansion fetches at most 53 new rows', async () => {
  const requests: [number, number | undefined][] = [];
  const reader = createApprovedReviewReads<number>(async (limit, cursor) => {
    requests.push([limit, cursor]);
    const offset = (cursor ?? -1) + 1;
    return { rows: Array.from({ length: limit }, (_, index) => review(offset + index)), cursor: offset + limit - 1 };
  });
  const preview = await Promise.all([reader.read({ expanded: false }), reader.read({ expanded: false })]);
  assert.equal(preview[0].length, 7);
  assert.equal(preview[1], preview[0]);
  assert.deepEqual(requests, [[7, undefined]]);
  const result = await reader.read({ expanded: true });
  assert.equal(result.length, 60);
  assert.equal(new Set(result.map(row => row.id)).size, 60);
  assert.deepEqual(requests, [[7, undefined], [53, 6]]);
  await reader.read({ expanded: true });
  assert.equal(requests.length, 2);
});

test('an unsuccessful optional expansion retains recent preview but revocation invalidates both reads', async () => {
  let now = 0;
  let fail = false;
  let calls = 0;
  const reader = createApprovedReviewReads<number>(async size => {
    calls++;
    if (fail) throw new Error('unavailable');
    return { rows: Array.from({ length: size }, (_, index) => review(index)), cursor: size - 1 };
  }, { now: () => now, ttlMs: 1_000 });
  await reader.read({ expanded: false });
  now += 750;
  fail = true;
  assert.equal((await reader.read({ expanded: true })).length, 7);
  assert.equal(calls, 2);
  now += 250;
  assert.equal((await reader.read({ expanded: true })).length, 0);
  assert.equal(calls, 2);
  reader.invalidate();
  assert.equal((await reader.read({ expanded: false })).length, 0);
  now += 1_001;
  fail = false;
  assert.equal((await reader.read({ expanded: false })).length, 7);
});

test('moderation invalidates an in-flight result instead of reintroducing the old preview', async () => {
  let complete!: (result: { rows: Review[]; cursor: number }) => void;
  const reader = createApprovedReviewReads<number>(() => new Promise(resolve => { complete = resolve; }));
  const inFlight = reader.read({ expanded: false });
  reader.invalidate();
  complete({ rows: [review(1)], cursor: 1 });
  assert.deepEqual(await inFlight, []);
});
