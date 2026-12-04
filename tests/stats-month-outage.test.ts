import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('the monthly statistics error and retry are independent of summary and empty month states', () => {
  const page = readFileSync(new URL('../src/pages/Stats.tsx', import.meta.url), 'utf8');
  assert.match(page, /selectedMonth && monthLoadError && \([\s\S]*?DataLoadFailure[^\n]*onRetry=\{retryMonthPage\}/);
  assert.match(page, /monthDetailsVisible && !monthLoading && !monthLoadError && selectedTicketRows\.length === 0/);
  assert.match(page, /const retryMonthPage = \(\) => \{\s+resetPublicTicketDataCache\(\);\s+void loadMonthPage\(\);/);
  assert.match(page, /cursor: monthCursor[\s\S]*?catch \{\s+if \(version === monthRequest\.current\) setMonthLoadError\(true\)/);
});
