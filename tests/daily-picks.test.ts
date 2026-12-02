import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildCandidate, buildCandidates, isUpcomingFixture, selectDailyPicks, type Fixture, type Odds, type Prediction } from '../server/dailyPickSelection.ts';
import { applyDailyResult, isDailyFreeAutoPublishEnabled, planDailyPublicationDryRun, publicationSlots, publishDailyCandidates } from '../server/dailyPublication.ts';
import { selectDailyPublicationCandidates } from '../server/dailyPublication.ts';
import { evaluateFullTimePrediction } from '../src/utils/predictionResults.ts';
import { isCronRequest } from '../server/adminAuth.ts';
import { validateFootballRequest } from '../server/footballData.ts';
import dailyHandler from '../api/daily-picks.ts';
import { fullTimeFixtureScore, footballDataRegularScore } from '../server/resultScores.ts';
import { toApprovedFreeDailyProjection, toPublicFreeDailyProjection } from '../src/utils/dailyFreeProjection.ts';

const now = new Date('2099-11-10T08:00:00Z');
const fixture = (id = 1, league = 912): Fixture => ({
  fixture: { id, date: '2099-11-10T18:00:00Z', status: { short: 'NS' } },
  league: { id: league, name: 'Regional Division', country: 'Serbia' },
  teams: { home: { id: id * 2, name: `Home ${id}` }, away: { id: id * 2 + 1, name: `Away ${id}` } },
});
const odds = (id = 1, value = '1.45'): Odds[] => [{ fixture: { id }, update: now.toISOString(), bookmakers: [{ id: 6, name: 'Example bookmaker', bets: [
  { name: 'Double Chance', values: [{ value: 'Home/Draw', odd: value }] },
] }] }];
const model = (id = 1): Prediction => ({
  teams: { home: { id: id * 2 }, away: { id: id * 2 + 1 } },
  predictions: { winner: { id: id * 2 }, win_or_draw: true, percent: { home: '50%', draw: '25%', away: '25%' } },
});
const candidate = (id = 1, league = 912) => ({ ...buildCandidate(fixture(id, league), odds(id), model(id), now)!,
  aiSource: 'gemini' as const, dailyFreeReviewStatus: 'accepted' as const, dataQualityScore: 80,
  freeAnalysis: 'Test-only validated Gemini analysis for an isolated candidate; it makes no claim about a real match.',
});

// A transactional test store records complete projections and serializes overlapping invocations.
class MemoryFirestore {
  documents = new Map<string, any>();
  private queue = Promise.resolve();
  collection(name: string) {
    return { doc: (id: string) => ({ path: `${name}/${id}`, id }), where: (field: string, op: string, value: any) => ({ collection: name, field, op, value }) };
  }
  snapshot(ref: any) {
    if (ref.collection) return { docs: [...this.documents].filter(([path, data]) => path.startsWith(`${ref.collection}/`) && data[ref.field] === ref.value)
      .map(([path, data]) => ({ id: path.split('/')[1], exists: true, data: () => data })) };
    const data = this.documents.get(ref.path);
    return { id: ref.id, exists: data !== undefined, data: () => data };
  }
  runTransaction<T>(run: (transaction: any) => Promise<T>): Promise<T> {
    const task = this.queue.then(async () => {
      const writes: Array<() => void> = [];
      const transaction = {
        get: async (ref: any) => this.snapshot(ref),
        getAll: async (...refs: any[]) => refs.map((ref) => this.snapshot(ref)),
        create: (ref: any, data: any) => { assert.equal(this.documents.has(ref.path), false); writes.push(() => this.documents.set(ref.path, data)); },
        set: (ref: any, data: any, options?: any) => writes.push(() => this.documents.set(ref.path, options?.merge ? { ...this.documents.get(ref.path), ...data } : data)),
        update: (ref: any, data: any) => writes.push(() => this.documents.set(ref.path, { ...this.documents.get(ref.path), ...data })),
        delete: (ref: any) => writes.push(() => { this.documents.delete(ref.path); }),
      };
      const result = await run(transaction);
      writes.forEach((write) => write());
      return result;
    });
    this.queue = task.then(() => undefined, () => undefined);
    return task;
  }
}

test('accepts lower leagues and uses the provider prediction and actual bookmaker price', () => {
  const value = candidate();
  assert.equal(value.leagueId, 912);
  assert.equal(value.prediction, '1X');
  assert.equal(value.odds, 1.45);
  assert.equal(value.confidence, 75);
  assert.equal(value.date, '2099-11-10');
  assert.equal(value.time, '19:00');
  assert.match(value.reasoning, /Home 1 - Away 1/);
  assert.match(value.reasoning, /75%/);
});

