import { buildCandidates, isUpcomingFixture, type Candidate, type Fixture, type Odds, type Prediction } from './dailyPickSelection.js';
import { getSportsKey, numberSetting, requestSports } from './sportsApi.js';
import { freeFixturesForDate, historicalModel, teamKey } from './freeFootballFeeds.js';
import { buildDailyProposals, loadDailyMarketData, proposalOffers } from './dailyProposalProvider.js';
import { isFreshOddsTimestamp, ODDS_CACHE_TTL_MS } from './oddsPolicy.js';
import { getEnrichedMatchStats, type EnrichedMatchStats } from '../src/services/sportsData/sportsDataProvider.js';
import { generateDailyFreeReview } from './ai/geminiAnalysis.js';
import { assessDailyFreeCandidate } from './dailyFreeQuality.js';
import { getDailyFreeOddsRange } from './dailyPickSelection.js';

export type DailyFreeReviewAudit = {
  candidateId: string;
  match: string;
  odds: number;
  outcome: 'accepted' | 'rejected' | 'unavailable';
  reason: string;
  qualityScore?: number;
  dataStatus?: Record<string, string>;
  statsProvider?: string;
  model?: string;
};

const dailyFreeCandidateKey = (candidate: Candidate) => `${candidate.id}:${candidate.prediction}:${candidate.marketCategory || ''}:${candidate.odds}`;

