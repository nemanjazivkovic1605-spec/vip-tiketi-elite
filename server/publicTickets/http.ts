import type { IncomingMessage, ServerResponse } from 'node:http';
import { isProductionDeployment, tursoConnectionConfig, tursoSnapshotWriteConfig } from '../runtimeEnvironment.js';
import { isPublicTicketSnapshotRunnerRequest } from '../resultsRunnerAuth.js';
import { createPublicTicketRefreshSource, preparePublicTicketSnapshot, type TicketSnapshotMode } from './refresh.js';
import {
  publishTicketSnapshots, readCurrentTicketArchive, readPublishedTicketArchive, readPublishedTicketSummary,
} from './store.js';
import { initAdminDb, sendJson } from '../worldCupAutomation.js';

export const PUBLIC_TICKET_SUMMARY_ACTION = 'public-ticket-summary';
export const PUBLIC_TICKET_ARCHIVE_ACTION = 'public-ticket-archive';
export const PUBLIC_TICKET_REFRESH_ACTION = 'refresh-public-ticket-snapshot';

const allowedParams = (url: URL, keys: readonly string[]) =>
  keys.every(key => url.searchParams.getAll(key).length <= 1) && [...url.searchParams.keys()].every(key => keys.includes(key));

type RefreshStage = 'read-existing' | 'init-source' | 'read-revision' | 'read-documents' | 'validate-source' | 'publish-verify';

const validationReasons = new Map([
  ['Missing FIREBASE_SERVICE_ACCOUNT_KEY environment variable.', 'firebase-config-missing'],
  ['Invalid FIREBASE_SERVICE_ACCOUNT_KEY JSON.', 'firebase-config-invalid'],
  ['Public ticket cache not configured.', 'cache-config-missing'],
  ['Invalid public ticket archive encoding.', 'cache-archive-invalid'],
  ['Stored public ticket archive is invalid.', 'cache-archive-invalid'],
  ['Missing public projection revision.', 'ledger-missing'],
  ['Invalid public projection revision.', 'ledger-invalid'],
  ['Public projection revision regressed.', 'ledger-regressed'],
  ['Public projection revision changed without a month change.', 'ledger-version-mismatch'],
  ['Public projection changed during refresh.', 'ledger-changed-during-read'],
  ['Empty, duplicate or oversized public projection.', 'projection-invalid'],
  ['Public projection is incomplete against its revision ledger.', 'ledger-incomplete'],
  ['Snapshot write target is not configured.', 'cache-write-config-invalid'],
  ['Public ticket archive exceeds response budget.', 'archive-response-budget'],
  ['Public ticket archive exceeds storage budget.', 'archive-storage-budget'],
  ['Public ticket publication failed validation.', 'publication-invalid'],
  ['Public ticket cache changed; not overwritten.', 'cache-changed-during-publish'],
  ['Published ticket snapshots were not verified with the read role.', 'publication-readback-failed'],
]);

const firestoreReasons = new Map<string | number, string>([
  [4, 'firestore-deadline-exceeded'], ['deadline-exceeded', 'firestore-deadline-exceeded'],
  [7, 'firestore-permission-denied'], ['permission-denied', 'firestore-permission-denied'],
  [8, 'firestore-resource-exhausted'], ['resource-exhausted', 'firestore-resource-exhausted'],
  ['quota-exceeded', 'firestore-quota-exceeded'],
  [9, 'firestore-failed-precondition'], ['failed-precondition', 'firestore-failed-precondition'],
  [14, 'firestore-unavailable'], ['unavailable', 'firestore-unavailable'],
  [16, 'firestore-unauthenticated'], ['unauthenticated', 'firestore-unauthenticated'],
]);

