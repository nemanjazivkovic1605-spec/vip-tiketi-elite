import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');

function blockFor(path: string) {
  const marker = `match /${path} {`;
  const start = rules.indexOf(marker);
  assert.notEqual(start, -1, `Missing rules block ${path}`);
  const next = rules.indexOf('\n    match /', start + marker.length);
  return rules.slice(start, next === -1 ? rules.length : next);
}

test('admin grants require a verified Firebase email claim in rules and ticket API', () => {
  const start = rules.indexOf('function isAdmin() {');
  const end = rules.indexOf('\n    }', start);
  const adminRule = rules.slice(start, end);
  assert.ok(start >= 0 && end > start, 'Missing isAdmin rule');
  assert.ok(adminRule.includes('request.auth.token.email_verified == true'));
  const purchaseApi = readFileSync(new URL('../api/ticket-purchases.ts', import.meta.url), 'utf8');
  assert.ok(purchaseApi.includes('isAdmin: token.email_verified === true && ('));
});

test('VIP access delegates admin inheritance and preserves the member entitlement checks', () => {
  const start = rules.indexOf('function hasVipAccess() {');
  const end = rules.indexOf('\n    }', start);
  const accessRule = rules.slice(start, end);
  assert.ok(start >= 0 && end > start, 'Missing hasVipAccess rule');
  assert.ok(accessRule.includes('return isAdmin() || ('));
  assert.equal(accessRule.includes('currentUser().role'), false,
    'Role-based admin access must use the central isAdmin rule');
  for (const clause of [
    'hasVerifiedEmail()',
    'currentUser().vipApproved == true',
    'currentUser().vipAccess == true',
    "currentUser().membershipStatus == 'approved'",
    "currentUser().status == 'active'",
    'currentUser().vipExpiresAt > request.time',
  ]) assert.ok(accessRule.includes(clause), `Missing member VIP requirement: ${clause}`);
});

test('admin registry reads are restricted to administrators and writes remain denied', () => {
  const block = blockFor('admins/{userId}');
  assert.match(block, /allow read: if isAdmin\(\);/);
  assert.match(block, /allow write: if false;/);
  assert.doesNotMatch(block, /allow read: if isSignedIn\(\);/);
});

test('non-admin user document updates have no permissive catch-all branch', () => {
  const block = blockFor('users/{userId}');
  const updateRule = block.match(/allow update:([\s\S]*?)\n      allow delete:/)?.[1];
  assert.ok(updateRule, 'Missing user update rule');
  assert.equal((updateRule.match(/isOwner\(userId\)/g) || []).length, 3,
    'Only the three explicit self-service update cases should be allowed');
  assert.doesNotMatch(updateRule, /!request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasAny/);
});

test('review writes are account-scoped, bounded and retryable only after rejection', () => {
  const block = blockFor('reviews/{reviewId}');
  assert.match(block, /reviewId == request\.auth\.uid/);
  assert.match(block, /incoming\(\)\.status == 'pending'/);
  assert.match(block, /existing\(\)\.status == 'rejected'/);
  assert.match(block, /request\.resource\.data\.keys\(\)\.hasOnly\(\[/);
  assert.match(block, /allow delete: if isAdmin\(\);/);
  const service = readFileSync(new URL('../src/services/reviewsService.ts', import.meta.url), 'utf8');
  assert.match(service, /setDoc\(reviewDoc\(payload\.userId\)/);
  assert.match(service, /createdAt: serverTimestamp\(\)/);
  assert.doesNotMatch(service, /addDoc\(reviewsCollection\(\)/);
});

test('user-created admin notifications use fixed identities and match an atomic profile request', () => {
  const block = blockFor('adminNotifications/{notificationId}');
  assert.match(block, /notificationId == 'registration_' \+ request\.auth\.uid/);
  assert.match(block, /notificationId == 'vip_' \+ request\.auth\.uid \+ '_' \+ incoming\(\)\.selectedPlan/);
  assert.match(block, /getAfter\(userPath\(request\.auth\.uid\)\)\.data\.membershipStatus == 'pending'/);
  assert.match(block, /existing\(\)\.read == true/);
  const service = readFileSync(new URL('../src/services/authService.ts', import.meta.url), 'utf8');
  assert.match(service, /adminNotifications', `registration_\$\{firebaseUser\.uid\}`/);
  assert.match(service, /adminNotifications', `vip_\$\{user\.id\}_\$\{plan\.id\}`/);
});
