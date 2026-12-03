import { buildCandidates, isUpcomingFixture, type Candidate, type Fixture, type Odds, type Prediction } from './dailyPickSelection.js';
import { getSportsKey, numberSetting, requestSports, SportsApiError } from './sportsApi.js';
import { freeFixturesForDate, historicalModel, teamKey } from './freeFootballFeeds.js';
import { buildDailyProposals, loadDailyMarketData, proposalOffers } from './dailyProposalProvider.js';
import { isFreshOddsTimestamp, ODDS_CACHE_TTL_MS } from './oddsPolicy.js';
import type { PublicationSourceIssue } from './dailyPublicationAttempt.js';

const MAX_PREDICTION_LOOKUPS = 10;
const MIN_REQUEST_HEADROOM_MS = 15_000;

export function dailyPredictionLimit(openSlotCount = 0) {
  // Two spare fixtures allow for unusable predictions without removing the explicit provider budget.
  const slots = Number.isFinite(openSlotCount) ? Math.floor(openSlotCount) : 0;
  return numberSetting('DAILY_PREDICTION_LIMIT', Math.min(MAX_PREDICTION_LOOKUPS, Math.max(4, slots + 2)), 3, MAX_PREDICTION_LOOKUPS);
}

type PredictionBudget = { limit: number; attempts: number; sourceIssues: Set<PublicationSourceIssue> };
const getMetrics = (candidates: Candidate[], fixturesWithOdds: number, budget: PredictionBudget) => ({
  fixturesWithOdds,
  predictionAttempts: budget.attempts,
  predictionLimit: budget.limit,
  candidateFixtures: new Set(candidates.map(candidate => candidate.fixtureId)).size,
  sourceIssues: [...budget.sourceIssues],
});
const noteFailure = (budget: PredictionBudget, stage: PublicationSourceIssue, error: unknown) =>
  budget.sourceIssues.add(error instanceof SportsApiError && error.status === 429 ? 'provider_limit' : stage);
const canStartLookup = (deadline: number) => Date.now() < deadline - MIN_REQUEST_HEADROOM_MS;
const noCandidates = (budget: PredictionBudget, warnings: string[]) => ({
  candidates: [] as Candidate[], fixtures: 0, upcoming: 0, oddsPages: 0, oddsPagesTotal: 0,
  budgetExhausted: true, scanCompleted: false,
  ...getMetrics([], 0, budget), warnings,
});

async function loadFreeCandidates(date: string, now: Date, deadline: number, budget: PredictionBudget) {
  if (!canStartLookup(deadline)) return noCandidates(budget, ['Vremenski budžet za preuzimanje je dostignut.']);
  const data = await loadDailyMarketData(date, now);
  for (const issue of data.sourceIssues) budget.sourceIssues.add(issue);
  const fixtures = data.fixtures;
  const upcoming = fixtures.filter((fixture) => isUpcomingFixture(fixture, now));
  const candidates: Candidate[] = [];
  const proposals = buildDailyProposals(upcoming, data.odds, now).filter(item => item.date === date && item.analysis.odds > 1);
  const fixturesWithOdds = new Set(upcoming.filter(fixture => proposalOffers(fixture, data.odds, now).length > 0)
    .map(fixture => fixture.fixture.id)).size;
  let known: Awaited<ReturnType<typeof freeFixturesForDate>> = [];
  if (proposals.length && budget.attempts < budget.limit && canStartLookup(deadline)) {
    try { known = await freeFixturesForDate(date); }
    catch { budget.sourceIssues.add('predictions_unavailable'); data.warnings.push('Dodatna istorijska statistika trenutno nije dostupna. Ne prikazuje se izmisljena procena sigurnosti.'); }
  }
  for (const proposal of proposals) {
    if (Date.now() >= deadline) {
      data.warnings.push('Vremenski budžet za preuzimanje je dostignut.');
      break;
    }
    const item = proposal.analysis;
    const fixture = known.find(match => teamKey(match.teams.home.name) === teamKey(item.homeTeam)
      && teamKey(match.teams.away.name) === teamKey(item.awayTeam)
      && Math.abs(Date.parse(match.fixture.date) - Date.parse(item.kickoffAt || '')) <= 600000);
    if (fixture && budget.attempts < budget.limit && canStartLookup(deadline)) {
      budget.attempts++;
      const model = await historicalModel(fixture).catch(() => {
        budget.sourceIssues.add('predictions_unavailable');
        return null;
      });
      if (model) {
        const prices = data.odds.filter(offer => offer.fixture.id === item.fixtureId)
          .map(offer => ({ ...offer, fixture: { id: fixture.fixture.id } }));
        candidates.push(...buildCandidates(fixture, prices, model, now));
        // Do not replace a rejected statistical pick with a market-only claim.
        continue;
      }
    }
    const offers = proposalOffers(upcoming.find(match => match.fixture.id === item.fixtureId)!, data.odds, now);
    const best = new Map<string, (typeof offers)[number]>();
    for (const quote of offers) if (!best.has(quote.prediction) || best.get(quote.prediction)!.odds < quote.odds) best.set(quote.prediction, quote);
    for (const quote of best.values()) {
      if (quote.odds < 1.2 || quote.odds > 3) continue;
      candidates.push({ ...item, prediction: quote.prediction, odds: quote.odds, analysisSource: 'market-odds', marketCategory: quote.category,
        enabled: true, hidden: false, manualOverride: false, resultManualOverride: false,
        analysis: '', reasoning: '', bookmaker: quote.bookmaker, oddsUpdatedAt: quote.updatedAt,
        selectionScore: -100 - Math.abs(Math.log(quote.odds / 1.8)) * 10,
      });
    }
  }
  if (!candidates.length) data.warnings.push('Nema buducih meceva sa dovoljno svezom, proverenom kvotom za objavu.');
  return { candidates, fixtures: fixtures.length, upcoming: upcoming.length, oddsPages: Number(data.odds.length > 0), oddsPagesTotal: 0,
    budgetExhausted: !canStartLookup(deadline), scanCompleted: true,
    ...getMetrics(candidates, fixturesWithOdds, budget), warnings: data.warnings };
}

