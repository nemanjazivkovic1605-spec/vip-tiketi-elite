import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldUsePublicHistoryFallback } from '../src/utils/historyPageData.ts';

test('a missing public ticket projection uses the sanitized history fallback instead of silently dropping aggregate rows', () => {
  const ledgerEntries = [{ id: 'published-a' }, { id: 'published-b' }];
  const fallbackRows = [{ id: 'published-a' }, { id: 'published-b' }];
  assert.equal(shouldUsePublicHistoryFallback(ledgerEntries, new Set(['published-a']), fallbackRows), true);
  assert.equal(shouldUsePublicHistoryFallback(ledgerEntries, new Set(['published-a', 'published-b']), fallbackRows), false);
  assert.equal(shouldUsePublicHistoryFallback(ledgerEntries, new Set(), []), false);
});
