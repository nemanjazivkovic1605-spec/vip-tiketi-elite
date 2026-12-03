import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import dailyPicks from '../api/daily-picks.js';
import { createDailyPublicationStatusHandler, summarizeFreePublication } from '../server/dailyPublicationStatus.js';

const now = new Date('2026-12-03T12:00:00Z');
const date = '2026-12-03';
const row = (override: Record<string, unknown> = {}) => ({ date, access: 'FREE', ...override });
const run = async (handler: ReturnType<typeof createDailyPublicationStatusHandler>, method: string, suffix = '') => {
  const headers: Record<string, unknown> = {};
  let body = '';
  const res = {
    statusCode: 200,
    setHeader(name: string, value: unknown) { headers[name] = value; },
    end(data: string) { body = data; },
  };
  await handler({ method, url: '/api/daily-picks?mode=publication-status' + suffix, headers: {} } as IncomingMessage, res as unknown as ServerResponse);
  return { status: res.statusCode, headers, data: JSON.parse(body) };
};
test('publication status rejects unauthorized and non-GET requests without reading projections', async () => {
  let reads = 0;
  const load = async () => { reads++; return []; };
  assert.equal((await run(createDailyPublicationStatusHandler(async () => false, load), 'GET')).status, 403);
  assert.equal((await run(createDailyPublicationStatusHandler(async () => true, load), 'POST')).status, 405);
  assert.equal(reads, 0);
});

test('publication status uses an exact date and bounded reads without changing publication flow', async () => {
  const handler = createDailyPublicationStatusHandler(async () => true, async (when, limit) => {
    assert.equal(when, date);
    assert.equal(limit, 51);
    return [row({ publishedAt: '2026-12-03T08:00:00Z', automation: 'daily-picks', sensitive: 'discarded' })];
  }, () => now);
  const response = await run(handler, 'GET');
  assert.equal(response.status, 200);
  assert.equal(response.headers['Cache-Control'], 'private, no-store');
  assert.equal(response.data.latestObservedAutomatedPublishedAt, '2026-12-03T08:00:00.000Z');
  assert.ok(!JSON.stringify(response.data).includes('discarded'));
  assert.equal((await run(handler, 'GET', '&date=2026-11-25')).status, 400);
  assert.equal((await run(handler, 'GET', '&date=2026-12-03&date=2026-12-04')).status, 400);
  const endpoint = readFileSync(new URL('../api/daily-picks.ts', import.meta.url), 'utf8');
  assert.ok(endpoint.indexOf('return dailyPublicationStatusHandler(request, response)') < endpoint.indexOf('const cronRequest'));
});

test('report excludes non-FREE and hidden rows; absence of explicit timestamp is not filled in', () => {
  const report = summarizeFreePublication(date, [
    row({ createdAt: '2026-12-03T11:30:00Z' }),
    row({ publishedAt: '2026-12-03T09:00:00+01:00', automation: 'daily-picks' }),
    row({ publishedAt: '2026-12-03T10:00:00Z' }),
    row({ publishedAt: '2026-12-03T11:00:00Z', access: 'VIP' }),
    row({ publishedAt: '2026-12-03T11:00:00Z', hidden: true }),
    row({ publishedAt: '2026-12-03T13:00:00Z' }),
  ], now);
  assert.equal(report.projectionCount, 4);
  assert.equal(report.verifiedTimestampCount, 2);
  assert.equal(report.latestObservedPublishedAt, '2026-12-03T10:00:00.000Z');
  assert.equal(report.latestObservedAutomatedPublishedAt, '2026-12-03T08:00:00.000Z');
  assert.equal(summarizeFreePublication(date, Array.from({ length: 51 }, () => row()), now).truncated, true);
});

test('daily-picks entry point keeps publication diagnostics separate from the job', async () => {
  assert.equal((await run(dailyPicks, 'GET')).status, 403);
  assert.equal((await run(dailyPicks, 'POST')).status, 405);
  assert.equal((await run(dailyPicks, 'GET', '&mode=products')).status, 400);
});
