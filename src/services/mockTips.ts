import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  limit as queryLimit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  startAfter,
  updateDoc,
  where,
  type DocumentData,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { Tip, TicketStatus, GlobalStats, TipPublicationStatus, DailyAnalysisItem } from '../types';
import {
  calculateTotalOdds,
  formatLocalIsoDate,
  getCorrectedPublicationMetaIfInvalid,
  getMatchEventDate,
  getMatchEventTime,
  getTicketStake,
  getTicketUnitsStake,
  hasRealTicketOdds,
  isFinishedForStats,
  normalizeOdds,
  normalizePublishedDate,
  sortTicketsByDate,
  resolveTicketCode,
} from '../utils/tickets';
import { calculateStats } from '../utils/ticketStats';
import { getDailyPublicationMeta, getKickoffTime } from '../utils/dailyPublication';
import { getCachedQuery, invalidateCachedQueries } from './firestore/queryCache';
import { deleteDocIfExists, setDocIfChanged } from './firestore/incrementalWrite';
import { mapActiveTicketForAccess, mapSafePickForPublic, mapTicketForAdmin, mapTicketForFree, mapTicketForPublic, mapTicketForVip } from './tickets/ticketMappers';
import { formatLeagueName } from '../utils/leagueMapper';
import { isPublicHistorySnapshotEnabled, readPublicHistorySnapshot, refreshPublicHistorySnapshot } from './publicHistorySnapshot';
import { getAutomaticProductTicketId, getTicketProductType } from '../utils/ticketProduct';
import { getDailyAnalysisDates } from '../utils/dailyDates';
import { getStatsFromSummary, readPublicStatsSummary } from './publicStatsSummary';
import { subscribePublicStatsSummary } from './publicStatsSummary';
import { updatePublicStatsTicket } from './firestore/publicStatsWrite';
import { readHistoryPage } from './historyPageService';
import { preserveProductAdminEdits } from '../utils/productTicketAdminEdits';
import { activeTicketDateRange, isCurrentActiveTicket } from '../utils/activeTickets';
import { withTimeout } from '../utils/async';
import { loadHomepageRecentTickets } from './homepageRecentTickets';

const TICKETS_COLLECTION = 'tickets';
const PUBLIC_TICKETS_COLLECTION = 'publicTickets';
const PUBLIC_SAFE_PICKS_COLLECTION = 'publicSafePicks';
const PUBLIC_STATS_TICKETS_COLLECTION = 'publicStatsTickets';
const PUBLIC_TICKETS_CACHE_KEY = 'tickets:public:all';
const PUBLIC_VIP_TICKETS_CACHE_KEY = 'tickets:public:vip';
const PUBLIC_STATS_CACHE_KEY = 'tickets:public:stats';
const PUBLIC_HOMEPAGE_DATA_CACHE_KEY = 'tickets:public:homepage';
const PUBLIC_ACTIVE_TICKETS_CACHE_KEY = 'tickets:public:active';
const PUBLIC_READ_PAGE_SIZE = 100;
const MAX_PUBLIC_READ_PAGES = 20;
const MAX_FRONTEND_BULK_WRITES = 500;
const invalidatePublicTicketCache = () => invalidateCachedQueries(
  PUBLIC_TICKETS_CACHE_KEY,
  PUBLIC_VIP_TICKETS_CACHE_KEY,
  PUBLIC_STATS_CACHE_KEY,
  PUBLIC_HOMEPAGE_DATA_CACHE_KEY,
  PUBLIC_ACTIVE_TICKETS_CACHE_KEY,
);

const cleanAnalysis = (analysis?: string) => {
  const value = (analysis || '').trim();
  if (value.startsWith('Istorijski predlog') && value.endsWith('baze.')) return '';
  if (value.startsWith('Automatski pripremljen') && value.includes('istorijski') && /\d{4}-\d{2}-\d{2}\.$/.test(value)) return '';
  return value;
};

const isAdminActiveTicketStatus = (status?: TicketStatus) =>
  status === TicketStatus.PENDING || status === TicketStatus.POSTPONED;

const normalizeTip = (tip: Tip): Tip => {
  const id = tip.id || Math.random().toString(36).slice(2, 11);
  const date = normalizePublishedDate(tip.date || new Date().toISOString().split('T')[0]);
  const matches = Array.isArray(tip.matches)
    ? tip.matches.map((match) => ({
      ...match,
      league: formatLeagueName(match.league),
      odds: normalizeOdds(match.odds),
      eventDate: getMatchEventDate(match, date),
      eventTime: getMatchEventTime(match),
      time: getMatchEventTime(match),
      analysis: cleanAnalysis(match.analysis),
    }))
    : [];
  const totalOdds = calculateTotalOdds(matches);
  const publicationStatus = tip.publicationStatus || TipPublicationStatus.DRAFT;
  const status = tip.status || TicketStatus.PENDING;
  const normalizedDraft = {
    ...tip,
    id,
    date,
    matches,
  } as Tip;
  const publicationMeta = getCorrectedPublicationMetaIfInvalid({
    ...normalizedDraft,
    id,
    isVip: Boolean(tip.isVip),
    publishedDate: tip.publishedDate,
    publishedTime: tip.publishedTime,
    publishedAt: tip.publishedAt,
    createdAt: tip.createdAt,
  });
  const ticketCode = resolveTicketCode({ ...tip, id, status }, publicationMeta.ticketCode);

  return {
    ...tip,
    id,
    publishedDate: publicationMeta.publishedDate,
    publishedTime: publicationMeta.publishedTime,
    publishedAt: publicationMeta.publishedAt,
    ticketCode,
    locked: Boolean(tip.locked),
    source: 'admin',
    publicationStatus,
    status,
    type: getTicketProductType(tip),
    isVip: Boolean(tip.isVip),
    date,
    analysis: cleanAnalysis(tip.analysis),
    matches,
    totalOdds: tip.totalOddsOverride && Number.isFinite(tip.totalOdds) && tip.totalOdds > 0
      ? Number(tip.totalOdds.toFixed(2))
      : totalOdds,
    totalOddsOverride: Boolean(tip.totalOddsOverride),
    stake: getTicketStake({ ...tip, matches, totalOdds } as Tip),
    unitsStake: getTicketUnitsStake(tip),
  };
};

