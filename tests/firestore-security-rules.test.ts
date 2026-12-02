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
  assert.doesNotMatch(updateRule, /dailyTipsApproved/);
  assert.match(block, /incoming\(\)\.dailyTipsApproved == false/);
  const authService = readFileSync(new URL('../src/services/authService.ts', import.meta.url), 'utf8');
  const initialUser = authService.match(/const initialUserPayload =[\s\S]*?\n};/)?.[0];
  assert.ok(initialUser, 'Missing user profile initializer');
  assert.match(initialUser, /dailyTipsApproved: false/);
});

test('daily private analysis access requires the separate admin-granted FREE approval', () => {
  const daily = blockFor('dailyAnalyses/{analysisId}');
  assert.match(daily, /allow read: if isAdmin\(\) \|\| hasVipAccess\(\);/);
  assert.doesNotMatch(daily, /hasApprovedDailyTipsAccess/);
  const freeProjection = blockFor('freeDailyAnalyses/{analysisId}');
  assert.match(freeProjection, /publicProjectionVersion == 1/);
  assert.match(freeProjection, /sanitizedProjection == true/);
  assert.match(freeProjection, /freeVisibility in \['PUBLIC_FULL', 'PUBLIC_PICK'\]/);
  assert.match(freeProjection, /resource\.data\.enabled == true && resource\.data\.hidden == false/);
  assert.match(freeProjection, /allow create, update: if isAdmin\(\) &&[\s\S]*?request\.resource\.data\.keys\(\)\.hasOnly/);
  assert.match(freeProjection, /allow get: if resource\.data\.publicProjectionVersion == 1/);
  assert.match(freeProjection, /allow list: if resource\.data\.publicProjectionVersion == 1/);
  assert.match(freeProjection, /resource\.data\.keys\(\)\.hasOnly/);
  assert.doesNotMatch(freeProjection, /'confidence'/);
  const approvedProjection = blockFor('approvedFreeDailyAnalyses/{analysisId}');
  assert.match(approvedProjection, /hasApprovedDailyTipsAccess\(\)/);
  assert.match(approvedProjection, /sanitizedProjection == true/);
  assert.match(approvedProjection, /resource\.data\.enabled == true && resource\.data\.hidden == false/);
  assert.match(approvedProjection, /allow create, update: if isAdmin\(\) &&[\s\S]*?request\.resource\.data\.keys\(\)\.hasOnly/);
  assert.match(approvedProjection, /allow get: if resource\.data\.publicProjectionVersion == 1/);
  assert.match(approvedProjection, /allow list: if resource\.data\.publicProjectionVersion == 1/);
  assert.match(approvedProjection, /resource\.data\.keys\(\)\.hasOnly/);
  assert.doesNotMatch(approvedProjection, /'confidence'/);
  const dailyService = readFileSync(new URL('../src/services/dailyAnalysesService.ts', import.meta.url), 'utf8');
  assert.match(dailyService, /where\('publicProjectionVersion', '==', DAILY_PUBLIC_PROJECTION_VERSION\)[\s\S]*?where\('sanitizedProjection', '==', true\)[\s\S]*?where\('freeVisibility', 'in', \['PUBLIC_PICK', 'APPROVED'\]\)/);
  assert.match(dailyService, /where\('type', '==', 'FREE'\)/);
  const indexes = JSON.parse(readFileSync(new URL('../firestore.indexes.json', import.meta.url), 'utf8')) as { indexes: Array<{ collectionGroup: string; fields: Array<{ fieldPath: string }> }> };
  const approvedIndex = indexes.indexes.find((index) => index.collectionGroup === 'approvedFreeDailyAnalyses');
  const publicFreeIndex = indexes.indexes.find((index) => index.collectionGroup === 'freeDailyAnalyses');
  assert.ok(publicFreeIndex?.fields.some((field) => field.fieldPath === 'sanitizedProjection'));
  assert.ok(approvedIndex?.fields.some((field) => field.fieldPath === 'publicProjectionVersion'));
  assert.ok(approvedIndex?.fields.some((field) => field.fieldPath === 'sanitizedProjection'));
  assert.ok(approvedIndex?.fields.some((field) => field.fieldPath === 'freeVisibility'));
  assert.ok(approvedIndex?.fields.some((field) => field.fieldPath === 'type'));
});

test('admin changes to daily access or date re-run slot allocation and projection synchronization', () => {
  const service = readFileSync(new URL('../src/services/dailyAnalysesService.ts', import.meta.url), 'utf8');
  const start = service.indexOf('updateManualAnalysis: async');
  const end = service.indexOf('generateAiAnalysis:', start);
  assert.ok(start >= 0 && end > start);
  const updateMethod = service.slice(start, end);
  assert.match(updateMethod, /patch\.access !== undefined \|\| patch\.date !== undefined/);
  assert.match(updateMethod, /getDoc\(doc\(db, COLLECTION, id\)\)/);
  assert.match(updateMethod, /dailyAnalysesService\.saveManualAnalysis\([\s\S]*?\.\.\.existing\.data\(\), \.\.\.patch, id/);
  assert.match(service, /assignDailyFreeSlot\(analysis\.access, sameDateFreeEdit/);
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