export async function loadDailyCandidates(date: string, now = new Date(), deadline = Date.now() + 220_000, openSlotCount = 0) {
  const budget: PredictionBudget = { limit: dailyPredictionLimit(openSlotCount), attempts: 0, sourceIssues: new Set() };
  if (!canStartLookup(deadline)) return noCandidates(budget, ['Vremenski budžet za preuzimanje je dostignut.']);
  if (!getSportsKey()) return loadFreeCandidates(date, now, deadline, budget);
  let fixtures: Fixture[];
  try { fixtures = (await requestSports<Fixture>('/fixtures', { date, timezone: 'Europe/Belgrade' })).response; }
  catch (error) { noteFailure(budget, 'fixtures_unavailable', error); return loadFreeCandidates(date, now, deadline, budget); }
  const upcoming = fixtures.filter((fixture) => isUpcomingFixture(fixture, now))
    .sort((a, b) => a.fixture.date.localeCompare(b.fixture.date) || a.fixture.id - b.fixture.id);
  if (!upcoming.length) return loadFreeCandidates(date, now, deadline, budget);
  const odds: Odds[] = [];
  const pageLimit = numberSetting('DAILY_ODDS_PAGE_LIMIT', 3, 1, 10);
  let pagesTotal = 1, pagesRead = 0;
  for (let page = 1; page <= Math.min(pagesTotal, pageLimit) && canStartLookup(deadline); page++) {
    let payload;
    try { payload = await requestSports<Odds>('/odds', { date, page: String(page), timezone: 'Europe/Belgrade' }, { ttlMs: ODDS_CACHE_TTL_MS }); }
    catch (error) { noteFailure(budget, 'odds_unavailable', error); return loadFreeCandidates(date, now, deadline, budget); }
    odds.push(...payload.response);
    pagesTotal = payload.paging?.total || 1;
    pagesRead++;
  }
  const freshOddsFixtures = new Set(odds
    .filter(offer => isFreshOddsTimestamp(offer.update, now) && offer.bookmakers?.some(bookmaker =>
      bookmaker.bets?.some(bet => bet.values?.some(outcome => {
        const value = typeof outcome.odd === 'string' ? Number(outcome.odd.replace(',', '.')) : NaN;
        return Number.isFinite(value) && value > 1;
      }))))
    .map(offer => offer.fixture?.id));
  const withOdds = upcoming.filter(fixture => freshOddsFixtures.delete(fixture.fixture.id));
  const queue: Fixture[] = [];
  const leagueGroups = new Map<number, Fixture[]>();
  withOdds.forEach((fixture) => leagueGroups.set(fixture.league.id, [...(leagueGroups.get(fixture.league.id) || []), fixture]));
  while ([...leagueGroups.values()].some((group) => group.length)) {
    for (const group of leagueGroups.values()) { const fixture = group.shift(); if (fixture) queue.push(fixture); }
  }
  const candidates: Candidate[] = [];
  const warnings: string[] = [];
  for (const fixture of queue.slice(0, budget.limit)) {
    if (!canStartLookup(deadline)) { warnings.push('Vremenski budžet za preuzimanje je dostignut.'); break; }
    budget.attempts++;
    try {
      const payload = await requestSports<Prediction>('/predictions', { fixture: String(fixture.fixture.id) }, { ttlMs: 60 * 60_000 });
      if (payload.response[0]) candidates.push(...buildCandidates(fixture, odds, payload.response[0], new Date(Math.max(now.getTime(), Date.now()))));
    } catch (error) {
      noteFailure(budget, 'predictions_unavailable', error);
      warnings.push(`Prognoza nije dostupna za utakmicu ${fixture.fixture.id}.`);
    }
  }
  if (!canStartLookup(deadline) && !warnings.includes('Vremenski budžet za preuzimanje je dostignut.')) {
    warnings.push('Vremenski budžet za preuzimanje je dostignut.');
  }
  if (pagesTotal > pagesRead) warnings.push(`Pregledano ${pagesRead} od ${pagesTotal} stranica kvota radi kontrole potrošnje API-ja.`);
  if (!candidates.length && canStartLookup(deadline)) {
    const fallback = await loadFreeCandidates(date, now, deadline, budget);
    if (fallback.candidates.length || fallback.upcoming > 0) return { ...fallback, warnings: [...warnings, ...fallback.warnings] };
    warnings.push(...fallback.warnings);
  }
  return { candidates, fixtures: fixtures.length, upcoming: upcoming.length, oddsPages: pagesRead, oddsPagesTotal: pagesTotal,
    budgetExhausted: !canStartLookup(deadline), scanCompleted: true,
    ...getMetrics(candidates, withOdds.length, budget), warnings };
}