const DAILY_ANALYSES_COLLECTION = 'dailyAnalyses';
const getDailyAnalysesCollection = () => collection(db, DAILY_ANALYSES_COLLECTION);

const toStoredDateString = (value: unknown) => {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'toDate' in value && typeof (value as { toDate: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  return undefined;
};

const normalizeDailyAnalysisDoc = (analysisDoc: any): DailyAnalysisItem => {
  const data = analysisDoc.data() as Record<string, unknown>;
  const date = typeof data.date === 'string' ? data.date : new Date().toISOString().split('T')[0];
  const time = typeof data.kickoffTime === 'string'
    ? data.kickoffTime
    : typeof data.matchTime === 'string'
      ? data.matchTime
      : typeof data.time === 'string' ? data.time : '12:00';
  const publicationMeta = getDailyPublicationMeta({
    date,
    publishedAt: toStoredDateString(data.publishedAt),
    publishedDate: typeof data.publishedDate === 'string' ? data.publishedDate : undefined,
    publishedTime: typeof data.publishedTime === 'string' ? data.publishedTime : undefined,
    publishTime: typeof data.publishTime === 'string' ? data.publishTime : undefined,
    createdAt: toStoredDateString(data.createdAt),
  });

  return {
    id: analysisDoc.id,
    source: 'manual',
    sport: typeof data.sport === 'string' && data.sport === 'basketball' ? 'basketball' : 'football',
    status: typeof data.status === 'string' ? data.status as DailyAnalysisItem['status'] : 'ACTIVE',
    manualOverride: data.manualOverride === true,
    resultManualOverride: data.resultManualOverride === true,
    topPick: data.topPick === true,
    units: Number.isFinite(Number(data.units)) ? Number(data.units) : undefined,
    date,
    time,
    matchTime: time,
    kickoffTime: time,
    ...publicationMeta,
    league: formatLeagueName(typeof data.league === 'string' ? data.league : ''),
    leagueId: Number.isFinite(Number(data.leagueId)) ? Number(data.leagueId) : undefined,
    homeTeam: typeof data.homeTeam === 'string' ? data.homeTeam : '',
    awayTeam: typeof data.awayTeam === 'string' ? data.awayTeam : '',
    homeScore: Number.isFinite(Number(data.homeScore)) ? Number(data.homeScore) : undefined,
    awayScore: Number.isFinite(Number(data.awayScore)) ? Number(data.awayScore) : undefined,
    result: typeof data.result === 'string' ? data.result : undefined,
    homeLogo: typeof data.homeLogo === 'string' ? data.homeLogo : '',
    awayLogo: typeof data.awayLogo === 'string' ? data.awayLogo : '',
    homeFormPercent: Number.isFinite(Number(data.homeFormPercent)) ? Number(data.homeFormPercent) : null,
    awayFormPercent: Number.isFinite(Number(data.awayFormPercent)) ? Number(data.awayFormPercent) : null,
    formNote: typeof data.formNote === 'string' ? data.formNote : undefined,
    prediction: typeof data.prediction === 'string' ? data.prediction : 'Over 1.5',
    odds: Number.isFinite(Number(data.odds)) ? Number(data.odds) : 1.5,
    reasoning: typeof data.reasoning === 'string' ? data.reasoning : '',
    confidence: Number.isFinite(Number(data.confidence)) ? Number(data.confidence) : undefined,
    riskLevel: ['LOW', 'MEDIUM', 'HIGH'].includes(String(data.riskLevel)) ? String(data.riskLevel) as DailyAnalysisItem['riskLevel'] : undefined,
    averageTotal: typeof data.averageTotal === 'string' ? data.averageTotal : undefined,
    h2hNote: typeof data.h2hNote === 'string' ? data.h2hNote : undefined,
    badges: Array.isArray(data.badges) ? data.badges.filter(Boolean) : undefined,
    access: data.access === 'VIP' ? 'VIP' : 'FREE',
    sortOrder: Number.isFinite(Number(data.sortOrder)) ? Number(data.sortOrder) : 0,
    enabled: data.enabled !== false,
    hidden: data.hidden === true,
    createdAt: typeof data.createdAt === 'string' ? data.createdAt : undefined,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : undefined,
  };
};

const sortDailyAnalyses = (analyses: DailyAnalysisItem[]) =>
  [...analyses].sort((a, b) => {
    const dateCompare = b.date.localeCompare(a.date);
    if (dateCompare !== 0) return dateCompare;
    return (b.time || '').localeCompare(a.time || '');
  });

const isFinishedDailyAnalysis = (analysis: DailyAnalysisItem) =>
  analysis.status !== 'ACTIVE' && analysis.status !== 'HIDDEN';

const mapDailyAnalysisStatus = (status?: DailyAnalysisItem['status']): TicketStatus => {
  if (status === 'WON') return TicketStatus.WON;
  if (status === 'LOST') return TicketStatus.LOST;
  if (status === 'POSTPONED') return TicketStatus.POSTPONED;
  if (status === 'REFUND') return TicketStatus.REFUND;
  return TicketStatus.PENDING;
};

const mapDailyAnalysisToTip = (analysis: DailyAnalysisItem): Tip => {
  const status = mapDailyAnalysisStatus(analysis.status);
  const result = analysis.result || (
    analysis.homeScore !== undefined && analysis.awayScore !== undefined
      ? `${analysis.homeScore}:${analysis.awayScore}`
      : undefined
  );
  const publicationMeta = getDailyPublicationMeta(analysis);

  return normalizeTip({
    id: `daily-${analysis.id}`,
    source: 'admin',
    type: 'vip_monthly',
    publicationStatus: TipPublicationStatus.PUBLISHED,
    date: analysis.date,
    publishedDate: publicationMeta.publishedDate,
    publishedTime: publicationMeta.publishedTime,
    publishedAt: publicationMeta.publishedAt,
    ticketType: 'SINGL',
    matches: [{
      id: `${analysis.id}-match`,
      teams: `${analysis.homeTeam} - ${analysis.awayTeam}`,
      homeTeam: analysis.homeTeam,
      awayTeam: analysis.awayTeam,
      league: analysis.league,
      prediction: analysis.prediction,
      odds: analysis.odds,
      time: getKickoffTime(analysis),
      result,
      status,
      analysis: analysis.reasoning,
    }],
    totalOdds: analysis.odds,
    unitsStake: Number.isFinite(Number(analysis.units)) && Number(analysis.units) > 0 ? Number(analysis.units) : 3,
    status,
    analysis: analysis.reasoning || '',
    isVip: analysis.access === 'VIP',
    result,
  });
};

const readAdminActiveDailyAnalysisTips = async (): Promise<Tip[]> => {
  const snapshot = await getDocs(query(getDailyAnalysesCollection()));
  const analysisTips = snapshot.docs
    .map(normalizeDailyAnalysisDoc)
    .filter((analysis) => analysis.status === 'ACTIVE' || analysis.status === 'HIDDEN')
    .map(mapDailyAnalysisToTip);

  return sortTicketsByDate(analysisTips);
};

const readFinishedDailyAnalysisTips = async (): Promise<Tip[]> => {
  const snapshot = await getDocs(query(getDailyAnalysesCollection()));
  const analysisTips = snapshot.docs
    .map(normalizeDailyAnalysisDoc)
    .filter(isFinishedDailyAnalysis)
    .map(mapDailyAnalysisToTip);

  return sortTicketsByDate(analysisTips);
};

const readAdminActiveTips = async (): Promise<Tip[]> => {
  return (await readAllTips()).filter((tip) => isAdminActiveTicketStatus(tip.status));
};

const getTicketsCollection = () => collection(db, TICKETS_COLLECTION);
const getPublicTicketsCollection = () => collection(db, PUBLIC_TICKETS_COLLECTION);
const activeTicketsQuery = () => {
  const { first, last } = activeTicketDateRange();
  // A single date-field index keeps old unresolved entries out of this bounded page.
  return query(getPublicTicketsCollection(), where('date', '>=', first), where('date', '<=', last), orderBy('date', 'desc'), queryLimit(50));
};
const currentProductIds = () => getDailyAnalysisDates().flatMap(day => (['elite_ticket', 'safe_pick'] as const).map(type => getAutomaticProductTicketId(day.date, type)));
const FINISHED_TICKET_STATUSES = [TicketStatus.WON, TicketStatus.LOST, TicketStatus.REFUND] as const;

type StatsFilter = 'all' | 'free' | 'vip' | 'elite_ticket' | 'safe_pick' | 'vip_monthly';

type PublicStatsBundle = {
  selected: GlobalStats;
  elite: GlobalStats | null;
  safe: GlobalStats | null;
  monthly: GlobalStats | null;
};

export type PublicHomepageData = {
  stats: GlobalStats;
  recentTips: Tip[];
  recentTipsUseSavedResults: boolean;
  latestMonthProfitUnits: number | null;
  yesterdayWonOdds: number | null;
};

const filterTipsByType = (tips: Tip[], filter: StatsFilter) => {
  if (filter === 'all') return tips;
  if (filter === 'elite_ticket' || filter === 'safe_pick' || filter === 'vip_monthly') {
    return tips.filter((tip) => getTicketProductType(tip) === filter);
  }
  const wantVip = filter === 'vip';
  return tips.filter((tip) => Boolean(tip.isVip) === wantVip);
};
const getPublicStatsTicketsCollection = () => collection(db, PUBLIC_STATS_TICKETS_COLLECTION);

const getTicketDoc = (id: string) => doc(db, TICKETS_COLLECTION, id);
const getPublicTicketDoc = (id: string) => doc(db, PUBLIC_TICKETS_COLLECTION, id);
const getPublicStatsTicketDoc = (id: string) => doc(db, PUBLIC_STATS_TICKETS_COLLECTION, id);

const readPublicCollectionInPages = async (
  getCollection: () => ReturnType<typeof collection>,
): Promise<QueryDocumentSnapshot<DocumentData>[]> => {
  const documents: QueryDocumentSnapshot<DocumentData>[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | undefined;

  for (let page = 0; page < MAX_PUBLIC_READ_PAGES; page += 1) {
    const constraints: QueryConstraint[] = [
      orderBy('date', 'desc'),
      queryLimit(PUBLIC_READ_PAGE_SIZE),
    ];
    if (cursor) constraints.push(startAfter(cursor));

    const snapshot = await getDocs(query(getCollection(), ...constraints));
    documents.push(...snapshot.docs);

    if (snapshot.size < PUBLIC_READ_PAGE_SIZE) break;
    cursor = snapshot.docs[snapshot.docs.length - 1];
  }

  return documents;
};

const removeUndefined = <T>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map((item) => removeUndefined(item)) as T;
  }

  if (value && typeof value === 'object') {
    return Object.entries(value).reduce<Record<string, unknown>>((acc, [key, entry]) => {
      if (entry !== undefined) {
        acc[key] = removeUndefined(entry);
      }
      return acc;
    }, {}) as T;
  }

  return value;
};

const storedTicketData = (tip: Tip) => {
  const { historicalImport: _adminOnly, ...stored } = tip;
  return removeUndefined(stored);
};

const syncPublicTicket = async (tip: Tip) => {
  const normalized = normalizeTip(tip);

  if (normalized.publicationStatus !== TipPublicationStatus.PUBLISHED) {
    await Promise.all([
      deleteDocIfExists(getPublicTicketDoc(normalized.id)),
      deleteDocIfExists(doc(db, PUBLIC_SAFE_PICKS_COLLECTION, normalized.id)),
      updatePublicStatsTicket(normalized.id, null),
    ]);
    invalidatePublicTicketCache();
    return;
  }

  await setDocIfChanged(getPublicTicketDoc(normalized.id), removeUndefined(mapTicketForPublic(normalized)));
  if (getTicketProductType(normalized) === 'safe_pick'
    && [TicketStatus.PENDING, TicketStatus.POSTPONED].includes(normalized.status)) {
    await setDocIfChanged(doc(db, PUBLIC_SAFE_PICKS_COLLECTION, normalized.id), removeUndefined(mapSafePickForPublic(normalized)));
  } else {
    await deleteDocIfExists(doc(db, PUBLIC_SAFE_PICKS_COLLECTION, normalized.id));
  }

  if (isFinishedForStats(normalized.status) && hasRealTicketOdds(normalized)) {
    await updatePublicStatsTicket(normalized.id, removeUndefined(mapTicketForPublic(normalized)));
  } else {
    await updatePublicStatsTicket(normalized.id, null);
  }
  invalidatePublicTicketCache();
};

const readAllTips = async (): Promise<Tip[]> => {
  const snapshot = await getDocs(query(getTicketsCollection()));
  return sortTicketsByDate(snapshot.docs.map((ticketDoc) => mapTicketForAdmin(normalizeTip({
    ...ticketDoc.data(),
    id: ticketDoc.id,
  } as Tip))));
};

const readPublishedFullFreeTips = async (): Promise<Tip[]> => {
  const snapshot = await getDocs(query(
    getTicketsCollection(),
    where('publicationStatus', '==', TipPublicationStatus.PUBLISHED),
    where('isVip', '==', false),
  ));
  return sortTicketsByDate(snapshot.docs.map((ticketDoc) => mapTicketForFree(normalizeTip({
    ...ticketDoc.data(),
    id: ticketDoc.id,
  } as Tip))));
};

const readPublishedSafeVipTips = async (): Promise<Tip[]> => {
  return getCachedQuery(PUBLIC_VIP_TICKETS_CACHE_KEY, async () => {
    const snapshot = await getDocs(query(getPublicTicketsCollection(), where('isVip', '==', true)));
    return sortTicketsByDate(snapshot.docs.map((ticketDoc) => mapTicketForFree(normalizeTip({
      ...ticketDoc.data(),
      id: ticketDoc.id,
    } as Tip))));
  });
};

const readPublishedSafeTips = async (): Promise<Tip[]> => {
  return getCachedQuery(PUBLIC_TICKETS_CACHE_KEY, async () => {
    const documents = await readPublicCollectionInPages(getPublicTicketsCollection);
    return sortTicketsByDate(documents.map((ticketDoc) => mapTicketForPublic(normalizeTip({
      ...ticketDoc.data(),
      id: ticketDoc.id,
    } as Tip))));
  });
};

const onlyValidStatsTips = (tips: Tip[]) => tips.filter((tip) => isFinishedForStats(tip.status) && hasRealTicketOdds(tip));

const normalizePublicStatsTips = (tips: Tip[]) =>
  sortTicketsByDate(tips
    .map((tip) => mapTicketForPublic(normalizeTip(tip)))
    .filter((tip) => isFinishedForStats(tip.status) && hasRealTicketOdds(tip)));

const mapPublicStatsDocs = (documents: QueryDocumentSnapshot<DocumentData>[]) =>
  sortTicketsByDate(documents
    .map((ticketDoc) => mapTicketForPublic(normalizeTip({
      ...ticketDoc.data(),
      id: ticketDoc.id,
    } as Tip)))
    .filter((tip) => isFinishedForStats(tip.status) && hasRealTicketOdds(tip)));

const readHomepageLiveResults = () => getCachedQuery('tickets:public:homepage-recent-live', async () => {
  const snapshot = await withTimeout(getDocsFromServer(query(getPublicStatsTicketsCollection(),
    orderBy('date', 'desc'), queryLimit(30))), 'Current public tickets unavailable.', 4200);
  return mapPublicStatsDocs(snapshot.docs.filter(record => /^\d{4}-\d{2}-\d{2}$/.test(String(record.data().date ?? ''))));
}, 15000);

const readRecentPublicStatsTips = async (): Promise<Tip[]> => {
  const [recentByDateSnapshot, recentByUpdateSnapshot] = await Promise.allSettled([
    getDocs(query(
      getPublicStatsTicketsCollection(),
      orderBy('date', 'desc'),
      queryLimit(PUBLIC_READ_PAGE_SIZE),
    )),
    getDocs(query(
      getPublicStatsTicketsCollection(),
      orderBy('updatedAt', 'desc'),
      queryLimit(PUBLIC_READ_PAGE_SIZE),
    )),
  ]);

  return mergeTips(
    recentByDateSnapshot.status === 'fulfilled' ? mapPublicStatsDocs(recentByDateSnapshot.value.docs) : [],
    recentByUpdateSnapshot.status === 'fulfilled' ? mapPublicStatsDocs(recentByUpdateSnapshot.value.docs) : [],
  );
};

const mergeSnapshotWithRecentPublicStats = async (snapshotTips: Tip[]) => {
  const normalizedSnapshotTips = normalizePublicStatsTips(snapshotTips);
  try {
    return mergeTips(normalizedSnapshotTips, await readRecentPublicStatsTips());
  } catch {
    return normalizedSnapshotTips;
  }
};

const readPublicStatsTips = async (): Promise<Tip[]> => {
  return getCachedQuery(PUBLIC_STATS_CACHE_KEY, async () => {
    const snapshotTips = await readPublicHistorySnapshot();
    if (snapshotTips.length) {
      return mergeSnapshotWithRecentPublicStats(snapshotTips);
    }

    let finishedDailyTips: Tip[] = [];
    try {
      finishedDailyTips = onlyValidStatsTips(await readFinishedDailyAnalysisTips());
    } catch {
      finishedDailyTips = [];
    }

    try {
      const documents = await readPublicCollectionInPages(getPublicStatsTicketsCollection);
      const statsTips = sortTicketsByDate(documents
        .map((ticketDoc) => mapTicketForPublic(normalizeTip({
            ...ticketDoc.data(),
            id: ticketDoc.id,
          } as Tip)))
        .filter((tip) => isFinishedForStats(tip.status) && hasRealTicketOdds(tip)));
      if (statsTips.length || finishedDailyTips.length) return mergeTips(statsTips, finishedDailyTips);
    } catch {
      // Compatibility while newly added public stats rules/index are being deployed.
    }

    return mergeTips(
      (await readPublishedSafeTips()).filter((tip) => isFinishedForStats(tip.status) && hasRealTicketOdds(tip)),
      finishedDailyTips,
    );
  });
};

const mergeTips = (...groups: Tip[][]) => {
  const byId = new Map<string, Tip>();
  groups.flat().forEach((tip) => byId.set(tip.id, tip));
  return sortTicketsByDate(Array.from(byId.values()));
};

const readFinishedPublishedTips = async (): Promise<Tip[]> => {
  const snapshot = await getDocs(query(
    getTicketsCollection(),
    where('publicationStatus', '==', TipPublicationStatus.PUBLISHED),
    where('status', 'in', [...FINISHED_TICKET_STATUSES]),
  ));
  return sortTicketsByDate(snapshot.docs.map((ticketDoc) => mapTicketForVip(normalizeTip({
    ...ticketDoc.data(),
    id: ticketDoc.id,
  } as Tip))));
};

const readPublishedTips = async (): Promise<Tip[]> => {
  const snapshot = await getDocs(query(
    getTicketsCollection(),
    where('publicationStatus', '==', TipPublicationStatus.PUBLISHED),
  ));
  const tickets = snapshot.docs.map((ticketDoc) => mapTicketForVip(normalizeTip({
    ...ticketDoc.data(),
    id: ticketDoc.id,
  } as Tip)));
  const dailyTips = await readFinishedDailyAnalysisTips();
  return sortTicketsByDate(mergeTips(dailyTips, tickets));
};

export const mockTipsService = {
  getActiveTickets: async (access: { canAccessFree: boolean; canAccessVip: boolean }): Promise<Tip[]> => {
    const summaries = await getCachedQuery(PUBLIC_ACTIVE_TICKETS_CACHE_KEY, async () => {
      // Bounded active query plus current product IDs; no full history/database download.
      const ids = currentProductIds();
      const [active, known] = await Promise.all([
        getDocs(activeTicketsQuery()), Promise.all(ids.map(id => getDoc(getPublicTicketDoc(id)))),
      ]);
      const docs = [...active.docs, ...known.filter(item => item.exists())];
      return sortTicketsByDate([...new Map(docs.map(item => [item.id, mapTicketForPublic(normalizeTip({ ...item.data(), id: item.id } as Tip))])).values()])
        .filter(tip => isCurrentActiveTicket(tip)).slice(0, 50);
    });
    return Promise.all(summaries.map(async summary => {
      if (getTicketProductType(summary) === 'safe_pick' && isAdminActiveTicketStatus(summary.status)) {
        try {
          const snapshot = await getDocFromServer(doc(db, PUBLIC_SAFE_PICKS_COLLECTION, summary.id));
          if (snapshot.exists()) return mapSafePickForPublic(normalizeTip({ ...snapshot.data(), id: snapshot.id } as Tip));
        } catch {
          // Locked mode or unavailable public projection leaves the locked summary in place.
        }
        if (access.canAccessVip) {
          try {
            const snapshot = await getDoc(getTicketDoc(summary.id));
            if (snapshot.exists()) return mapTicketForVip(normalizeTip({ ...snapshot.data(), id: snapshot.id } as Tip));
          } catch { /* Keep the locked summary if the private ticket is unavailable. */ }
        }
        return summary;
      }
      if (!access.canAccessFree && !access.canAccessVip) return summary;
      if (!access.canAccessVip && summary.isVip) return summary;
      try {
        const snapshot = await getDoc(getTicketDoc(summary.id));
        const full = snapshot.exists() ? normalizeTip({ ...snapshot.data(), id: snapshot.id } as Tip) : null;
        return mapActiveTicketForAccess(summary, full, access);
      } catch { return summary; }
    }));
  },

  subscribeActiveTickets: (callback: () => void): (() => void) => {
    const onChange = () => {
      invalidateCachedQueries(PUBLIC_ACTIVE_TICKETS_CACHE_KEY);
      callback();
    };
    const onError = (error: unknown) => { console.error('Active tickets subscription failed:', error); callback(); };
    const subscriptions = [
      onSnapshot(activeTicketsQuery(), onChange, onError),
      onSnapshot(query(getPublicTicketsCollection(), where(documentId(), 'in', currentProductIds())), onChange, onError),
      onSnapshot(doc(db, 'settings', 'site'), onChange, onError),
    ];
    return () => subscriptions.forEach(unsubscribe => unsubscribe());
  },

  getHistoryPage: readHistoryPage,
  getAdminTipById: async (id: string): Promise<Tip | null> => {
    const snapshot = await getDoc(getTicketDoc(id));
    if (!snapshot.exists()) return null;
    const ticket = normalizeTip({
      ...snapshot.data(),
      id: snapshot.id,
    } as Tip);
    if (ticket.adminImportRef && /^[a-f0-9]{64}-[a-f0-9]{24}$/.test(ticket.adminImportRef)) {
      const audit = await getDoc(doc(db, 'historyImportRuns', ticket.adminImportRef));
      ticket.historicalImport = audit.data()?.ticketMetadata?.[id];
    }
    return mapTicketForAdmin(ticket);
  },

  getAllTips: async (): Promise<Tip[]> => {
    const [tickets, dailyTips] = await Promise.all([
      readAdminActiveTips(),
      readAdminActiveDailyAnalysisTips(),
    ]);
    return sortTicketsByDate(mergeTips(dailyTips, tickets));
  },

  getTips: async (): Promise<Tip[]> => {
    const [tickets, dailyTips] = await Promise.all([
      readPublishedSafeTips(),
      readFinishedDailyAnalysisTips(),
    ]);
    return sortTicketsByDate(mergeTips(dailyTips, tickets));
  },

  getVisibleTips: async (access: { canAccessFree: boolean; canAccessVip: boolean }): Promise<Tip[]> => {
    if (access.canAccessVip) return readPublishedTips();
    if (access.canAccessFree) {
      const [freeTips, vipSafeTips] = await Promise.all([
        readPublishedFullFreeTips(),
        readPublishedSafeVipTips(),
      ]);
      return mergeTips(freeTips, vipSafeTips);
    }
    return readPublishedSafeTips();
  },

  getVisibleHistoryTips: async (_access: { canAccessVip: boolean }): Promise<Tip[]> => {
    return readPublicStatsTips();
  },

  refreshVisibleHistoryTips: async (): Promise<Tip[]> => {
    const refreshed = await refreshPublicHistorySnapshot();
    if (refreshed.tips.length) {
      invalidateCachedQueries(PUBLIC_STATS_CACHE_KEY);
      return mergeSnapshotWithRecentPublicStats(refreshed.tips);
    }
    return readPublicStatsTips();
  },

  getPublishedTips: async (): Promise<Tip[]> => {
    return readPublishedTips();
  },

  getVipTips: async (): Promise<Tip[]> => {
    const tips = await readPublishedTips();
    return sortTicketsByDate(tips.filter((t) => t.isVip));
  },

  getFreeTips: async (): Promise<Tip[]> => {
    const [tips, dailyTips] = await Promise.all([
      readPublishedFullFreeTips(),
      readFinishedDailyAnalysisTips(),
    ]);
    return sortTicketsByDate(mergeTips(dailyTips, tips).filter((t) => !t.isVip));
  },

  getStats: async (filter: StatsFilter = 'all'): Promise<GlobalStats> => {
    const summary = await getStatsFromSummary(filter === 'all' || filter === 'elite_ticket' || filter === 'safe_pick' || filter === 'vip_monthly' ? filter : 'all');
    if (summary && ['all', 'elite_ticket', 'safe_pick', 'vip_monthly'].includes(filter)) return summary;
    return calculateStats(filterTipsByType(await readPublicStatsTips(), filter));
  },

  getVisibleStats: async (access: { canAccessFree: boolean; canAccessVip: boolean }): Promise<GlobalStats> => {
    return calculateStats(await mockTipsService.getVisibleTips(access));
  },

  getPublicStats: async (filter: StatsFilter = 'all'): Promise<GlobalStats> => {
    if (filter === 'all' || filter === 'elite_ticket' || filter === 'safe_pick' || filter === 'vip_monthly') {
      const summaryStats = await getStatsFromSummary(filter);
      if (summaryStats) return summaryStats;
    }

    return calculateStats(filterTipsByType(await readPublicStatsTips(), filter));
  },

  getPublicStatsBundle: async (filter: StatsFilter = 'all'): Promise<PublicStatsBundle> => {
    const summary = await readPublicStatsSummary();
    const selectedFromSummary = filter === 'all'
      ? summary?.all
      : filter === 'elite_ticket' || filter === 'safe_pick' || filter === 'vip_monthly'
        ? summary?.categories[filter]
        : null;
    const eliteFromSummary = summary?.categories.elite_ticket || null;
    const safeFromSummary = summary?.categories.safe_pick || null;
    const monthlyFromSummary = summary?.categories.vip_monthly || null;

    if (selectedFromSummary && eliteFromSummary && safeFromSummary && monthlyFromSummary) {
      return {
        selected: selectedFromSummary,
        elite: eliteFromSummary,
        safe: safeFromSummary,
        monthly: monthlyFromSummary,
      };
    }

    const tips = await readPublicStatsTips();
    const getStats = (nextFilter: StatsFilter) => calculateStats(filterTipsByType(tips, nextFilter));

    return {
      selected: selectedFromSummary || getStats(filter),
      elite: eliteFromSummary || getStats('elite_ticket'),
      safe: safeFromSummary || getStats('safe_pick'),
      monthly: monthlyFromSummary || getStats('vip_monthly'),
    };
  },

  getPublicHomepageData: async (): Promise<PublicHomepageData> => {
    return getCachedQuery(PUBLIC_HOMEPAGE_DATA_CACHE_KEY, async () => {
      const [summaryStats, recentLive] = await Promise.all([
        getStatsFromSummary('all'),
        readHomepageLiveResults().catch(() => null),
      ]);
      const statsTips = summaryStats ? [] : await readPublicStatsTips();
      const stats = summaryStats || calculateStats(statsTips);
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Belgrade' }).format(new Date());
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayDate = formatLocalIsoDate(yesterday);
      const [recent, yesterdayWinner] = await Promise.all([
        loadHomepageRecentTickets(recentLive, async () => summaryStats ? (await readHistoryPage({ limit: 5 })).tips : statsTips, today),
        summaryStats
          ? readHistoryPage({ date: yesterdayDate, status: TicketStatus.WON, limit: 1 }).then(page => page.tips[0], () => undefined)
          : Promise.resolve(sortTicketsByDate(statsTips).find((tip) => tip.date === yesterdayDate && tip.status === TicketStatus.WON)),
      ]);

      return {
        stats,
        recentTips: recent.tips,
        recentTipsUseSavedResults: recent.usesSavedResults,
        latestMonthProfitUnits: stats.monthlyBreakdown[0]?.profitUnits ?? null,
        yesterdayWonOdds: yesterdayWinner?.totalOdds ?? null,
      };
    });
  },

  resetTips: async (): Promise<void> => {
    const tips = await readAllTips();
    const publicTips = await getDocs(query(getPublicTicketsCollection()));
    const publicSafePickTips = await getDocs(query(collection(db, PUBLIC_SAFE_PICKS_COLLECTION)));
    const publicStatsTips = await getDocs(query(getPublicStatsTicketsCollection()));
    const plannedDeletes = tips.length + publicTips.size + publicSafePickTips.size + publicStatsTips.size;
    if (plannedDeletes > MAX_FRONTEND_BULK_WRITES) {
      throw new Error(`Reset je prekinut: planirano je ${plannedDeletes} Firestore brisanja. Za masovno odrzavanje koristite rucnu skriptu.`);
    }

    await Promise.all([
      ...tips.map((tip) => deleteDoc(getTicketDoc(tip.id))),
      ...publicTips.docs.map((ticketDoc) => deleteDoc(getPublicTicketDoc(ticketDoc.id))),
      ...publicSafePickTips.docs.map((ticketDoc) => deleteDoc(doc(db, PUBLIC_SAFE_PICKS_COLLECTION, ticketDoc.id))),
      ...publicStatsTips.docs.map((ticketDoc) => deleteDoc(getPublicStatsTicketDoc(ticketDoc.id))),
    ]);
    invalidatePublicTicketCache();
  },

  addTip: async (tip: Tip): Promise<void> => {
    const normalized = normalizeTip({
      ...tip,
      source: 'admin',
      publicationStatus: tip.publicationStatus || TipPublicationStatus.DRAFT,
    });
    await setDoc(getTicketDoc(normalized.id), storedTicketData(normalized));
    await syncPublicTicket(normalized);
  },

  addTips: async (newTips: Tip[]): Promise<void> => {
    const existingTips = await readAllTips();
    const existingIds = new Set(existingTips.map((tip) => tip.id));
    const uniqueTips = newTips.filter((tip) => !existingIds.has(tip.id));
    const plannedWrites = uniqueTips.reduce((total, tip) => {
      const published = tip.publicationStatus === TipPublicationStatus.PUBLISHED;
      const safePickProjection = published && getTicketProductType(tip) === 'safe_pick'
        && [TicketStatus.PENDING, TicketStatus.POSTPONED].includes(tip.status);
      return total + 1 + (published ? 1 : 0) + (published && isFinishedForStats(tip.status) ? 1 : 0) + Number(safePickProjection);
    }, 0);
    if (plannedWrites > MAX_FRONTEND_BULK_WRITES) {
      throw new Error(`Masovni upis je prekinut: planirano je do ${plannedWrites} Firestore upisa. Koristite rucnu import skriptu sa dry-run proverom.`);
    }

    await Promise.all(uniqueTips.map(async (tip) => {
      const normalized = normalizeTip({ ...tip, source: 'admin', publicationStatus: tip.publicationStatus || TipPublicationStatus.DRAFT });
      await setDoc(getTicketDoc(normalized.id), storedTicketData(normalized));
      await syncPublicTicket(normalized);
    }));
  },

  updateTip: async (updatedTip: Tip): Promise<void> => {
    let normalized = normalizeTip({
      ...updatedTip,
      updatedAt: new Date().toISOString(),
    });
    if (normalized.id.startsWith('daily-')) {
      const analysisId = normalized.id.slice('daily-'.length);
      const linked = await getDoc(doc(db, DAILY_ANALYSES_COLLECTION, analysisId));
      if (linked.exists()) {
        if (normalized.matches.length !== 1) throw new Error('Dnevni predlog sadrži jedan meč. Za kombinaciju napravite poseban tiket.');
        const { dailyAnalysesService } = await import('./dailyAnalysesService');
        const match = normalized.matches[0];
        const status = normalized.status === TicketStatus.PENDING ? 'ACTIVE' : normalized.status;
        const text = match.analysis || normalized.analysis || '';
        const result = match.result || normalized.result || '';
        const current = linked.data();
        const changedResult = String(current.result || '') !== result || String(current.status || 'ACTIVE') !== status;
        await dailyAnalysesService.updateManualAnalysis(analysisId, {
          date: match.eventDate || normalized.date, time: match.eventTime || match.time,
          matchTime: match.eventTime || match.time, kickoffTime: match.eventTime || match.time,
          homeTeam: match.homeTeam, awayTeam: match.awayTeam, league: match.league,
          prediction: match.prediction, odds: match.odds, units: normalized.unitsStake,
          access: normalized.isVip ? 'VIP' : 'FREE', reasoning: text, analysis: text,
          ...(normalized.isVip ? { vipAnalysis: text } : { freeAnalysis: text }),
          publishedAt: normalized.publishedAt, publishedDate: normalized.publishedDate, publishedTime: normalized.publishedTime,
          status, enabled: normalized.publicationStatus === TipPublicationStatus.PUBLISHED,
          hidden: normalized.publicationStatus !== TipPublicationStatus.PUBLISHED,
          ...(changedResult ? {
            result, resultManualOverride: true,
            ...(result.match(/^\s*(\d+)\s*[:-]\s*(\d+)\s*$/) ? {
              homeScore: Number(result.match(/\d+/g)![0]), awayScore: Number(result.match(/\d+/g)![1]),
            } : {}),
          } : {}),
        });
        return;
      }
    }
    const [privateSnapshot, publicSnapshot, publicStatsSnapshot] = await Promise.all([
      getDoc(getTicketDoc(normalized.id)),
      getDoc(getPublicTicketDoc(normalized.id)),
      getDoc(getPublicStatsTicketDoc(normalized.id)),
    ]);

    if (!privateSnapshot.exists() && !publicSnapshot.exists() && !publicStatsSnapshot.exists()) {
      throw new Error(`Tiket ${normalized.id} ne postoji u bazi. Update je prekinut da se ne bi kreirao duplikat.`);
    }

    const previous = privateSnapshot.data() as Tip | undefined;
    normalized = preserveProductAdminEdits(previous, normalized);
    if (updatedTip.type && previous && updatedTip.type !== getTicketProductType(previous)) normalized.categoryManualOverride = true;

    await setDoc(getTicketDoc(normalized.id), storedTicketData(normalized));
    await syncPublicTicket(normalized);
  },

  deleteTip: async (id: string): Promise<void> => {
    if (id.startsWith('daily-')) {
      const analysisId = id.slice('daily-'.length);
      await Promise.all([
        deleteDoc(doc(db, DAILY_ANALYSES_COLLECTION, analysisId)),
        deleteDocIfExists(doc(db, 'publicDailyAnalyses', analysisId)),
        deleteDocIfExists(doc(db, 'freeDailyAnalyses', analysisId)),
      ]);
    }
    await Promise.all([
      deleteDoc(getTicketDoc(id)),
      deleteDocIfExists(getPublicTicketDoc(id)),
      deleteDocIfExists(doc(db, PUBLIC_SAFE_PICKS_COLLECTION, id)),
      updatePublicStatsTicket(id, null),
    ]);
    invalidatePublicTicketCache();
  },

  publishTip: async (id: string): Promise<void> => {
    if (id.startsWith('daily-')) {
      const analysisId = id.slice('daily-'.length);
      const linked = await getDoc(doc(db, DAILY_ANALYSES_COLLECTION, analysisId));
      if (linked.exists()) {
        const { dailyAnalysesService } = await import('./dailyAnalysesService');
        await dailyAnalysesService.updateManualAnalysis(analysisId, {
          enabled: true, hidden: false, ...(linked.data().status === 'HIDDEN' ? { status: 'ACTIVE' } : {}),
        });
        return;
      }
    }
    const snapshot = await getDoc(getTicketDoc(id));
    if (snapshot.exists()) {
      const existingTip = {
        ...snapshot.data(),
        id: snapshot.id,
        publicationStatus: TipPublicationStatus.PUBLISHED,
      } as Tip;
      const normalized = normalizeTip(existingTip);
      await setDoc(getTicketDoc(id), storedTicketData(normalized));
      await syncPublicTicket(normalized);
    }
  },

  unpublishTip: async (id: string, options?: { syncDaily: boolean }): Promise<void> => {
    if (options?.syncDaily !== false && id.startsWith('daily-')) {
      const analysisId = id.slice('daily-'.length);
      const linked = await getDoc(doc(db, DAILY_ANALYSES_COLLECTION, analysisId));
      if (linked.exists()) {
        const { dailyAnalysesService } = await import('./dailyAnalysesService');
        await dailyAnalysesService.updateManualAnalysis(analysisId, { enabled: false, hidden: true });
        return;
      }
    }
    await updateDoc(getTicketDoc(id), {
      publicationStatus: TipPublicationStatus.DRAFT,
      publishedAt: '',
    });
    await Promise.all([
      deleteDocIfExists(getPublicTicketDoc(id)),
      deleteDocIfExists(doc(db, PUBLIC_SAFE_PICKS_COLLECTION, id)),
      updatePublicStatsTicket(id, null),
    ]);
    invalidatePublicTicketCache();
  },

  subscribePublicStats: (callback: () => void): (() => void) => {
    return subscribePublicStatsSummary(() => {
      invalidatePublicTicketCache();
      callback();
    });
  },

  subscribe: (callback: () => void, access?: { canAccessFree: boolean; canAccessVip: boolean }): (() => void) => {
    const dailyAnalysesQuery = query(getDailyAnalysesCollection());

    if (access?.canAccessFree && !access.canAccessVip) {
      const unsubscribers = [
        onSnapshot(
          query(getTicketsCollection(), where('publicationStatus', '==', TipPublicationStatus.PUBLISHED), where('isVip', '==', false)),
          () => callback(),
          (error) => {
            console.error('Free tickets subscription failed:', error);
            callback();
          }
        ),
        onSnapshot(
          query(getPublicTicketsCollection(), where('isVip', '==', true)),
          () => {
            invalidateCachedQueries(PUBLIC_VIP_TICKETS_CACHE_KEY);
            callback();
          },
          (error) => {
            console.error('Safe VIP tickets subscription failed:', error);
            callback();
          }
        ),
      ];

      return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
    }

    const ticketsQuery = access
      ? access.canAccessVip
        ? query(getTicketsCollection(), where('publicationStatus', '==', TipPublicationStatus.PUBLISHED))
        : query(getPublicTicketsCollection())
      : query(getTicketsCollection());

    const unsubscribers = [
      onSnapshot(
        ticketsQuery,
        () => {
          if (access && !access.canAccessVip) invalidatePublicTicketCache();
          callback();
        },
        (error) => {
          console.error('Tickets shared store subscription failed:', error);
          callback();
        }
      ),
    ];

    if (!access || access.canAccessVip) {
      unsubscribers.push(onSnapshot(
        dailyAnalysesQuery,
        () => callback(),
        (error) => {
          console.error('Daily analyses subscription failed:', error);
          callback();
        }
      ));
    }

    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  },
};