test('excludes started, completed, postponed and imminent fixtures', () => {
  for (const status of ['FT', 'LIVE', '1H', 'PST', 'TBD']) {
    const item = fixture(); item.fixture.status.short = status;
    assert.equal(isUpcomingFixture(item, now), false);
  }
  const item = fixture(); item.fixture.date = '2099-11-10T08:10:00Z';
  assert.equal(buildCandidate(item, odds(), model(), now), null);
});

test('does not invent a pick when probabilities or bookmaker odds are missing', () => {
  assert.equal(buildCandidate(fixture(), [], model(), now), null);
  assert.equal(buildCandidate(fixture(), odds(), {}, now), null);
  const wrong = model(); wrong.teams!.home!.id = 999;
  assert.equal(buildCandidate(fixture(), odds(), wrong, now), null);
  const invalid = model(); invalid.predictions!.percent!.home = 'not available';
  assert.equal(buildCandidate(fixture(), odds(), invalid, now), null);
});

test('does not confuse first half odds or another fixture with the full time market', () => {
  const offers = odds(); offers[0].bookmakers[0].bets[0].name = 'Double Chance First Half';
  assert.equal(buildCandidate(fixture(), offers, model(), now), null);
  assert.equal(buildCandidate(fixture(), odds(999), model(), now), null);
});

test('uses the best actual price for the same pick and omits bookmaker names from public analysis', () => {
  const lower = odds(1, '1.80');
  lower[0].bookmakers[0].name = 'Alpha bookmaker';
  const higher = odds(1, '2.10');
  higher[0].bookmakers[0].name = 'Zulu bookmaker';
  const stale = odds(1, '2.50');
  stale[0].update = '2099-11-09T08:00:00Z';
  const pick = buildCandidate(fixture(), [...lower, ...higher, ...stale], model(), now)!;
  assert.equal(pick.prediction, '1X');
  assert.equal(pick.odds, 2.10);
  assert.equal(pick.bookmaker, 'Zulu bookmaker');
  assert.ok(!pick.reasoning.includes('Zulu bookmaker'));
  assert.equal(buildCandidate(fixture(), lower, model(), now)!.odds, 1.80);
});

test('chooses one FREE and two VIP picks with unique fixtures and league diversity', () => {
  const values = [candidate(1, 912), candidate(2, 912), candidate(3, 41), candidate(4, 42)];
  const picks = selectDailyPicks(values, ['FREE', 'VIP', 'VIP']);
  assert.deepEqual(picks.map((item) => item.access), ['FREE', 'VIP', 'VIP']);
  assert.equal(new Set(picks.map((item) => item.fixtureId)).size, 3);
  assert.equal(new Set(picks.map((item) => item.leagueId)).size, 3);
  assert.equal(selectDailyPicks([candidate()], ['FREE', 'VIP', 'VIP']).length, 1);
});

test('automatic FREE slot requires an accepted Gemini review and the configured real-odds band', () => {
  const reviewed = candidate();
  const picks = selectDailyPicks([reviewed], ['FREE'], 0, { requireGeminiFreeReview: true });
  assert.equal(picks.length, 1);
  assert.equal(picks[0].aiSource, 'gemini');
  assert.equal(picks[0].confidence, undefined);
  assert.equal(picks[0].freeAnalysis, reviewed.freeAnalysis);
  assert.equal(selectDailyPicks([{ ...reviewed, aiSource: 'fallback' }], ['FREE'], 0, { requireGeminiFreeReview: true }).length, 0);
  assert.equal(selectDailyPicks([{ ...reviewed, dailyFreeReviewStatus: 'unavailable' }], ['FREE'], 0, { requireGeminiFreeReview: true }).length, 0);
  assert.equal(selectDailyPicks([{ ...reviewed, odds: 1.51 }], ['FREE'], 0, { requireGeminiFreeReview: true }).length, 0);
  assert.equal(selectDailyPicks([{ ...reviewed, odds: 1.39 }], ['FREE'], 0, { requireGeminiFreeReview: true }).length, 0);
});

