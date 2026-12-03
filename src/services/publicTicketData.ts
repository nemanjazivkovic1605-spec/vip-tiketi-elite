import {
  parsePublicTicketArchive, parsePublicTicketSummary, PUBLIC_TICKET_FULL_LIMIT, PUBLIC_TICKET_SNAPSHOT_SCHEMA,
  sanitizePublicTicketArchive, ticketSnapshotDay, type PublicTicketArchive, type PublicTicketSummary,
} from '../utils/publicTicketSnapshot';

const url = '/api/daily-results?action=';
type Reader<T> = {expires:number; pending:Promise<T>};
let summaryRead: Reader<PublicTicketSummary | null> | undefined;
let archiveRead: Reader<PublicTicketArchive | null> | undefined;
const freshMs = 60_000;

const fetchData = async (path: string) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3800);
  try {
    const response = await fetch(path, {credentials:'omit',signal:controller.signal});
    return response.ok ? await response.json() : null;
  } catch { return null; }
  finally { clearTimeout(timeout); }
};

export function readPublicTicketSummary():Promise<PublicTicketSummary | null> {
  const now = Date.now();
  if (summaryRead && summaryRead.expires > now) return summaryRead.pending;
  const entry: Reader<PublicTicketSummary | null> = {expires:now+freshMs,pending:Promise.resolve(null)};
  entry.pending = fetchData(url+'public-ticket-summary').then(value => parsePublicTicketSummary(value)).then(value => {
    if (!value) entry.expires = Date.now()+15_000;
    return value;
  });
  summaryRead=entry;
  return entry.pending;
}

export function readPublicTicketData():Promise<PublicTicketArchive | null> {
  const now = Date.now();
  if (archiveRead && archiveRead.expires > now) return archiveRead.pending;
  const entry: Reader<PublicTicketArchive | null> = {expires:now+freshMs,pending:Promise.resolve(null)};
  entry.pending = fetchData(url+'public-ticket-archive').then(async value => {
    const parsed = parsePublicTicketArchive(value);
    if (parsed) return parsed;
    entry.expires = Date.now()+15_000;
    if (import.meta.env?.VITE_PUBLIC_HISTORY_SNAPSHOT_ENABLED === 'false') return null;
    const fallback = await fetchData('/public-history-snapshot.json');
    if (!fallback || !Array.isArray(fallback.tips) || fallback.tips.length > PUBLIC_TICKET_FULL_LIMIT
      || typeof fallback.generatedAt !== 'string' || !Number.isFinite(Date.parse(fallback.generatedAt))) return null;
    const tips = sanitizePublicTicketArchive(fallback.tips,ticketSnapshotDay());
    return tips.length ? {
      schemaVersion:PUBLIC_TICKET_SNAPSHOT_SCHEMA, generatedAt:fallback.generatedAt, latestTicketDate:tips[0].date,
      count:tips.length, tips, freshness:'saved' as const,
    } : null;
  });
  archiveRead=entry;
  return entry.pending;
}

export function resetPublicTicketDataCache() {
  // Called after a local authorized change; subsequent reads still go to the
  // published shared projection and can never query guest Firestore.
  summaryRead = undefined;
  archiveRead = undefined;
}
