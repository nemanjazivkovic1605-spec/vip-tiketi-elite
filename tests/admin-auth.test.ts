import test from 'node:test';
import assert from 'node:assert/strict';
import { isAdminRequest } from '../server/adminAuth.ts';
import { readFileSync } from 'node:fs';
import { getUserAccess } from '../src/utils/accessControl.ts';
import { MembershipStatus } from '../src/types.ts';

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

test('admin authorization recognizes only a verified active Firebase identity with the canonical role', async () => {
  const previousFetch = globalThis.fetch;
  try {
    const request = { headers: { authorization: 'Bearer synthetic-admin-session' } } as any;
    for (const [emailVerified, role, accountStatus, expected] of [
      [true, 'admin', 'active', true],
      [true, 'user', 'active', false],
      [false, 'admin', 'active', false],
      [true, 'admin', 'blocked', false],
    ] as const) {
      globalThis.fetch = async (url) => String(url).includes('/accounts:lookup')
        ? Response.json({ users: [{ localId: 'fixture', email: 'test-user@example.test', emailVerified }] })
        : Response.json({ fields: { role: { stringValue: role }, accountStatus: { stringValue: accountStatus } } });
      assert.equal(await isAdminRequest(request), expected);
    }
  } finally { globalThis.fetch = previousFetch; }
});

test('the client grants admin access only after verification and keeps profile loading until resolved', () => {
  const sample = {
    id: 'test-profile', email: 'fixture@example.test', isAdmin: true,
    emailVerified: true, membershipStatus: MembershipStatus.APPROVED, registeredAt: '2026-01-01',
    status: 'active' as const, accountStatus: 'active' as const,
  };
  assert.equal(getUserAccess(sample).isAdmin, true);
  assert.equal(getUserAccess({ ...sample, emailVerified: false }).isAdmin, false);
  assert.equal(getUserAccess({ ...sample, accountStatus: 'blocked' }).isAdmin, false);
  const service = readFileSync(new URL('../src/services/authService.ts', import.meta.url), 'utf8');
  const hook = readFileSync(new URL('../src/hooks/useAuth.ts', import.meta.url), 'utf8');
  assert.match(service, /emitUser\(pendingUser, true\)/);
  assert.match(service, /snapshot\.metadata\.fromCache \|\| snapshot\.metadata\.hasPendingWrites/);
  assert.match(hook, /setLoading\(profilePending\)/);
});