test('FREE candidates remain previewable but are not written until the server-only publication gate is enabled', async () => {
  const previous = process.env.DAILY_FREE_AUTO_PUBLISH_ENABLED;
  delete process.env.DAILY_FREE_AUTO_PUBLISH_ENABLED;
  try {
    const values = [candidate(1), candidate(2), candidate(3), candidate(4)];
    const preview = selectDailyPublicationCandidates('2099-11-10', values, [], now);
    assert.ok(preview.some((item) => item.access === 'FREE'));
    assert.equal(isDailyFreeAutoPublishEnabled(), false);
    const plan = planDailyPublicationDryRun('2099-11-10', values, [], now, undefined, isDailyFreeAutoPublishEnabled());
    assert.ok(plan.picks.some((item) => item.access === 'FREE'));
    assert.equal(plan.gatedFreePicks, plan.picks.filter((item) => item.access === 'FREE').length);
    const writableVip = plan.picks.filter((item) => item.access === 'VIP').length;
    assert.equal(plan.plannedWrites, writableVip ? writableVip * 4 + 2 : 0);
    const db = new MemoryFirestore();
    const result = await publishDailyCandidates(db as any, '2099-11-10', values, now);
    assert.equal(result.saved, 2);
    assert.equal([...db.documents.values()].filter((item: any) => item.access === 'FREE').length, 0);
    assert.equal([...db.documents.values()].filter((item: any) => item.access === 'VIP').length, 2);
  } finally {
    if (previous === undefined) delete process.env.DAILY_FREE_AUTO_PUBLISH_ENABLED;
    else process.env.DAILY_FREE_AUTO_PUBLISH_ENABLED = previous;
  }
});

test('daily FREE automation gate only opens for the exact server-side true value', () => {
  const previous = process.env.DAILY_FREE_AUTO_PUBLISH_ENABLED;
  try {
    for (const value of [undefined, 'false', 'TRUE', '1', ' true ']) {
      if (value === undefined) delete process.env.DAILY_FREE_AUTO_PUBLISH_ENABLED;
      else process.env.DAILY_FREE_AUTO_PUBLISH_ENABLED = value;
      assert.equal(isDailyFreeAutoPublishEnabled(), false);
    }
    process.env.DAILY_FREE_AUTO_PUBLISH_ENABLED = 'true';
    assert.equal(isDailyFreeAutoPublishEnabled(), true);
  } finally {
    if (previous === undefined) delete process.env.DAILY_FREE_AUTO_PUBLISH_ENABLED;
    else process.env.DAILY_FREE_AUTO_PUBLISH_ENABLED = previous;
  }
});

test('assigns the six FREE access slots without exposing protected analysis', () => {
  const values = Array.from({ length: 8 }, (_, index) => ({ ...candidate(index + 1), freeAnalysis: undefined,
    reasoning: `Private reasoning ${index + 1}` }));
  const selected = selectDailyPicks(values, Array.from({ length: 6 }, () => 'FREE' as const));
  assert.deepEqual(selected.map((item) => item.freeVisibility), ['PUBLIC_FULL', 'PUBLIC_PICK', 'PUBLIC_PICK', 'APPROVED', 'APPROVED', 'APPROVED']);
  const publicFull = toPublicFreeDailyProjection(selected[0]);
  const publicPick = toPublicFreeDailyProjection(selected[1]);
  const approvedProjection = toApprovedFreeDailyProjection({ ...selected[3], vipAnalysis: 'VIP only content' });
  const privateOnly = toPublicFreeDailyProjection(selected[3]);
  assert.equal(publicFull.freeAnalysis, 'Private reasoning 1');
  assert.equal(publicPick.prediction, selected[1].prediction);
  assert.equal('freeAnalysis' in publicPick, false);
  assert.equal('reasoning' in publicPick, false);
  assert.equal(privateOnly, null);
  assert.equal('homeFormPercent' in publicPick, false);
  assert.equal(approvedProjection.freeAnalysis, 'Private reasoning 4');
  assert.equal('vipAnalysis' in approvedProjection, false);
  assert.equal(approvedProjection.sanitizedProjection, true);
  assert.equal('confidence' in approvedProjection, false);
  assert.equal('confidence' in publicFull, false);
  assert.equal(selectDailyPicks(values, Array.from({ length: 7 }, () => 'FREE' as const)).length, 6);
});

