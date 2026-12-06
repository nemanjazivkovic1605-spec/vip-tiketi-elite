import {
  parsePublicTicketArchive, parsePublicTicketSummary, type PublicTicketArchive, type PublicTicketSummary,
} from '../utils/publicTicketSnapshot';

const endpoint = '/api/daily-results?action=';
const freshMs = 60_000;
const retryMs = 15_000;
type Snapshot = PublicTicketArchive | PublicTicketSummary;
type Pending<T> = { expires: number; result: Promise<T | null> };

declare global {
  interface Window {
    __elitePublicTicketSummaryRequest?: { startedAt: number; result: Promise<unknown> };
  }
}

const isOlder = (snapshot: Snapshot, previous: Snapshot) =>
  Date.parse(snapshot.generatedAt) < Date.parse(previous.generatedAt);

const fetchData = async (path: string) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3800);
  try {
    const response = await fetch(path, { credentials: 'omit', signal: controller.signal });
    return response.ok ? await response.json() : null;
  } catch { return null; }
  finally { clearTimeout(timeout); }
};

function createSnapshotReader<T extends Snapshot>(
  action: string,
  parse: (value: unknown) => T | null,
  load = () => fetchData(endpoint + action),
) {
  const storageKey = `eliteVipTips:verified:${action}:v1`;
  let current: Pending<T> | undefined;
  let lastVerified: T | null = null;
  let lastStorageValue: string | null = null;

  function readLastVerified() {
    try {
      const stored = window.localStorage.getItem(storageKey);
      if (stored && stored !== lastStorageValue) {
        lastStorageValue = stored;
        const verified = parse(JSON.parse(stored));
        if (verified && (!lastVerified || isOlder(lastVerified, verified))) lastVerified = verified;
      }
    } catch { /* Storage may be unavailable or contain damaged data. */ }
    return lastVerified;
  }

  function read(): Promise<T | null> {
    const now = Date.now();
    if (current && current.expires > now) return current.result;

    const pending: Pending<T> = {
      expires: now + freshMs,
      result: load().then((value) => {
        const received = parse(value);
        const previous = received && received.generatedAt === lastVerified?.generatedAt ? lastVerified : readLastVerified();
        if (!received || previous && isOlder(received, previous)) {
          pending.expires = Date.now() + retryMs;
          return previous ? { ...previous, freshness: 'saved' } : null;
        }
        if (received.generatedAt !== previous?.generatedAt) {
          try {
            const stored = JSON.stringify(received);
            window.localStorage.setItem(storageKey, stored);
            lastStorageValue = stored;
          } catch { /* The current tab can still retain the verified snapshot. */ }
        }
        lastVerified = received;
        return received;
      }),
    };
    current = pending;
    return pending.result;
  }

  return { read, reset: () => { current = undefined; } };
}

function loadPublicTicketSummary() {
  const preload = typeof window === 'undefined' ? undefined : window.__elitePublicTicketSummaryRequest;
  if (preload) {
    delete window.__elitePublicTicketSummaryRequest;
    if (Date.now() - preload.startedAt < freshMs) return preload.result;
  }
  return fetchData(`${endpoint}public-ticket-summary`);
}

const summaryReader = createSnapshotReader('public-ticket-summary', (value) => {
  const summary = parsePublicTicketSummary(value);
  return summary && summary.count === summary.stats.all.completedCount
    && summary.generatedAt === summary.stats.generatedAt ? summary : null;
}, loadPublicTicketSummary);
const archiveReader = createSnapshotReader('public-ticket-archive', parsePublicTicketArchive);

export const readPublicTicketSummary = summaryReader.read;
export const readPublicTicketData = archiveReader.read;

export function resetPublicTicketDataCache() {
  // Called after a local authorized change; subsequent reads still go to the
  // published shared projection and can never query guest Firestore.
  summaryReader.reset();
  archiveReader.reset();
}
