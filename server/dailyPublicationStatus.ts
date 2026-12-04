import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Firestore } from 'firebase-admin/firestore';
import { addDays, localDate, validDate } from './sportsApi.js';
import { isAdminRequest } from './adminAuth.js';
import { initAdminDb, sendJson } from './worldCupAutomation.js';
import { readPublicationAttempt } from './dailyPublicationAttempt.js';

const MAX_PROJECTIONS = 50;

type Projection = Record<string, unknown>;
type ReadProjections = (date: string, limit: number) => Promise<Projection[]>;

const readFreeProjection: ReadProjections = async (date, limit) => {
  const db: Firestore = initAdminDb();
  const snapshot = await db.collection('freeDailyAnalyses').where('date', '==', date)
    .select('date', 'access', 'locked', 'enabled', 'hidden', 'automation', 'publishedAt')
    .limit(limit).get();
  return snapshot.docs.map(doc => doc.data());
};

const readLastAttempt = async (date: string): Promise<unknown> =>
  (await initAdminDb().collection('dailyAutomation').doc(date).get()).data()?.lastAttempt;
const readProductAttempt = async (date: string) =>
  (await initAdminDb().collection('dailyAutomation').doc(`products-${date}`).get()).data()?.safePick ?? null;

const explicitTime = (value: unknown, now: Date): string | null => {
  // Missing or legacy publication timestamps are not inferred from match date, createdAt, or last update.
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    || !validDate(value.slice(0, 10))) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && time <= now.getTime() ? new Date(time).toISOString() : null;
};

export function summarizeFreePublication(date: string, rows: readonly Projection[], now: Date) {
  const bounded = rows.slice(0, MAX_PROJECTIONS).filter(row => row.date === date && row.access === 'FREE'
    && row.enabled !== false && row.hidden !== true && row.locked !== true);
  const entries = bounded.map(row => ({ publishedAt: explicitTime(row.publishedAt, now), automated: row.automation === 'daily-picks' }));
  const timestamps = entries.flatMap(({ publishedAt }) => publishedAt ? [publishedAt] : []).sort();
  const autoTimes = entries.flatMap(({ publishedAt, automated }) => automated && publishedAt ? [publishedAt] : []).sort();
  return {
    date,
    checkedAt: now.toISOString(),
    projectionCount: bounded.length,
    verifiedTimestampCount: timestamps.length,
    latestObservedPublishedAt: timestamps.at(-1) ?? null,
    latestObservedAutomatedPublishedAt: autoTimes.at(-1) ?? null,
    truncated: rows.length > MAX_PROJECTIONS,
  };
}

export function createDailyPublicationStatusHandler(
  authorize = isAdminRequest,
  read: ReadProjections = readFreeProjection,
  clock = () => new Date(),
  readAttempt: (date: string) => Promise<unknown> = readLastAttempt,
  readSafePick?: (date: string) => Promise<unknown>,
) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Vary', 'Authorization');
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      return sendJson(response, 405, { error: 'Method not allowed.' });
    }
    if (!(await authorize(request))) return sendJson(response, 403, { error: 'Potrebna je administratorska autorizacija.' });
    const now = clock();
    const today = localDate(now);
    const dates = new URL(request.url || '/', 'https://eliteviptips.com').searchParams.getAll('date');
    const date = dates[0] ?? today;
    if (dates.length > 1 || !validDate(date) || date < addDays(today, -7) || date > addDays(today, 2)) {
      return sendJson(response, 400, { error: 'Izaberite jedan datum, od prethodnih sedam dana do prekosutra.' });
    }
    try {
      const [rows, attempt, product] = await Promise.all([read(date, MAX_PROJECTIONS + 1), readAttempt(date),
        readSafePick?.(date).then(value => ({ data: value, available: true })).catch(() => ({ data: null, available: false }))]);
      return sendJson(response, 200, { ...summarizeFreePublication(date, rows, now), lastAttempt: readPublicationAttempt(attempt, now),
        ...(product ? { safePick: product } : {}) });
    } catch {
      return sendJson(response, 503, { error: 'Status FREE objave nije dostupan.' });
    }
  };
}

export const dailyPublicationStatusHandler = createDailyPublicationStatusHandler(undefined, undefined, undefined, undefined, readProductAttempt);
