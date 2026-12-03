import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Firestore } from 'firebase-admin/firestore';
import test from 'node:test';
import dailyPicks from '../api/daily-picks.js';
import { createDailyPublicationStatusHandler, summarizeFreePublication } from '../server/dailyPublicationStatus.js';
import { attemptPublicationDiagnostics, publicationAttempt, publicationAttemptOutcome, publicationIsDryRun, readPublicationAttempt, recordPublicationAttempt } from '../server/dailyPublicationAttempt.js';
import { MemoryFirestore } from './helpers/memoryFirestore.js';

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
  const loadAttempt = async () => { reads++; return null; };
  assert.equal((await run(createDailyPublicationStatusHandler(async () => false, load, () => now, loadAttempt), 'GET')).status, 403);
  assert.equal((await run(createDailyPublicationStatusHandler(async () => true, load, () => now, loadAttempt), 'POST')).status, 405);
  assert.equal(reads, 0);
});

test('publication status uses an exact date and bounded reads without changing publication flow', async () => {
  const handler = createDailyPublicationStatusHandler(async () => true, async (when, limit) => {
    assert.equal(when, date);
    assert.equal(limit, 51);
    return [row({ publishedAt: '2026-12-03T08:00:00Z', automation: 'daily-picks', sensitive: 'discarded' })];
  }, () => now, async when => {
    assert.equal(when, date);
    return { ...publicationAttempt(new Date('2026-12-03T09:00:00Z'), 'no_candidates', { upcoming: 8, openFree: 2 }, true),
      sourceIssues: ['provider_limit', 'discarded', 'provider_limit'], rawWarning: 'discarded' };
  });
  const response = await run(handler, 'GET');
  assert.equal(response.status, 200);
  assert.equal(response.headers['Cache-Control'], 'private, no-store');
  assert.equal(response.data.latestObservedAutomatedPublishedAt, '2026-12-03T08:00:00.000Z');
  assert.equal(response.data.lastAttempt.outcome, 'no_candidates');
  assert.equal(response.data.lastAttempt.upcoming, 8);
  assert.equal(response.data.lastAttempt.openFree, 2);
  assert.deepEqual(response.data.lastAttempt.sourceIssues, ['provider_limit']);
  assert.ok(!JSON.stringify(response.data).includes('discarded'));
  assert.equal((await run(handler, 'GET', '&date=2026-11-25')).status, 400);
  assert.equal((await run(handler, 'GET', '&date=2026-12-03&date=2026-12-04')).status, 400);
  const endpoint = readFileSync(new URL('../api/daily-picks.ts', import.meta.url), 'utf8');
  assert.ok(endpoint.indexOf('return dailyPublicationStatusHandler(request, response)') < endpoint.indexOf('const cronRequest'));
});

test('last attempt projection rejects missing, invalid and future diagnostics', async () => {
  const handler = createDailyPublicationStatusHandler(async () => true, async () => [], () => now, async () => undefined);
  assert.equal((await run(handler, 'GET')).data.lastAttempt, null);
  assert.equal(readPublicationAttempt(publicationAttempt(new Date('2026-12-03T13:00:00Z'), 'budget'), now), null);
  assert.equal(readPublicationAttempt({ ...publicationAttempt(now, 'error'), candidates: -1 }, now), null);
});

test('attempt outcomes distinguish partial progress, no eligible candidates and exhausted budget', () => {
  const open = { openFree: 3, openVip: 2 };
  assert.equal(publicationAttemptOutcome({ ...open, savedFree: 3, savedVip: 2 }, false), 'published');
  assert.equal(publicationAttemptOutcome({ ...open, savedFree: 3, savedVip: 0 }, true), 'partial');
  assert.equal(publicationAttemptOutcome({ ...open, savedFree: 0, savedVip: 0 }, false), 'no_candidates');
  assert.equal(publicationAttemptOutcome({ ...open, savedFree: 0, savedVip: 0 }, true), 'budget');
  assert.equal(publicationAttemptOutcome({ openFree: 0, openVip: 0, savedFree: 0, savedVip: 0 }, false), 'no_slots');
});

test('logging failures do not propagate into publication; preview always stays dry', async () => {
  let warnings = 0;
  await attemptPublicationDiagnostics(async () => { throw new Error('log unavailable'); }, () => warnings++);
  assert.equal(warnings, 1);
  assert.equal(publicationIsDryRun(false, 'preview'), true);
  assert.equal(publicationIsDryRun(false, 'development'), true);
  assert.equal(publicationIsDryRun(true, 'production'), true);
  assert.equal(publicationIsDryRun(false, 'production'), false);
});

test('attempt persistence preserves reservations and does not overwrite a newer result', async () => {
  const memory = new MemoryFirestore();
  const db = memory as unknown as Firestore;
  const ref = db.collection('dailyAutomation').doc(date);
  const reservations = [{ id: 'existing-pick', access: 'VIP' }];
  await ref.set({ published: reservations });
  await recordPublicationAttempt(db, date, publicationAttempt(now, 'no_slots'));
  await recordPublicationAttempt(db, date, publicationAttempt(new Date('2026-12-03T11:00:00Z'), 'error'));
  const saved = (await ref.get()).data();
  assert.deepEqual(saved?.published, reservations);
  assert.equal(saved?.lastAttempt.outcome, 'no_slots');
  assert.equal(saved?.lastAttempt.at, now.toISOString());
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