function refreshFailureReason(error: unknown, stage: RefreshStage) {
  if (error instanceof Error) {
    const reason = validationReasons.get(error.message);
    if (reason) return reason;
  }
  if ((stage === 'read-revision' || stage === 'read-documents') && error && typeof error === 'object' && 'code' in error) {
    const code = error.code;
    if (typeof code === 'number') return firestoreReasons.get(code) ?? 'unknown';
    if (typeof code === 'string') return firestoreReasons.get(code.toLowerCase().replace(/^firestore\//, '').replaceAll('_', '-')) ?? 'unknown';
  }
  return 'unknown';
}

export function createReadTicketSnapshotHandler(readers = {
  summary: readPublishedTicketSummary,
  archive: readPublishedTicketArchive,
}) {
  return async (request: IncomingMessage, response: ServerResponse, url: URL,
    action: typeof PUBLIC_TICKET_SUMMARY_ACTION | typeof PUBLIC_TICKET_ARCHIVE_ACTION) => {
    response.setHeader('Cache-Control','no-store');
    if (request.method !== 'GET') {
      response.setHeader('Allow','GET');
      return sendJson(response,405,{error:'Method not allowed.'});
    }
    if (!allowedParams(url,['action'])) return sendJson(response,400,{error:'Invalid query.'});
    if (!isProductionDeployment()) return sendJson(response,503,{error:'Javni prikaz trenutno nije dostupan.'});
    try {
      const snapshot = await (action === PUBLIC_TICKET_SUMMARY_ACTION ? readers.summary() : readers.archive());
      if (!snapshot) return sendJson(response,503,{error:'Javni prikaz trenutno nije dostupan.'});
      // This response is identical for anonymous and signed-in users. No cookie,
      // token, filter or user input can change or select a data scope.
      response.setHeader('Cache-Control','public, max-age=60');
      response.setHeader('Vercel-CDN-Cache-Control','public, s-maxage=180, stale-while-revalidate=300');
      return sendJson(response,200,snapshot);
    } catch {
      return sendJson(response,503,{error:'Javni prikaz trenutno nije dostupan.'});
    }
  };
}
export const readTicketSnapshotHandler = createReadTicketSnapshotHandler();

export function createRefreshTicketSnapshotHandler(deps = {
  authorize: isPublicTicketSnapshotRunnerRequest,
  readPrevious: readCurrentTicketArchive,
  source: () => createPublicTicketRefreshSource(initAdminDb()),
  publish: publishTicketSnapshots,
}) {
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    response.setHeader('Cache-Control','private, no-store');
    if (request.method !== 'POST') {
      response.setHeader('Allow','POST');
      return sendJson(response,405,{error:'Method not allowed.'});
    }
    if (!isProductionDeployment() || !(await deps.authorize(request)))
      return sendJson(response,403,{error:'Potrebna je autorizacija produkcijskog snapshot posla.'});
    const mode = url.searchParams.get('mode') || 'dry-run';
    if (!allowedParams(url,['action','mode']) || !['dry-run','full','incremental'].includes(mode))
      return sendJson(response,400,{error:'Neispravan režim snapshot posla.'});
    if (mode === 'dry-run') return sendJson(response,200,{outcome:'dry-run',fetched:0,failed:0,writes:0,verified:false});
    if (!tursoConnectionConfig().configured || !tursoSnapshotWriteConfig().configured
      || tursoConnectionConfig().url !== tursoSnapshotWriteConfig().url)
      return sendJson(response,503,{outcome:'storage-unavailable',fetched:0,failed:1,writes:0,verified:false});
    let stage: RefreshStage = 'read-existing';
    try {
      const previous = await deps.readPrevious();
      stage = 'init-source';
      const source = deps.source();
      stage = 'validate-source';
      const plan = await preparePublicTicketSnapshot(mode as Exclude<TicketSnapshotMode,'dry-run'>, {
        revision: async () => {
          stage = 'read-revision';
          const revision = await source.revision();
          stage = 'validate-source';
          return revision;
        },
        documents: async (limit, month) => {
          stage = 'read-documents';
          const documents = await source.documents(limit, month);
          stage = 'validate-source';
          return documents;
        },
      }, previous?.archive ?? null);
      if (plan.outcome === 'unchanged')
        return sendJson(response,200,{...plan,mode,failed:0,writes:0,verified:true});
      if (plan.outcome !== 'ready') return sendJson(response,409,{...plan,failed:0,writes:0,verified:false});
      stage = 'publish-verify';
      const version = await deps.publish(plan.archive,plan.summary,previous?.version ?? null);
      return sendJson(response,200,{outcome:'published',mode,version,fetched:plan.fetched,new:plan.created,updated:plan.updated,
        unchanged:plan.unchanged,removed:plan.removed,skipped:plan.skipped,failed:0,writes:2,verified:true,count:plan.archive.count,
        generatedAt:plan.archive.generatedAt,latestTicketDate:plan.archive.latestTicketDate});
    } catch (error) {
      const reason = refreshFailureReason(error, stage);
      console.error('Public ticket snapshot refresh failed before verification.', { mode, stage, reason });
      return sendJson(response,503,{outcome:'not-verified',failed:1,verified:false,stage,reason});
    }
  };
}
export const refreshTicketSnapshotHandler = createRefreshTicketSnapshotHandler();