test('goal and BTTS markets require real averages, real odds and positive model value', () => {
  const prediction = model();
  for (const team of [prediction.teams!.home!, prediction.teams!.away!]) team.league = {
    fixtures: { played: { total: 10 } }, goals: { for: { average: { total: '1.7' } }, against: { average: { total: '1.4' } } },
  };
  const prices = odds();
  prices[0].bookmakers[0].bets.push(
    { name: 'Goals Over/Under', values: [{ value: 'Over 1.5', odd: '1.40' }, { value: 'Over 2.5', odd: '1.85' }, { value: 'Under 3.5', odd: '1.90' }] },
    { name: 'Both Teams Score', values: [{ value: 'Yes', odd: '1.90' }] },
  );
  const candidates = buildCandidates(fixture(), prices, prediction, now);
  assert.ok(candidates.some((item) => item.prediction === 'GG'));
  assert.ok(candidates.some((item) => item.prediction === 'Over 2.5'));
  assert.ok(candidates.every((item) => item.selectionScore > 0));
  assert.deepEqual(buildCandidates(fixture(), prices, model(), now).map((item) => item.prediction), ['1X']);
  assert.equal(buildCandidates(fixture(), [], prediction, now).length, 0);
});

test('VIP slots reject prices below 1.20 and prefer different available market categories', () => {
  const candidates = [
    { ...candidate(1), marketCategory: 'goals' }, { ...candidate(2), marketCategory: 'goals' },
    { ...candidate(3), marketCategory: 'btts' }, { ...candidate(4), marketCategory: 'double_chance' },
    { ...candidate(5), marketCategory: 'result', odds: 1.18, confidence: 95, selectionScore: 0 },
  ];
  const picks = selectDailyPicks(candidates, ['FREE', 'VIP', 'VIP']);
  assert.equal(new Set(picks.map((item) => item.marketCategory)).size, 3);
  assert.ok(picks.filter((item) => item.access === 'VIP').every((item) => item.odds >= 1.2));
});

test('publishes consistent private, FREE and locked public projections atomically', async () => {
  const db = new MemoryFirestore();
  const result = await publishDailyCandidates(db as any, '2099-11-10', Array.from({ length: 6 }, (_, index) => candidate(index + 1)), now, { allowFreeAutoPublish: true });
  assert.equal(result.saved, 5);
  const freeAnalysis = [...db.documents].find(([path]) => path.startsWith('freeDailyAnalyses/'))?.[1];
  assert.equal(freeAnalysis.access, 'FREE');
  assert.equal(freeAnalysis.vipAnalysis, undefined);
  assert.equal(freeAnalysis.sanitizedProjection, true);
  assert.equal(freeAnalysis.publishedAt, now.toISOString());
  const vipId = [...db.documents].find(([path]) => path.startsWith('publicDailyAnalyses/'))?.[0].split('/')[1];
  const vip = db.documents.get(`publicDailyAnalyses/${vipId}`);
  assert.deepEqual(Object.keys(vip).sort(), ['date', 'id', 'league', 'locked', 'sport', 'status', 'time', 'type']);
  const publicTicket = db.documents.get(`publicTickets/daily-${vipId}`);
  assert.equal(publicTicket.locked, true);
  assert.equal(publicTicket.matches[0].prediction, '');
  assert.equal(publicTicket.analysis, '');
  assert.notEqual(db.documents.get(`tickets/daily-${vipId}`).matches[0].prediction, '');
});

test('daily publication supports a configured six FREE limit and gives only first three public picks', async () => {
  const db = new MemoryFirestore();
  db.documents.set('settings/site', { dailyFreeLimit: 6 });
  const result = await publishDailyCandidates(db as any, '2099-11-10', Array.from({ length: 10 }, (_, index) => candidate(index + 1)), now, { allowFreeAutoPublish: true });
  assert.equal(result.saved, 8);
  const free = [...db.documents].filter(([path]) => path.startsWith('dailyAnalyses/'))
    .map(([, item]) => item).filter((item) => item.access === 'FREE').sort((a, b) => a.freeSlot - b.freeSlot);
  assert.equal(free.length, 6);
  assert.deepEqual(free.map((item) => item.freeVisibility), ['PUBLIC_FULL', 'PUBLIC_PICK', 'PUBLIC_PICK', 'APPROVED', 'APPROVED', 'APPROVED']);
  for (const item of free.slice(1, 3)) {
    const projection = db.documents.get(`freeDailyAnalyses/${item.id}`);
    assert.equal(projection.freeAnalysis, undefined);
    assert.equal(projection.confidence, undefined);
  }
  for (const item of free.slice(3)) assert.equal(db.documents.has(`freeDailyAnalyses/${item.id}`), false);
});

