import assert from 'node:assert/strict';
import test from 'node:test';
import {
  readPublicTicketData, readPublicTicketSummary, resetPublicTicketDataCache,
} from '../src/services/publicTicketData.js';
import { TicketStatus, TipPublicationStatus, type Tip } from '../src/types.js';
import { buildStatsMonth, buildStatsSummary, statsEntry } from '../src/utils/publicStats.js';
import { PUBLIC_TICKET_SNAPSHOT_SCHEMA } from '../src/utils/publicTicketSnapshot.js';

const date = '2026-12-04';
const endpoint = '/api/daily-results?action=';
const archiveKey = 'eliteVipTips:verified:public-ticket-archive:v1';
const summaryKey = 'eliteVipTips:verified:public-ticket-summary:v1';

function snapshots(generatedAt: string, count: number) {
  const tips: Tip[] = Array.from({ length: count }, (_, index) => ({
    id: `settled-${index}`, date, publicationStatus: TipPublicationStatus.PUBLISHED,
    isVip: false, locked: false, totalOdds: 1.85, status: TicketStatus.WON,
    analysis: '', matches: [{
      teams: 'Home - Away', homeTeam: 'Home', awayTeam: 'Away', league: 'Premier League',
      prediction: '1', odds: 1.85, time: '13:00', analysis: '',
    }],
  }));
  const month = buildStatsMonth(Object.fromEntries(tips.map((tip) => [tip.id, statsEntry(tip)!])));
  const stats = buildStatsSummary({ '2026-12': month }, count, generatedAt);
  const metadata = { schemaVersion: PUBLIC_TICKET_SNAPSHOT_SCHEMA, generatedAt, latestTicketDate: date, count };
  return {
    archive: { ...metadata, tips },
    summary: { ...metadata, stats, recentTips: tips, day: date, yesterdayWonOdds: null },
  };
}

test('a public ticket outage preserves the last verified snapshot and a cold client reports unavailable', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(`${date}T18:40:00Z`) });
  const { readPublicStatsView } = await import('../src/services/publicStatsSummary.js');
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const stored = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    },
  } });
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  const calls: string[] = [];
  let available: ReturnType<typeof snapshots> | null = null;
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    calls.push(path);
    assert.equal(options.credentials, 'omit');
    if (!available) return new Response(null, { status: 503 });
    return Response.json(path === `${endpoint}public-ticket-archive` ? available.archive : available.summary);
  });

  assert.equal(await readPublicTicketData(), null);
  assert.deepEqual(await readPublicStatsView(), { summary: null, freshness: 'unavailable' });
  assert.equal(stored.size, 0);

  const saved = snapshots(`${date}T17:30:00Z`, 1);
  stored.set(archiveKey, JSON.stringify(saved.archive));
  stored.set(summaryKey, JSON.stringify(saved.summary));
  t.mock.timers.tick(60_001);
  assert.equal((await readPublicTicketData())?.freshness, 'saved');
  assert.equal((await readPublicStatsView()).summary?.all.completedCount, 1);
  assert.equal((await readPublicStatsView()).freshness, 'saved');

  const latest = snapshots(`${date}T18:30:00Z`, 2);
  available = latest;
  resetPublicTicketDataCache();
  t.mock.timers.tick(60_001);
  const before = calls.length;
  const [first, second, stats] = await Promise.all([readPublicTicketData(), readPublicTicketData(), readPublicStatsView()]);
  assert.equal(calls.length - before, 2);
  assert.equal(first, second);
  assert.equal(first?.generatedAt, latest.archive.generatedAt);
  assert.equal(stats.freshness, 'current');
  assert.equal(stats.summary?.all.completedCount, 2);
  assert.equal(JSON.parse(stored.get(archiveKey)!).count, 2);
  assert.equal(JSON.parse(stored.get(summaryKey)!).count, 2);

  available = saved;
  resetPublicTicketDataCache();
  assert.equal((await readPublicTicketData())?.generatedAt, latest.archive.generatedAt);
  assert.equal((await readPublicTicketSummary())?.freshness, 'saved');
  assert.equal(JSON.parse(stored.get(archiveKey)!).count, 2);
  assert.equal(JSON.parse(stored.get(summaryKey)!).count, 2);

  available = {
    archive: { ...latest.archive, count: 0 },
    summary: { ...latest.summary, stats: { ...latest.summary.stats, all: { ...latest.summary.stats.all, completedCount: 0 } } },
  };
  resetPublicTicketDataCache();
  assert.equal((await readPublicTicketData())?.count, 2);
  assert.equal((await readPublicTicketData())?.freshness, 'saved');
  assert.equal((await readPublicTicketSummary())?.stats.all.completedCount, 2);
  assert.equal((await readPublicTicketSummary())?.freshness, 'saved');
  assert.equal(JSON.parse(stored.get(archiveKey)!).count, 2);

  const otherTab = snapshots(`${date}T18:35:00Z`, 3);
  stored.set(archiveKey, JSON.stringify(otherTab.archive));
  stored.set(summaryKey, JSON.stringify(otherTab.summary));
  available = null;
  resetPublicTicketDataCache();
  assert.equal((await readPublicTicketData())?.count, 3);
  assert.equal((await readPublicTicketSummary())?.stats.all.completedCount, 3);

  const preloaded = snapshots(`${date}T18:38:00Z`, 4);
  window.__elitePublicTicketSummaryRequest = {
    startedAt: Date.now(), result: Promise.resolve(preloaded.summary),
  };
  resetPublicTicketDataCache();
  const fetchesBeforePreload = calls.length;
  const [preloadedSummary, duplicateSummary] = await Promise.all([readPublicTicketSummary(), readPublicTicketSummary()]);
  assert.equal(preloadedSummary?.stats.all.completedCount, 4);
  assert.equal(duplicateSummary, preloadedSummary);
  assert.equal(calls.length, fetchesBeforePreload);
  assert.equal(window.__elitePublicTicketSummaryRequest, undefined);

  assert.ok(calls.every((path) => path === `${endpoint}public-ticket-archive` || path === `${endpoint}public-ticket-summary`));
});
