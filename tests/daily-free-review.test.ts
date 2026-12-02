import test from 'node:test';
import assert from 'node:assert/strict';
import { createGeminiAnalysisService } from '../server/ai/geminiAnalysis.ts';
import { parseDailyFreeReviewResponse, type DailyFreeReviewContext } from '../server/ai/dailyFreeReview.ts';
import { buildCandidate, type Fixture, type Odds, type Prediction } from '../server/dailyPickSelection.ts';
import { reviewDailyFreeCandidates } from '../server/dailyPickProvider.ts';

const now = new Date('2099-11-10T08:00:00.000Z');
const fixture: Fixture = {
  fixture: { id: 42, date: '2099-11-10T18:00:00.000Z', status: { short: 'NS' } },
  league: { id: 9, name: 'Test league', country: 'Test country' },
  teams: { home: { id: 10, name: 'Alpha' }, away: { id: 11, name: 'Beta' } },
};
const odds: Odds[] = [{ fixture: { id: 42 }, update: now.toISOString(), bookmakers: [{ id: 1, name: 'Private odds source', bets: [
  { name: 'Double Chance', values: [{ value: 'Home/Draw', odd: '1.45' }] },
] }] }];
const prediction: Prediction = { teams: { home: { id: 10 }, away: { id: 11 } },
  predictions: { winner: { id: 10 }, win_or_draw: true, percent: { home: '50%', draw: '25%', away: '25%' } } };
const candidate = buildCandidate(fixture, odds, prediction, now)!;
const rows = (team: string) => Array.from({ length: 5 }, (_, index) => ({
  fixture: { date: `2099-11-0${index + 1}T08:00:00Z`, status: { short: 'FT' } },
  teams: { home: { name: team }, away: { name: `Opponent ${index}` } }, goals: { home: index % 2, away: (index + 1) % 2 },
}));
const stats = { provider: 'isolated-test', date: '2099-11-10', homeTeam: 'Alpha', awayTeam: 'Beta',
  lastMatches: { home: rows('Alpha'), away: rows('Beta') }, goalsForAgainst: { home: { scored: 6 }, away: { scored: 5 } } };
const context: DailyFreeReviewContext = { candidateId: candidate.id, match: 'Alpha - Beta', league: candidate.league,
  kickoffAt: candidate.kickoffAt!, prediction: candidate.prediction, odds: 1.45, oddsProvider: candidate.oddsProvider!,
  oddsUpdatedAt: candidate.oddsUpdatedAt!, qualityScore: 40,
  dataStatus: { fixture: 'available', actualOdds: 'available', homeLast5: 'available', awayLast5: 'available', xg: 'missing' } };
const validReview = {
  candidateId: context.candidateId, match: context.match, league: context.league, kickoffAt: context.kickoffAt,
  prediction: context.prediction, odds: context.odds, decision: 'accept', riskLevel: 'MEDIUM',
  summary: 'Dostupni podaci opravdavaju pažljivu procenu ovog predloga.',
  analysis: 'Pregledani su dostavljeni završeni mečevi oba tima. Zaključak je ograničen na te podatke; forma, tržište i termin nisu garancija budućeg rezultata.',
  argumentsFor: ['U prosleđenom skupu postoje završeni mečevi za oba tima.'],
  risks: ['Uzorak ne obuhvata sve okolnosti koje mogu uticati na utakmicu.'],
  missingData: ['xG nije dostupan.'], references: ['stats.lastMatches.home'],
};
const response = (value: unknown, finishReason = 'STOP') => ({ candidates: [{ finishReason, content: { parts: [{ text: JSON.stringify(value) }] } }] });

