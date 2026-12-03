import { appendFileSync } from 'node:fs';
import { publicCollectorRunMode, publicCollectorRunSummary, type CollectorAccounting, type CollectorRunOutcome } from '../server/publicFootball/collectorRun.js';
import { loadOpenPublicDatasets } from '../server/publicFootball/sync.js';
import { COLLECTOR_BACKFILL_DAYS, COLLECTOR_LOOKAHEAD_DAYS, filterStaleCollectorDatasets, validateCollectorFreshness } from '../server/publicFootball/collector.js';
import { addDays, localDate } from '../server/sportsApi.js';
import { checkCollectorWriteReceipt, collectorLeagueSummary, summarizeCollectorLeagues } from './public-football-collector-diagnostics.js';

const baseUrl = process.env.ELITE_COLLECTOR_URL || 'https://eliteviptips.com/api/football-analytics';
const audience = 'https://eliteviptips.com/api/football-analytics';
const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
const mode = publicCollectorRunMode(
  process.env.ELITE_COLLECTOR_EVENT_NAME,
  process.env.ELITE_COLLECTOR_CONFIRM_WRITE,
  process.env.ELITE_PUBLIC_FOOTBALL_DAILY_SYNC_ENABLED,
);

const writeEnabled = mode === 'scheduled-write' || mode === 'confirmed-write';
let outcomeReported = false;
let leagueDiagnostics: ReturnType<typeof summarizeCollectorLeagues> = [];
function report(outcome: CollectorRunOutcome, details: Record<string, unknown> = {}, candidateMatches?: number, accounting?: CollectorAccounting) {
  outcomeReported = true;
  console.log(JSON.stringify({ mode: writeEnabled ? 'write' : 'dry-run', modeReason: mode, outcome, ...details, accounting, leagueDiagnostics }));
  if (process.env.GITHUB_ACTIONS === 'true') {
    if (mode === 'schedule-disabled') console.warn('::warning title=OpenFootball upis nije uključen::Zakazano izvršavanje je provera bez upisa.');
    if (outcome === 'dry-run-blocked') console.warn('::warning title=OpenFootball nije svež::Ništa nije upisano; zadržan je postojeći snapshot.');
    if (outcome === 'written-partial' || details.coverage === 'partial') console.warn('::warning title=OpenFootball delimična pokrivenost::Upis je potvrđen, ali nisu osvežene sve lige.');
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, publicCollectorRunSummary({ mode, outcome, candidateMatches, accounting })
        + collectorLeagueSummary(leagueDiagnostics));
    }
    catch { console.warn('GitHub Actions rezime kolektora nije mogao biti sačuvan.'); }
  }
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

