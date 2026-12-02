import test from 'node:test';
import assert from 'node:assert/strict';
import { MembershipStatus, type User } from '../src/types.ts';
import { getUserAccess } from '../src/utils/accessControl.ts';
import { DailyTipsApprovalError, dailyTipsApprovalMessage, validateDailyTipsApprovalChange } from '../src/utils/dailyTipsApproval.ts';
import { assignDailyFreeSlot } from '../src/utils/dailyFreeProjection.ts';

const user = (patch: Partial<User> = {}): User => ({
  id: 'user-1', email: 'member@example.test', emailVerified: true,
  membershipStatus: MembershipStatus.FREE, isAdmin: false, registeredAt: '2026-11-30',
  status: 'active', accountStatus: 'active', vipAccess: false, vipApproved: false,
  ...patch,
});

test('daily FREE analysis approval is separate from ordinary free and VIP access', () => {
  assert.equal(getUserAccess(user()).canAccessDailyTips, false);
  assert.equal(getUserAccess(user({ dailyTipsApproved: true })).canAccessDailyTips, true);
  assert.equal(getUserAccess(user({ dailyTipsApproved: true, emailVerified: false })).canAccessDailyTips, false);
  assert.equal(getUserAccess(user({ dailyTipsApproved: true, accountStatus: 'blocked' })).canAccessDailyTips, false);
  assert.equal(getUserAccess(user({ dailyTipsApproved: false, vipAccess: true, vipApproved: true,
    membershipStatus: MembershipStatus.APPROVED, vipExpiresAt: '2099-01-01T00:00:00Z' })).canAccessDailyTips, true);
  assert.equal(getUserAccess(user({ isAdmin: true, dailyTipsApproved: false })).canAccessDailyTips, true);
});

test('admin FREE approval validator rejects missing, admin, blocked, unverified, invalid and unchanged profiles', () => {
  const valid = { role: 'user', status: 'active', accountStatus: 'active', emailVerified: true, dailyTipsApproved: false };
  validateDailyTipsApprovalChange(valid, true);
  for (const blocked of [{ ...valid, status: 'blocked' }, { ...valid, accountStatus: 'blocked' }]) {
    assert.throws(() => validateDailyTipsApprovalChange(blocked, true),
      (error: unknown) => error instanceof DailyTipsApprovalError && error.code === 'DAILY_TIPS_USER_BLOCKED');
  }
  assert.throws(() => validateDailyTipsApprovalChange(undefined, true),
    (error: unknown) => error instanceof DailyTipsApprovalError && error.code === 'DAILY_TIPS_USER_NOT_FOUND');
  assert.throws(() => validateDailyTipsApprovalChange({ ...valid, role: 'admin' }, true),
    (error: unknown) => error instanceof DailyTipsApprovalError && error.code === 'DAILY_TIPS_ADMIN_TARGET');
  assert.throws(() => validateDailyTipsApprovalChange({ ...valid, emailVerified: false }, true),
    (error: unknown) => error instanceof DailyTipsApprovalError && error.code === 'DAILY_TIPS_USER_UNVERIFIED');
  assert.throws(() => validateDailyTipsApprovalChange({ ...valid, role: undefined }, true),
    (error: unknown) => error instanceof DailyTipsApprovalError && error.code === 'DAILY_TIPS_USER_INVALID');
  assert.throws(() => validateDailyTipsApprovalChange({ ...valid, dailyTipsApproved: true }, true),
    (error: unknown) => error instanceof DailyTipsApprovalError && error.code === 'DAILY_TIPS_ALREADY_IN_STATE');
  assert.match(dailyTipsApprovalMessage('DAILY_TIPS_USER_BLOCKED', true), /Blokiranom korisniku/);
  assert.match(dailyTipsApprovalMessage('DAILY_TIPS_USER_UNVERIFIED', true), /nije verifikovan/);
});

test('daily FREE slot assignments remain consistent across access changes and date moves', () => {
  const existingFree = [{ freeSlot: 1 }, { freeSlot: 2 }];
  assert.deepEqual(assignDailyFreeSlot('FREE', false, undefined, existingFree), {
    freeSlot: 3, freeVisibility: 'PUBLIC_PICK',
  });
  assert.deepEqual(assignDailyFreeSlot('FREE', true, 2, [{ freeSlot: 1 }, { freeSlot: 3 }]), {
    freeSlot: 2, freeVisibility: 'PUBLIC_PICK',
  });
  assert.deepEqual(assignDailyFreeSlot('FREE', false, 5, []), {
    freeSlot: 1, freeVisibility: 'PUBLIC_FULL',
  });
  assert.deepEqual(assignDailyFreeSlot('VIP', false, 3, existingFree), {
    freeSlot: null, freeVisibility: null,
  });
  assert.deepEqual(assignDailyFreeSlot('FREE', false, undefined,
    Array.from({ length: 6 }, (_, index) => ({ freeSlot: index + 1 }))), {
    freeSlot: null, freeVisibility: null,
  });
});
