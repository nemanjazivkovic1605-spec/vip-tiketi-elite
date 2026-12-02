import type { DailyAnalysisItem, DailyFreeVisibility } from '../types';

export const DAILY_PUBLIC_PROJECTION_VERSION = 1;

const sharedProjectionFields = [
  'id', 'publicProjectionVersion', 'sanitizedProjection', 'freeVisibility', 'freeSlot', 'access', 'type', 'sport', 'status',
  'date', 'time', 'kickoffTime', 'league', 'homeTeam', 'awayTeam', 'homeLogo', 'awayLogo',
  'prediction', 'odds', 'sortOrder', 'publishedAt', 'publishedDate', 'publishedTime', 'enabled', 'hidden',
  'homeScore', 'awayScore', 'result', 'fixtureStatus',
] as const;

export const DAILY_PUBLIC_FREE_PROJECTION_FIELDS = [
  ...sharedProjectionFields, 'freeAnalysis', 'riskLevel', 'homeFormPercent', 'awayFormPercent',
  'averageTotal', 'h2hNote', 'badges',
] as const;

export const DAILY_APPROVED_FREE_PROJECTION_FIELDS = [
  ...sharedProjectionFields, 'analysisLocked', 'freeAnalysis', 'analysis', 'reasoning', 'riskLevel',
  'homeFormPercent', 'awayFormPercent', 'formNote', 'averageTotal', 'h2hNote', 'badges',
] as const;

const baseProjection = (item: DailyAnalysisItem, visibility: DailyFreeVisibility) => ({
  id: item.id,
  publicProjectionVersion: DAILY_PUBLIC_PROJECTION_VERSION,
  sanitizedProjection: true,
  freeVisibility: visibility,
  freeSlot: item.freeSlot,
  access: 'FREE' as const,
  type: 'FREE' as const,
  sport: item.sport || 'football',
  status: item.status || 'ACTIVE',
  date: item.date,
  time: item.time,
  kickoffTime: item.kickoffTime || item.matchTime || item.time,
  league: item.league,
  homeTeam: item.homeTeam,
  awayTeam: item.awayTeam,
  homeLogo: item.homeLogo,
  awayLogo: item.awayLogo,
  prediction: item.prediction,
  odds: item.odds,
  sortOrder: item.sortOrder,
  publishedAt: item.publishedAt,
  publishedDate: item.publishedDate,
  publishedTime: item.publishedTime,
  enabled: item.enabled !== false,
  hidden: item.hidden === true,
  ...(item.homeScore !== undefined ? { homeScore: item.homeScore } : {}),
  ...(item.awayScore !== undefined ? { awayScore: item.awayScore } : {}),
  ...(item.result ? { result: item.result } : {}),
  ...(item.fixtureStatus ? { fixtureStatus: item.fixtureStatus } : {}),
});

const freeOnlyAnalysis = (item: DailyAnalysisItem) => {
  if (item.access !== 'FREE') return '';
  const explicitFree = typeof item.freeAnalysis === 'string' ? item.freeAnalysis.trim() : '';
  if (explicitFree) return explicitFree;
  // A shared legacy analysis is ambiguous once a separate VIP analysis exists.
  if (typeof item.vipAnalysis === 'string' && item.vipAnalysis.trim()) return '';
  return String(item.analysis || item.reasoning || '').trim();
};

export const freeVisibilityForSlot = (slot: number): DailyFreeVisibility =>
  slot === 1 ? 'PUBLIC_FULL' : slot <= 3 ? 'PUBLIC_PICK' : 'APPROVED';

export function assignDailyFreeSlot(
  access: DailyAnalysisItem['access'],
  sameDateFreeEdit: boolean,
  existingSlot: unknown,
  otherFreeItems: Array<{ freeSlot?: unknown }>,
): { freeSlot: number | null; freeVisibility: DailyFreeVisibility | null } {
  if (access !== 'FREE') return { freeSlot: null, freeVisibility: null };

  const occupiedSlots = new Set<number>();
  for (const entry of otherFreeItems) {
    const storedSlot = Number(entry.freeSlot);
    if (Number.isInteger(storedSlot) && storedSlot >= 1 && storedSlot <= 6) {
      occupiedSlots.add(storedSlot);
      continue;
    }
    for (let fallbackSlot = 1; fallbackSlot <= 6; fallbackSlot++) {
      if (!occupiedSlots.has(fallbackSlot)) {
        occupiedSlots.add(fallbackSlot);
        break;
      }
    }
  }

  const currentSlot = Number(existingSlot);
  const freeSlot = sameDateFreeEdit && Number.isInteger(currentSlot) && currentSlot >= 1 && currentSlot <= 6
    && !occupiedSlots.has(currentSlot)
    ? currentSlot
    : Array.from({ length: 6 }, (_, index) => index + 1).find((slot) => !occupiedSlots.has(slot)) ?? null;
  return { freeSlot, freeVisibility: freeSlot ? freeVisibilityForSlot(freeSlot) : null };
}

export const toPublicFreeDailyProjection = (item: DailyAnalysisItem) => {
  if (item.access !== 'FREE' || item.enabled !== true || item.hidden !== false) return null;
  const visibility = item.freeVisibility || (item.freeSlot === 1 ? 'PUBLIC_FULL' : 'APPROVED');
  if (visibility === 'APPROVED') return null;
  const base = baseProjection(item, visibility);
  if (visibility !== 'PUBLIC_FULL') return base;
  return {
    ...base,
    freeAnalysis: freeOnlyAnalysis(item),
    riskLevel: item.riskLevel,
    homeFormPercent: item.homeFormPercent,
    awayFormPercent: item.awayFormPercent,
    averageTotal: item.averageTotal,
    h2hNote: item.h2hNote,
    badges: item.badges,
  };
};

export const toApprovedFreeDailyProjection = (item: DailyAnalysisItem) => {
  if (item.access !== 'FREE' || item.enabled !== true || item.hidden !== false) return null;
  const freeAnalysis = freeOnlyAnalysis(item);
  return {
    ...baseProjection(item, item.freeVisibility || 'APPROVED'),
    analysisLocked: false,
    freeAnalysis,
    analysis: freeAnalysis,
    reasoning: freeAnalysis,
    riskLevel: item.riskLevel,
    homeFormPercent: item.homeFormPercent,
    awayFormPercent: item.awayFormPercent,
    formNote: item.formNote,
    averageTotal: item.averageTotal,
    h2hNote: item.h2hNote,
    badges: item.badges,
  };
};

export const canReadPublicFreeProjection = (data: Record<string, unknown>) =>
  data.publicProjectionVersion === DAILY_PUBLIC_PROJECTION_VERSION
  && data.access === 'FREE'
  && (data.freeVisibility === 'PUBLIC_FULL' || data.freeVisibility === 'PUBLIC_PICK');
