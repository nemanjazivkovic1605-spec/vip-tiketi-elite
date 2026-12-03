import { TicketStatus, TipPublicationStatus, type DailyAnalysisItem, type Match, type Tip } from '../src/types.js';
import { calculateTotalOdds, generateTicketCode, getDefaultUnitsStake, getTicketKind, unitsToRsd } from '../src/utils/tickets.js';
import { evaluateFullTimePrediction } from '../src/utils/predictionResults.js';
import { getAutomaticProductTicketId } from '../src/utils/ticketProduct.js';
import { buildCandidates, isUpcomingFixture, type Fixture, type Odds } from './dailyPickSelection.js';
import { bestProposalOffer, buildDailyProposals, loadDailyMarketData, proposalIdentity, proposalOffers } from './dailyProposalProvider.js';
import { freeFixturesForDate, historicalModel, matchesResultFixture, teamKey } from './freeFootballFeeds.js';
import { getSportsKey, localDate, numberSetting, requestSports } from './sportsApi.js';
import { API_FOOTBALL_MAX_ODDS_AGE_MS, isFreshOddsTimestamp, ODDS_CACHE_TTL_MS } from './oddsPolicy.js';

export const PRODUCT_AUTOMATION = 'product-tickets' as const;
export const AUTOMATED_PRODUCTS = ['elite_ticket', 'safe_pick'] as const;
export type AutomatedProduct = typeof AUTOMATED_PRODUCTS[number];
export type ProductPick = DailyAnalysisItem & { statisticsAvailable?: boolean; oddsUpdatedAt?: string; safePickOnly?: boolean };
const SAFE_PICK_MAX_LEG_ODDS = 1.75;
const timeInBelgrade = (date: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Belgrade', hour: '2-digit', minute: '2-digit' }).format(date);
export const productTicketId = getAutomaticProductTicketId;
const BACKUP_ODDS_PROVIDER = 'API-Football';
const oddsAgeFor = (pick: ProductPick) => pick.oddsProvider === BACKUP_ODDS_PROVIDER ? API_FOOTBALL_MAX_ODDS_AGE_MS : undefined;

export function safeProductMarketPicks(pick: ProductPick, fixture: Fixture, odds: Odds[], now = new Date()): ProductPick[] {
  const offers = proposalOffers(fixture, odds, now, oddsAgeFor(pick));
  return [...new Set(offers.map(item => item.prediction))]
    .map(prediction => bestProposalOffer(offers, prediction)!)
    .filter(item => item.odds >= 1.2 && item.odds <= SAFE_PICK_MAX_LEG_ODDS
      && evaluateFullTimePrediction(item.prediction, 0, 0) !== undefined)
    .sort((a, b) => a.odds - b.odds || a.prediction.localeCompare(b.prediction))
    .map(offer => ({ ...pick, prediction: offer.prediction, odds: offer.odds, confidence: undefined,
      statisticsAvailable: false, oddsUpdatedAt: offer.updatedAt, safePickOnly: true }));
}

export function productMatchKickoff(match: Match, date: string): number {
  const day = match.eventDate || date, time = match.eventTime || match.time;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN;
  const original = Date.parse(match.kickoffAt || '');
  if (Number.isFinite(original) && localDate(new Date(original)) === day && timeInBelgrade(new Date(original)) === time) return original;
  const utc = Date.parse(`${day}T${time}:00Z`);
  const offsetName = new Intl.DateTimeFormat('en', { timeZone: 'Europe/Belgrade', timeZoneName: 'shortOffset' })
    .formatToParts(new Date(utc)).find((part) => part.type === 'timeZoneName')?.value;
  const hours = Number(offsetName?.match(/GMT([+-]\d+)/)?.[1]);
  const value = utc - hours * 3600000;
  return Number.isFinite(value) && localDate(new Date(value)) === day && timeInBelgrade(new Date(value)) === time ? value : NaN;
}

async function loadBackupProductPicks(date: string, now: Date, deadline: number, primary: ProductPick[]) {
  const params = { date, timezone: 'Europe/Belgrade' };
  const { response } = await requestSports<Fixture>('/fixtures', params, { productBackup: true });
  const fixtures = response.filter(fixture => isUpcomingFixture(fixture, now)
    && localDate(new Date(fixture.fixture.date)) === date);
  const bases = buildDailyProposals(fixtures, [], now, fixtures.length).map(item => item.analysis);
  const byFixture = new Map(bases.map(pick => [pick.fixtureId, pick]));
  const picked: ProductPick[] = [];
  const pageLimit = numberSetting('DAILY_ODDS_PAGE_LIMIT', 3, 1, 10);
  let totalPages = 1;
  for (let page = 1; fixtures.length && page <= Math.min(pageLimit, totalPages) && Date.now() < deadline - 15000; page++) {
    try {
      const payload = await requestSports<Odds>('/odds', { ...params, page: String(page) }, { ttlMs: ODDS_CACHE_TTL_MS, productBackup: true });
      totalPages = payload.paging?.total || 1;
      const pricedIds = new Set(payload.response.map(row => row.fixture?.id));
      for (const fixture of fixtures) {
        const base = byFixture.get(fixture.fixture.id);
        if (!base || !pricedIds.has(fixture.fixture.id)) continue;
        const pick = { ...base, oddsProvider: BACKUP_ODDS_PROVIDER };
        picked.push(...safeProductMarketPicks(pick, fixture, payload.response, now));
        const offers = proposalOffers(fixture, payload.response, now, API_FOOTBALL_MAX_ODDS_AGE_MS);
        const offer = offers.map(item => bestProposalOffer(offers, item.prediction)!)
          .find(item => item.odds >= 1.2 && item.odds <= 3 && evaluateFullTimePrediction(item.prediction, 0, 0) !== undefined);
        if (offer) picked.push({ ...pick, prediction: offer.prediction, odds: offer.odds, oddsUpdatedAt: offer.updatedAt });
      }
    } catch (error) {
      if (!picked.length) throw error;
      break;
    }
    const combined = [...primary, ...picked];
    if (AUTOMATED_PRODUCTS.every(type => selectProductPicks(combined, type, date, now).length > 0)) break;
  }
  return picked;
}

export async function loadProductPicks(date: string, now = new Date(), deadline = Date.now() + 150000) {
  const data = await loadDailyMarketData(date, now).catch(() => ({
    fixtures: [] as Fixture[], odds: [] as Odds[], warnings: ['The Odds API nije dostupan.'],
  }));
  const proposals = buildDailyProposals(data.fixtures, data.odds, now);
  const picks: ProductPick[] = proposals.filter((item) => item.analysis.odds > 1)
    .map((item) => ({ ...item.analysis, oddsUpdatedAt: item.oddsUpdatedAt }));
  const safePicks = new Map<string, ProductPick[]>();
  for (const { analysis: pick } of proposals) {
    const fixture = data.fixtures.find(item => item.fixture.id === pick.fixtureId);
    if (fixture) safePicks.set(pick.id, safeProductMarketPicks(pick, fixture, data.odds, now));
  }
  // Reuse existing basic results/statistics only. No AI, H2H database or additional paid provider.
  if (picks.length && Date.now() < deadline - 15000) {
    try {
      const known = await freeFixturesForDate(date);
      for (const pick of picks.slice(0, 4)) {
        if (Date.now() >= deadline - 15000) break;
        const fixture = known.find((item) => teamKey(item.teams.home.name) === teamKey(pick.homeTeam)
          && teamKey(item.teams.away.name) === teamKey(pick.awayTeam)
          && Math.abs(Date.parse(item.fixture.date) - Date.parse(pick.kickoffAt || '')) <= 600000);
        if (!fixture) continue;
        const model = await historicalModel(fixture);
        if (!model) continue;
        const sourceFixture = data.fixtures.find((item) => item.fixture.id === pick.fixtureId);
        if (!sourceFixture) continue;
        const offers = data.odds.filter((item) => item.fixture.id === sourceFixture.fixture.id)
          .map((item) => ({ ...item, fixture: { id: fixture.fixture.id } }));
        const candidates = buildCandidates(fixture, offers, model, now)
          .filter(item => item.odds >= 1.2 && item.odds <= 3 && evaluateFullTimePrediction(item.prediction, 0, 0) !== undefined)
          .sort((a, b) => b.selectionScore - a.selectionScore);
        const best = candidates[0];
        if (best) Object.assign(pick, { prediction: best.prediction, odds: best.odds, confidence: best.confidence, statisticsAvailable: true,
          oddsUpdatedAt: best.oddsUpdatedAt, source: fixture.sourceProvider, fixtureId: fixture.fixture.id, providerFixtureId: fixture.providerId });
        const safer = candidates.filter(item => item.odds <= SAFE_PICK_MAX_LEG_ODDS).map(item => ({ ...pick,
          prediction: item.prediction, odds: item.odds, confidence: item.confidence, statisticsAvailable: true,
          oddsUpdatedAt: item.oddsUpdatedAt, safePickOnly: true }));
        safePicks.set(pick.id, [...safer, ...safePicks.get(pick.id) || []]);
      }
    } catch { data.warnings.push('Osnovna statistika nije dostupna; koriste se provereni trzisni podaci bez izmisljanja statistike.'); }
  }
  const pool = [...picks, ...[...safePicks.values()].flat()];
  const currentTime = new Date(Math.max(now.getTime(), Date.now()));
  if (AUTOMATED_PRODUCTS.some(type => !selectProductPicks(pool, type, date, currentTime).length)) {
    if (!getSportsKey('football', true)) data.warnings.push('Rezervni API-Football za kvote nije aktivan.');
    else if (Date.now() < deadline - 30000) {
      try {
        const backup = await loadBackupProductPicks(date, currentTime, deadline, pool);
        pool.push(...backup);
        if (!backup.length) data.warnings.push('API-Football nema odgovarajuće aktuelne kvote.');
      } catch { data.warnings.push('Rezervni API-Football za kvote trenutno nije dostupan.'); }
    }
  }
  return { picks: pool, fixtures: new Set(pool.map(pick => proposalIdentity(pick.homeTeam, pick.awayTeam, pick.kickoffAt || ''))).size || data.fixtures.length, warnings: data.warnings };
}

const totalPrice = (picks: ProductPick[]) => Number(picks.reduce((total, pick) => total * pick.odds, 1).toFixed(2));

export function selectProductPicks(pool: ProductPick[], type: AutomatedProduct, date: string, now = new Date()): ProductPick[] {
  const safe = type === 'safe_pick';
  const confidence = (pick: ProductPick) => pick.statisticsAvailable && Number.isFinite(pick.confidence)
    && pick.confidence! > 0 && pick.confidence! <= 100 ? pick.confidence! : 0;
  const unique = new Map<string, ProductPick>();
  const fixtures: ProductPick[] = [];
  const fixtureKeys = new Map<string, string>();
  const fixtureKeyFor = (pick: ProductPick) => {
    const identity = proposalIdentity(pick.homeTeam, pick.awayTeam, pick.kickoffAt!);
    const known = fixtureKeys.get(identity);
    if (known !== undefined) return known;
    const index = fixtures.findIndex(first => matchesResultFixture({
      date: pick.date, kickoffAt: pick.kickoffAt, homeTeam: pick.homeTeam, awayTeam: pick.awayTeam,
    }, { fixture: { date: first.kickoffAt }, teams: { home: { name: first.homeTeam }, away: { name: first.awayTeam } } }));
    const key = String(index >= 0 ? index : fixtures.push(pick) - 1);
    fixtureKeys.set(identity, key);
    return key;
  };
  for (const pick of pool) {
    if (safe ? pick.odds > SAFE_PICK_MAX_LEG_ODDS : pick.safePickOnly) continue;
    if (pick.date !== date || pick.sport !== 'football' || pick.status !== 'ACTIVE' || !pick.homeTeam || !pick.awayTeam || !pick.league || !pick.prediction?.trim()
      || !Number.isFinite(pick.odds) || pick.odds < 1.2 || pick.odds > 3 || !isFreshOddsTimestamp(pick.oddsUpdatedAt, now, oddsAgeFor(pick)) || !Number.isFinite(Date.parse(pick.kickoffAt || ''))
      || Date.parse(pick.kickoffAt!) < now.getTime() + 30 * 60000 || localDate(new Date(pick.kickoffAt!)) !== date
      || timeInBelgrade(new Date(pick.kickoffAt!)) !== (pick.kickoffTime || pick.time)
      || evaluateFullTimePrediction(pick.prediction, 0, 0) === undefined) continue;
    const fixtureKey = fixtureKeyFor(pick);
    const key = safe ? `${fixtureKey}:${pick.prediction.trim().toLowerCase()}` : fixtureKey;
    const previous = unique.get(key);
    const betterStatistics = !previous || Number(Boolean(pick.statisticsAvailable)) > Number(Boolean(previous.statisticsAvailable))
      || (safe && Boolean(pick.statisticsAvailable) === Boolean(previous.statisticsAvailable) && confidence(pick) > confidence(previous));
    if (safe && previous) {
      const quote = pick.odds > previous.odds ? pick : previous;
      unique.set(key, { ...(betterStatistics ? pick : previous), odds: quote.odds, oddsUpdatedAt: quote.oddsUpdatedAt, oddsProvider: quote.oddsProvider });
    } else if (betterStatistics) unique.set(key, pick);
  }
  let best: ProductPick[] = [], bestScore = -Infinity;
  const consider = (chosen: ProductPick[]) => {
    const price = totalPrice(chosen);
    if (safe ? price < 1.5 || price > 3 : price < 2.5 || price > 15) return;
    const statistics = chosen.filter((pick) => pick.statisticsAvailable).length / chosen.length;
    const diversity = new Set(chosen.map((pick) => pick.league)).size / chosen.length;
    const target = safe ? 1.8 : 5;
    const score = statistics * 20 + diversity - Math.abs(Math.log(price / target)) * 3
      - chosen.length * (safe ? 1 : 0.12)
      + (safe ? Math.min(...chosen.map(confidence)) / 20 - Math.abs(chosen[0].odds - chosen[1].odds) : 0);
    if (score > bestScore) { best = chosen; bestScore = score; }
  };
  if (safe) {
    const byFixture = new Map<string, ProductPick[]>();
    for (const [marketKey, pick] of unique) {
      const key = marketKey.split(':', 1)[0];
      if (!byFixture.has(key)) { if (byFixture.size === 30) continue; byFixture.set(key, []); }
      byFixture.get(key)!.push(pick);
    }
    // Compare markets across distinct fixtures; never combine two legs from the same match.
    const fixtures = [...byFixture.values()];
    for (let first = 0; first < fixtures.length; first++) for (let second = first + 1; second < fixtures.length; second++) {
      for (const home of fixtures[first]) for (const away of fixtures[second]) consider([home, away]);
    }
  } else {
    const candidates = [...unique.values()].slice(0, 10);
    // At most 1,023 combinations from the existing ten-match discovery pool.
    for (let mask = 1; mask < 2 ** candidates.length; mask++) {
      const chosen = candidates.filter((_, index) => mask & 2 ** index);
      if (chosen.length >= 2 && chosen.length <= 6) consider(chosen);
    }
  }
  return best;
}

export function buildProductTicket(type: AutomatedProduct, date: string, picks: ProductPick[], now = new Date()): Tip | null {
  const selected = selectProductPicks(picks, type, date, now);
  if (!selected.length) return null;
  const id = productTicketId(date, type), publishedTime = timeInBelgrade(now);
  const matches: Match[] = selected.map((pick, index) => ({ id: `${id}-${index + 1}`, externalMatchId: String(pick.fixtureId || ''),
    sourceProvider: pick.source, providerFixtureId: pick.providerFixtureId, kickoffAt: pick.kickoffAt,
    teams: `${pick.homeTeam} - ${pick.awayTeam}`, homeTeam: pick.homeTeam, awayTeam: pick.awayTeam, league: pick.league,
    eventDate: pick.date, eventTime: pick.time, time: pick.time, prediction: pick.prediction, odds: pick.odds,
    status: TicketStatus.PENDING, analysis: '',
  }));
  const unitsStake = getDefaultUnitsStake(true, matches.length);
  return { id, type, source: 'admin', automation: PRODUCT_AUTOMATION, automationDate: date, manualOverride: false, resultManualOverride: false,
    date, publishedDate: localDate(now), publishedTime, publishedAt: now.toISOString(), createdAt: now.toISOString(), updatedAt: now.toISOString(),
    ticketCode: generateTicketCode(true, localDate(now), publishedTime, id), publicationStatus: TipPublicationStatus.PUBLISHED,
    matches, totalOdds: calculateTotalOdds(matches), totalOddsOverride: false, ticketType: getTicketKind(matches.length),
    unitsStake, stake: unitsToRsd(unitsStake), status: TicketStatus.PENDING, analysis: '', isVip: true,
  };
}

export function productSettlement(matches: Match[], originalOdds: number): { status: TicketStatus; totalOdds: number } {
  if (matches.some((match) => ![TicketStatus.WON, TicketStatus.LOST, TicketStatus.REFUND].includes(match.status!))) {
    return { status: matches.some((match) => match.status === TicketStatus.POSTPONED) ? TicketStatus.POSTPONED : TicketStatus.PENDING, totalOdds: originalOdds };
  }
  if (matches.some((match) => match.status === TicketStatus.LOST)) return { status: TicketStatus.LOST, totalOdds: originalOdds };
  if (matches.every((match) => match.status === TicketStatus.REFUND)) return { status: TicketStatus.REFUND, totalOdds: originalOdds };
  return { status: TicketStatus.WON, totalOdds: Number(matches.reduce((price, match) => price * (match.status === TicketStatus.REFUND ? 1 : match.odds), 1).toFixed(2)) };
}