type SyncStatus = { alreadySynced?: boolean; snapshotVerified?: boolean; matchCount?: number };
async function run() {
  let headers: Record<string, string> = { Accept: 'application/json' };
  if (writeEnabled) {
    const token = await getOidcToken();
    headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
    const statusResponse = await fetch(`${baseUrl}?action=public-sync-status`, { headers, signal: AbortSignal.timeout(20_000) });
    if (!statusResponse.ok) throw new Error(`Turso sync status nije dostupan (HTTP ${statusResponse.status}).`);
    const status = await statusResponse.json() as SyncStatus;
    if (status.alreadySynced && status.snapshotVerified) {
      report('already-verified', { submittedMatches: 0, writes: 0 }, undefined, { submitted: 0, storedMatches: status.matchCount });
      return;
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
    if (['raw.githubusercontent.com', 'openfootball.github.io', 'api.github.com'].includes(url.hostname))
      providerRequests[url.hostname] = (providerRequests[url.hostname] || 0) + 1;
    return originalFetch(input, init);
  };

  let datasets: Awaited<ReturnType<typeof loadOpenPublicDatasets>>;
  try { datasets = await loadOpenPublicDatasets(now, { includeOpenLigaDB: false }); }
  finally { globalThis.fetch = originalFetch; }
  const windowed = datasets.map(dataset => ({
    ...dataset,
    records: dataset.records.filter(record => {
      if (record.provider !== 'openfootball') return false;
      const date = record.kickoffAt ? localDate(new Date(record.kickoffAt)) : record.matchDate || '';
      return date >= from && date <= to;
    }),
  }));
  const filtered = filterStaleCollectorDatasets(windowed, now);
  leagueDiagnostics = summarizeCollectorLeagues(datasets, filtered, today, COLLECTOR_LOOKAHEAD_DAYS);
  let freshness: ReturnType<typeof validateCollectorFreshness> | null = null;
  let freshnessError: string | null = null;
  try { freshness = validateCollectorFreshness(filtered, now); }
  catch (error) { freshnessError = error instanceof Error ? error.message : 'Izvor nema potvrđenu svežinu.'; }
  const count = (groups: typeof datasets) => groups.reduce((total, dataset) => total + dataset.records.length, 0);
  const downloaded = count(datasets);
  const candidateMatches = count(filtered);
  const preflight = { downloaded, outsideWindow: downloaded - count(windowed), excludedByFreshness: count(windowed) - candidateMatches };
  const datasetCounts = filtered.map(({ name, state, records }) => ({ name, state, records: records.length }));
  const body = JSON.stringify({ datasets: filtered });
  if (Buffer.byteLength(body) > 1_900_000) throw new Error('Collector paket je prevelik; ništa nije poslato.');

  if (!writeEnabled) {
    report(freshnessError ? 'dry-run-blocked' : 'dry-run-ready', { window: { from, to }, providerRequests,
      datasets: filtered.map(({ name, state, records, reason }) => ({ name, state, records: records.length, reason })),
      freshness, eligibleToWrite: !freshnessError, reason: freshnessError, candidateMatches, transmittedMatches: 0,
      submittedMatches: 0, payloadBytes: Buffer.byteLength(body), writes: 0 }, candidateMatches, { ...preflight, submitted: 0 });
    return;
  }
  if (freshnessError) {
    report('blocked', { reason: freshnessError, window: { from, to }, providerRequests, datasets: datasetCounts,
      transmittedMatches: 0, submittedMatches: 0, writes: 0 }, candidateMatches, { ...preflight, submitted: 0 });
    throw new Error(freshnessError);
  }

  const response = await fetch(`${baseUrl}?action=public-sync-ingest`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body,
    signal: AbortSignal.timeout(210_000),
  });
  const result = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    report('failed', { httpStatus: response.status, window: { from, to }, providerRequests, datasets: datasetCounts,
      submittedMatches: candidateMatches, writes: 'unverified' }, candidateMatches, { ...preflight, submitted: candidateMatches });
    throw new Error(`Turso sinhronizacija nije prihvaćena (HTTP ${response.status}).`);
  }
  const details = { window: { from, to }, freshness, providerRequests, datasets: datasetCounts,
    candidateMatches, transmittedMatches: candidateMatches, submittedMatches: candidateMatches };
  if (result.skipped === true) {
    const latestResponse = await fetch(`${baseUrl}?action=public-sync-status`, { headers, signal: AbortSignal.timeout(20_000) });
    const latest = latestResponse.ok ? await latestResponse.json() as SyncStatus : {};
    if (!latest.alreadySynced || !latest.snapshotVerified) throw new Error('Collector je preskočen, ali Turso snapshot nije potvrđen kao svež.');
    report('already-verified', { ...details, writes: 0 }, candidateMatches,
      { ...preflight, submitted: candidateMatches, storedMatches: latest.matchCount });
    return;
  }

  let accounting: ReturnType<typeof checkCollectorWriteReceipt>;
  try { accounting = checkCollectorWriteReceipt(result, candidateMatches); }
  catch (error) {
    report('failed', { ...details, writes: 'unverified' }, candidateMatches, { ...preflight, submitted: candidateMatches });
    throw error;
  }
  const outcome = accounting.created + accounting.updated === 0 ? 'verified-unchanged'
    : result.status === 'complete' ? 'written-complete' : 'written-partial';
  report(outcome, { ...details, writes: 1, coverage: result.status }, candidateMatches,
    { ...preflight, submitted: candidateMatches, ...accounting });
  if (accounting.created + accounting.updated + accounting.unchanged === 0)
    throw new Error('Turso je potvrdio samo status, bez ijedne prihvaćene utakmice.');
}
try { await run(); }
catch (error) {
  if (!outcomeReported) report('failed');
  throw error;
}
