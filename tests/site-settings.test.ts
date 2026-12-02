import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSiteSettings } from '../src/utils/siteSettings.ts';

test('site settings default to 3 public daily picks and free Safe Pick', () => {
  const settings = normalizeSiteSettings(undefined);
  assert.equal(settings.dailyFreeLimit, 3);
  assert.equal(settings.safePickAccess, 'FREE');
});

test('site settings accept daily limits through 6 and the two access modes', () => {
  assert.equal(normalizeSiteSettings({ dailyFreeLimit: 4, safePickAccess: 'LOCKED' }).dailyFreeLimit, 4);
  assert.equal(normalizeSiteSettings({ dailyFreeLimit: 5 }).dailyFreeLimit, 5);
  assert.equal(normalizeSiteSettings({ dailyFreeLimit: 6 }).dailyFreeLimit, 6);
  assert.equal(normalizeSiteSettings({ dailyFreeLimit: 2 as any }).dailyFreeLimit, 3);
  assert.equal(normalizeSiteSettings({ safePickAccess: 'invalid' as any }).safePickAccess, 'FREE');
});
