import type { Review } from '../types.js';
import { createQueryCache } from './firestore/queryCache.js';

const PREVIEW = 7; // Six rendered cards and one continuation row.
const MAX_ROWS = 60;

type ApprovedReviewPage<Cursor> = { rows: Review[]; cursor?: Cursor };

export function createApprovedReviewReads<Cursor>(
  load: (limit: number, after?: Cursor) => Promise<ApprovedReviewPage<Cursor>>,
  { now = Date.now, ttlMs = 120_000 }: { now?: () => number; ttlMs?: number } = {},
) {
  const cache = createQueryCache(2, now);
  let preview: (ApprovedReviewPage<Cursor> & { expiresAt: number }) | undefined;
  let revision = 0;
  const retryAfter = new Map<string, number>();
  const freshPreview = () => preview && preview.expiresAt > now() ? preview : undefined;

  const read = ({ expanded = true }: { expanded?: boolean } = {}): Promise<Review[]> => {
    const key = expanded ? 'expanded' : 'preview';
    const requestedRevision = revision;
    if ((retryAfter.get(key) ?? -1) > now()) return Promise.resolve(freshPreview()?.rows ?? []);
    return cache.get(key, async () => {
      const fresh = freshPreview();
      if (expanded && fresh) {
        if (fresh.rows.length < PREVIEW || fresh.cursor === undefined) return fresh.rows;
        const rest = await load(MAX_ROWS - fresh.rows.length, fresh.cursor);
        if (requestedRevision !== revision) return [];
        const combined = new Map(fresh.rows.map(row => [row.id, row]));
        rest.rows.forEach(row => combined.set(row.id, row));
        return [...combined.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      }
      const page = await load(expanded ? MAX_ROWS : PREVIEW);
      if (requestedRevision !== revision) return [];
      if (!expanded) preview = { ...page, expiresAt: now() + ttlMs };
      return page.rows;
    }, ttlMs).catch(() => {
      if (requestedRevision !== revision) return [];
      // Throttle retries without extending the lifetime of a previously approved row.
      retryAfter.set(key, now() + Math.min(30_000, ttlMs));
      return freshPreview()?.rows ?? [];
    });
  };

  const invalidate = () => {
    revision++;
    preview = undefined;
    retryAfter.clear();
    cache.clear();
  };

  return { read, invalidate };
}