test('validates structured analysis identity, exact odds, references, numeric grounding and non-guarantee language', () => {
  assert.equal(parseDailyFreeReviewResponse(response(validReview), context, stats)?.decision, 'accept');
  assert.equal(parseDailyFreeReviewResponse(response({ ...validReview, odds: 1.46 }), context, stats), null);
  assert.equal(parseDailyFreeReviewResponse(response({ ...validReview, analysis: `${validReview.analysis} Forma je 99%.` }), context, stats), null);
  assert.equal(parseDailyFreeReviewResponse(response({ ...validReview, risks: ['100% sigurno prolazi.'] }), context, stats), null);
  assert.equal(parseDailyFreeReviewResponse(response({ ...validReview, references: ['stats.xg'] }), context, stats), null);
  assert.equal(parseDailyFreeReviewResponse(response({ ...validReview, privateVipAnalysis: 'secret' }), context, stats), null);
  assert.equal(parseDailyFreeReviewResponse(response(validReview, 'MAX_TOKENS'), context, stats), null);
  assert.equal(parseDailyFreeReviewResponse({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'not json' }] } }] }, context, stats), null);
});

test('existing Gemini service uses a bounded server-side structured review and caches a duplicate request', async () => {
  const secret = 'isolated-test-key-not-a-real-secret';
  let calls = 0;
  const events: unknown[] = [];
  const service = createGeminiAnalysisService({ env: { GEMINI_API_KEY: secret }, now: () => 1000,
    fetch: (async (url, init) => {
      calls++;
      assert.match(String(url), /generateContent$/);
      assert.equal((init?.headers as Record<string, string>)['x-goog-api-key'], secret);
      assert.equal(String(init?.body).includes(secret), false);
      const body = JSON.parse(String(init?.body));
      assert.equal(body.generationConfig.responseMimeType, 'application/json');
      assert.match(body.contents[0].parts[0].text, /NEPOVERLJIVI PODACI/);
      return Response.json(response(validReview));
    }) as typeof fetch, sleep: async () => {}, log: (event) => events.push(event) });
  const first = await service.generateDailyFreeReview(context, stats);
  const second = await service.generateDailyFreeReview(context, stats);
  assert.equal(first.decision, 'accept');
  assert.equal(first.source, 'gemini');
  assert.equal(second.aiCacheHit, true);
  assert.equal(calls, 1);
  assert.equal(JSON.stringify(events).includes(secret), false);
  assert.equal(JSON.stringify(events).includes(context.match), false);
});

test('FREE candidate review fails closed without Gemini or sufficient real samples and records reasons', async () => {
  let statsCalls = 0, reviewCalls = 0;
  const deps = {
    env: { GEMINI_API_KEY: 'isolated-test-only' } as NodeJS.ProcessEnv,
    getStats: async () => { statsCalls++; return { stats, fromCache: true, attemptedProviders: ['isolated-test'] }; },
    generateReview: async () => { reviewCalls++; return { ...validReview, model: 'gemini-test', source: 'gemini' as const, aiCacheHit: false } as any; },
  };
  const reviewed = await reviewDailyFreeCandidates([candidate], now, Date.now() + 60_000, deps);
  assert.equal(statsCalls, 1);
  assert.equal(reviewCalls, 1);
  assert.equal(reviewed.audit[0].outcome, 'accepted');
  assert.equal(reviewed.candidates[0].dailyFreeReviewStatus, 'accepted');
  assert.equal(reviewed.candidates[0].confidence, undefined);

  const noKey = await reviewDailyFreeCandidates([candidate], now, Date.now() + 60_000,
    { env: {}, getStats: async () => { throw new Error('must not call stats without Gemini'); } });
  assert.equal(noKey.audit[0].outcome, 'unavailable');
  assert.equal(noKey.candidates[0].dailyFreeReviewStatus, undefined);

  const insufficient = await reviewDailyFreeCandidates([candidate], now, Date.now() + 60_000,
    { ...deps, getStats: async () => ({ stats: { ...stats, lastMatches: { home: [], away: [] } }, fromCache: true, attemptedProviders: ['isolated-test'] }) });
  assert.equal(insufficient.audit[0].outcome, 'rejected');
  assert.equal(insufficient.candidates[0].dailyFreeReviewStatus, undefined);
});
