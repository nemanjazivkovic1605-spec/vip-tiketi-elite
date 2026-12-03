import { STATS_SCHEMA, type PublicStatsSummary } from '../utils/publicStats.js';
import { createQueryCache } from './firestore/queryCache.js';

export type PublicStatsView = {
  summary: PublicStatsSummary | null;
  freshness: 'current' | 'saved' | 'unavailable';
};

type SummarySnapshot = {
  stats: unknown;
  freshness: 'current' | 'saved';
};

type PublicStatsReaderOptions = {
  loadShared: () => Promise<SummarySnapshot | null>;
  loadFallback: () => Promise<unknown>;
  now?: () => number;
  ttlMs?: number;
};

const validSummary = (value: unknown): value is PublicStatsSummary => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<PublicStatsSummary>;
  return candidate.schemaVersion === STATS_SCHEMA
    && Number.isFinite(candidate.version)
    && typeof candidate.generatedAt === 'string'
    && Number.isFinite(Date.parse(candidate.generatedAt))
    && Boolean(candidate.all && Number.isFinite(candidate.all.completedCount)
      && Array.isArray(candidate.all.monthlyBreakdown) && candidate.categories);
};

const summaryKey = (view: PublicStatsView) =>
  `${view.freshness}:${view.summary?.version ?? ''}:${view.summary?.generatedAt ?? ''}`;

/** One same-origin summary request per TTL/tab; no Firestore or polling per visitor. */
export function createPublicStatsReader({
  loadShared,
  loadFallback,
  now = Date.now,
  ttlMs = 60_000,
}: PublicStatsReaderOptions) {
  const cache = createQueryCache(1, now);
  const subscribers = new Set<() => void>();
  let lastView: PublicStatsView | undefined;

  const remember = (view: PublicStatsView) => {
    const previous = lastView;
    lastView = view;
    // Callers already load explicitly when they mount. Only publish actual subsequent changes.
    if (previous && summaryKey(previous) !== summaryKey(view)) {
      for (const subscriber of subscribers) subscriber();
    }
    return view;
  };

  const read = (): Promise<PublicStatsView> => cache.get('public-stats', async () => {
    const shared = await loadShared().catch(() => null);
    if (shared && validSummary(shared.stats)) {
      return remember({ summary: shared.stats, freshness: shared.freshness });
    }
    // Prefer a prior verified shared response over an older bundled artifact. Neither
    // is treated as current after the source becomes unavailable.
    if (lastView?.summary) return remember({ summary: lastView.summary, freshness: 'saved' });
    const fallback = await loadFallback().catch(() => null);
    return remember(validSummary(fallback)
      ? { summary: fallback, freshness: 'saved' }
      : { summary: null, freshness: 'unavailable' });
  }, ttlMs);

  const subscribe = (callback: () => void): (() => void) => {
    subscribers.add(callback);
    return () => { subscribers.delete(callback); };
  };

  return { read, subscribe };
}