export async function reviewDailyFreeCandidates(
  candidates: Candidate[], now = new Date(), deadline = Date.now() + 180_000,
  dependencies: {
    env?: NodeJS.ProcessEnv;
    getStats?: (lookup: Parameters<typeof getEnrichedMatchStats>[0]) => Promise<{ stats: EnrichedMatchStats | null; fromCache: boolean; attemptedProviders: string[] }>;
    generateReview?: typeof generateDailyFreeReview;
  } = {},
) {
  const env = dependencies.env || process.env;
  const range = getDailyFreeOddsRange(env);
  const audit: DailyFreeReviewAudit[] = [];
  const ready = new Map<string, Candidate>();
  const rejectionReason = (candidate: Candidate) => {
    if (candidate.analysisSource === 'market-odds') return 'Kandidat nema statisticki model, vec samo trzisnu kvotu.';
    if (!range.valid) return 'Konfiguracija ciljnog raspona kvota nije validna; opseg se ne prosiruje automatski.';
    if (!Number.isFinite(candidate.odds) || candidate.odds < range.min || candidate.odds > range.max) {
      return `Kvota je van konfigurisanog raspona ${range.min.toFixed(2)}-${range.max.toFixed(2)}.`;
    }
    if (candidate.odds <= 1 || !candidate.oddsProvider) return 'Nema potvrdene stvarne kvote ili izvora kvote.';
    if (!candidate.oddsUpdatedAt || !isFreshOddsTimestamp(candidate.oddsUpdatedAt, now)) return 'Kvota nema svez vremenski pecat.';
    if (candidate.sport !== 'football') return 'Automatska FREE provera je trenutno samo za fudbal.';
    if (candidate.status !== 'ACTIVE' || !candidate.kickoffAt || Date.parse(candidate.kickoffAt) <= now.getTime() + 30 * 60_000) {
      return 'Utakmica nije aktivna ili nema dovoljno vremena do pocetka.';
    }
    return null;
  };
  const withinOdds = candidates.filter(candidate => rejectionReason(candidate) === null);
  const byFixture = new Map<string, Candidate>();
  for (const candidate of [...withinOdds].sort((a, b) => (a.kickoffAt || '').localeCompare(b.kickoffAt || '')
    || (a.leagueId || 0) - (b.leagueId || 0) || a.id.localeCompare(b.id)
    || (a.marketCategory || '').localeCompare(b.marketCategory || '') || a.prediction.localeCompare(b.prediction))) {
    const key = String(candidate.fixtureId || candidate.id);
    if (!byFixture.has(key)) byFixture.set(key, candidate);
  }
  const qualityLimit = numberSetting('DAILY_FREE_QUALITY_CHECK_LIMIT', 8, 1, 16);
  const qualityPool = [...byFixture.values()].slice(0, qualityLimit);
  const qualityKeys = new Set(qualityPool.map(dailyFreeCandidateKey));
  for (const candidate of candidates) {
    const reason = rejectionReason(candidate);
    if (reason) audit.push({ candidateId: candidate.id, match: `${candidate.homeTeam} - ${candidate.awayTeam}`,
      odds: candidate.odds, outcome: 'rejected', reason });
    else if (!qualityKeys.has(dailyFreeCandidateKey(candidate))) audit.push({ candidateId: candidate.id,
      match: `${candidate.homeTeam} - ${candidate.awayTeam}`, odds: candidate.odds, outcome: 'rejected',
      reason: 'Kandidat nije u ogranicenoj listi za statisticku proveru; po utakmici se proverava samo jedan predlog.' });
  }
  if (!env.GEMINI_API_KEY?.trim()) {
    for (const candidate of qualityPool) audit.push({ candidateId: candidate.id, match: `${candidate.homeTeam} - ${candidate.awayTeam}`,
      odds: candidate.odds, outcome: 'unavailable', reason: 'GEMINI_API_KEY nije konfigurisan; bez Gemini provere kandidat se ne priprema za FREE objavu.' });
    return { candidates, audit, warnings: ['Gemini nije konfigurisan; automatski FREE predlozi su preskočeni.'] };
  }
  const getStats = dependencies.getStats || getEnrichedMatchStats;
  const generateReview = dependencies.generateReview || generateDailyFreeReview;
  const warnings: string[] = [];
  const assessed: Array<{ candidate: Candidate; stats: EnrichedMatchStats; assessment: ReturnType<typeof assessDailyFreeCandidate> }> = [];
  for (const candidate of qualityPool) {
    if (Date.now() > deadline - 40_000) {
      audit.push({ candidateId: candidate.id, match: `${candidate.homeTeam} - ${candidate.awayTeam}`, odds: candidate.odds,
        outcome: 'unavailable', reason: 'Preostali vremenski budzet nije dovoljan za bezbednu Gemini proveru.' });
      continue;
    }
    let stats: EnrichedMatchStats | null = null;
    try {
      const enrichment = await getStats({ fixtureId: candidate.providerFixtureId || String(candidate.fixtureId || ''), sport: 'football',
        league: candidate.league, date: candidate.date, homeTeam: candidate.homeTeam, awayTeam: candidate.awayTeam });
      stats = enrichment.stats;
    } catch { /* The candidate is rejected below when no validated history is available. */ }
    const assessment = assessDailyFreeCandidate(candidate, stats, now);
    if (!assessment.eligible || !stats) {
      audit.push({ candidateId: candidate.id, match: `${candidate.homeTeam} - ${candidate.awayTeam}`, odds: candidate.odds,
        outcome: 'rejected', reason: assessment.rejectionReasons.join(' ') || 'Nema dovoljno potvrdenih podataka.',
        qualityScore: assessment.qualityScore, dataStatus: assessment.dataStatus, statsProvider: stats?.provider });
      continue;
    }
    assessed.push({ candidate, stats, assessment });
  }

  assessed.sort((a, b) => b.assessment.qualityScore - a.assessment.qualityScore
    || (b.candidate.oddsUpdatedAt || '').localeCompare(a.candidate.oddsUpdatedAt || '')
    || a.candidate.id.localeCompare(b.candidate.id));
  const reviewLimit = numberSetting('DAILY_FREE_REVIEW_LIMIT', 3, 1, 6);
  const reviewPool = assessed.slice(0, reviewLimit);
  for (const { candidate } of assessed.slice(reviewLimit)) audit.push({ candidateId: candidate.id,
    match: `${candidate.homeTeam} - ${candidate.awayTeam}`, odds: candidate.odds, outcome: 'rejected',
    reason: 'Kandidat je prošao proveru podataka, ali je izvan dnevnog ograničenja Gemini provera.' });

  for (const { candidate, stats, assessment } of reviewPool) {
    if (Date.now() > deadline - 40_000) {
      audit.push({ candidateId: candidate.id, match: `${candidate.homeTeam} - ${candidate.awayTeam}`, odds: candidate.odds,
        outcome: 'unavailable', reason: 'Preostali vremenski budzet nije dovoljan za bezbednu Gemini proveru.',
        qualityScore: assessment.qualityScore, dataStatus: assessment.dataStatus, statsProvider: stats.provider });
      continue;
    }
    try {
      const review = await generateReview({
        candidateId: candidate.id,
        match: `${candidate.homeTeam} - ${candidate.awayTeam}`,
        league: candidate.league,
        kickoffAt: candidate.kickoffAt!,
        prediction: candidate.prediction,
        odds: candidate.odds,
        oddsProvider: candidate.oddsProvider!,
        oddsUpdatedAt: candidate.oddsUpdatedAt!,
        qualityScore: assessment.qualityScore,
        dataStatus: assessment.dataStatus,
      }, stats);
      const accepted = review.decision === 'accept' && review.source === 'gemini' && Boolean(review.model);
      audit.push({ candidateId: candidate.id, match: `${candidate.homeTeam} - ${candidate.awayTeam}`, odds: candidate.odds,
        outcome: accepted ? 'accepted' : 'rejected', reason: review.summary,
        qualityScore: assessment.qualityScore, dataStatus: assessment.dataStatus, statsProvider: stats.provider, model: review.model });
      if (accepted) {
        const freeAnalysis = [
          review.summary,
          review.analysis,
          `Razlozi za izbor: ${review.argumentsFor.join('; ')}`,
          `Rizici: ${review.risks.join('; ')}`,
          review.missingData.length ? `Nedostaju podaci: ${review.missingData.join('; ')}` : '',
        ].filter(Boolean).join('\n\n');
        ready.set(dailyFreeCandidateKey(candidate), {
        ...candidate,
        confidence: undefined,
        analysis: freeAnalysis,
        reasoning: freeAnalysis,
        freeAnalysis,
        aiSource: 'gemini',
        riskLevel: review.riskLevel,
        dataQualityScore: assessment.qualityScore,
        dailyFreeReviewStatus: 'accepted',
        });
      }
    } catch (error) {
      const message = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : 'Gemini provera nije dostupna.';
      audit.push({ candidateId: candidate.id, match: `${candidate.homeTeam} - ${candidate.awayTeam}`, odds: candidate.odds,
        outcome: 'unavailable', reason: message, qualityScore: assessment.qualityScore,
        dataStatus: assessment.dataStatus, statsProvider: stats.provider });
    }
  }
  const reviewed = candidates.map(candidate => ready.get(dailyFreeCandidateKey(candidate)) || candidate);
  if (!audit.some(entry => entry.outcome === 'accepted')) warnings.push('Nijedan kandidat nije prosao proveru podataka i strukturiranu Gemini analizu.');
  return { candidates: reviewed, audit, warnings };
}

