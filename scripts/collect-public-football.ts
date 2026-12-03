import { loadOpenPublicDatasets } from '../server/publicFootball/sync.js';
import { COLLECTOR_BACKFILL_DAYS, COLLECTOR_LOOKAHEAD_DAYS, filterStaleCollectorDatasets, shouldWritePublicCollector, validateCollectorFreshness } from '../server/publicFootball/collector.js';
import { addDays, localDate } from '../server/sportsApi.js';
import { collectorSourcePolicy } from '../server/footballAnalytics/sourceRegistry.js';
import { appendFile } from 'node:fs/promises';
import { formatCollectorJobSummary } from '../server/publicFootball/collectorSummary.js';
import { collectorSourceIncluded, filterCollectorSourceDatasets, openLigaDBCollectorSourceEnabled } from '../server/publicFootball/collectorSourceGates.js';

const baseUrl = process.env.ELITE_COLLECTOR_URL || 'https://eliteviptips.com/api/football-analytics';
const audience = 'https://eliteviptips.com/api/football-analytics';
const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
const requestedWriteEnabled = shouldWritePublicCollector(
  process.env.ELITE_COLLECTOR_EVENT_NAME,
  process.env.ELITE_COLLECTOR_CONFIRM_WRITE,
  process.env.ELITE_PUBLIC_FOOTBALL_DAILY_SYNC_ENABLED,
);
// Global writes stay behind the existing event/daily/manual gates; each source has its own inclusion policy.
const writeEnabled = requestedWriteEnabled;
const openLigaDBPolicy = collectorSourcePolicy('openligadb');
const openLigaDBOptIn = process.env.ELITE_PUBLIC_FOOTBALL_OPENLIGADB_SYNC_ENABLED === 'true';
const openLigaDBEnabled = openLigaDBCollectorSourceEnabled(openLigaDBOptIn, openLigaDBPolicy.allowed);
const sourceExclusions = openLigaDBEnabled ? [] : [
  `OpenLigaDB excluded: ${!openLigaDBPolicy.allowed ? openLigaDBPolicy.reason : 'source-specific opt-in is disabled.'}`,
];
const writeGateReason = !requestedWriteEnabled
  ? process.env.ELITE_COLLECTOR_EVENT_NAME === 'schedule' ? 'Scheduled writes are disabled.'
    : process.env.ELITE_COLLECTOR_EVENT_NAME === 'workflow_dispatch' ? 'Manual write was not confirmed.'
      : 'This event is dry-run only.'
  : null;
async function writeJobSummary(input: Parameters<typeof formatCollectorJobSummary>[0]) {
  const path = process.env.GITHUB_STEP_SUMMARY;
  if (path) await appendFile(path, `${formatCollectorJobSummary({ ...input, sourceExclusions })}\\n`);
}

async function getOidcToken() {
  if (!requestUrl || !requestToken) throw new Error('GitHub Actions OIDC kredencijali nisu dostupni.');
  const url = new URL(requestUrl);
  url.searchParams.set('audience', audience);
  const response = await fetch(url, { headers: { Authorization: `Bearer ${requestToken}` }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`OIDC token nije izdat (HTTP ${response.status}).`);
  const body = await response.json() as { value?: string };
  if (!body.value) throw new Error('OIDC odgovor nema token.');
  return body.value;
}

let headers: Record<string, string> = { Accept: 'application/json' };
if (writeEnabled) {
  const token = await getOidcToken();
  headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  const statusResponse = await fetch(`${baseUrl}?action=public-sync-status`, { headers, signal: AbortSignal.timeout(20_000) });
  if (!statusResponse.ok) throw new Error(`Turso sync status nije dostupan (HTTP ${statusResponse.status}).`);
  const status = await statusResponse.json() as { alreadySynced?: boolean; snapshotVerified?: boolean };
  if (status.alreadySynced && status.snapshotVerified) {
    console.log('Javni snapshot je već uspešno sinhronizovan za današnji datum; preskačem izvore.');
    await writeJobSummary({ eventName: process.env.ELITE_COLLECTOR_EVENT_NAME || 'unknown', mode: 'already-current',
      writeRequested: true, writeEnabled: true, freshness: null, datasets: [], transmittedMatches: 0, payloadBytes: 0 });
    process.exit(0);
  }
}

const now = new Date();
const today = localDate(now);
const from = addDays(today, -COLLECTOR_BACKFILL_DAYS);
const to = addDays(today, COLLECTOR_LOOKAHEAD_DAYS);
const providerRequests: Record<string, number> = {};
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (['raw.githubusercontent.com', 'openfootball.github.io', 'api.github.com', 'api.openligadb.de'].includes(url.hostname))
    providerRequests[url.hostname] = (providerRequests[url.hostname] || 0) + 1;
  return originalFetch(input, init);
};

