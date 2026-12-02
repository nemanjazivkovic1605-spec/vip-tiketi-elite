import test from 'node:test';
import assert from 'node:assert/strict';
import { isAdminRequest } from '../server/adminAuth.ts';

test('an unverified trusted email does not grant admin access', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({
    users: [{ localId: 'synthetic-admin', email: 'nemanjazivkovic1605@gmail.com', emailVerified: false }],
  })) as typeof fetch;
  try {
    const request = { headers: { authorization: 'Bearer synthetic-id-token' } } as any;
    assert.equal(await isAdminRequest(request), false);
  } finally { globalThis.fetch = previousFetch; }
});

test('a verified trusted email retains admin access', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({
    users: [{ localId: 'synthetic-admin', email: 'nemanjazivkovic1605@gmail.com', emailVerified: true }],
  })) as typeof fetch;
  try {
    const request = { headers: { authorization: 'Bearer synthetic-id-token' } } as any;
    assert.equal(await isAdminRequest(request), true);
  } finally { globalThis.fetch = previousFetch; }
});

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
