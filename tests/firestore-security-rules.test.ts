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
});