async function loadFreeCandidates(date: string, now: Date, deadline: number) {
  const data = await loadDailyMarketData(date, now);
  const fixtures = data.fixtures;
  const upcoming = fixtures.filter((fixture) => isUpcomingFixture(fixture, now));
  const candidates: Candidate[] = [];
  const proposals = buildDailyProposals(upcoming, data.odds, now).filter(item => item.date === date && item.analysis.odds > 1);
  let known: Awaited<ReturnType<typeof freeFixturesForDate>> = [];
  if (proposals.length && Date.now() < deadline - 15000) {
    try { known = await freeFixturesForDate(date); }
    catch { data.warnings.push('Dodatna istorijska statistika trenutno nije dostupna. Ne prikazuje se izmisljena procena sigurnosti.'); }
  }
  let modeled = 0;
  const modelLimit = numberSetting('DAILY_PREDICTION_LIMIT', 4, 3, 10);
  for (const proposal of proposals) {
    if (Date.now() >= deadline) break;
    const item = proposal.analysis;
    const fixture = known.find(match => teamKey(match.teams.home.name) === teamKey(item.homeTeam)
      && teamKey(match.teams.away.name) === teamKey(item.awayTeam)
      && Math.abs(Date.parse(match.fixture.date) - Date.parse(item.kickoffAt || '')) <= 600000);
    if (fixture && modeled < modelLimit && Date.now() < deadline - 15000) {
      modeled++;
      const model = await historicalModel(fixture).catch(() => null);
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
    warnings: data.warnings };
}

export async function loadDailyCandidates(date: string, now = new Date(), deadline = Date.now() + 220_000) {
  if (!getSportsKey()) {
    const free = await loadFreeCandidates(date, now, deadline);
    const reviewed = await reviewDailyFreeCandidates(free.candidates, now, deadline);
    return { ...free, candidates: reviewed.candidates, warnings: [...free.warnings, ...reviewed.warnings], dailyFreeReviewAudit: reviewed.audit };
  }
  let fixtures: Fixture[];
  try { fixtures = (await requestSports<Fixture>('/fixtures', { date, timezone: 'Europe/Belgrade' })).response; }
  catch {
    const free = await loadFreeCandidates(date, now, deadline);
    const reviewed = await reviewDailyFreeCandidates(free.candidates, now, deadline);
    return { ...free, candidates: reviewed.candidates, warnings: [...free.warnings, ...reviewed.warnings], dailyFreeReviewAudit: reviewed.audit };
  }
  const upcoming = fixtures.filter((fixture) => isUpcomingFixture(fixture, now))
    .sort((a, b) => a.fixture.date.localeCompare(b.fixture.date) || a.fixture.id - b.fixture.id);
  if (!upcoming.length) {
    const free = await loadFreeCandidates(date, now, deadline);
    const reviewed = await reviewDailyFreeCandidates(free.candidates, now, deadline);
    return { ...free, candidates: reviewed.candidates, warnings: [...free.warnings, ...reviewed.warnings], dailyFreeReviewAudit: reviewed.audit };
  }
  const odds: Odds[] = [];
  const pageLimit = numberSetting('DAILY_ODDS_PAGE_LIMIT', 3, 1, 10);
  let pagesTotal = 1, pagesRead = 0;
  for (let page = 1; page <= Math.min(pagesTotal, pageLimit) && Date.now() < deadline; page++) {
    let payload;
    try { payload = await requestSports<Odds>('/odds', { date, page: String(page), timezone: 'Europe/Belgrade' }, { ttlMs: ODDS_CACHE_TTL_MS }); }
    catch {
      const free = await loadFreeCandidates(date, now, deadline);
      const reviewed = await reviewDailyFreeCandidates(free.candidates, now, deadline);
      return { ...free, candidates: reviewed.candidates, warnings: [...free.warnings, ...reviewed.warnings], dailyFreeReviewAudit: reviewed.audit };
    }
    odds.push(...payload.response);
    pagesTotal = payload.paging?.total || 1;
    pagesRead++;
  }
  const withOdds = upcoming.filter((fixture) => odds.some((offer) => offer.fixture?.id === fixture.fixture.id));
  const queue: Fixture[] = [];
  const leagueGroups = new Map<number, Fixture[]>();
  withOdds.forEach((fixture) => leagueGroups.set(fixture.league.id, [...(leagueGroups.get(fixture.league.id) || []), fixture]));
  while ([...leagueGroups.values()].some((group) => group.length)) {
    for (const group of leagueGroups.values()) { const fixture = group.shift(); if (fixture) queue.push(fixture); }
  }
  const candidates: Candidate[] = [];
  const warnings: string[] = [];
  const limit = numberSetting('DAILY_PREDICTION_LIMIT', 4, 3, 10);
  for (const fixture of queue.slice(0, limit)) {
    if (Date.now() >= deadline) { warnings.push('Vremenski budžet za preuzimanje je dostignut.'); break; }
    try {
      const payload = await requestSports<Prediction>('/predictions', { fixture: String(fixture.fixture.id) }, { ttlMs: 60 * 60_000 });
      if (payload.response[0]) candidates.push(...buildCandidates(fixture, odds, payload.response[0], new Date(Math.max(now.getTime(), Date.now()))));
    } catch { warnings.push(`Prognoza nije dostupna za utakmicu ${fixture.fixture.id}.`); }
  }
  if (pagesTotal > pagesRead) warnings.push(`Pregledano ${pagesRead} od ${pagesTotal} stranica kvota radi kontrole potrošnje API-ja.`);
  if (!candidates.length) {
    const free = await loadFreeCandidates(date, now, deadline);
    const reviewed = await reviewDailyFreeCandidates(free.candidates, now, deadline);
    return { ...free, candidates: reviewed.candidates, warnings: [...free.warnings, ...reviewed.warnings], dailyFreeReviewAudit: reviewed.audit };
  }
  const reviewed = await reviewDailyFreeCandidates(candidates, now, deadline);
  return { candidates: reviewed.candidates, fixtures: fixtures.length, upcoming: upcoming.length, oddsPages: pagesRead, oddsPagesTotal: pagesTotal,
    warnings: [...warnings, ...reviewed.warnings], dailyFreeReviewAudit: reviewed.audit };
}
