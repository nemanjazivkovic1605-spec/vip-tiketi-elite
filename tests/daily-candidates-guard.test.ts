import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyPredictionLimit, loadDailyCandidates } from '../server/dailyPickProvider.ts';
import { buildCandidates, isGroundedDailyAnalysis, selectDailyPicks, type Fixture, type Odds, type Prediction } from '../server/dailyPickSelection.ts';

const day = '2096-11-15';
const fixtures: Fixture[] = Array.from({ length: 11 }, (_, index) => {
  const id = index + 1;
  return {
    fixture: { id, date: `${day}T19:00:00Z`, status: { short: 'NS' } },
    league: { id, name: `League ${id}` },
    teams: { home: { id: id * 2, name: `Home ${id}` }, away: { id: id * 2 + 1, name: `Away ${id}` } },
  };
});
const odds = (id: number, updated: Date): Odds => ({ fixture: { id }, update: updated.toISOString(), bookmakers: [
  { id: 1, name: 'Test bookmaker', bets: [{ name: 'Double Chance', values: [{ value: 'Home/Draw', odd: '1.65' }] }] },
] });
const model = (id: number): Prediction => ({
  teams: { home: { id: id * 2 }, away: { id: id * 2 + 1 } },
  predictions: { winner: { id: id * 2 }, win_or_draw: true, percent: { home: '50%', draw: '25%', away: '25%' } },
});

test('main provider can model more than four distinct matches and respects the override and deadlines', async () => {
  const restore = new Map<string, string | undefined>();
  const set = (name: string, value?: string) => {
    if (!restore.has(name)) restore.set(name, process.env[name]);
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  };
  const previousFetch = globalThis.fetch;
  const requests: string[] = [];
  const now = new Date();
  const reply = (response: unknown[]) => new Response(JSON.stringify({ response }));
  set('API_FOOTBALL_ENABLED', 'true');
  set('API_FOOTBALL_KEY', 'unit-test-budget-default');
  set('SPORTS_API_INTERVAL_MS', '0');
  set('DAILY_PREDICTION_LIMIT');
  set('DAILY_ODDS_PAGE_LIMIT', '1');
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'v3.football.api-sports.io');
    requests.push(url.pathname);
    if (url.pathname === '/fixtures') return reply([fixtures[0], ...fixtures]);
    if (url.pathname === '/odds') return reply(fixtures.map(item => odds(item.fixture.id, item.fixture.id === 1
      ? new Date(now.getTime() - 30 * 60_000) : now)));
    if (url.pathname === '/predictions') return reply([model(Number(url.searchParams.get('fixture')))]);
    throw new Error('Unexpected endpoint');
  };
  try {
    assert.equal(dailyPredictionLimit(1), 4);
    assert.equal(dailyPredictionLimit(99), 10);
    const expanded = await loadDailyCandidates(day, now, Date.now() + 60_000, 5);
    assert.equal(expanded.predictionLimit, 7);
    assert.equal(expanded.fixturesWithOdds, 10, 'duplicate fixtures and stale odds do not count');
    assert.equal(expanded.candidateFixtures, 7);
    assert.equal(expanded.predictionAttempts, 7);
    assert.equal(requests.filter(path => path === '/predictions').length, 7);
    assert.ok(expanded.candidates.every(candidate => candidate.fixtureId !== 1));
    assert.equal(selectDailyPicks(expanded.candidates, ['FREE', 'FREE', 'FREE', 'VIP', 'VIP']).length, 5);

    set('API_FOOTBALL_KEY', 'unit-test-budget-override');
    set('DAILY_PREDICTION_LIMIT', '3');
    requests.length = 0;
    const capped = await loadDailyCandidates(day, now, Date.now() + 60_000, 5);
    assert.equal(capped.predictionLimit, 3);
    assert.equal(capped.predictionAttempts, 3);
    assert.equal(requests.filter(path => path === '/predictions').length, 3);

    requests.length = 0;
    const expired = await loadDailyCandidates(day, now, Date.now() - 1, 5);
    assert.equal(expired.predictionAttempts, 0);
    assert.deepEqual(expired.candidates, []);
    assert.deepEqual(requests, []);
  } finally {
    globalThis.fetch = previousFetch;
    for (const [key, value] of restore) set(key, value);
  }
});

test('FREE only uses an alternative when it would otherwise take one of the last grounded VIP fixtures', () => {
  const now = new Date(`${day}T08:00:00Z`);
  const candidates = fixtures.slice(0, 5).map((fixture) =>
    buildCandidates(fixture, [odds(fixture.fixture.id, now)], model(fixture.fixture.id), now)[0]);
  const [provider, historical, ungrounded, noText, spare] = candidates;
  const marketOnly = { ...ungrounded, analysisSource: 'market-odds' as const, confidence: undefined, reasoning: '', analysis: '', selectionScore: -100 };
  const noReason = { ...noText, reasoning: '  ', analysis: '' };
  const history = { ...historical, analysisSource: 'model-statistics' as const };
  assert.equal(isGroundedDailyAnalysis(marketOnly), false);
  assert.equal(isGroundedDailyAnalysis(noReason), false);
  assert.deepEqual(selectDailyPicks([marketOnly, noReason], ['VIP']), []);
  const selected = selectDailyPicks([provider, history, marketOnly, spare], ['FREE', 'FREE', 'VIP', 'VIP']);
  assert.ok(selected[0].freeAnalysis?.trim());
  assert.equal(selected[1].fixtureId, marketOnly.fixtureId);
  assert.deepEqual(selected.map(pick => pick.access), ['FREE', 'FREE', 'VIP', 'VIP']);
  assert.ok(selected.slice(2).every(pick => pick.vipAnalysis?.trim()));
  assert.deepEqual(selectDailyPicks([provider], ['FREE', 'VIP']).map(pick => pick.access), ['FREE']);
});