test('daily dry-run includes six FREE recommendations but excludes them from writes while the gate is closed', () => {
  const candidates = Array.from({ length: 8 }, (_, index) => candidate(index + 1, 100 + index));
  const plan = planDailyPublicationDryRun('2099-11-10', candidates, [], now, 6, false);
  assert.equal(plan.picks.filter((item) => item.access === 'FREE').length, 6);
  assert.equal(plan.gatedFreePicks, 6);
  assert.equal(plan.plannedWrites, plan.picks.filter((item) => item.access === 'VIP').length * 4 + 2);
});

test('daily picks API preflight and dry-run both honor the configured FREE limit', () => {
  const route = readFileSync(new URL('../api/daily-picks.ts', import.meta.url), 'utf8');
  assert.match(route, /const dailyFreeLimit = \(await db\.collection\('settings'\)\.doc\('site'\)\.get\(\)\)\.data\(\)\?\.dailyFreeLimit/);
  assert.match(route, /publicationSlots\(\[\.\.\.reserved\.values\(\)\], dailyFreeLimit\)/);
  assert.match(route, /planDailyPublicationDryRun\([\s\S]*?dailyFreeLimit/);
});

test('overlapping executions do not duplicate or replace existing published picks', async () => {
  const db = new MemoryFirestore();
  const values = [candidate(1), candidate(2), candidate(3), candidate(4)];
  const runs = await Promise.all([publishDailyCandidates(db as any, '2099-11-10', values, now, { allowFreeAutoPublish: true }), publishDailyCandidates(db as any, '2099-11-10', values, now, { allowFreeAutoPublish: true })]);
  assert.equal(runs.reduce((sum, run) => sum + run.saved, 0), 4);
  assert.equal([...db.documents.keys()].filter((key) => key.startsWith('dailyAnalyses/')).length, 4);
});

test('manual edits, hiding and admin deletion survive the next automatic run', async () => {
  const db = new MemoryFirestore();
  const values = [candidate(1), candidate(2), candidate(3), candidate(4), candidate(5)];
  await publishDailyCandidates(db as any, '2099-11-10', values, now, { allowFreeAutoPublish: true });
  const edited = db.documents.get('dailyAnalyses/api-football-1');
  db.documents.set('dailyAnalyses/api-football-1', { ...edited, prediction: 'NG', odds: 2.2, manualOverride: true, hidden: true });
  db.documents.delete('dailyAnalyses/api-football-2');
  db.documents.delete('tickets/daily-api-football-2');
  const repeated = await publishDailyCandidates(db as any, '2099-11-10', values, now, { allowFreeAutoPublish: true });
  assert.equal(repeated.saved, 0);
  assert.equal(db.documents.get('dailyAnalyses/api-football-1').prediction, 'NG');
  assert.equal(db.documents.has('dailyAnalyses/api-football-2'), false);
});

test('does not overwrite a manually moved match outside the requested date', async () => {
  const db = new MemoryFirestore();
  const edited = { ...candidate(), date: '2099-11-11', prediction: 'NG', manualOverride: true };
  db.documents.set('dailyAnalyses/api-football-1', edited);
  const result = await publishDailyCandidates(db as any, '2099-11-10', [candidate()], now, { allowFreeAutoPublish: true });
  assert.equal(result.saved, 0);
  assert.equal(db.documents.get('dailyAnalyses/api-football-1'), edited);
});

test('skips a delayed publication after kickoff instead of backdating it', async () => {
  const db = new MemoryFirestore();
  const result = await publishDailyCandidates(db as any, '2099-11-10', [candidate()], new Date('2099-11-10T18:01:00Z'), { allowFreeAutoPublish: true });
  assert.equal(result.saved, 0);
  assert.equal(db.documents.size, 0);
});

test('manual picks consume the daily slots too', () => {
  assert.deepEqual(publicationSlots([{ id: 'manual', access: 'FREE' }]), ['FREE', 'FREE', 'VIP', 'VIP']);
  assert.deepEqual(publicationSlots([], 4), ['FREE', 'FREE', 'FREE', 'FREE', 'VIP', 'VIP']);
  assert.deepEqual(publicationSlots([
    { id: 'manual-1', access: 'FREE' }, { id: 'manual-2', access: 'FREE' },
  ], 3), ['FREE', 'VIP', 'VIP']);
});

test('settles from the latest edited prediction and strips VIP text from public history', async () => {
  const db = new MemoryFirestore();
  await publishDailyCandidates(db as any, '2099-11-10', [candidate(1), candidate(2)], now, { allowFreeAutoPublish: true });
  const original = db.documents.get('dailyAnalyses/api-football-2');
  db.documents.set('dailyAnalyses/api-football-2', { ...original, prediction: 'NG', manualOverride: true });
  assert.equal(await applyDailyResult(db as any, original, { fixtureStatus: 'FT', homeScore: 1, awayScore: 0, finished: true, postponed: false }, evaluateFullTimePrediction as any), true);
  assert.equal(db.documents.get('dailyAnalyses/api-football-2').status, 'WON');
  assert.equal(db.documents.get('tickets/daily-api-football-2').matches[0].prediction, 'NG');
  const publicTicket = db.documents.get('publicStatsTickets/daily-api-football-2');
  assert.equal(publicTicket.analysis, '');
  assert.equal(publicTicket.matches[0].analysis, '');
});

test('does not replace a manual result saved while a provider request was in flight', async () => {
  const db = new MemoryFirestore();
  await publishDailyCandidates(db as any, '2099-11-10', [candidate()], now, { allowFreeAutoPublish: true });
  const original = db.documents.get('dailyAnalyses/api-football-1');
  db.documents.set('dailyAnalyses/api-football-1', { ...original, resultManualOverride: true, result: '2:2' });
  assert.equal(await applyDailyResult(db as any, original, { fixtureStatus: 'FT', homeScore: 1, awayScore: 0, finished: true, postponed: false }, evaluateFullTimePrediction as any), false);
  assert.equal(db.documents.get('dailyAnalyses/api-football-1').result, '2:2');
});

test('NG and push settlement use the same full time rules', () => {
  assert.equal(evaluateFullTimePrediction('NG', 1, 0), 'WON');
  assert.equal(evaluateFullTimePrediction('NG', 0, 2), 'WON');
  assert.equal(evaluateFullTimePrediction('NG', 1, 1), 'LOST');
  assert.equal(evaluateFullTimePrediction('Over 2', 2, 0), 'REFUND');
  assert.equal(evaluateFullTimePrediction('Under 2.5', 1, 1), 'WON');
  assert.equal(evaluateFullTimePrediction('handicap unknown', 1, 1), undefined);
  assert.equal(evaluateFullTimePrediction('1', undefined, 0), undefined);
});

test('does not settle a 90-minute pick using extra-time goals or incomplete scores', () => {
  assert.deepEqual(fullTimeFixtureScore({ fixture: { status: { short: 'AET' } }, goals: { home: 2, away: 1 } }), { homeScore: null, awayScore: null });
  assert.deepEqual(fullTimeFixtureScore({ fixture: { status: { short: 'PEN' } }, score: { fulltime: { home: 1, away: 1 } }, goals: { home: 5, away: 4 } }), { homeScore: 1, awayScore: 1 });
  assert.deepEqual(footballDataRegularScore({ duration: 'EXTRA_TIME', fullTime: { home: 2, away: 1 } }), { home: null, away: null });
  assert.deepEqual(footballDataRegularScore({ duration: 'EXTRA_TIME', regularTime: { home: 1, away: 1 }, fullTime: { home: 2, away: 1 } }), { home: 1, away: 1 });
  assert.deepEqual(fullTimeFixtureScore({ goals: { home: 1, away: null } }), { homeScore: null, awayScore: null });
});

test('cron authentication fails closed, including Vercel user-agent spoofing', async () => {
  delete process.env.CRON_SECRET;
  assert.equal(isCronRequest({ headers: { 'user-agent': 'vercel-cron/1.0' } } as any), false);
  let body = '', status = 0;
  await dailyHandler({ method: 'GET', url: '/api/daily-picks', headers: {} } as any,
    { setHeader() {}, set statusCode(value: number) { status = value; }, end(value: string) { body = value; } } as any);
  assert.equal(status, 403);
  assert.match(body, /autorizacija/);
  process.env.CRON_SECRET = 'unit-test-only';
  assert.equal(isCronRequest({ headers: { authorization: 'Bearer unit-test-only' } } as any), true);
  delete process.env.CRON_SECRET;
});

test('public sports proxy rejects unsupported paths, malformed dates and arbitrary hosts', () => {
  for (const path of ['https://example.com', '/users', '/competitions/../../admin']) {
    assert.throws(() => validateFootballRequest(new URL(`https://test/api/football-data?path=${encodeURIComponent(path)}`)));
  }
  assert.throws(() => validateFootballRequest(new URL('https://test/api/football-data?dateFrom=2099-02-30')));
  assert.equal(validateFootballRequest(new URL('https://test/api/football-data?dateFrom=2099-11-10&dateTo=2099-11-10')).path, '/matches');
});
