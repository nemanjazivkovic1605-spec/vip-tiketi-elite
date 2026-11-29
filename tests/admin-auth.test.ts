import test from 'node:test';
import assert from 'node:assert/strict';
import { isAdminRequest } from '../server/adminAuth.ts';

test('oversized admin bearer tokens are rejected before calling Firebase', async () => {
  const previousFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; throw new Error('must not call Firebase'); }) as typeof fetch;
  try {
    const request = { headers: { authorization: `Bearer ${'x'.repeat(16 * 1024 + 1)}` } } as any;
    assert.equal(await isAdminRequest(request), false);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = previousFetch; }
});
