import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import dailyPicks from '../api/daily-picks.js';
import { createDailyDraftRunner } from '../server/ai/dailyDraftRunner.js';
import type { Candidate } from '../server/dailyPickSelection.js';
import type { DailyProposal } from '../src/types.js';
import { proposalMatchKey } from '../server/dailyProposalsStore.js';
import { MemoryFirestore } from './helpers/memoryFirestore.js';
import type { Firestore } from 'firebase-admin/firestore';
import { saveDailyProposals } from '../server/dailyProposalsStore.js';

const date = '2026-12-04';
const now = new Date(`${date}T10:00:00Z`);
const candidate = (i: number, override: Partial<Candidate> = {}): Candidate => ({
  id: `sample-${i}`, source: 'api-football', sport: 'football', fixtureId: i, homeTeam: `Example Home ${i}`,
  awayTeam: `Example Away ${i}`, league: 'Test League', leagueId: i, date, time: '19:00',
  kickoffAt: `${date}T18:00:00Z`, odds: 1.62, oddsUpdatedAt: now.toISOString(),
  prediction: '1X', reasoning: 'Obrazloženje sa dokazom iz testnog izvora.', analysisSource: 'api-predictions',
  access: 'FREE', enabled: true, hidden: false, sortOrder: i, selectionScore: 100 - i, bookmaker: 'Synthetic', ...override,
});

async function call(handler: ReturnType<typeof createDailyDraftRunner> | typeof dailyPicks, method: string, suffix = '') {
  const url = new URL(`https://eliteviptips.com/api/daily-picks?mode=analysis-drafts${suffix}`);
  const req = { method, url: url.pathname + url.search, headers: {} } as IncomingMessage;
  let responseBody = '';
  const headers: Record<string, unknown> = {};
  const response = { statusCode: 200, setHeader(key: string, value: unknown) { headers[key] = value; },
    end(body: string) { responseBody = body; } };
  await handler(req, response as unknown as ServerResponse, url);
  return { code: response.statusCode, data: JSON.parse(responseBody), headers };
}

test('real draft entry point rejects guests, conflicting modes and the wrong method', async () => {
  assert.equal((await call(dailyPicks, 'POST')).code, 403);
  assert.equal((await call(dailyPicks, 'POST', '&mode=products')).code, 400);
  assert.equal((await call(dailyPicks, 'GET')).code, 405);
});

test('preview cannot access provider or storage; dry-run on production does not call AI or write', async () => {
  let calls = 0;
  const deps = {
    authorize: async () => true, now: () => now,
    load: async () => { calls++; return { candidates: [candidate(1)], upcoming: 1, fixturesWithOdds: 1, sourceIssues: [] }; },
    existing: async () => new Set<string>(),
    write: async () => { throw new Error('must not call AI'); },
    save: async () => { throw new Error('must not save'); },
  };
  assert.equal((await call(createDailyDraftRunner({ ...deps, environment: () => 'preview' }), 'POST')).code, 403);
  assert.equal(calls, 0);
  const handler = createDailyDraftRunner({ ...deps, environment: () => 'production' });
  assert.equal((await call(handler, 'POST', '&date=2026-12-02')).code, 400);
  const result = await call(handler, 'POST', '&dryRun=true');
  assert.equal(result.data.saved, 0);
  assert.equal(result.data.eligible, 1);
  assert.equal(result.data.outcome, 'dry_run');
  assert.equal(result.headers['Cache-Control'], 'private, no-store');
  assert.equal(calls, 1);
});

test('saves new private, grounded FREE/VIP drafts only; excludes existing and stale fixtures', async () => {
  let stored: DailyProposal[] = [];
  const handler = createDailyDraftRunner({
    authorize: async () => true, now: () => now, environment: () => 'production',
    load: async () => ({ candidates: [candidate(1), candidate(2, { analysisSource: 'market-odds' }),
      candidate(3, { oddsUpdatedAt: '2026-12-04T08:00:00Z' }), candidate(4), candidate(5),
      candidate(6, { kickoffAt: '2026-12-04T10:10:00Z' })], upcoming: 6, fixturesWithOdds: 4, sourceIssues: [] }),
    existing: async () => new Set([proposalMatchKey(candidate(4))]),
    write: async input => ({ text: input.groundedReasoning, source: input.access === 'FREE' ? 'gemma' : 'grounded-template' }),
    save: async (_day, proposals) => { stored = proposals; return { saved: proposals.length, existing: 0 }; },
  });
  const result = await call(handler, 'POST');
  assert.equal(result.code, 200);
  assert.deepEqual(stored.map(item => [item.analysis.fixtureId, item.analysis.access]), [[1, 'FREE'], [5, 'VIP']]);
  assert.equal(result.data.aiPrepared, 1);
  assert.equal(result.data.saved, 2);
  assert.ok(stored.every(item => item.analysis.enabled === false && item.analysis.hidden && !item.published));
  assert.match(stored[0].reviewNote, /Gemma/);
  assert.ok(!JSON.stringify(result.data).includes('Example Home'));

  const db = new MemoryFirestore() as unknown as Firestore;
  const sameFixture = { ...stored[0], id: 'manual-other-id' };
  assert.equal((await saveDailyProposals(db, date, [stored[0], sameFixture])).saved, 1);
  assert.equal((await saveDailyProposals(db, date, [sameFixture])).saved, 0);
});