let datasets: Awaited<ReturnType<typeof loadOpenPublicDatasets>>;
try {
  const loaded = await loadOpenPublicDatasets(now, { includeOpenLigaDB: false, includeOpenLigaDBEngland: openLigaDBEnabled });
  datasets = filterCollectorSourceDatasets(loaded, openLigaDBEnabled);
} finally { globalThis.fetch = originalFetch; }
const windowed = datasets.map(dataset => ({
  ...dataset,
  records: dataset.records.filter(record => {
    if (!collectorSourceIncluded(record.provider, openLigaDBEnabled)) return false;
    const date = record.kickoffAt ? localDate(new Date(record.kickoffAt)) : record.matchDate || '';
    return date >= from && date <= to;
  }),
}));
const filtered = filterStaleCollectorDatasets(windowed, now);
let freshness: ReturnType<typeof validateCollectorFreshness> | null = null;
let freshnessError: string | null = null;
try { freshness = validateCollectorFreshness(filtered, now); }
catch (error) { freshnessError = error instanceof Error ? error.message : 'Izvor nema potvrđenu svežinu.'; }
const transmittedMatches = filtered.reduce((total, dataset) => total + dataset.records.length, 0);
const body = JSON.stringify({ datasets: filtered });
if (Buffer.byteLength(body) > 1_900_000) throw new Error('Collector paket je prevelik; ništa nije poslato.');

if (!writeEnabled) {
  console.log(JSON.stringify({ mode: 'dry-run', window: { from, to }, providerRequests, datasets: filtered.map(({ name, state, records, reason }) => ({ name, state, records: records.length, reason })),
    freshness, eligibleToWrite: !freshnessError, reason: freshnessError, transmittedMatches, payloadBytes: Buffer.byteLength(body), writes: 0 }));
  await writeJobSummary({ eventName: process.env.ELITE_COLLECTOR_EVENT_NAME || 'unknown', mode: 'dry-run',
    writeRequested: requestedWriteEnabled, writeEnabled, writeGateReason, freshness, freshnessError,
    datasets: filtered.map(({ name, state, records, reason }) => ({ name, state, records: records.length, reason })),
    providerRequests, transmittedMatches, payloadBytes: Buffer.byteLength(body) });
  process.exit(0);
}
if (freshnessError) {
  await writeJobSummary({ eventName: process.env.ELITE_COLLECTOR_EVENT_NAME || 'unknown', mode: 'write',
    writeRequested: requestedWriteEnabled, writeEnabled, writeGateReason, freshness, freshnessError,
    datasets: filtered.map(({ name, state, records, reason }) => ({ name, state, records: records.length, reason })),
    providerRequests, transmittedMatches, payloadBytes: Buffer.byteLength(body) });
  throw new Error(freshnessError);
}

const response = await fetch(`${baseUrl}?action=public-sync-ingest`, {
  method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body,
  signal: AbortSignal.timeout(210_000),
});
let result = await response.json().catch(() => ({})) as Record<string, any>;
if (!response.ok) throw new Error(`Turso sinhronizacija nije prihvaćena (HTTP ${response.status}).`);
if (result.skipped === true) {
  const latestResponse = await fetch(`${baseUrl}?action=public-sync-status`, { headers, signal: AbortSignal.timeout(20_000) });
  const latest = latestResponse.ok ? await latestResponse.json() as { alreadySynced?: boolean; snapshotVerified?: boolean } : {};
  if (!latest.alreadySynced || !latest.snapshotVerified) throw new Error('Collector je preskočen, ali Turso snapshot nije potvrđen kao svež.');
  result = { ...result, verifiedByStatus: true };
} else {
  const receipt = result.snapshotWrite;
  if (!['complete', 'partial'].includes(result.status) || receipt?.provider !== 'turso' || receipt?.verified !== true
    || typeof receipt.version !== 'string' || receipt.version.length === 0
    || !Number.isInteger(receipt.matchCount) || receipt.matchCount !== result.finalMatches)
    throw new Error('Turso upis nema validan read-back receipt; workflow neće prijaviti uspeh.');
}
console.log(JSON.stringify({ window: { from, to }, freshness, providerRequests, datasets: filtered.map(({ name, state, records }) => ({ name, state, records: records.length })), transmittedMatches, result }));
await writeJobSummary({ eventName: process.env.ELITE_COLLECTOR_EVENT_NAME || 'unknown', mode: 'write',
  writeRequested: requestedWriteEnabled, writeEnabled, writeGateReason, freshness,
  datasets: filtered.map(({ name, state, records }) => ({ name, state, records: records.length })),
  providerRequests, transmittedMatches, payloadBytes: Buffer.byteLength(body), result });
