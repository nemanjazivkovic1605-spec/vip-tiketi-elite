import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { mapPitchMatch, extractPitchXg } from '../pitchApi.js';
import { addDays, validDate } from '../sportsApi.js';
import { loadPublicDayFallback, mergePublicDayMatches, waitForPublicSources, type PublicDay, type PublicDayMatch } from './publicDayFeeds.js';
import { loadPublishedOpenLigaDay, type OpenLigaDay } from './openLigaPublicDay.js';

const BASE_URL = 'https://api.pitchapi.dev';
const cache = new Map<string, { expiresAt: number; task: Promise<unknown> }>();
const pausedUntil = new Map<string, number>();

// A sandbox credential in the canonical slot must not shadow a valid existing
// alias. Only the documented live credential type may leave the process.
export const pitchLiveKey = (env: NodeJS.ProcessEnv = process.env) =>
  [env.PITCHAPI_API_KEY?.trim(), env.PITCHAPI_KEY?.trim()].find(key => key && /^pk_live_[A-Za-z0-9_-]+$/.test(key));

async function readPitch(path: string, ttlMs: number, key: string): Promise<unknown> {
  const account = createHash('sha256').update(key).digest('hex');
  const cacheKey = account + ':' + path;
  const existing = cache.get(cacheKey);
  if (existing && existing.expiresAt > Date.now()) return existing.task;
  if ((pausedUntil.get(account) || 0) > Date.now()) throw new Error('provider_cooldown');
  const task = fetch(new URL(path, BASE_URL), {
    redirect: 'error', headers: { 'X-API-KEY': key }, signal: AbortSignal.timeout(4500),
  }).then(async (response) => {
    if (!response.ok) {
      if (response.status === 401 || response.status === 429) {
        // 403 may be a historical date outside this plan; do not disable newer dates.
        const rawRetry = Number(response.headers.get('retry-after'));
        const cooldown = response.status === 401 ? 5 * 60_000 : rawRetry > 0 ? Math.min(rawRetry * 1000, 60 * 60_000) : 60_000;
        if (pausedUntil.size > 20) pausedUntil.clear();
        pausedUntil.set(account, Date.now() + cooldown);
      }
      throw new Error('upstream_' + response.status);
    }
    const payload: unknown = await response.json();
    const root = dataObject(payload), data = dataObject(root?.data);
    if (!root || root.error || !data || path.startsWith('/v1/date/') && !Array.isArray(data.matches)) throw new Error('invalid_upstream_data');
    if ([root, data].some(item => item.environment === 'test' || item.is_test === true)) throw new Error('test_data');
    return payload;
  }).catch((error) => {
    if (cache.get(cacheKey)?.task === task) cache.delete(cacheKey);
    throw error;
  });
  if (cache.size > 100) cache.clear();
  cache.set(cacheKey, { expiresAt: Date.now() + ttlMs, task });
  return task;
}

const dataObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

