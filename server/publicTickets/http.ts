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
    try {
      const previous = await deps.readPrevious();
      const plan = await preparePublicTicketSnapshot(mode as Exclude<TicketSnapshotMode,'dry-run'>,deps.source(),previous?.archive ?? null);
      if (plan.outcome === 'unchanged')
        return sendJson(response,200,{...plan,mode,failed:0,writes:0,verified:true});
      if (plan.outcome !== 'ready') return sendJson(response,409,{...plan,failed:0,writes:0,verified:false});
      const version = await deps.publish(plan.archive,plan.summary,previous?.version ?? null);
      return sendJson(response,200,{outcome:'published',mode,version,fetched:plan.fetched,new:plan.created,updated:plan.updated,
        unchanged:plan.unchanged,removed:plan.removed,skipped:plan.skipped,failed:0,writes:2,verified:true,count:plan.archive.count,
        generatedAt:plan.archive.generatedAt,latestTicketDate:plan.archive.latestTicketDate});
    } catch {
      // Do not expose provider responses, project credentials or private row data.
      console.error('Public ticket snapshot refresh failed before verification.', { mode });
      return sendJson(response,503,{outcome:'not-verified',failed:1,verified:false});
    }
  };
}
export const refreshTicketSnapshotHandler = createRefreshTicketSnapshotHandler();