export async function readPublicFootballDay(date: string,
  loadFallback: (day: string) => Promise<PublicDayMatch[]> = loadPublicDayFallback,
): Promise<{ data: PublicDay; cacheable: boolean }> {
  if (!validDate(date)) throw new Error('invalid_date');
  const key = pitchLiveKey();
  type SourceRows = { source: 'pitchapi' | 'fallback'; rows: unknown[] };
  const work: Array<Promise<SourceRows>> = [Promise.resolve().then(() => loadFallback(date)).then(rows => ({ source: 'fallback', rows }))];
  if (key) for (const day of [date, addDays(date, -1)]) {
    work.push(readPitch('/v1/date/' + day + '?status=all', 120_000, key).then<SourceRows>(payload => ({
      source: 'pitchapi', rows: dataObject(dataObject(payload)?.data)!.matches as unknown[],
    })).catch(error => {
      // Stable internal category only; never outbound URL, provider payload or key.
      const name = error instanceof Error ? error.message : '';
      console.warn('[PitchAPI]', { operation: 'date', reason: /^(upstream_\d{3}|invalid_upstream_data|test_data|provider_cooldown)$/.test(name) ? name : 'upstream_unavailable' });
      throw error;
    }));
  }
  const available = await waitForPublicSources(work, 4700);
  const primary = available.filter(row => row.source === 'pitchapi');
  const patched = primary.flatMap(row => row.rows.slice(0, 1500).map(item => mapPitchMatch(item)))
    .filter((row): row is NonNullable<typeof row> => row !== null && row.date === date) as PublicDayMatch[];
  const fallback = available.find(row => row.source === 'fallback')?.rows as PublicDayMatch[] | undefined;
  // One failed UTC day leaves an empty Pitch-only result inconclusive. A
  // responsive supplementary provider is still usable, even on a quiet day.
  if (!fallback && !patched.length && primary.length !== 2) throw new Error(key ? 'upstream_unavailable' : 'not_configured');
  const pitchAvailable = primary.length > 0 && (patched.length > 0 || primary.length === 2);
  return {
    data: {
      source: pitchAvailable ? fallback ? 'combined' : 'pitchapi' : 'fallback',
      matches: mergePublicDayMatches([...patched, ...(fallback ?? [])], date), pitchAvailable,
    },
    cacheable: Boolean(fallback) || primary.length === 2,
  };
}

export const createPitchMatchesHandler = (loadFallback = loadPublicDayFallback,
  loadOpenLiga: (date: string) => Promise<OpenLigaDay | undefined> = loadPublishedOpenLigaDay,
) =>
  async (request: IncomingMessage, response: ServerResponse) => {
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  if (request.method !== 'GET') {
    response.statusCode = 405;
    response.end(JSON.stringify({ error: 'Method not allowed.' }));
    return;
  }
  const url = new URL(request.url || '/', 'https://eliteviptips.com');
  const date = url.searchParams.get('date');
  const matchId = url.searchParams.get('matchId');
  if (url.searchParams.getAll('date').length > 1 || url.searchParams.getAll('matchId').length > 1
    || Boolean(date) === Boolean(matchId) || date && !validDate(date) || matchId && !/^m_[A-Za-z0-9]{6}$/.test(matchId)) {
    response.statusCode = 400;
    response.end(JSON.stringify({ error: 'Neispravan datum ili ID utakmice.' }));
    return;
  }
  try {
    if (matchId) {
      const key = pitchLiveKey();
      if (!key) {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: 'Statistika trenutno nije dostupna.' }));
        return;
      }
      const payload = await readPitch('/v1/matches/' + matchId + '/stats', 30 * 60_000, key);
      const xg = extractPitchXg(payload);
      response.setHeader('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=600');
      response.end(JSON.stringify({ xg }));
      return;
    }
    const [principal, openLiga] = await Promise.allSettled([readPublicFootballDay(date!, loadFallback), loadOpenLiga(date!)]);
    const licensed = openLiga.status === 'fulfilled' ? openLiga.value : undefined;
    if (principal.status === 'rejected' && !licensed?.matches.length) throw principal.reason;
    const { data, cacheable } = principal.status === 'fulfilled' ? principal.value
      : { data: { source: 'fallback', matches: [], pitchAvailable: false } as PublicDay, cacheable: false };
    if (cacheable) response.setHeader('Cache-Control', 'public, s-maxage=120, stale-while-revalidate=60');
    else if (licensed?.matches.length) response.setHeader('Cache-Control', 'public, s-maxage=30');
    // The ODbL partition and its downloadable source remain separate from
    // the other providers, CC0 data and the statistics archive.
    response.end(JSON.stringify(licensed ? { ...data, openLiga: licensed } : data));
  } catch (error) {
    response.statusCode = error instanceof Error && error.message === 'not_configured' ? 503 : 502;
    response.end(JSON.stringify({ error: 'Sportski podaci trenutno nisu dostupni.' }));
  }
};

export default createPitchMatchesHandler();
